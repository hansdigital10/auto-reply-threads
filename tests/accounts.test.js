const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const { Store } = require('../src/db/store');
const { ThreadsApiService } = require('../src/services/threadsApi');
const { AiService } = require('../src/services/aiService');
const { ApifySearchService } = require('../src/services/apifySearchService');
const { AutoReplyEngine } = require('../src/services/autoReplyEngine');
const { createApp } = require('../src/app');

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'threads-acc-'));
  return { dir, dbPath: path.join(dir, 'db.json') };
}

function createEnv(dbPath) {
  const store = new Store(dbPath);
  store.updateSettings({ replyDelayMs: 0, geminiApiKey: '' });
  const threadsApi = new ThreadsApiService(store);
  const aiService = new AiService(store);
  const apifySearch = new ApifySearchService(store);
  const engine = new AutoReplyEngine(store, threadsApi, aiService);
  const app = createApp({ store, threadsApi, aiService, apifySearch, engine });
  return { store, threadsApi, aiService, engine, app };
}

async function withServer(app, fn) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json() };
  };
  try {
    await fn(call);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('db.json lama (satu akun) dimigrasi jadi akun "default" tanpa kehilangan data', () => {
  const { dir, dbPath } = tmpDb();
  fs.writeFileSync(
    dbPath,
    JSON.stringify({
      settings: {
        threadsAccessToken: 'TOKEN_LAMA',
        threadsUserId: '123',
        threadsUsername: 'jasa_cv',
        demoMode: false,
        geminiApiKey: 'gkey-123456789',
        pollIntervalSeconds: 30,
      },
      rules: [{ id: 'r1', name: 'Rule lama', keywords: ['cv'], matchType: 'contains', mode: 'template', enabled: true }],
      searchRules: [],
      repliedComments: { c1: { commentId: 'c1', ruleName: 'Balasan Manual', username: 'a', timestamp: new Date().toISOString() } },
      failedOutreach: {},
      activityLogs: [],
    })
  );
  try {
    const store = new Store(dbPath);
    const accounts = store.listAccounts();
    assert.equal(accounts.length, 1);
    assert.equal(accounts[0].id, 'default');
    assert.equal(store.getSettings().threadsAccessToken, 'TOKEN_LAMA');
    assert.equal(store.getSettings().threadsUsername, 'jasa_cv');
    assert.equal(store.getSettings().geminiApiKey, 'gkey-123456789');
    assert.equal(store.getRules()[0].id, 'r1');
    assert.equal(store.hasReplied('c1'), true);
    assert.equal(store.getBrowserProfileName(), 'threads-chrome-profile');

    const saved = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    assert.equal('rules' in saved, false);
    assert.equal('threadsAccessToken' in saved.settings, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('data tiap akun terpisah: aturan, riwayat balasan, token, profil browser', () => {
  const { dir, dbPath } = tmpDb();
  try {
    const store = new Store(dbPath);
    store.markReplied({ commentId: 'x1', username: 'u', ruleName: 'Balasan Manual' });

    const aff = store.addAccount({ label: 'Affiliate', type: 'affiliate' });
    store.setActiveAccount(aff.id);

    assert.equal(store.hasReplied('x1'), false);
    assert.ok(store.getRules().some((r) => r.id === 'rule-link-affiliate'));
    assert.equal(store.getSettings().threadsAccessToken, '');
    assert.equal(store.getSettings().maxOutreachPerDay, 0);
    assert.notEqual(store.getBrowserProfileName(), 'threads-chrome-profile');

    store.updateSettings({ threadsAccessToken: 'TOK_AFF', geminiModel: 'model-x' });
    store.setActiveAccount('default');
    assert.equal(store.getSettings().threadsAccessToken, '');
    assert.equal(store.getSettings().geminiModel, 'model-x'); // pengaturan global dipakai bersama
    assert.equal(store.hasReplied('x1'), true);

    assert.equal(store.deleteAccount('default').ok, false); // akun aktif tak boleh dihapus
    assert.equal(store.deleteAccount(aff.id).ok, true);
    assert.equal(store.deleteAccount('default').ok, false); // minimal satu akun
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('batas outreach harian dan cooldown per user', () => {
  const { dir, dbPath } = tmpDb();
  try {
    const store = new Store(dbPath);
    store.updateSettings({ maxOutreachPerDay: 2 });
    assert.equal(store.getOutreachQuota().remaining, 2);

    store.markReplied({ commentId: 'p1', username: 'andi', ruleName: 'Outreach AI (Browser)', isDemo: false });
    assert.equal(store.getOutreachQuota().used, 1);
    assert.equal(store.wasOutreachedRecently('andi'), true);
    assert.equal(store.wasOutreachedRecently('ANDI'), true);
    assert.equal(store.wasOutreachedRecently('budi'), false);

    store.markReplied({ commentId: 'p2', username: 'budi', ruleName: 'Outreach AI (Browser)', isDemo: false });
    assert.equal(store.getOutreachQuota().remaining, 0);

    // demo dan balasan komentar biasa tidak menghabiskan kuota
    store.markReplied({ commentId: 'p3', username: 'cici', ruleName: 'Outreach AI (Browser)', isDemo: true });
    store.markReplied({ commentId: 'c9', username: 'dodi', ruleName: 'Tanya Harga', isDemo: false });
    assert.equal(store.getOutreachQuota().used, 2);

    store.updateSettings({ maxOutreachPerDay: 0 });
    assert.equal(store.getOutreachQuota().enabled, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('API akun: tambah akun affiliate, pindah akun, outreach otomatis nonaktif untuk affiliate', async () => {
  const { dir, dbPath } = tmpDb();
  const { app, engine } = createEnv(dbPath);
  try {
    await withServer(app, async (call) => {
      const created = await call('POST', '/api/accounts', { label: 'Affiliate Story', type: 'affiliate' });
      assert.equal(created.status, 201);
      const affId = created.json.account.id;

      const list = await call('GET', '/api/accounts');
      assert.equal(list.json.accounts.length, 2);

      const switched = await call('POST', `/api/accounts/${affId}/activate`);
      assert.equal(switched.json.ok, true);

      const status = await call('GET', '/api/status');
      assert.equal(status.json.activeAccount.type, 'affiliate');
      assert.equal(status.json.outreachQuota.enabled, false);

      const outreach = await call('POST', '/api/outreach/reply', {
        postId: 'z1',
        postUrl: 'https://www.threads.com/@x/post/z1',
        username: 'orang',
        postText: 'susah cari kerja',
        useAi: true,
      });
      assert.equal(outreach.status, 403);

      const del = await call('DELETE', `/api/accounts/${affId}`);
      assert.equal(del.status, 400); // masih aktif

      const back = await call('POST', '/api/accounts/default/activate');
      assert.equal(back.json.ok, true);
      const del2 = await call('DELETE', `/api/accounts/${affId}`);
      assert.equal(del2.status, 200);
    });
  } finally {
    engine.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('pindah akun menghentikan worker yang sedang aktif', async () => {
  const { dir, dbPath } = tmpDb();
  const { app, engine, store } = createEnv(dbPath);
  try {
    const acc = store.addAccount({ label: 'B', type: 'custom' });
    engine.start();
    assert.equal(engine.getStatus().workerActive, true);
    await withServer(app, async (call) => {
      const res = await call('POST', `/api/accounts/${acc.id}/activate`);
      assert.equal(res.json.workerStopped, true);
    });
    assert.equal(engine.getStatus().workerActive, false);
  } finally {
    engine.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cerita affiliate: link dipasang kode (bukan AI), ada disclosure, publish berantai', async () => {
  const { dir, dbPath } = tmpDb();
  const { app, engine, store } = createEnv(dbPath);
  try {
    await withServer(app, async (call) => {
      const created = await call('POST', '/api/accounts', { label: 'Aff', type: 'affiliate' });
      await call('POST', `/api/accounts/${created.json.account.id}/activate`);

      const bad = await call('POST', '/api/products', { name: 'Serum', link: 'javascript:alert(1)' });
      assert.equal(bad.status, 400);

      const prod = await call('POST', '/api/products', {
        name: 'Serum Vit C',
        link: 'https://s.shopee.co.id/abc123',
        notes: 'Ringan, cepat meresap',
      });
      assert.equal(prod.status, 201);

      const gen = await call('POST', '/api/autopost/story/generate', {
        productId: prod.json.product.id,
        angle: 'kulit kusam pas lembur',
        partsCount: 3,
      });
      let parts = [
        'Kerja lembur tiap malam bikin kulit kelihatan capek.',
        'Mulai cari skincare ringan yang cepat meresap.',
        'Serum Vit C ini pas banget buat rutinitas simpel.',
        'Link produknya di sini 👉 https://s.shopee.co.id/abc123\n(link affiliate)',
      ];
      if (gen.status === 200) {
        assert.equal(gen.json.ok, true);
        assert.ok(['gemini', 'ollama'].includes(gen.json.source));
        parts = gen.json.parts;
        assert.equal(parts.length, 4); // 3 bagian cerita + 1 balasan berisi link
        assert.ok(parts[parts.length - 1].includes('https://s.shopee.co.id/abc123'));
        assert.ok(parts[parts.length - 1].includes('(link affiliate)'));
        assert.ok(parts.slice(0, -1).every((t) => !/https?:\/\//.test(t)));
        assert.ok(parts.every((t) => t.length <= 500));
      } else {
        // When both Gemini (no key) and Ollama (offline) fail, must return real error, never fake story
        assert.equal(gen.json.ok, false);
        assert.ok(gen.json.error.length > 5);
      }

      const noDisc = await call('POST', '/api/autopost/story/generate', {
        productId: prod.json.product.id,
        partsCount: 2,
        linkMode: 'last_part',
        disclosure: false,
      });
      if (noDisc.status === 200) {
        assert.equal(noDisc.json.parts.length, 2);
        assert.ok(noDisc.json.parts[1].includes('https://s.shopee.co.id/abc123'));
        assert.ok(!noDisc.json.parts[1].includes('(link affiliate)'));
      }

      const pub = await call('POST', '/api/autopost/story/publish', { parts });
      assert.equal(pub.json.ok, true);
      assert.equal(pub.json.published.count, 4);

      const root = store.getDemoThreads()[0];
      assert.equal(root.replies.length, 3); // bagian 2-4 jadi balasan berantai
      assert.equal(root.replies[0].reply_to_id, root.id);
      assert.equal(root.replies[1].reply_to_id, root.replies[0].id);

      const empty = await call('POST', '/api/autopost/story/publish', { parts: [] });
      assert.equal(empty.status, 400);
    });
  } finally {
    engine.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fallback AI memakai penawaran per akun, bukan teks CV yang di-hardcode', () => {
  const { dir, dbPath } = tmpDb();
  try {
    const store = new Store(dbPath);
    store.updateSettings({ geminiApiKey: '' });
    const ai = new AiService(store);

    const cv = ai.buildFallbackReply({ commentUsername: 'sari', isOutreach: true });
    assert.ok(/CV/.test(cv));

    const aff = store.addAccount({ type: 'affiliate' });
    store.setActiveAccount(aff.id);
    const reply = ai.buildFallbackReply({ commentUsername: 'sari', isOutreach: true });
    assert.ok(!/CV/.test(reply));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('dynamic story theme engine: variasi 10 tema, riwayat per akun max 10, dan deteksi kemiripan struktur', () => {
  const {
    selectCreativeBrief,
    detectThemeRepetition,
    classifyProductCategory,
    extractPlotSkeleton,
  } = require('../src/services/storyThemeEngine');
  const { dir, dbPath } = tmpDb();
  try {
    const store = new Store(dbPath);
    assert.equal(
      classifyProductCategory({ name: 'Mini Bricks Lucu', notes: 'Miniatur pajangan meja' }),
      'collectible_decor'
    );
    assert.equal(
      classifyProductCategory({ name: 'Meja Kerja Adjustable', notes: 'Setup WFH minimalis' }),
      'workspace_tech'
    );
    assert.equal(
      classifyProductCategory({ name: 'Kopi Drip Sachet', notes: 'Camilan dan minuman praktis' }),
      'food_beverage'
    );

    const history = [];
    const seenThemes = new Set();
    const seenStructures = new Set();
    for (let i = 0; i < 10; i++) {
      const brief = selectCreativeBrief({
        productContext: { name: 'Mini Bricks Lucu', notes: 'Miniatur pajangan meja' },
        recentHistory: history,
      });
      seenThemes.add(brief.themeId);
      seenStructures.add(brief.structure);
      const entry = {
        category: brief.category,
        themeId: brief.themeId,
        themeTitle: brief.themeTitle,
        setting: brief.setting,
        conflict: brief.conflict,
        pov: brief.pov,
        structure: brief.structure,
        hook: `Hook unik ke-${i} tentang ${brief.themeTitle}`,
      };
      history.push(entry);
      store.addStoryThemeHistory(entry);
    }

    assert.ok(seenThemes.size >= 7, `Harusnya minimal 7 tema unik dari 10 kali pilih, dapat ${seenThemes.size}`);
    assert.ok(seenStructures.size >= 4, `Harusnya minimal 4 struktur unik, dapat ${seenStructures.size}`);

    store.addStoryThemeHistory({ themeId: 'extra_11', hook: 'Extra 11' });
    assert.equal(store.getStoryThemeHistory(10).length, 10);

    const prevText = 'Pulang kerja capek banget, duduk di kamar sambil scroll marketplace terus lihat Mini Bricks Lucu langsung beli.';
    const rep = detectThemeRepetition({
      hook: 'Pulang kuliah capek banget, duduk di kamar sambil scroll.',
      fullText: 'Pulang kuliah capek banget, duduk di kamar sambil scroll marketplace terus ketemu Mini Bricks Lucu langsung checkout.',
      recentHistory: [
        {
          themeId: 'x',
          themeTitle: 'Pulang kerja',
          hook: 'Pulang kerja capek banget, duduk di kamar sambil scroll.',
          fullTextSample: prevText,
          skeleton: extractPlotSkeleton(prevText),
        },
      ],
    });
    assert.equal(rep.isTooSimilar, true);
    assert.ok(rep.reasons.length >= 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
