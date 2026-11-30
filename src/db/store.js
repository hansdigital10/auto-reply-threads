const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, '../../data');
const DB_PATH = path.join(DATA_DIR, 'db.json');

function createDefaultDb() {
  const hasLiveToken = Boolean(process.env.THREADS_ACCESS_TOKEN);
  return {
    settings: {
      threadsAccessToken: process.env.THREADS_ACCESS_TOKEN || '',
      threadsUserId: process.env.THREADS_USER_ID || '',
      threadsUsername: hasLiveToken ? '' : 'akun_demo_threads',
      threadsName: hasLiveToken ? '' : 'Akun Demo Threads',
      threadsProfilePic: '',
      threadsAppId: process.env.THREADS_APP_ID || '',
      threadsAppSecret: process.env.THREADS_APP_SECRET || '',
      geminiApiKey: process.env.GEMINI_API_KEY || '',
      geminiModel: process.env.GEMINI_MODEL || 'gemini-3.8-flash',
      apifyToken: process.env.APIFY_TOKEN || '',
      demoMode: !hasLiveToken,
      dryRun: false,
      autoReplyEnabled: false,
      pollIntervalSeconds: 60,
      maxRepliesPerRun: 10,
      replyDelayMs: 2000,
      aiFallbackEnabled: true,
      keywordSearchEnabled: true,
      keywordSearchType: 'RECENT',
      maxPublicRepliesPerRun: 5,
      aiSystemPrompt:
        'Kamu adalah asisten admin akun Threads yang ramah, santai, dan responsif. Balas komentar dengan bahasa Indonesia yang natural, hangat, singkat (maksimal 450 karakter), dan membantu. Jika relevan, arahkan dengan halus untuk cek link di bio.',
      autoPostPrompt:
        'Fokus ke insight atau nilai utama dari gambar/topik ini. Buat seakan-akan kamu antusias dan berbagi informasi berharga. Berikan analisis singkat yang mudah dipahami, lalu tutup dengan call-to-action yang natural. Gunakan hook awal yang menarik perhatian. Maksimal output <450 karakter.',
    },
    rules: [
      {
        id: 'rule-spill-link',
        name: 'Tanya Link / Spill Produk',
        keywords: ['spill', 'link', 'beli dimana', 'toko', 'keranjang', 'cek bio'],
        matchType: 'contains',
        mode: 'template',
        replyTemplate:
          'Halo @{username}! Untuk detail dan link produknya sudah aku taruh di bio ya, silakan langsung cek aja 🙏✨',
        enabled: true,
        priority: 1,
        createdAt: new Date().toISOString(),
      },
      {
        id: 'rule-harga-order',
        name: 'Tanya Harga / Cara Order',
        keywords: ['harga', 'berapa', 'order', 'mau dong', 'info'],
        matchType: 'contains',
        mode: 'ai',
        replyTemplate:
          'Halo @{username}, makasih sudah mampir! Cek info lengkapnya di bio ya, kalau ada yang mau ditanyain lagi kabari aja 😊',
        enabled: true,
        priority: 2,
        createdAt: new Date().toISOString(),
      },
    ],
    repliedComments: {},
    failedOutreach: {},
    searchRules: [
      {
        id: 'srule-cari-kerja',
        name: 'Orang Susah Cari Kerja',
        keywords: ['susah cari kerja', 'susah banget cari kerja', 'capek ngelamar', 'susah dapet kerja'],
        mode: 'ai',
        replyTemplate:
          'Semangat @{username}! Kalau butuh bantuan rapihin CV ATS atau mau coba bot auto-apply kerja biar lamaran lebih cepat masuk, kabari aja ya 🙏✨',
        enabled: true,
        createdAt: new Date().toISOString(),
      },
    ],
    demoPublicPosts: [
      {
        id: 'demo_pub_1',
        username: 'pejuang_loker99',
        text: 'Ya ampun susah banget cari kerja sekarang, udah kirim puluhan lamaran belum ada panggilan interview juga.',
        permalink: 'https://www.threads.net/@pejuang_loker99/post/demo_pub_1',
        timestamp: new Date(Date.now() - 1800 * 1000).toISOString(),
      },
      {
        id: 'demo_pub_2',
        username: 'freshgrad_galau',
        text: 'Capek ngelamar kerja satu-satu di portal lowongan, ada tips biar cepet dilirik HRD ga?',
        permalink: 'https://www.threads.net/@freshgrad_galau/post/demo_pub_2',
        timestamp: new Date(Date.now() - 3600 * 1000).toISOString(),
      },
    ],
    activityLogs: [
      {
        id: crypto.randomUUID(),
        type: 'info',
        action: 'SYSTEM_INIT',
        message: 'Aplikasi Threads Auto-Reply Studio siap digunakan.',
        meta: {},
        timestamp: new Date().toISOString(),
      },
    ],
    demoThreads: [
      {
        id: 'demo_thread_1',
        text: 'Gila sih ini, produk skincare viral ini ternyata omsetnya tembus ratusan juta bulan ini! Kalian sebagai affiliator udah tau belum? Cek bocorannya di bio ya 🔥',
        media_type: 'TEXT',
        permalink: 'https://www.threads.net/@akun_demo_threads/post/demo_1',
        timestamp: new Date(Date.now() - 3600 * 1000 * 3).toISOString(),
        replies: [
          {
            id: 'demo_reply_101',
            text: 'Spill link produknya dong kak!',
            username: 'budi_santoso',
            timestamp: new Date(Date.now() - 3600 * 1000 * 2).toISOString(),
            permalink: 'https://www.threads.net/@budi_santoso/post/demo_reply_101',
            is_reply: true,
          },
          {
            id: 'demo_reply_102',
            text: 'Harganya berapa kak? Mau order nih',
            username: 'siti_rahma',
            timestamp: new Date(Date.now() - 3600 * 1000 * 1).toISOString(),
            permalink: 'https://www.threads.net/@siti_rahma/post/demo_reply_102',
            is_reply: true,
          },
          {
            id: 'demo_reply_103',
            text: 'Keren banget insight-nya kak, sangat bermanfaat!',
            username: 'andi_wijaya',
            timestamp: new Date(Date.now() - 1800 * 1000).toISOString(),
            permalink: 'https://www.threads.net/@andi_wijaya/post/demo_reply_103',
            is_reply: true,
          },
        ],
      },
      {
        id: 'demo_thread_2',
        text: 'Tips konsisten bangun personal branding di Threads dalam 30 hari: 1. Jawab semua komentar dengan cepat, 2. Beri nilai tambah, 3. Konsisten posting tiap hari.',
        media_type: 'TEXT',
        permalink: 'https://www.threads.net/@akun_demo_threads/post/demo_2',
        timestamp: new Date(Date.now() - 3600 * 1000 * 24).toISOString(),
        replies: [
          {
            id: 'demo_reply_201',
            text: 'Setuju banget! Balas komentar memang ngaruh ke engagement.',
            username: 'rina_kusuma',
            timestamp: new Date(Date.now() - 3600 * 1000 * 10).toISOString(),
            permalink: 'https://www.threads.net/@rina_kusuma/post/demo_reply_201',
            is_reply: true,
          },
        ],
      },
    ],
  };
}

class Store {
  constructor(customPath) {
    this.dbPath = customPath || DB_PATH;
    this.data = null;
    this.load();
  }

  load() {
    const dir = path.dirname(this.dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    if (!fs.existsSync(this.dbPath)) {
      this.data = createDefaultDb();
      this.save();
      return this.data;
    }
    try {
      const raw = fs.readFileSync(this.dbPath, 'utf8');
      this.data = JSON.parse(raw);
      // Ensure new fields exist on older db files
      const defaults = createDefaultDb();
      this.data.settings = { ...defaults.settings, ...(this.data.settings || {}) };
      this.data.rules = Array.isArray(this.data.rules) ? this.data.rules : defaults.rules;
      this.data.searchRules = Array.isArray(this.data.searchRules)
        ? this.data.searchRules
        : defaults.searchRules;
      this.data.demoPublicPosts = Array.isArray(this.data.demoPublicPosts)
        ? this.data.demoPublicPosts
        : defaults.demoPublicPosts;
      this.data.repliedComments = this.data.repliedComments || {};
      this.data.failedOutreach = this.data.failedOutreach || {};
      this.data.activityLogs = Array.isArray(this.data.activityLogs) ? this.data.activityLogs : [];
      this.data.demoThreads = Array.isArray(this.data.demoThreads)
        ? this.data.demoThreads
        : defaults.demoThreads;
    } catch (err) {
      this.data = createDefaultDb();
      this.save();
    }
    return this.data;
  }

  save() {
    const dir = path.dirname(this.dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${this.dbPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.dbPath);
  }

  getSettings() {
    return this.data.settings;
  }

  updateSettings(patch) {
    this.data.settings = { ...this.data.settings, ...patch };
    this.save();
    return this.data.settings;
  }

  getRules() {
    return [...this.data.rules].sort((a, b) => (a.priority || 99) - (b.priority || 99));
  }

  addRule(rule) {
    const newRule = {
      id: rule.id || `rule-${crypto.randomUUID().slice(0, 8)}`,
      name: rule.name || 'Aturan Baru',
      keywords: Array.isArray(rule.keywords)
        ? rule.keywords.map((k) => String(k).trim()).filter(Boolean)
        : String(rule.keywords || '')
            .split(',')
            .map((k) => k.trim())
            .filter(Boolean),
      matchType: rule.matchType || 'contains',
      mode: rule.mode || 'template',
      replyTemplate: rule.replyTemplate || '',
      enabled: rule.enabled !== undefined ? Boolean(rule.enabled) : true,
      priority: Number(rule.priority) || this.data.rules.length + 1,
      createdAt: new Date().toISOString(),
    };
    this.data.rules.push(newRule);
    this.save();
    return newRule;
  }

  updateRule(id, patch) {
    const idx = this.data.rules.findIndex((r) => r.id === id);
    if (idx === -1) return null;
    const updated = { ...this.data.rules[idx], ...patch };
    if (patch.keywords !== undefined) {
      updated.keywords = Array.isArray(patch.keywords)
        ? patch.keywords.map((k) => String(k).trim()).filter(Boolean)
        : String(patch.keywords)
            .split(',')
            .map((k) => k.trim())
            .filter(Boolean);
    }
    this.data.rules[idx] = updated;
    this.save();
    return updated;
  }

  deleteRule(id) {
    const before = this.data.rules.length;
    this.data.rules = this.data.rules.filter((r) => r.id !== id);
    if (this.data.rules.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  hasReplied(commentId) {
    return Boolean(this.data.repliedComments[commentId]);
  }

  hasFailedOutreach(idOrUrl) {
    return Boolean(this.data.failedOutreach && this.data.failedOutreach[idOrUrl]);
  }

  markFailedOutreach(entry) {
    this.data.failedOutreach = this.data.failedOutreach || {};
    this.data.failedOutreach[entry.key] = {
      ...entry,
      timestamp: entry.timestamp || new Date().toISOString(),
    };
    this.save();
  }

  markReplied(entry) {
    this.data.repliedComments[entry.commentId] = {
      ...entry,
      timestamp: entry.timestamp || new Date().toISOString(),
    };
    this.save();
  }

  getRepliedComments() {
    return Object.values(this.data.repliedComments).sort(
      (a, b) => new Date(b.timestamp) - new Date(a.timestamp)
    );
  }

  clearRepliedComment(commentId) {
    if (this.data.repliedComments[commentId]) {
      delete this.data.repliedComments[commentId];
      this.save();
      return true;
    }
    return false;
  }

  addLog(type, action, message, meta = {}) {
    const entry = {
      id: crypto.randomUUID(),
      type,
      action,
      message,
      meta,
      timestamp: new Date().toISOString(),
    };
    this.data.activityLogs.unshift(entry);
    if (this.data.activityLogs.length > 200) {
      this.data.activityLogs = this.data.activityLogs.slice(0, 200);
    }
    this.save();
    return entry;
  }

  getLogs(limit = 50) {
    return this.data.activityLogs.slice(0, limit);
  }

  clearLogs() {
    this.data.activityLogs = [];
    this.save();
  }

  getDemoThreads() {
    return this.data.demoThreads;
  }

  getSearchRules() {
    return this.data.searchRules || [];
  }

  addSearchRule(rule) {
    const newRule = {
      id: rule.id || `srule-${crypto.randomUUID().slice(0, 8)}`,
      name: rule.name || 'Target Pencarian Baru',
      keywords: Array.isArray(rule.keywords)
        ? rule.keywords.map((k) => String(k).trim()).filter(Boolean)
        : String(rule.keywords || '')
            .split(',')
            .map((k) => k.trim())
            .filter(Boolean),
      mode: rule.mode || 'ai',
      replyTemplate: rule.replyTemplate || '',
      enabled: rule.enabled !== undefined ? Boolean(rule.enabled) : true,
      createdAt: new Date().toISOString(),
    };
    this.data.searchRules.push(newRule);
    this.save();
    return newRule;
  }

  updateSearchRule(id, patch) {
    const idx = this.data.searchRules.findIndex((r) => r.id === id);
    if (idx === -1) return null;
    const updated = { ...this.data.searchRules[idx], ...patch };
    if (patch.keywords !== undefined) {
      updated.keywords = Array.isArray(patch.keywords)
        ? patch.keywords.map((k) => String(k).trim()).filter(Boolean)
        : String(patch.keywords)
            .split(',')
            .map((k) => k.trim())
            .filter(Boolean);
    }
    this.data.searchRules[idx] = updated;
    this.save();
    return updated;
  }

  deleteSearchRule(id) {
    const before = this.data.searchRules.length;
    this.data.searchRules = this.data.searchRules.filter((r) => r.id !== id);
    if (this.data.searchRules.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  getDemoPublicPosts() {
    return this.data.demoPublicPosts || [];
  }

  addDemoComment(threadId, username, text) {
    const thread = this.data.demoThreads.find((t) => t.id === threadId);
    if (!thread) return null;
    const reply = {
      id: `demo_reply_${Date.now()}`,
      text,
      username: username || 'netizen_baru',
      timestamp: new Date().toISOString(),
      permalink: `https://www.threads.net/@${username || 'netizen_baru'}/post/${Date.now()}`,
      is_reply: true,
    };
    thread.replies.push(reply);
    this.save();
    return reply;
  }

  addDemoReplyFromOwner(threadId, replyToId, text) {
    const thread = this.data.demoThreads.find((t) => t.id === threadId);
    if (!thread) return null;
    const ownerUsername = this.data.settings.threadsUsername || 'akun_demo_threads';
    const reply = {
      id: `demo_owner_reply_${Date.now()}`,
      text,
      username: ownerUsername,
      reply_to_id: replyToId,
      timestamp: new Date().toISOString(),
      permalink: `https://www.threads.net/@${ownerUsername}/post/${Date.now()}`,
      is_reply: true,
    };
    thread.replies.push(reply);
    this.save();
    return reply;
  }

  addDemoPost(text, mediaType = 'TEXT', imageUrl = '') {
    const ownerUsername = this.data.settings.threadsUsername || 'akun_demo_threads';
    const post = {
      id: `demo_thread_${Date.now()}`,
      text,
      media_type: mediaType,
      media_url: imageUrl || undefined,
      permalink: `https://www.threads.net/@${ownerUsername}/post/demo_${Date.now()}`,
      timestamp: new Date().toISOString(),
      replies: [],
    };
    this.data.demoThreads.unshift(post);
    this.save();
    return post;
  }
}

module.exports = { Store, createDefaultDb };
