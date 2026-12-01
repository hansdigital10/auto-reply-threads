const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, '../../data');
const DB_PATH = path.join(DATA_DIR, 'db.json');

// Pengaturan yang melekat ke SATU akun Threads (token, persona, batas outreach).
// Sisanya (Gemini, Apify, interval worker, dry-run) bersifat global.
const ACCOUNT_SETTING_KEYS = [
  'threadsAccessToken',
  'threadsUserId',
  'threadsUsername',
  'threadsName',
  'threadsProfilePic',
  'demoMode',
  'aiSystemPrompt',
  'autoPostPrompt',
  'outreachPrompt',
  'offerText',
  'keywordSearchEnabled',
  'maxPublicRepliesPerRun',
  'maxOutreachPerDay',
];

const ACCOUNT_TYPES = ['cv', 'affiliate', 'custom'];

function nowIso() {
  return new Date().toISOString();
}

function normalizeKeywords(value) {
  return Array.isArray(value)
    ? value.map((k) => String(k).trim()).filter(Boolean)
    : String(value || '')
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean);
}

// Preset persona per jenis akun. Dipakai saat membuat akun baru.
const ACCOUNT_PRESETS = {
  cv: {
    label: 'Akun Jasa CV',
    settings: {
      aiSystemPrompt:
        'Kamu adalah admin akun Threads yang menjual jasa pembuatan CV (format ATS, bahasa Indonesia & Inggris). Balas dengan bahasa Indonesia yang natural, hangat, singkat (maksimal 450 karakter), dan membantu. Jika relevan, arahkan dengan halus untuk chat/DM atau cek link di bio. Jangan menjanjikan pasti dapat kerja.',
      autoPostPrompt:
        'Buat postingan Threads bermanfaat soal CV, melamar kerja, atau interview. Mulai dengan hook yang relate dengan pencari kerja, beri 1-3 tips konkret, lalu tutup dengan ajakan halus untuk DM jika butuh bantuan CV. Maksimal output <450 karakter.',
      outreachPrompt:
        'Balas postingan di atas dengan ramah & empati, lalu tawarkan secara halus bantuan sesuai penawaran akun. Jangan bilang "terima kasih sudah mampir/komen". Maksimal 450 karakter, tanpa tanda kutip.',
      offerText:
        'Kalau mau bikin CV bahasa Indonesia dan bahasa Inggris dengan format ATS (harga murah & keyword disesuaikan biar potensi dipanggil interview lebih besar), boleh chat/DM aku ya kak 🙏✨',
      keywordSearchEnabled: true,
      maxPublicRepliesPerRun: 5,
      maxOutreachPerDay: 15,
    },
    rules: () => [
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
        createdAt: nowIso(),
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
        createdAt: nowIso(),
      },
    ],
    searchRules: () => [
      {
        id: 'srule-cari-kerja',
        name: 'Orang Susah Cari Kerja',
        keywords: ['susah cari kerja', 'susah banget cari kerja', 'capek ngelamar', 'susah dapet kerja'],
        mode: 'ai',
        replyTemplate:
          'Semangat @{username}! Kalau butuh bantuan rapihin CV ATS atau mau coba bot auto-apply kerja biar lamaran lebih cepat masuk, kabari aja ya 🙏✨',
        enabled: true,
        createdAt: nowIso(),
      },
    ],
  },
  affiliate: {
    label: 'Akun Affiliate',
    settings: {
      aiSystemPrompt:
        'Kamu adalah admin akun Threads storyteller yang merekomendasikan produk affiliate secara jujur. Balas komentar dengan bahasa Indonesia yang santai, hangat, singkat (maksimal 450 karakter). Jangan mengarang testimoni, angka hasil, atau klaim kesehatan/keuangan yang tidak ada di data produk. Jika ditanya link, arahkan ke link di balasan pertama atau bio. Jika ditanya sesuatu yang tidak kamu tahu, bilang jujur belum tahu.',
      autoPostPrompt:
        'Buat cerita pendek relatable (hook, konflik sehari-hari, titik balik) yang mengalir natural menuju produk, tanpa terdengar seperti iklan. Jangan mengarang testimoni atau hasil yang berlebihan.',
      outreachPrompt: '',
      offerText: '',
      keywordSearchEnabled: false,
      maxPublicRepliesPerRun: 0,
      maxOutreachPerDay: 0,
    },
    rules: () => [
      {
        id: 'rule-link-affiliate',
        name: 'Tanya Link Produk',
        keywords: ['link', 'spill', 'beli dimana', 'dimana belinya', 'checkout', 'keranjang'],
        matchType: 'contains',
        mode: 'template',
        replyTemplate:
          'Halo @{username}! Link-nya aku taruh di balasan pertama thread ini ya, atau cek bio 🙏 (itu link affiliate)',
        enabled: true,
        priority: 1,
        createdAt: nowIso(),
      },
      {
        id: 'rule-cocok-buat-siapa',
        name: 'Tanya Detail / Cocok Buat Siapa',
        keywords: ['cocok', 'bagus ga', 'worth it', 'review', 'efek', 'aman'],
        matchType: 'contains',
        mode: 'ai',
        replyTemplate: 'Jawab jujur sesuai info produk yang ada di postingan, jangan melebih-lebihkan.',
        enabled: true,
        priority: 2,
        createdAt: nowIso(),
      },
    ],
    searchRules: () => [],
  },
  custom: {
    label: 'Akun Baru',
    settings: {
      aiSystemPrompt:
        'Kamu adalah asisten admin akun Threads yang ramah, santai, dan responsif. Balas komentar dengan bahasa Indonesia yang natural, hangat, singkat (maksimal 450 karakter), dan membantu.',
      autoPostPrompt:
        'Fokus ke insight atau nilai utama dari topik ini. Gunakan hook awal yang menarik, penjelasan singkat, lalu call-to-action yang natural. Maksimal output <450 karakter.',
      outreachPrompt: '',
      offerText: '',
      keywordSearchEnabled: false,
      maxPublicRepliesPerRun: 0,
      maxOutreachPerDay: 0,
    },
    rules: () => [],
    searchRules: () => [],
  },
};

function buildAccount({ id, label, type = 'custom', settings = {}, withPresetData = true } = {}) {
  const preset = ACCOUNT_PRESETS[type] || ACCOUNT_PRESETS.custom;
  return {
    id: id || `acc-${crypto.randomUUID().slice(0, 8)}`,
    label: label || preset.label,
    type: ACCOUNT_TYPES.includes(type) ? type : 'custom',
    createdAt: nowIso(),
    settings: {
      threadsAccessToken: '',
      threadsUserId: '',
      threadsUsername: '',
      threadsName: '',
      threadsProfilePic: '',
      demoMode: true,
      ...preset.settings,
      ...settings,
    },
    rules: withPresetData ? preset.rules() : [],
    searchRules: withPresetData ? preset.searchRules() : [],
    repliedComments: {},
    failedOutreach: {},
    outreachLog: [],
    products: [],
    storyThemeHistory: [],
  };
}

function createDefaultDb() {
  const hasLiveToken = Boolean(process.env.THREADS_ACCESS_TOKEN);
  const account = buildAccount({
    id: 'default',
    label: 'Akun Utama',
    type: 'cv',
    settings: {
      threadsAccessToken: process.env.THREADS_ACCESS_TOKEN || '',
      threadsUserId: process.env.THREADS_USER_ID || '',
      threadsUsername: hasLiveToken ? '' : 'akun_demo_threads',
      threadsName: hasLiveToken ? '' : 'Akun Demo Threads',
      demoMode: !hasLiveToken,
    },
  });

  return {
    settings: {
      threadsAppId: process.env.THREADS_APP_ID || '',
      threadsAppSecret: process.env.THREADS_APP_SECRET || '',
      geminiApiKey: process.env.GEMINI_API_KEY || '',
      geminiModel: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
      ollamaUrl: process.env.OLLAMA_URL || 'http://localhost:11434',
      ollamaModel: process.env.OLLAMA_MODEL || 'qwen2.5:1.5b',
      aiProvider: process.env.AI_PROVIDER || 'auto',
      apifyToken: process.env.APIFY_TOKEN || '',
      dryRun: false,
      autoReplyEnabled: false,
      pollIntervalSeconds: 60,
      maxRepliesPerRun: 10,
      replyDelayMs: 2000,
      aiFallbackEnabled: true,
      keywordSearchType: 'RECENT',
      outreachCooldownDays: 14,
      outreachDelaySeconds: 45,
    },
    activeAccountId: account.id,
    accounts: [account],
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

  // ---------- load / save / migrasi ----------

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
      const defaults = createDefaultDb();

      const migrated = this.migrateLegacyToAccounts(defaults);

      // Pastikan field global ada
      const globalDefaults = defaults.settings;
      this.data.settings = { ...globalDefaults, ...(this.data.settings || {}) };
      for (const key of ACCOUNT_SETTING_KEYS) {
        delete this.data.settings[key];
      }

      this.data.demoPublicPosts = Array.isArray(this.data.demoPublicPosts)
        ? this.data.demoPublicPosts
        : defaults.demoPublicPosts;
      this.data.activityLogs = Array.isArray(this.data.activityLogs) ? this.data.activityLogs : [];
      this.data.demoThreads = Array.isArray(this.data.demoThreads)
        ? this.data.demoThreads
        : defaults.demoThreads;

      // Pastikan tiap akun lengkap
      for (const acc of this.data.accounts) {
        acc.settings = { ...buildAccount({ type: acc.type }).settings, ...(acc.settings || {}) };
        acc.rules = Array.isArray(acc.rules) ? acc.rules : [];
        acc.searchRules = Array.isArray(acc.searchRules) ? acc.searchRules : [];
        acc.repliedComments = acc.repliedComments || {};
        acc.failedOutreach = acc.failedOutreach || {};
        acc.outreachLog = Array.isArray(acc.outreachLog) ? acc.outreachLog : [];
        acc.products = Array.isArray(acc.products) ? acc.products : [];
      }
      if (!this.data.accounts.some((a) => a.id === this.data.activeAccountId)) {
        this.data.activeAccountId = this.data.accounts[0].id;
      }
      if (migrated) this.save();
    } catch (err) {
      // Jangan timpa diam-diam: simpan salinan file yang rusak sebelum membuat DB baru.
      try {
        fs.copyFileSync(this.dbPath, `${this.dbPath}.rusak-${Date.now()}`);
      } catch {
        // abaikan
      }
      this.data = createDefaultDb();
      this.save();
    }
    return this.data;
  }

  // db.json lama (satu akun) otomatis dipindah menjadi akun "default".
  migrateLegacyToAccounts(defaults) {
    if (Array.isArray(this.data.accounts) && this.data.accounts.length) return false;

    // Cadangkan db.json lama (berisi token) sebelum diubah ke format multi-akun.
    try {
      const backup = `${this.dbPath}.cadangan-sebelum-multi-akun`;
      if (!fs.existsSync(backup)) fs.copyFileSync(this.dbPath, backup);
    } catch {
      // abaikan
    }

    const legacy = this.data.settings || {};
    const legacySettings = {};
    for (const key of ACCOUNT_SETTING_KEYS) {
      if (legacy[key] !== undefined) legacySettings[key] = legacy[key];
    }
    const label = legacy.threadsUsername ? `@${legacy.threadsUsername}` : 'Akun Utama';
    const account = buildAccount({
      id: 'default',
      label,
      type: 'cv',
      settings: legacySettings,
      withPresetData: false,
    });
    account.rules = Array.isArray(this.data.rules) ? this.data.rules : defaults.accounts[0].rules;
    account.searchRules = Array.isArray(this.data.searchRules)
      ? this.data.searchRules
      : defaults.accounts[0].searchRules;
    account.repliedComments = this.data.repliedComments || {};
    account.failedOutreach = this.data.failedOutreach || {};

    this.data.accounts = [account];
    this.data.activeAccountId = account.id;
    delete this.data.rules;
    delete this.data.searchRules;
    delete this.data.repliedComments;
    delete this.data.failedOutreach;
    return true;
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

  // ---------- akun ----------

  getActiveAccount() {
    return this.data.accounts.find((a) => a.id === this.data.activeAccountId) || this.data.accounts[0];
  }

  getAccount(id) {
    return this.data.accounts.find((a) => a.id === id) || null;
  }

  toAccountView(acc) {
    const s = acc.settings;
    return {
      id: acc.id,
      label: acc.label,
      type: acc.type,
      username: s.threadsUsername || '',
      name: s.threadsName || '',
      hasToken: Boolean(s.threadsAccessToken),
      demoMode: Boolean(s.demoMode || !s.threadsAccessToken),
      isActive: acc.id === this.data.activeAccountId,
      outreachPerDay: Number(s.maxOutreachPerDay) || 0,
      createdAt: acc.createdAt,
    };
  }

  listAccounts() {
    return this.data.accounts.map((a) => this.toAccountView(a));
  }

  addAccount({ label, type = 'custom', settings = {} } = {}) {
    const account = buildAccount({ label, type, settings });
    this.data.accounts.push(account);
    this.save();
    return account;
  }

  updateAccount(id, { label, type, settings } = {}) {
    const acc = this.getAccount(id);
    if (!acc) return null;
    if (label !== undefined && String(label).trim()) acc.label = String(label).trim();
    if (type !== undefined && ACCOUNT_TYPES.includes(type)) acc.type = type;
    if (settings && typeof settings === 'object') {
      for (const key of ACCOUNT_SETTING_KEYS) {
        if (settings[key] !== undefined) acc.settings[key] = settings[key];
      }
    }
    this.save();
    return acc;
  }

  setActiveAccount(id) {
    const acc = this.getAccount(id);
    if (!acc) return null;
    this.data.activeAccountId = id;
    this.save();
    return acc;
  }

  deleteAccount(id) {
    if (this.data.accounts.length <= 1) return { ok: false, reason: 'Minimal harus ada satu akun.' };
    if (id === this.data.activeAccountId) {
      return { ok: false, reason: 'Pindah ke akun lain dulu sebelum menghapus akun yang sedang aktif.' };
    }
    const before = this.data.accounts.length;
    this.data.accounts = this.data.accounts.filter((a) => a.id !== id);
    if (this.data.accounts.length === before) return { ok: false, reason: 'Akun tidak ditemukan.' };
    this.save();
    return { ok: true };
  }

  // Nama folder profil browser per akun. Akun "default" memakai folder lama
  // supaya login Threads yang sudah ada tidak hilang.
  getBrowserProfileName() {
    const id = this.getActiveAccount().id;
    return id === 'default' ? 'threads-chrome-profile' : `threads-chrome-profile-${id}`;
  }

  // ---------- pengaturan (global + akun aktif) ----------

  getSettings() {
    const acc = this.getActiveAccount();
    return {
      ...this.data.settings,
      ...acc.settings,
      activeAccountId: acc.id,
      activeAccountLabel: acc.label,
      activeAccountType: acc.type,
    };
  }

  updateSettings(patch) {
    const acc = this.getActiveAccount();
    const globalPatch = {};
    for (const [key, value] of Object.entries(patch || {})) {
      if (ACCOUNT_SETTING_KEYS.includes(key)) {
        acc.settings[key] = value;
      } else if (!['activeAccountId', 'activeAccountLabel', 'activeAccountType'].includes(key)) {
        globalPatch[key] = value;
      }
    }
    this.data.settings = { ...this.data.settings, ...globalPatch };
    this.save();
    return this.getSettings();
  }

  // ---------- aturan balasan komentar (per akun) ----------

  getRules() {
    return [...this.getActiveAccount().rules].sort((a, b) => (a.priority || 99) - (b.priority || 99));
  }

  addRule(rule) {
    const acc = this.getActiveAccount();
    const newRule = {
      id: rule.id || `rule-${crypto.randomUUID().slice(0, 8)}`,
      name: rule.name || 'Aturan Baru',
      keywords: normalizeKeywords(rule.keywords),
      matchType: rule.matchType || 'contains',
      mode: rule.mode || 'template',
      replyTemplate: rule.replyTemplate || '',
      enabled: rule.enabled !== undefined ? Boolean(rule.enabled) : true,
      priority: Number(rule.priority) || acc.rules.length + 1,
      createdAt: nowIso(),
    };
    acc.rules.push(newRule);
    this.save();
    return newRule;
  }

  updateRule(id, patch) {
    const acc = this.getActiveAccount();
    const idx = acc.rules.findIndex((r) => r.id === id);
    if (idx === -1) return null;
    const updated = { ...acc.rules[idx], ...patch };
    if (patch.keywords !== undefined) updated.keywords = normalizeKeywords(patch.keywords);
    acc.rules[idx] = updated;
    this.save();
    return updated;
  }

  deleteRule(id) {
    const acc = this.getActiveAccount();
    const before = acc.rules.length;
    acc.rules = acc.rules.filter((r) => r.id !== id);
    if (acc.rules.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  // ---------- riwayat balasan & outreach gagal (per akun) ----------

  hasReplied(commentId) {
    return Boolean(this.getActiveAccount().repliedComments[commentId]);
  }

  getRepliedMap() {
    return this.getActiveAccount().repliedComments;
  }

  hasFailedOutreach(idOrUrl) {
    return Boolean(this.getActiveAccount().failedOutreach[idOrUrl]);
  }

  markFailedOutreach(entry) {
    const acc = this.getActiveAccount();
    acc.failedOutreach[entry.key] = {
      ...entry,
      timestamp: entry.timestamp || nowIso(),
    };
    this.save();
  }

  markReplied(entry) {
    const acc = this.getActiveAccount();
    const timestamp = entry.timestamp || nowIso();
    acc.repliedComments[entry.commentId] = { ...entry, timestamp };
    // Outreach sungguhan (bukan demo) dicatat untuk batas harian & cooldown per user.
    if (/^outreach/i.test(String(entry.ruleName || '')) && !entry.isDemo) {
      acc.outreachLog.push(new Date(timestamp).getTime());
      const cutoff = Date.now() - 48 * 3600 * 1000;
      acc.outreachLog = acc.outreachLog.filter((t) => t >= cutoff);
    }
    this.save();
  }

  getRepliedComments() {
    return Object.values(this.getActiveAccount().repliedComments).sort(
      (a, b) => new Date(b.timestamp) - new Date(a.timestamp)
    );
  }

  clearRepliedComment(commentId) {
    const acc = this.getActiveAccount();
    if (acc.repliedComments[commentId]) {
      delete acc.repliedComments[commentId];
      this.save();
      return true;
    }
    return false;
  }

  // ---------- batas outreach (anti-spam, per akun) ----------

  getOutreachQuota() {
    const acc = this.getActiveAccount();
    const limit = Math.max(0, Number(acc.settings.maxOutreachPerDay) || 0);
    const cutoff = Date.now() - 24 * 3600 * 1000;
    const used = acc.outreachLog.filter((t) => t >= cutoff).length;
    return {
      enabled: limit > 0,
      limit,
      used,
      remaining: Math.max(0, limit - used),
    };
  }

  wasOutreachedRecently(username, days) {
    const name = String(username || '').trim().toLowerCase();
    if (!name || name === 'publik' || name === 'user') return false;
    const windowDays = days === undefined ? Number(this.data.settings.outreachCooldownDays) : Number(days);
    if (!(windowDays > 0)) return false;
    const cutoff = Date.now() - windowDays * 86400 * 1000;
    return Object.values(this.getActiveAccount().repliedComments).some(
      (r) =>
        /^outreach/i.test(String(r.ruleName || '')) &&
        !r.isDemo &&
        String(r.username || '').toLowerCase() === name &&
        new Date(r.timestamp).getTime() >= cutoff
    );
  }

  // ---------- log aktivitas ----------

  addLog(type, action, message, meta = {}) {
    const acc = this.getActiveAccount();
    const entry = {
      id: crypto.randomUUID(),
      type,
      action,
      message,
      meta,
      account: acc.settings.threadsUsername || acc.label,
      timestamp: nowIso(),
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

  // ---------- produk affiliate (per akun) ----------

  getProducts() {
    return this.getActiveAccount().products;
  }

  addProduct(product) {
    const acc = this.getActiveAccount();
    const item = {
      id: `prod-${crypto.randomUUID().slice(0, 8)}`,
      name: String(product.name || '').trim() || 'Produk Baru',
      link: String(product.link || '').trim(),
      notes: String(product.notes || '').trim(),
      createdAt: nowIso(),
    };
    acc.products.push(item);
    this.save();
    return item;
  }

  updateProduct(id, patch) {
    const acc = this.getActiveAccount();
    const idx = acc.products.findIndex((p) => p.id === id);
    if (idx === -1) return null;
    const next = { ...acc.products[idx] };
    for (const key of ['name', 'link', 'notes']) {
      if (patch[key] !== undefined) next[key] = String(patch[key]).trim();
    }
    acc.products[idx] = next;
    this.save();
    return next;
  }

  deleteProduct(id) {
    const acc = this.getActiveAccount();
    const before = acc.products.length;
    acc.products = acc.products.filter((p) => p.id !== id);
    if (acc.products.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  // ---------- aturan pencarian publik / outreach (per akun) ----------

  getSearchRules() {
    return this.getActiveAccount().searchRules;
  }

  addSearchRule(rule) {
    const acc = this.getActiveAccount();
    const newRule = {
      id: rule.id || `srule-${crypto.randomUUID().slice(0, 8)}`,
      name: rule.name || 'Target Pencarian Baru',
      keywords: normalizeKeywords(rule.keywords),
      mode: rule.mode || 'ai',
      replyTemplate: rule.replyTemplate || '',
      enabled: rule.enabled !== undefined ? Boolean(rule.enabled) : true,
      createdAt: nowIso(),
    };
    acc.searchRules.push(newRule);
    this.save();
    return newRule;
  }

  updateSearchRule(id, patch) {
    const acc = this.getActiveAccount();
    const idx = acc.searchRules.findIndex((r) => r.id === id);
    if (idx === -1) return null;
    const updated = { ...acc.searchRules[idx], ...patch };
    if (patch.keywords !== undefined) updated.keywords = normalizeKeywords(patch.keywords);
    acc.searchRules[idx] = updated;
    this.save();
    return updated;
  }

  deleteSearchRule(id) {
    const acc = this.getActiveAccount();
    const before = acc.searchRules.length;
    acc.searchRules = acc.searchRules.filter((r) => r.id !== id);
    if (acc.searchRules.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  // ---------- data demo / sandbox ----------

  getDemoThreads() {
    return this.data.demoThreads;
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
    const ownerUsername = this.getActiveAccount().settings.threadsUsername || 'akun_demo_threads';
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
    const ownerUsername = this.getActiveAccount().settings.threadsUsername || 'akun_demo_threads';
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

  // ---------- riwayat tema cerita per akun ----------

  getStoryThemeHistory(limit = 10) {
    const acc = this.getActiveAccount();
    if (!acc) return [];
    const list = Array.isArray(acc.storyThemeHistory) ? acc.storyThemeHistory : [];
    return list.slice(-Math.max(1, limit));
  }

  addStoryThemeHistory(entry) {
    const acc = this.getActiveAccount();
    if (!acc || !entry) return [];
    if (!Array.isArray(acc.storyThemeHistory)) {
      acc.storyThemeHistory = [];
    }
    acc.storyThemeHistory.push({
      ...entry,
      createdAt: entry.createdAt || nowIso(),
    });
    if (acc.storyThemeHistory.length > 10) {
      acc.storyThemeHistory = acc.storyThemeHistory.slice(-10);
    }
    this.save();
    return acc.storyThemeHistory;
  }
}

module.exports = { Store, createDefaultDb, ACCOUNT_SETTING_KEYS, ACCOUNT_PRESETS };
