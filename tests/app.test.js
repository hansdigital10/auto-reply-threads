const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const { Store } = require('../src/db/store');
const { ThreadsApiService, sanitizeThreadsText } = require('../src/services/threadsApi');
const { AiService } = require('../src/services/aiService');
const { ApifySearchService, normalizeApifyItems, isLikelyIndonesian } = require('../src/services/apifySearchService');
const { AutoReplyEngine, matchRule } = require('../src/services/autoReplyEngine');
const { createApp } = require('../src/app');

function createTestEnv() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'threads-test-'));
  const dbPath = path.join(tmpDir, 'db.json');
  const store = new Store(dbPath);
  // Speed up tests by setting replyDelayMs to 0
  store.updateSettings({ replyDelayMs: 0 });
  const threadsApi = new ThreadsApiService(store);
  const aiService = new AiService(store);
  const apifySearch = new ApifySearchService(store);
  const engine = new AutoReplyEngine(store, threadsApi, aiService);
  const app = createApp({ store, threadsApi, aiService, apifySearch, engine });
  return { tmpDir, store, threadsApi, aiService, apifySearch, engine, app };
}

test('sanitizeThreadsText enforces 500 char limit and cleans whitespace', () => {
  const longText = 'a'.repeat(550);
  const cleaned = sanitizeThreadsText(longText);
  assert.equal(cleaned.length, 500);
  assert.ok(cleaned.endsWith('…'));

  const messy = 'Halo   \n\n\n\nDunia\u0000!';
  assert.equal(sanitizeThreadsText(messy), 'Halo\n\nDunia !');
});

test('matchRule supports contains, exact, regex, and ignores disabled or invalid regex', () => {
  const rules = [
    { id: '1', name: 'Disabled', keywords: ['spill'], matchType: 'contains', enabled: false },
    { id: '2', name: 'Exact', keywords: ['mau'], matchType: 'exact', enabled: true },
    { id: '3', name: 'BadRegex', keywords: ['[unclosed'], matchType: 'regex', enabled: true },
    { id: '4', name: 'Contains', keywords: ['link', 'harga'], matchType: 'contains', enabled: true },
  ];

  assert.equal(matchRule('mau', rules)?.id, '2');
  assert.equal(matchRule('Mau dong kak', rules), null);
  assert.equal(matchRule('Boleh minta link produknya?', rules)?.id, '4');
});

test('End-to-end API: health, rules CRUD, simulate, auto-reply scan, autopost, worker', async () => {
  const { tmpDir, store, engine, app, aiService } = createTestEnv();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Health & UI
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);

    const uiRes = await fetch(`${baseUrl}/`);
    assert.equal(uiRes.status, 200);
    const uiHtml = await uiRes.text();
    assert.ok(uiHtml.includes('Threads Auto-Reply'));

    // 2. Status & Threads
    const statusRes = await fetch(`${baseUrl}/api/status`);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.ok, true);
    assert.equal(statusJson.account.demoMode, true);

    // 3. Rules CRUD
    const createRuleRes = await fetch(`${baseUrl}/api/rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Promo Test',
        keywords: 'diskon, promo',
        matchType: 'contains',
        mode: 'template',
        replyTemplate: 'Halo @{username}, promo masih berlaku!',
      }),
    });
    assert.equal(createRuleRes.status, 201);
    const createdRule = (await createRuleRes.json()).rule;

    // 4. Simulate Reply
    const simRes = await fetch(`${baseUrl}/api/simulate-reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        postText: 'Produk baru',
        commentUsername: 'tester',
        commentText: 'Ada promo ga kak?',
      }),
    });
    const simJson = await simRes.json();
    assert.equal(simJson.ok, true);
    assert.equal(simJson.ruleName, 'Promo Test');
    assert.equal(simJson.replyText, 'Halo @tester, promo masih berlaku!');

    // Delete test rule
    const delRes = await fetch(`${baseUrl}/api/rules/${createdRule.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);

    // 5. Scan & Auto-Reply in Demo Mode (4 inbox comments + 2 demoPublicPosts = 6)
    const scan1 = await (await fetch(`${baseUrl}/api/worker/scan-now`, { method: 'POST' })).json();
    assert.equal(scan1.ok, true);
    assert.equal(scan1.summary.replied, 6);

    // Search posts endpoint
    const searchRes = await (
      await fetch(`${baseUrl}/api/search-posts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'susah banget cari kerja' }),
      })
    ).json();
    assert.equal(searchRes.ok, true);
    assert.equal(searchRes.posts.length, 1);
    assert.equal(searchRes.posts[0].alreadyReplied, true);

    // Second scan should skip all already-replied
    const scan2 = await (await fetch(`${baseUrl}/api/worker/scan-now`, { method: 'POST' })).json();
    assert.equal(scan2.ok, true);
    assert.equal(scan2.summary.replied, 0);

    // 6. Add new demo comment (template rule) and scan again
    const demoCommentRes = await fetch(`${baseUrl}/api/demo/comment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        threadId: 'demo_thread_1',
        username: 'pembeli_baru',
        text: 'Spill link dong!',
      }),
    });
    assert.equal(demoCommentRes.status, 201);

    const scan3 = await (await fetch(`${baseUrl}/api/worker/scan-now`, { method: 'POST' })).json();
    assert.equal(scan3.summary.replied, 1);
    assert.equal(scan3.summary.details[0].username, 'pembeli_baru');

    // Enable mocked Gemini for outreach draft & manual reply tests
    store.updateSettings({ geminiApiKey: 'test-gemini-key-123456' });
    aiService.callGemini = async () => 'Semangat @pejuang_loker! Semoga segera ketemu kerjaan terbaik ya 🙏';

    // Outreach draft-reply & Apify item normalizer
    const draftRes = await (
      await fetch(`${baseUrl}/api/outreach/draft-reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          postText: 'Susah banget cari kerja bulan ini',
          username: 'pejuang_loker',
        }),
      })
    ).json();
    assert.equal(draftRes.ok, true);
    assert.ok(draftRes.replyText.length > 5);

    const normalized = normalizeApifyItems([
      { is_summary: true, keyword: 'kerja', count: 1 },
      {
        author: '@andi_loker',
        text: 'Susah banget cari kerja bulan ini, loker jakarta susah',
        url: 'https://www.threads.net/@andi_loker/post/C9abc123',
        likes: 12,
        replies: 3,
      },
      {
        author: '@my_user',
        text: 'Susah cari kerja kat selangor, nak kerja kosong RM1800',
        url: 'https://www.threads.net/@my_user/post/C9my999',
        likes: 5,
        replies: 1,
      },
    ]);
    assert.equal(normalized.length, 1);
    assert.equal(normalized[0].id, 'C9abc123');
    assert.equal(normalized[0].username, 'andi_loker');
    assert.equal(isLikelyIndonesian('Loker admin Jakarta, susah banget cari kerja'), true);
    assert.equal(isLikelyIndonesian('Kerja kosong area Johor RM2000'), false);

    // Browser status & direct outreach reply in demo mode
    const browserStatusRes = await (await fetch(`${baseUrl}/api/browser/status`)).json();
    assert.equal(browserStatusRes.ok, true);

    const outreachReplyRes = await (
      await fetch(`${baseUrl}/api/outreach/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          postId: 'demo_outreach_1',
          postUrl: 'https://www.threads.com/@user/post/demo_outreach_1',
          username: 'pejuang_kerja',
          postText: 'Susah banget cari kerja bulan ini',
          useAi: true,
        }),
      })
    ).json();
    assert.equal(outreachReplyRes.ok, true);
    assert.ok(outreachReplyRes.replyText.length > 5);

    // Failed outreach tracking prevents repeated retries
    const { store: isolatedStore } = createTestEnv();
    assert.equal(isolatedStore.hasFailedOutreach('https://www.threads.com/@x/post/1'), false);
    isolatedStore.markFailedOutreach({ key: 'https://www.threads.com/@x/post/1', error: 'timeout' });
    assert.equal(isolatedStore.hasFailedOutreach('https://www.threads.com/@x/post/1'), true);

    // 7. Auto-Post Generate & Publish
    const genRes = await (
      await fetch(`${baseUrl}/api/autopost/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic: 'Serum Vitamin C viral' }),
      })
    ).json();
    assert.equal(genRes.ok, true);
    assert.ok(genRes.text.length > 10 && genRes.text.length <= 500);

    const pubRes = await (
      await fetch(`${baseUrl}/api/autopost/publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: genRes.text }),
      })
    ).json();
    assert.equal(pubRes.ok, true);
    assert.ok(pubRes.published.id);

    // 8. Worker start & stop
    const startRes = await (await fetch(`${baseUrl}/api/worker/start`, { method: 'POST' })).json();
    assert.equal(startRes.worker.workerActive, true);
    const stopRes = await (await fetch(`${baseUrl}/api/worker/stop`, { method: 'POST' })).json();
    assert.equal(stopRes.worker.workerActive, false);
  } finally {
    engine.stop();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AI mode never sends raw template and rewrites or returns ai-failed on similarity', async () => {
  const { tmpDir, store: aiStore, aiService } = createTestEnv();
  try {
    const aiFb = aiService.buildFallbackReply({
      commentUsername: 'budi',
      commentText: 'harga?',
      ruleTemplate: 'Halo @{username} template rahasia',
      mode: 'ai',
    });
    assert.ok(aiFb.length > 10 && !aiFb.includes('template rahasia'));
    assert.equal(
      aiService.buildFallbackReply({
        commentUsername: 'budi',
        commentText: 'harga?',
        ruleTemplate: 'Halo @{username} template rahasia',
        mode: 'template',
      }),
      'Halo @budi template rahasia'
    );

    aiStore.updateSettings({ geminiApiKey: 'test-gemini-key-123456' });
    let calls = 0;
    aiService.callGemini = async () => {
      calls++;
      if (calls === 1) return 'Halo @budi, cek info lengkapnya di bio ya kak!';
      return 'Siap @budi, detail lengkap dan harganya bisa langsung dilihat di bio ya!';
    };
    const rewritten = await aiService.generateReply({
      postText: 'Promo CV',
      commentText: 'Berapa kak?',
      commentUsername: 'budi',
      ruleTemplate: 'Halo @{username}, cek info lengkapnya di bio ya kak!',
      mode: 'ai',
    });
    assert.equal(calls, 2);
    assert.equal(rewritten.source, 'gemini');
    assert.ok(rewritten.text.includes('detail lengkap'));

    aiService.callGemini = async () => 'Halo @budi, cek info lengkapnya di bio ya kak!';
    const failedSimilar = await aiService.generateReply({
      postText: 'Promo CV',
      commentText: 'Berapa kak?',
      commentUsername: 'budi',
      ruleTemplate: 'Halo @{username}, cek info lengkapnya di bio ya kak!',
      mode: 'ai',
    });
    assert.equal(failedSimilar.source, 'local-fallback');
    assert.ok(failedSimilar.text.length > 10 && !failedSimilar.text.includes('cek info lengkapnya di bio ya kak!'));

    // Verify Ollama provider & antislop-copywriting rules wiring + 2-stage story validator
    aiService.callOllama = async ({ systemInstruction }) => {
      assert.ok(systemInstruction.includes('ATURAN COPYWRITING ANTI-SLOP'));
      return 'Banyak HRD pakai sistem ATS sekarang. Kalau CV belum rapi, sering kelewat sebelum dibaca.';
    };
    const olPost = await aiService.generatePost({
      topic: 'Jasa CV ATS',
      provider: 'ollama',
    });
    assert.equal(olPost.source, 'ollama');
    assert.ok(olPost.text.includes('ATS'));

    // Validator catches leaked instruction & missing product
    const badValidation = aiService.validateStory(
      {
        parts: [
          { part: 1, role: 'hook', text: 'Buat cerita tentang seseorang yang lihat produk ini.' },
          { part: 2, role: 'product_intro', text: 'Ini bagus banget diskon 50% Rp 10ribu.' },
          { part: 3, role: 'closing', text: 'Cek ya kak.' },
        ],
      },
      {
        productContext: { name: 'Mini Bricks Lucu', notes: 'warna-warni' },
        storyDirection: { angle: 'lihat-lihat' },
        roles: ['hook', 'product_intro', 'closing'],
      }
    );
    assert.equal(badValidation.ok, false);
    assert.ok(badValidation.issues.length >= 2);

    // 2-stage story generation with Ollama (plan + write)
    aiService.callOllama = async ({ prompt, systemInstruction, returnMeta }) => {
      assert.ok(systemInstruction.includes('ATURAN COPYWRITING ANTI-SLOP'));
      const out = prompt.includes('STORY_PLAN:')
        ? JSON.stringify({
            hook: 'Niatnya cuma nemenin teman ke toko hobi sore tadi.',
            parts: [
              { part: 1, role: 'hook', text: 'Niatnya cuma nemenin teman ke toko hobi sore tadi.' },
              { part: 2, role: 'product_intro', text: 'Eh malah lihat Mini Bricks Lucu warna-warni buat pajangan meja.' },
              { part: 3, role: 'closing', text: 'Yang suka koleksi miniatur, coba cek detail Mini Bricks Lucu di balasan bawah.' },
            ],
          })
        : JSON.stringify({
            hookIdea: 'Niatnya cuma nemenin teman',
            protagonistSituation: 'lagi di toko hobi',
            conflict: 'padahal ga niat beli',
            productBridge: 'lihat pajangan meja',
            readerValue: 'warna-warni lucu',
            closingAngle: 'cek di bawah',
          });
      return returnMeta ? { text: out, model: 'qwen2.5:1.5b', durationMs: 10 } : out;
    };
    const olStory = await aiService.generateStory({
      product: { name: 'Mini Bricks Lucu', link: 'https://example.com/bricks', notes: 'warna-warni, pajangan meja' },
      partsCount: 3,
      provider: 'ollama',
    });
    assert.equal(olStory.source, 'ollama');
    assert.equal(olStory.parts.length, 4);

    // When strict Gemini fails, must throw real error (no fake static template)
    aiStore.updateSettings({ geminiApiKey: '' });
    await assert.rejects(
      () => aiService.generateStory({ product: { name: 'Test' }, partsCount: 3, provider: 'gemini' }),
      /Gemini API Key/
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
