const express = require('express');
const cors = require('cors');
const path = require('path');
const multer = require('multer');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

function maskToken(token) {
  if (!token) return '';
  if (token.length <= 10) return '••••••••';
  return `${token.slice(0, 6)}••••••${token.slice(-4)}`;
}

function createApp({ store, threadsApi, aiService, apifySearch, browserReply, engine }) {
  const app = express();

  // Aplikasi ini lokal: hanya halaman dari localhost yang boleh memanggil API-nya.
  // (Tanpa ini, website mana pun yang kamu buka bisa memicu balasan dari akunmu.)
  app.use(
    cors({
      origin: (origin, cb) => cb(null, !origin || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)),
    })
  );
  app.use(express.json({ limit: '5mb' }));
  app.use(express.static(path.join(__dirname, '../public')));

  function httpError(status, message) {
    const err = new Error(message);
    err.status = status;
    return err;
  }

  // Batas outreach per akun (anti-spam). Dipakai semua jalur balas ke postingan orang lain.
  function assertOutreachAllowed() {
    const quota = store.getOutreachQuota();
    if (!quota.enabled) {
      throw httpError(403, 'Outreach dinonaktifkan untuk akun ini (batas per hari = 0). Atur di Koneksi & Pengaturan.');
    }
    if (quota.remaining <= 0) {
      throw httpError(429, `Batas outreach harian tercapai (${quota.used}/${quota.limit} dalam 24 jam terakhir).`);
    }
    return quota;
  }

  // Healthcheck
  app.get('/api/health', (req, res) => {
    res.json({ ok: true, status: 'healthy', timestamp: new Date().toISOString() });
  });

  // Dashboard status & overview
  app.get('/api/status', async (req, res) => {
    try {
      const settings = store.getSettings();
      const worker = engine.getStatus();
      const repliedList = store.getRepliedComments();
      const rules = store.getRules();

      let quota = null;
      try {
        quota = await threadsApi.getPublishingLimit();
      } catch {
        quota = null;
      }

      res.json({
        ok: true,
        worker,
        account: {
          connected: Boolean(settings.threadsAccessToken && !settings.demoMode),
          demoMode: threadsApi.isDemoMode(),
          userId: settings.threadsUserId,
          username: settings.threadsUsername,
          name: settings.threadsName,
          profilePic: settings.threadsProfilePic,
          hasGeminiKey: aiService.hasGeminiKey(),
          geminiModel: settings.geminiModel,
          hasApifyToken: Boolean(apifySearch && apifySearch.hasToken()),
        },
        accounts: store.listAccounts(),
        activeAccount: {
          id: settings.activeAccountId,
          label: settings.activeAccountLabel,
          type: settings.activeAccountType,
        },
        outreachQuota: store.getOutreachQuota(),
        stats: {
          totalReplied: repliedList.length,
          activeRules: rules.filter((r) => r.enabled).length,
          totalRules: rules.length,
          quota,
        },
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // Batch reply to multiple outreach posts at once using 1 Chrome tab
  app.post('/api/outreach/reply-batch', async (req, res) => {
    try {
      const { posts, maxCount = 10, useAi = true } = req.body || {};
      if (!Array.isArray(posts) || !posts.length) {
        return res.status(400).json({ ok: false, error: 'Daftar postingan kosong.' });
      }

      const quota = assertOutreachAllowed();

      const targets = posts
        .filter(
          (p) =>
            p &&
            (p.id || p.permalink) &&
            !store.hasReplied(p.id || p.permalink) &&
            !store.wasOutreachedRecently(p.username)
        )
        .slice(0, Math.min(25, Number(maxCount) || 10, quota.remaining));

      if (!targets.length) {
        return res.json({ ok: true, sent: 0, failed: 0, skipped: posts.length, results: [] });
      }

      // Generate AI replies in parallel first
      const prepared = await Promise.all(
        targets.map(async (p) => {
          let replyText = (p.customText || '').trim();
          let mode = 'manual';
          if (useAi || !replyText) {
            const aiRes = await aiService.generateReply({
              postText: p.text || '',
              commentText: p.text || '',
              commentUsername: p.username || 'kak',
              isOutreach: true,
            });
            replyText = aiRes.text;
            mode = aiRes.source;
          }
          return {
            postId: p.id || p.permalink,
            postUrl: p.permalink || p.postUrl,
            username: p.username || 'publik',
            postText: p.text || '',
            replyText,
            mode,
          };
        })
      );

      let batchResult;
      if (threadsApi.isDemoMode()) {
        batchResult = {
          sent: prepared.length,
          failed: 0,
          results: prepared.map((item) => ({ ...item, ok: true })),
        };
      } else {
        if (!browserReply) {
          throw new Error('BrowserReplyService tidak tersedia.');
        }
        batchResult = await browserReply.replyBatch(prepared, {
          delayMs: Math.max(1200, (Number(store.getSettings().outreachDelaySeconds) || 45) * 1000),
        });
      }

      for (const r of batchResult.results) {
        if (r.ok) {
          store.markReplied({
            commentId: r.postId,
            threadId: r.postId,
            username: r.username,
            commentText: r.postText,
            replyText: r.replyText,
            replyId: `batch_${Date.now()}`,
            ruleName: 'Outreach Batch AI (Chrome)',
            mode: r.mode,
            isDemo: threadsApi.isDemoMode(),
          });
        } else {
          store.markFailedOutreach({
            key: r.postUrl || r.postId,
            postId: r.postId,
            postUrl: r.postUrl,
            error: r.error || 'Batch reply failed',
          });
        }
      }

      store.addLog(
        batchResult.failed > 0 ? 'warning' : 'success',
        'OUTREACH_BATCH_COMPLETE',
        `Balas massal selesai: ${batchResult.sent} terkirim, ${batchResult.failed} gagal.`
      );

      res.json({
        ok: true,
        sent: batchResult.sent,
        failed: batchResult.failed,
        results: batchResult.results,
      });
    } catch (err) {
      store.addLog('error', 'OUTREACH_BATCH_ERROR', `Gagal balas massal: ${err.message}`);
      res.status(err.status || 500).json({ ok: false, error: err.message });
    }
  });

  // Settings (masked secrets for UI)
  app.get('/api/settings', (req, res) => {
    const s = store.getSettings();
    res.json({
      ok: true,
      settings: {
        ...s,
        threadsAccessTokenMasked: maskToken(s.threadsAccessToken),
        hasThreadsToken: Boolean(s.threadsAccessToken),
        threadsAccessToken: '',
        threadsAppSecret: '',
        hasThreadsAppSecret: Boolean(s.threadsAppSecret),
        geminiApiKeyMasked: maskToken(s.geminiApiKey),
        hasGeminiApiKey: Boolean(s.geminiApiKey),
        geminiApiKey: '',
        apifyTokenMasked: maskToken(s.apifyToken),
        hasApifyToken: Boolean(s.apifyToken),
        apifyToken: '',
      },
    });
  });

  app.put('/api/settings', (req, res) => {
    try {
      const body = req.body || {};
      const patch = {};

      const allowed = [
        'threadsUserId',
        'threadsUsername',
        'threadsName',
        'threadsAppId',
        'geminiModel',
        'ollamaUrl',
        'ollamaModel',
        'aiProvider',
        'demoMode',
        'dryRun',
        'pollIntervalSeconds',
        'maxRepliesPerRun',
        'replyDelayMs',
        'aiFallbackEnabled',
        'keywordSearchEnabled',
        'keywordSearchType',
        'maxPublicRepliesPerRun',
        'maxOutreachPerDay',
        'outreachCooldownDays',
        'outreachDelaySeconds',
        'outreachPrompt',
        'offerText',
        'aiSystemPrompt',
        'autoPostPrompt',
      ];

      for (const key of allowed) {
        if (body[key] !== undefined) {
          patch[key] = body[key];
        }
      }

      if (body.threadsAccessToken && body.threadsAccessToken.trim()) {
        patch.threadsAccessToken = body.threadsAccessToken.trim();
        if (body.demoMode === undefined) {
          patch.demoMode = false;
        }
      }
      if (body.threadsAppSecret && body.threadsAppSecret.trim()) {
        patch.threadsAppSecret = body.threadsAppSecret.trim();
      }
      if (body.geminiApiKey && body.geminiApiKey.trim()) {
        patch.geminiApiKey = body.geminiApiKey.trim();
      }
      if (body.apifyToken && body.apifyToken.trim()) {
        patch.apifyToken = body.apifyToken.trim();
      }

      const updated = store.updateSettings(patch);
      if (updated.autoReplyEnabled && patch.pollIntervalSeconds !== undefined) {
        engine.start();
      }

      store.addLog('info', 'SETTINGS_UPDATED', 'Pengaturan aplikasi diperbarui.');
      res.json({ ok: true, demoMode: threadsApi.isDemoMode() });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  // Connect / Verify Threads Account
  app.post('/api/account/verify', async (req, res) => {
    try {
      const token = (req.body?.threadsAccessToken || '').trim();
      if (token) {
        store.updateSettings({ threadsAccessToken: token, demoMode: false });
      }
      const profile = await threadsApi.getProfile(token || undefined);
      if (!profile.demo) {
        store.updateSettings({
          threadsUserId: profile.id,
          threadsUsername: profile.username,
          threadsName: profile.name || profile.username,
          threadsProfilePic: profile.threads_profile_picture_url || '',
          demoMode: false,
        });
        store.addLog(
          'success',
          'ACCOUNT_CONNECTED',
          `Akun Threads @${profile.username} berhasil terhubung.`
        );
      }
      res.json({ ok: true, profile });
    } catch (err) {
      store.addLog('error', 'ACCOUNT_VERIFY_ERROR', `Gagal verifikasi akun: ${err.message}`);
      res.status(err.status || 400).json({ ok: false, error: err.message });
    }
  });

  // Refresh Long-Lived Token
  app.post('/api/account/refresh-token', async (req, res) => {
    try {
      const result = await threadsApi.refreshAccessToken();
      res.json({ ok: true, result });
    } catch (err) {
      res.status(err.status || 400).json({ ok: false, error: err.message });
    }
  });

  // Optional OAuth URL generator & callback
  app.get('/api/oauth/url', (req, res) => {
    const s = store.getSettings();
    const appId = req.query.appId || s.threadsAppId;
    if (!appId) {
      return res.status(400).json({ ok: false, error: 'Threads App ID belum diisi.' });
    }
    const redirectUri = `${req.protocol}://${req.get('host')}/api/oauth/callback`;
    const scopes =
      'threads_basic,threads_content_publish,threads_manage_replies,threads_keyword_search';
    const authUrl = `https://threads.net/oauth/authorize?client_id=${encodeURIComponent(
      appId
    )}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=${encodeURIComponent(
      scopes
    )}&response_type=code`;
    res.json({ ok: true, authUrl, redirectUri });
  });

  app.get('/api/oauth/callback', async (req, res) => {
    const { code, error, error_description } = req.query;
    if (error) {
      return res.status(400).send(`OAuth Error: ${error_description || error}`);
    }
    if (!code) {
      return res.status(400).send('Authorization code tidak ditemukan.');
    }
    try {
      const s = store.getSettings();
      const redirectUri = `${req.protocol}://${req.get('host')}/api/oauth/callback`;
      const tokenRes = await threadsApi.exchangeOAuthCode({
        appId: s.threadsAppId,
        appSecret: s.threadsAppSecret,
        redirectUri,
        code: String(code),
      });
      store.updateSettings({
        threadsAccessToken: tokenRes.accessToken,
        threadsUserId: tokenRes.userId,
        demoMode: false,
      });
      const profile = await threadsApi.getProfile(tokenRes.accessToken);
      store.updateSettings({
        threadsUserId: profile.id,
        threadsUsername: profile.username,
        threadsName: profile.name || profile.username,
        threadsProfilePic: profile.threads_profile_picture_url || '',
      });
      store.addLog('success', 'OAUTH_CONNECTED', `OAuth berhasil! Akun @${profile.username} terhubung.`);
      res.redirect('/?connected=1');
    } catch (err) {
      res.status(500).send(`Gagal menukar kode OAuth: ${err.message}`);
    }
  });

  // ---------------------------------------------------------------
  // Multi-akun: banyak akun Threads, data (aturan, riwayat, persona) terpisah.
  // ---------------------------------------------------------------
  app.get('/api/accounts', (req, res) => {
    res.json({
      ok: true,
      activeId: store.getActiveAccount().id,
      accounts: store.listAccounts(),
      types: ['cv', 'affiliate', 'custom'],
    });
  });

  app.post('/api/accounts', async (req, res) => {
    try {
      const { label, type, threadsAccessToken } = req.body || {};
      const token = String(threadsAccessToken || '').trim();
      const settings = {};
      let profile = null;
      if (token) {
        // Verifikasi dulu: kalau token salah, akun tidak dibuat.
        profile = await threadsApi.getProfile(token);
        settings.threadsAccessToken = token;
        settings.threadsUserId = profile.id;
        settings.threadsUsername = profile.username;
        settings.threadsName = profile.name || profile.username;
        settings.threadsProfilePic = profile.threads_profile_picture_url || '';
        settings.demoMode = false;
      }
      const account = store.addAccount({
        label: String(label || '').trim() || (profile ? `@${profile.username}` : ''),
        type,
        settings,
      });
      store.addLog('success', 'ACCOUNT_ADDED', `Akun "${account.label}" (${account.type}) ditambahkan.`);
      res.status(201).json({ ok: true, account: store.toAccountView(account) });
    } catch (err) {
      res.status(err.status || 400).json({ ok: false, error: err.message });
    }
  });

  app.put('/api/accounts/:id', (req, res) => {
    const { label, type, settings } = req.body || {};
    const updated = store.updateAccount(req.params.id, { label, type, settings });
    if (!updated) return res.status(404).json({ ok: false, error: 'Akun tidak ditemukan.' });
    res.json({ ok: true, account: store.toAccountView(updated) });
  });

  app.delete('/api/accounts/:id', (req, res) => {
    const result = store.deleteAccount(req.params.id);
    if (!result.ok) return res.status(400).json({ ok: false, error: result.reason });
    store.addLog('info', 'ACCOUNT_REMOVED', 'Akun dihapus.');
    res.json({ ok: true });
  });

  app.post('/api/accounts/:id/activate', async (req, res) => {
    try {
      const target = store.getAccount(req.params.id);
      if (!target) return res.status(404).json({ ok: false, error: 'Akun tidak ditemukan.' });
      if (target.id === store.getActiveAccount().id) {
        return res.json({ ok: true, account: store.toAccountView(target), workerStopped: false });
      }
      if (engine.isScanning) {
        return res.status(409).json({
          ok: false,
          error: 'Scan sedang berjalan. Klik Stop atau tunggu selesai sebelum pindah akun.',
        });
      }
      // Demi keamanan, worker dihentikan saat pindah akun supaya tidak membalas dari akun yang salah.
      const wasRunning = Boolean(engine.getStatus().workerActive);
      if (wasRunning) engine.stop();
      if (browserReply) await browserReply.closeBrowser();
      store.setActiveAccount(target.id);
      store.addLog('info', 'ACCOUNT_SWITCHED', `Pindah ke akun "${target.label}".`);
      res.json({ ok: true, account: store.toAccountView(target), workerStopped: wasRunning });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // Produk affiliate per akun (nama, link, catatan keunggulan asli).
  app.get('/api/products', (req, res) => {
    res.json({ ok: true, products: store.getProducts() });
  });

  app.post('/api/products', (req, res) => {
    const { name, link, notes } = req.body || {};
    if (!String(name || '').trim()) {
      return res.status(400).json({ ok: false, error: 'Nama produk wajib diisi.' });
    }
    if (link && !/^https?:\/\//i.test(String(link).trim())) {
      return res.status(400).json({ ok: false, error: 'Link harus diawali http:// atau https://' });
    }
    res.status(201).json({ ok: true, product: store.addProduct({ name, link, notes }) });
  });

  app.put('/api/products/:id', (req, res) => {
    const updated = store.updateProduct(req.params.id, req.body || {});
    if (!updated) return res.status(404).json({ ok: false, error: 'Produk tidak ditemukan.' });
    res.json({ ok: true, product: updated });
  });

  app.delete('/api/products/:id', (req, res) => {
    if (!store.deleteProduct(req.params.id)) {
      return res.status(404).json({ ok: false, error: 'Produk tidak ditemukan.' });
    }
    res.json({ ok: true });
  });

  app.get('/api/ollama/status', async (req, res) => {
    try {
      const s = store.getSettings();
      const info = await aiService.listOllamaModels();
      res.json({
        ok: true,
        ...info,
        activeModel: s.ollamaModel || 'qwen2.5:1.5b',
        aiProvider: s.aiProvider || 'auto',
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // Cerita bersambung (thread berantai) untuk akun affiliate.
  app.post('/api/autopost/story/generate', async (req, res) => {
    try {
      const { productId, product, angle, audience, tone, partsCount, linkMode, disclosure, provider } = req.body || {};
      const picked = productId ? store.getProducts().find((p) => p.id === productId) : product;
      if (!picked || !String(picked.name || '').trim()) {
        return res.status(400).json({ ok: false, error: 'Pilih produk atau isi nama produk dulu.' });
      }
      const result = await aiService.generateStory({
        product: picked,
        angle: angle || '',
        audience: audience || '',
        tone: tone || 'santai',
        partsCount,
        linkMode: linkMode === 'last_part' ? 'last_part' : 'separate_reply',
        disclosure: disclosure !== false,
        provider,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/autopost/story/publish', async (req, res) => {
    try {
      const { parts, imageUrl } = req.body || {};
      if (!Array.isArray(parts) || !parts.some((t) => String(t || '').trim())) {
        return res.status(400).json({ ok: false, error: 'Isi thread wajib diisi.' });
      }
      if (parts.length > 10) {
        return res.status(400).json({ ok: false, error: 'Maksimal 10 bagian per thread.' });
      }
      const published = await threadsApi.publishThreadChain({ parts, imageUrl });
      store.addLog('success', 'STORY_PUBLISHED', `Thread cerita (${published.count} bagian) diterbitkan.`);
      res.json({ ok: true, published });
    } catch (err) {
      const done = err.partialPublished ? err.partialPublished.length : 0;
      store.addLog(
        'error',
        'STORY_PUBLISH_ERROR',
        `Gagal menerbitkan thread cerita${done ? ` (bagian 1-${done} sudah terbit, gagal di bagian ${err.failedPart})` : ''}: ${err.message}`
      );
      res.status(err.status || 500).json({
        ok: false,
        error: err.message,
        publishedCount: done,
        failedPart: err.failedPart || 1,
      });
    }
  });

  // Worker controls
  app.post('/api/worker/start', (req, res) => {
    const status = engine.start();
    res.json({ ok: true, worker: status });
  });

  app.post('/api/worker/stop', (req, res) => {
    const status = engine.stop();
    if (browserReply) browserReply.abortCurrentTask();
    res.json({ ok: true, worker: status });
  });

  app.post('/api/outreach/stop', (req, res) => {
    if (browserReply) browserReply.abortCurrentTask();
    store.addLog('info', 'OUTREACH_STOPPED', 'Pencarian / balas massal Chrome dihentikan oleh pengguna.');
    res.json({ ok: true });
  });

  app.post('/api/worker/scan-now', async (req, res) => {
    try {
      const summary = await engine.runOnce('manual');
      res.json({ ok: true, summary, worker: engine.getStatus() });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // Rules CRUD
  app.get('/api/rules', (req, res) => {
    res.json({ ok: true, rules: store.getRules() });
  });

  app.post('/api/rules', (req, res) => {
    try {
      const rule = store.addRule(req.body || {});
      store.addLog('info', 'RULE_ADDED', `Aturan "${rule.name}" ditambahkan.`);
      res.status(201).json({ ok: true, rule });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.put('/api/rules/:id', (req, res) => {
    const updated = store.updateRule(req.params.id, req.body || {});
    if (!updated) {
      return res.status(404).json({ ok: false, error: 'Aturan tidak ditemukan.' });
    }
    res.json({ ok: true, rule: updated });
  });

  app.delete('/api/rules/:id', (req, res) => {
    const deleted = store.deleteRule(req.params.id);
    if (!deleted) {
      return res.status(404).json({ ok: false, error: 'Aturan tidak ditemukan.' });
    }
    res.json({ ok: true });
  });

  // Public Keyword Search Rules (Outreach to random people's posts)
  app.get('/api/search-rules', (req, res) => {
    res.json({ ok: true, rules: store.getSearchRules() });
  });

  app.post('/api/search-rules', (req, res) => {
    try {
      const rule = store.addSearchRule(req.body || {});
      store.addLog('info', 'SEARCH_RULE_ADDED', `Target pencarian "${rule.name}" ditambahkan.`);
      res.status(201).json({ ok: true, rule });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.put('/api/search-rules/:id', (req, res) => {
    const updated = store.updateSearchRule(req.params.id, req.body || {});
    if (!updated) {
      return res.status(404).json({ ok: false, error: 'Target pencarian tidak ditemukan.' });
    }
    res.json({ ok: true, rule: updated });
  });

  app.delete('/api/search-rules/:id', (req, res) => {
    const deleted = store.deleteSearchRule(req.params.id);
    if (!deleted) {
      return res.status(404).json({ ok: false, error: 'Target pencarian tidak ditemukan.' });
    }
    res.json({ ok: true });
  });

  // Manual Keyword Search preview on public Threads (via Chrome Login, Apify Mamba Labs, or Threads API)
  app.post('/api/search-posts', async (req, res) => {
    try {
      const {
        query,
        searchType,
        provider,
        matchMode,
        sinceDays,
        minPosts,
        maxPosts,
        searchDurationSec,
        indonesiaOnly,
        maxAgeDays,
        sortBy,
      } = req.body || {};
      const onlyId = indonesiaOnly !== false;
      const ageDays = Number(maxAgeDays ?? sinceDays ?? 7);
      const targetMin = Math.max(1, Math.min(50, Number(minPosts) || 20));
      const useChrome =
        !threadsApi.isDemoMode() &&
        browserReply &&
        (provider === 'chrome' || (!provider && browserReply.getStatus().available));
      const useApify =
        !useChrome &&
        (provider === 'apify' || (provider !== 'meta' && apifySearch && apifySearch.hasToken()));

      let posts = [];
      let usedProvider = 'meta';
      if (useChrome) {
        usedProvider = 'chrome';
        posts = await browserReply.searchPosts({
          query,
          minPosts: targetMin,
          maxPosts: Math.max(targetMin, Number(maxPosts) || 30),
          searchDurationSec: Number(searchDurationSec) || 60,
          indonesiaOnly: onlyId,
          maxAgeDays: ageDays,
          sortBy: sortBy || 'recent_engaging',
        });
      } else if (useApify) {
        usedProvider = 'apify';
        posts = await apifySearch.searchPosts({
          keywords: query,
          maxPostsPerKeyword: Number(maxPosts) || 15,
          matchMode: matchMode || 'all_words',
          sinceDays: ageDays || 7,
          indonesiaOnly: onlyId,
        });
        if (sortBy === 'engaging' || sortBy === 'recent_engaging') {
          posts.sort((a, b) => (b.likes + b.repliesCount * 2) - (a.likes + a.repliesCount * 2));
        }
      } else {
        posts = await threadsApi.keywordSearch({
          query,
          searchType: searchType || 'RECENT',
          limit: 15,
        });
        usedProvider = threadsApi.isDemoMode() ? 'demo' : 'meta';
      }

      const enriched = posts.map((p) => ({
        ...p,
        alreadyReplied: store.hasReplied(p.id),
        repliedInfo: store.getRepliedMap()[p.id] || null,
      }));
      res.json({ ok: true, posts: enriched, provider: usedProvider, demoMode: threadsApi.isDemoMode() });
    } catch (err) {
      res.status(err.status || 400).json({ ok: false, error: err.message });
    }
  });

  // Generate AI reply draft for an outreach post
  app.post('/api/outreach/draft-reply', async (req, res) => {
    try {
      const { postText, username } = req.body || {};
      if (!postText) {
        return res.status(400).json({ ok: false, error: 'postText wajib diisi.' });
      }
      const aiRes = await aiService.generateReply({
        postText,
        commentText: postText,
        commentUsername: username || 'kak',
        isOutreach: true,
      });
      res.json({ ok: true, replyText: aiRes.text, source: aiRes.source });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // Browser Session status & login window for direct outreach replies
  app.get('/api/browser/status', (req, res) => {
    if (!browserReply) {
      return res.json({ ok: true, available: false, profileInitialized: false });
    }
    res.json({ ok: true, ...browserReply.getStatus() });
  });

  app.post('/api/browser/login', async (req, res) => {
    try {
      if (!browserReply) {
        return res.status(400).json({ ok: false, error: 'BrowserReplyService belum aktif.' });
      }
      const result = await browserReply.openLoginWindow();
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // Direct reply to any public Threads post (via Browser Session or Demo Mode)
  app.post('/api/outreach/reply', async (req, res) => {
    try {
      const { postId, postUrl, postText, username, text, useAi } = req.body || {};
      if (!postId && !postUrl) {
        return res.status(400).json({ ok: false, error: 'postId atau postUrl wajib diisi.' });
      }
      assertOutreachAllowed();
      if (store.wasOutreachedRecently(username)) {
        throw httpError(409, `@${username} sudah pernah kamu balas lewat outreach dalam beberapa hari terakhir (cooldown).`);
      }

      let finalReply = (text || '').trim();
      let mode = 'manual';
      if (useAi || !finalReply) {
        const aiRes = await aiService.generateReply({
          postText: postText || '',
          commentText: postText || '',
          commentUsername: username || 'kak',
          isOutreach: true,
        });
        finalReply = aiRes.text;
        mode = aiRes.source;
      }

      let result;
      if (threadsApi.isDemoMode()) {
        result = { ok: true, method: 'demo', text: finalReply };
      } else {
        if (!browserReply) {
          throw new Error('BrowserReplyService tidak tersedia.');
        }
        result = await browserReply.replyToPost({ postUrl, replyText: finalReply });
      }

      const idKey = postId || postUrl;
      store.markReplied({
        commentId: idKey,
        threadId: idKey,
        username: username || 'publik',
        commentText: postText || '',
        replyText: finalReply,
        replyId: `browser_${Date.now()}`,
        ruleName: useAi ? 'Outreach AI (Browser)' : 'Outreach Manual (Browser)',
        mode,
        isDemo: threadsApi.isDemoMode(),
      });

      store.addLog(
        'success',
        'OUTREACH_REPLY_SENT',
        `Berhasil membalas postingan @${username || 'publik'} langsung dari aplikasi: "${finalReply}"`
      );
      res.json({ ok: true, result, replyText: finalReply });
    } catch (err) {
      // Kegagalan teknis ditandai agar tidak diulang terus. Penolakan karena batas
      // harian / cooldown (err.status) tidak ditandai gagal.
      const failKey = req.body?.postUrl || req.body?.postId;
      if (failKey && !err.status) {
        store.markFailedOutreach({
          key: failKey,
          postId: req.body?.postId || '',
          postUrl: req.body?.postUrl || '',
          error: err.message,
        });
      }
      store.addLog('error', 'OUTREACH_REPLY_ERROR', `Gagal membalas postingan: ${err.message}`);
      res.status(err.status || 500).json({ ok: false, error: err.message });
    }
  });

  // Simulator: Test rule + AI reply without posting
  app.post('/api/simulate-reply', async (req, res) => {
    try {
      const { postText, commentText, commentUsername } = req.body || {};
      if (!commentText) {
        return res.status(400).json({ ok: false, error: 'Teks komentar wajib diisi.' });
      }
      const { matchRule } = require('./services/autoReplyEngine');
      const { sanitizeThreadsText } = require('./services/threadsApi');
      const rules = store.getRules();
      const settings = store.getSettings();
      const matchedRule = matchRule(commentText, rules);

      if (!matchedRule && !settings.aiFallbackEnabled) {
        return res.json({
          ok: true,
          matched: false,
          ruleName: null,
          replyText: null,
          reason: 'Tidak ada aturan keyword yang cocok dan AI Fallback nonaktif.',
        });
      }

      let replyText = '';
      let source = 'template';
      if (matchedRule && matchedRule.mode === 'template' && matchedRule.replyTemplate) {
        replyText = sanitizeThreadsText(
          matchedRule.replyTemplate.replace(/\{username\}/g, commentUsername || 'netizen')
        );
      } else {
        const aiRes = await aiService.generateReply({
          postText: postText || '',
          commentText,
          commentUsername: commentUsername || 'netizen',
          ruleTemplate: matchedRule ? matchedRule.replyTemplate : '',
        });
        replyText = aiRes.text;
        source = aiRes.source;
      }

      res.json({
        ok: true,
        matched: Boolean(matchedRule),
        ruleName: matchedRule ? matchedRule.name : 'AI Fallback',
        source,
        replyText,
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // Threads & Comments Inbox
  app.get('/api/threads', async (req, res) => {
    try {
      const threads = await threadsApi.getUserThreads(10);
      const enriched = await Promise.all(
        threads.map(async (t) => {
          let replies = [];
          try {
            replies = await threadsApi.getThreadReplies(t.id);
          } catch {
            replies = [];
          }
          const mappedReplies = replies.map((r) => ({
            ...r,
            alreadyReplied: store.hasReplied(r.id),
            repliedInfo: store.getRepliedMap()[r.id] || null,
          }));
          return { ...t, replies: mappedReplies };
        })
      );
      res.json({ ok: true, threads: enriched, demoMode: threadsApi.isDemoMode() });
    } catch (err) {
      res.status(err.status || 500).json({ ok: false, error: err.message });
    }
  });

  // Manual 1-click reply or AI reply to a specific comment
  app.post('/api/threads/:threadId/reply', async (req, res) => {
    try {
      const { replyToId, text, useAi, postText, commentText, commentUsername } = req.body || {};
      if (!replyToId) {
        return res.status(400).json({ ok: false, error: 'replyToId wajib diisi.' });
      }

      let finalReply = text;
      let mode = 'manual';
      if (useAi || !finalReply) {
        const aiRes = await aiService.generateReply({
          postText: postText || '',
          commentText: commentText || '',
          commentUsername: commentUsername || 'kak',
        });
        finalReply = aiRes.text;
        mode = aiRes.source;
      }

      const published = await threadsApi.publishReply({
        replyToId,
        text: finalReply,
        threadId: req.params.threadId,
      });

      store.markReplied({
        commentId: replyToId,
        threadId: req.params.threadId,
        username: commentUsername || '',
        commentText: commentText || '',
        replyText: finalReply,
        replyId: published.id,
        ruleName: mode === 'manual' ? 'Balasan Manual' : 'Balasan AI Manual',
        mode,
        isDemo: Boolean(published.demo),
      });

      store.addLog('success', 'MANUAL_REPLY', `Membalas @${commentUsername || replyToId}: "${finalReply}"`);
      res.json({ ok: true, published, replyText: finalReply });
    } catch (err) {
      res.status(err.status || 500).json({ ok: false, error: err.message });
    }
  });

  // Demo helper: simulate an incoming comment on a demo thread
  app.post('/api/demo/comment', (req, res) => {
    const { threadId, username, text } = req.body || {};
    if (!threadId || !text) {
      return res.status(400).json({ ok: false, error: 'threadId dan text wajib diisi.' });
    }
    const created = store.addDemoComment(threadId, username || 'pengunjung_baru', text);
    if (!created) {
      return res.status(404).json({ ok: false, error: 'Thread demo tidak ditemukan.' });
    }
    store.addLog('info', 'DEMO_COMMENT', `Komentar simulasi masuk dari @${created.username}: "${created.text}"`);
    res.status(201).json({ ok: true, comment: created });
  });

  // Auto-Post Studio (AI Caption from Image or Topic, replacing Telegram)
  app.post('/api/autopost/generate', upload.single('image'), async (req, res) => {
    try {
      const topic = req.body?.topic || '';
      const customPrompt = req.body?.customPrompt || '';
      const provider = req.body?.provider || undefined;
      let imageBase64 = null;
      let mimeType = null;

      if (req.file) {
        imageBase64 = req.file.buffer.toString('base64');
        mimeType = req.file.mimetype;
      }

      const result = await aiService.generatePost({
        imageBase64,
        mimeType,
        topic,
        customPrompt,
        provider,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/autopost/publish', async (req, res) => {
    try {
      const { text, imageUrl } = req.body || {};
      if (!text) {
        return res.status(400).json({ ok: false, error: 'Teks postingan wajib diisi.' });
      }
      const published = await threadsApi.publishPost({ text, imageUrl });
      store.addLog('success', 'AUTO_POST_PUBLISHED', `Postingan baru diterbitkan: "${published.text}"`);
      res.json({ ok: true, published });
    } catch (err) {
      store.addLog('error', 'AUTO_POST_ERROR', `Gagal menerbitkan postingan: ${err.message}`);
      res.status(err.status || 500).json({ ok: false, error: err.message });
    }
  });

  // Logs & History
  app.get('/api/logs', (req, res) => {
    const limit = Math.min(200, Number(req.query.limit) || 50);
    res.json({ ok: true, logs: store.getLogs(limit) });
  });

  app.delete('/api/logs', (req, res) => {
    store.clearLogs();
    res.json({ ok: true });
  });

  app.get('/api/replied-history', (req, res) => {
    res.json({ ok: true, items: store.getRepliedComments() });
  });

  return app;
}

module.exports = { createApp };
