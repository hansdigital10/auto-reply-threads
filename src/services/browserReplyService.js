const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const puppeteer = require('puppeteer-core');
const { sanitizeThreadsText } = require('./threadsApi');
const { isLikelyIndonesian, extractPostIdFromUrl } = require('./apifySearchService');

const DATA_DIR = path.join(__dirname, '../../data');
const DEBUG_DIR = path.join(__dirname, '../../data/debug');

const CHROME_PATHS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

function findBrowserExecutable() {
  for (const p of CHROME_PATHS) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function saveDebugSnapshot(page) {
  if (!page) return null;
  try {
    if (!fs.existsSync(DEBUG_DIR)) {
      fs.mkdirSync(DEBUG_DIR, { recursive: true });
    }
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const pngPath = path.join(DEBUG_DIR, `${ts}.png`);
    const htmlPath = path.join(DEBUG_DIR, `${ts}.html`);
    await page.screenshot({ path: pngPath, fullPage: true }).catch(() => {});
    const html = await page.content().catch(() => '');
    if (html) {
      fs.writeFileSync(htmlPath, html, 'utf8');
    }
    return { pngPath, htmlPath };
  } catch {
    return null;
  }
}

function bringChromeToFront() {
  execFile(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      '$ws = New-Object -ComObject WScript.Shell; $ws.AppActivate("Threads") | Out-Null; $ws.AppActivate("Google Chrome") | Out-Null',
    ],
    () => {}
  );
}

class BrowserReplyService {
  constructor(store) {
    this.store = store;
    this.sharedBrowser = null;
    this.isBusy = false;
    this.busySince = 0;
    this.abortRequested = false;
    this.attachedToExisting = false;
  }

  getProfileDir() {
    return path.join(DATA_DIR, this.store.getBrowserProfileName());
  }

  // Tutup browser yang dibuka aplikasi (dipanggil saat ganti akun supaya
  // profil login akun lama tidak terpakai untuk akun baru).
  async closeBrowser() {
    const browser = this.sharedBrowser;
    this.sharedBrowser = null;
    this.isBusy = false;
    if (!browser) return;
    try {
      if (this.attachedToExisting) {
        await browser.disconnect();
      } else {
        await browser.close();
      }
    } catch {
      // abaikan error saat menutup
    }
    this.attachedToExisting = false;
  }

  // Pastikan akun yang login di browser sama dengan akun aktif di aplikasi.
  // Kalau halaman tidak menyediakan petunjuk akun, pengecekan dilewati.
  async _assertExpectedAccount(page) {
    const expected = String(this.store.getSettings().threadsUsername || '').toLowerCase();
    if (!expected || expected === 'akun_demo_threads') return;
    const found = await page
      .evaluate(() => {
        const el = document.querySelector('a[aria-label="Profile"], a[aria-label="Profil"]');
        const href = el && el.getAttribute('href');
        const m = href && href.match(/^\/@([^/?#]+)/);
        return m ? m[1] : '';
      })
      .catch(() => '');
    if (found && found.toLowerCase() !== expected) {
      throw new Error(
        `Browser sedang login sebagai @${found}, bukan @${expected} (akun aktif). Klik "Login Threads" lalu login ke akun yang benar.`
      );
    }
  }

  abortCurrentTask() {
    this.abortRequested = true;
    this.isBusy = false;
  }

  getStatus() {
    const executablePath = findBrowserExecutable();
    const profileExists = fs.existsSync(this.getProfileDir());
    return {
      available: Boolean(executablePath),
      executablePath,
      profileInitialized: profileExists,
      loginWindowOpen: Boolean(this.sharedBrowser && this.sharedBrowser.connected),
    };
  }

  async getOrCreateBrowser() {
    const executablePath = findBrowserExecutable();
    if (!executablePath) {
      throw new Error('Google Chrome tidak ditemukan di komputer ini.');
    }
    const profileDir = this.getProfileDir();
    if (!fs.existsSync(profileDir)) {
      fs.mkdirSync(profileDir, { recursive: true });
    }
    if (this.sharedBrowser && this.sharedBrowser.connected) {
      return this.sharedBrowser;
    }

    // Menempel ke Chrome yang sudah jalan HANYA jika diminta lewat .env
    // (CHROME_ATTACH_PORT=9222). Dengan banyak akun, menempel ke Chrome acak
    // berisiko membalas dari akun yang salah.
    const attachPort = Number(process.env.CHROME_ATTACH_PORT) || 0;
    if (attachPort) {
      try {
        const connectedBrowser = await puppeteer.connect({
          browserURL: `http://127.0.0.1:${attachPort}`,
          defaultViewport: null,
        });
        this.sharedBrowser = connectedBrowser;
        this.attachedToExisting = true;
        connectedBrowser.on('disconnected', () => {
          if (this.sharedBrowser === connectedBrowser) {
            this.sharedBrowser = null;
          }
        });
        return connectedBrowser;
      } catch {
        // Fall back to launching Chrome directly
      }
    }

    const launchChrome = async () =>
      puppeteer.launch({
        executablePath,
        headless: false,
        userDataDir: profileDir,
        defaultViewport: null,
        args: [
          '--start-maximized',
          '--disable-blink-features=AutomationControlled',
          '--no-first-run',
          '--no-default-browser-check',
        ],
      });

    let browser;
    try {
      browser = await launchChrome();
    } catch (err) {
      if (!/already running/i.test(err.message)) {
        throw err;
      }
      // 1. Try attaching to port 9222 if user opened login-threads.bat
      try {
        const connectedBrowser = await puppeteer.connect({
          browserURL: 'http://127.0.0.1:9222',
          defaultViewport: null,
        });
        this.sharedBrowser = connectedBrowser;
        this.attachedToExisting = true;
        connectedBrowser.on('disconnected', () => {
          if (this.sharedBrowser === connectedBrowser) {
            this.sharedBrowser = null;
          }
        });
        return connectedBrowser;
      } catch {
        // 2. Otherwise kill only the stale Chrome locking this exact profileDir and relaunch
        await new Promise((resolve) => {
          const escapedDir = profileDir.replace(/'/g, "''");
          execFile(
            'powershell',
            [
              '-NoProfile',
              '-Command',
              `Get-CimInstance Win32_Process -Filter "Name = 'chrome.exe'" | Where-Object { $_.CommandLine -like '*${escapedDir}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
            ],
            () => resolve()
          );
        });
        await sleep(800);
        for (const lf of ['lockfile', 'SingletonLock']) {
          try {
            fs.unlinkSync(path.join(profileDir, lf));
          } catch {}
        }
        browser = await launchChrome();
      }
    }

    this.sharedBrowser = browser;
    browser.on('disconnected', () => {
      if (this.sharedBrowser === browser) {
        this.sharedBrowser = null;
      }
    });

    return browser;
  }

  async openLoginWindow() {
    const wasOpen = Boolean(this.sharedBrowser && this.sharedBrowser.connected);
    const browser = await this.getOrCreateBrowser();
    const pages = await browser.pages();
    const page = pages[0] || (await browser.newPage());
    await page.bringToFront().catch(() => {});
    await page.goto('https://www.threads.com/login', { waitUntil: 'domcontentloaded', timeout: 35000 });
    await page.bringToFront().catch(() => {});
    bringChromeToFront();

    this.store.addLog(
      'info',
      'BROWSER_LOGIN_OPENED',
      `Jendela Google Chrome dibuka ke Threads untuk akun "${this.store.getActiveAccount().label}". Silakan login ke akun tersebut.`
    );
    return {
      opened: true,
      alreadyOpen: wasOpen,
      message: 'Google Chrome dibuka. Silakan login ke akun Threads Anda di jendela Chrome tersebut.',
    };
  }

  async replyToPost({ postUrl, replyText }) {
    if (!postUrl) {
      throw new Error('URL postingan Threads tidak ditemukan.');
    }
    if (this.isBusy) {
      if (Date.now() - this.busySince < 45000) {
        throw new Error('Chrome sedang mengirim balasan lain. Tunggu beberapa detik.');
      }
      this.isBusy = false;
    }

    const cleanText = sanitizeThreadsText(replyText);
    if (!cleanText) {
      throw new Error('Teks balasan kosong.');
    }

    this.isBusy = true;
    this.busySince = Date.now();
    this.abortRequested = false;
    let page = null;
    try {
      const browser = await this.getOrCreateBrowser();
      page = await browser.newPage();
      await page.bringToFront();
      bringChromeToFront();
      bringChromeToFront();
      await page.goto(postUrl, { waitUntil: 'domcontentloaded', timeout: 35000 });
      await sleep(3500);

      const currentUrl = page.url();
      const bodyText = await page.evaluate(() => document.body?.innerText || '').catch(() => '');
      const notLoggedIn =
        currentUrl.includes('/login') ||
        currentUrl.includes('checkpoint') ||
        currentUrl.includes('challenge') ||
        /login atau daftar threads|login dengan nama pengguna|log in or sign up for threads/i.test(bodyText);

      if (notLoggedIn) {
        const who = this.store.getSettings().threadsUsername;
        throw new Error(
          `Belum login di Threads pada jendela Google Chrome. Klik "Login Threads di Browser (Sekali Saja)" lalu login${who ? ` ke @${who}` : ''} di Chrome.`
        );
      }
      await this._assertExpectedAccount(page);

      // Check if an inline textbox is already visible
      const findTextbox = async () =>
        page.evaluate(() => {
          const els = Array.from(
            document.querySelectorAll('[role="textbox"][contenteditable="true"], [role="textbox"], [contenteditable="true"]')
          ).filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 50 && r.height > 15;
          });
          return els.length;
        });

      let boxCount = await findTextbox();
      if (boxCount === 0) {
        // Click Reply / Komentari icon or button
        const clicked = await page.evaluate(() => {
          const titles = new Set(['Komentari', 'Comment', 'Reply', 'Balas']);
          const svgs = Array.from(document.querySelectorAll('svg'));
          for (const svg of svgs) {
            const t = svg.querySelector('title')?.textContent?.trim();
            const aria = svg.getAttribute('aria-label')?.trim();
            if ((t && titles.has(t)) || (aria && titles.has(aria))) {
              const btn = svg.closest('[role="button"], button') || svg;
              btn.scrollIntoView({ block: 'center' });
              btn.click();
              return true;
            }
          }
          const btns = Array.from(document.querySelectorAll('[role="button"], button'));
          for (const b of btns) {
            const txt = (b.innerText || '').trim();
            if (/^(reply|balas|komentari)$/i.test(txt)) {
              b.scrollIntoView({ block: 'center' });
              b.click();
              return true;
            }
          }
          return false;
        });

        if (!clicked) {
          throw new Error(`Tombol Komentari/Reply tidak ditemukan di halaman (${currentUrl}).`);
        }

        // Wait up to 15s for textbox anywhere on the page
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
          boxCount = await findTextbox();
          if (boxCount > 0) break;
          await sleep(400);
        }

        if (boxCount === 0) {
          throw new Error('Kotak teks balasan tidak muncul setelah klik Komentari.');
        }
      }

      // Focus the last visible textbox and type sequentially
      const boxes = await page.$$('[role="textbox"][contenteditable="true"], [role="textbox"], [contenteditable="true"]');
      const targetBox = boxes[boxes.length - 1];
      if (!targetBox) {
        throw new Error('Elemen kotak teks balasan tidak ditemukan.');
      }

      await targetBox.click();
      // Type line-by-line using Shift+Enter for newlines (fast 5ms delay)
      const lines = cleanText.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (lines[i]) {
          await page.keyboard.type(lines[i], { delay: 5 });
        }
        if (i < lines.length - 1) {
          await page.keyboard.down('Shift');
          await page.keyboard.press('Enter');
          await page.keyboard.up('Shift');
        }
      }
      await sleep(500);

      // Click Post / Posting / Balas / Kirim button if present (dialog), otherwise press Enter / Ctrl+Enter (inline)
      const clickedSubmit = await page.evaluate(() => {
        const labels = new Set(['Posting', 'Post', 'Balas', 'Kirim', 'Reply']);
        const btns = Array.from(document.querySelectorAll('div[role="button"], button')).reverse();
        for (const b of btns) {
          const txt = (b.innerText || '').trim();
          const r = b.getBoundingClientRect();
          if (labels.has(txt) && r.width > 0 && r.height > 0) {
            b.click();
            return true;
          }
        }
        return false;
      });

      if (!clickedSubmit) {
        // Inline reply box submits on Enter (or Ctrl+Enter)
        await page.keyboard.press('Enter');
        await sleep(800);
        const stillHasText = await page.evaluate(() => {
          const els = Array.from(
            document.querySelectorAll('[role="textbox"][contenteditable="true"], [contenteditable="true"]')
          );
          return els.some((el) => (el.innerText || '').trim().length > 10);
        });
        if (stillHasText) {
          await page.keyboard.down('Control');
          await page.keyboard.press('Enter');
          await page.keyboard.up('Control');
        }
      }

      // Wait until "Memposting..." finishes or "Diposting" appears (up to 12s) + safety buffer
      const publishDeadline = Date.now() + 12000;
      let sawPostingToast = false;
      while (Date.now() < publishDeadline) {
        const state = await page.evaluate(() => {
          const txt = (document.body?.innerText || '').toLowerCase();
          return {
            posting: txt.includes('memposting') || txt.includes('posting...'),
            posted: txt.includes('diposting') || txt.includes('posted') || txt.includes('lihat'),
          };
        });
        if (state.posting) sawPostingToast = true;
        if (state.posted || (sawPostingToast && !state.posting)) {
          break;
        }
        await sleep(500);
      }
      await sleep(2500);

      return {
        ok: true,
        method: 'chrome-puppeteer',
        postUrl,
        text: cleanText,
      };
    } catch (err) {
      const snap = await saveDebugSnapshot(page);
      if (snap) {
        err.message = `${err.message} [Debug disimpan: ${path.basename(snap.pngPath)}]`;
      }
      throw err;
    } finally {
      this.isBusy = false;
      if (page) {
        await page.close().catch(() => {});
      }
    }
  }

  async _sendReplyOnPage(page, postUrl, replyText) {
    const cleanText = sanitizeThreadsText(replyText);
    if (!cleanText) throw new Error('Teks balasan kosong.');

    await page.goto(postUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await sleep(2500);

    const currentUrl = page.url();
    const bodyText = await page.evaluate(() => document.body?.innerText || '').catch(() => '');
    const notLoggedIn =
      currentUrl.includes('/login') ||
      currentUrl.includes('checkpoint') ||
      currentUrl.includes('challenge') ||
      /login atau daftar threads|login dengan nama pengguna|log in or sign up for threads/i.test(bodyText);

    if (notLoggedIn) {
      throw new Error('Belum login di Threads pada Google Chrome.');
    }
    await this._assertExpectedAccount(page);

    const findTextbox = async () =>
      page.evaluate(() => {
        const els = Array.from(
          document.querySelectorAll('[role="textbox"][contenteditable="true"], [role="textbox"], [contenteditable="true"]')
        ).filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 50 && r.height > 15;
        });
        return els.length;
      });

    let boxCount = await findTextbox();
    if (boxCount === 0) {
      const clicked = await page.evaluate(() => {
        const titles = new Set(['Komentari', 'Comment', 'Reply', 'Balas']);
        for (const svg of document.querySelectorAll('svg')) {
          const t = svg.querySelector('title')?.textContent?.trim();
          const aria = svg.getAttribute('aria-label')?.trim();
          if ((t && titles.has(t)) || (aria && titles.has(aria))) {
            const btn = svg.closest('[role="button"], button') || svg;
            btn.scrollIntoView({ block: 'center' });
            btn.click();
            return true;
          }
        }
        return false;
      });
      if (!clicked) throw new Error(`Tombol Komentari tidak ditemukan (${currentUrl}).`);
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        boxCount = await findTextbox();
        if (boxCount > 0) break;
        await sleep(300);
      }
      if (boxCount === 0) throw new Error('Kotak teks balasan tidak muncul.');
    }

    const boxes = await page.$$('[role="textbox"][contenteditable="true"], [role="textbox"], [contenteditable="true"]');
    const targetBox = boxes[boxes.length - 1];
    if (!targetBox) throw new Error('Elemen kotak teks balasan tidak ditemukan.');

    await targetBox.click();
    const lines = cleanText.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]) await page.keyboard.type(lines[i], { delay: 5 });
      if (i < lines.length - 1) {
        await page.keyboard.down('Shift');
        await page.keyboard.press('Enter');
        await page.keyboard.up('Shift');
      }
    }
    await sleep(400);

    const clickedSubmit = await page.evaluate(() => {
      const labels = new Set(['Posting', 'Post', 'Balas', 'Kirim', 'Reply']);
      const btns = Array.from(document.querySelectorAll('div[role="button"], button')).reverse();
      for (const b of btns) {
        const txt = (b.innerText || '').trim();
        const r = b.getBoundingClientRect();
        if (labels.has(txt) && r.width > 0 && r.height > 0) {
          b.click();
          return true;
        }
      }
      return false;
    });

    if (!clickedSubmit) {
      await page.keyboard.press('Enter');
      await sleep(800);
      const stillHasText = await page.evaluate(() => {
        const els = Array.from(
          document.querySelectorAll('[role="textbox"][contenteditable="true"], [contenteditable="true"]')
        );
        return els.some((el) => (el.innerText || '').trim().length > 10);
      });
      if (stillHasText) {
        await page.keyboard.down('Control');
        await page.keyboard.press('Enter');
        await page.keyboard.up('Control');
      }
    }

    // Wait until "Memposting..." finishes or "Diposting" appears (up to 12s) + safety buffer
    const publishDeadline = Date.now() + 12000;
    let sawPostingToast = false;
    while (Date.now() < publishDeadline) {
      const state = await page.evaluate(() => {
        const txt = (document.body?.innerText || '').toLowerCase();
        return {
          posting: txt.includes('memposting') || txt.includes('posting...'),
          posted: txt.includes('diposting') || txt.includes('posted') || txt.includes('lihat'),
        };
      });
      if (state.posting) sawPostingToast = true;
      if (state.posted || (sawPostingToast && !state.posting)) {
        break;
      }
      await sleep(500);
    }
    await sleep(2500);
    return { ok: true, postUrl, text: cleanText };
  }

  async replyBatch(items, { delayMs = 1500 } = {}) {
    if (!Array.isArray(items) || !items.length) {
      return { sent: 0, failed: 0, results: [] };
    }
    if (this.isBusy) {
      if (Date.now() - this.busySince < 120000) {
        throw new Error('Chrome sedang mengirim balasan lain. Tunggu beberapa detik.');
      }
      this.isBusy = false;
    }

    this.isBusy = true;
    this.busySince = Date.now();
    this.abortRequested = false;
    let page = null;
    const results = [];
    let sent = 0;
    let failed = 0;

    try {
      const browser = await this.getOrCreateBrowser();
      page = await browser.newPage();
      await page.bringToFront();
      bringChromeToFront();

      for (let i = 0; i < items.length; i++) {
        if (this.abortRequested) break;
        const item = items[i];
        this.busySince = Date.now();
        try {
          await this._sendReplyOnPage(page, item.postUrl, item.replyText);
          sent++;
          results.push({ ...item, ok: true });
          if (delayMs > 0 && i < items.length - 1) {
            await sleep(delayMs);
          }
        } catch (err) {
          failed++;
          results.push({ ...item, ok: false, error: err.message });
          if (/belum login/i.test(err.message)) {
            break;
          }
        }
      }

      return { sent, failed, results };
    } finally {
      this.isBusy = false;
      if (page) {
        await page.close().catch(() => {});
      }
    }
  }

  async searchPosts({
    query,
    minPosts = 20,
    maxPosts = 30,
    searchDurationSec = 60,
    indonesiaOnly = true,
    maxAgeDays = 7,
    sortBy = 'recent_engaging',
  }) {
    const q = String(query || '').trim();
    if (!q) {
      throw new Error('Kata kunci pencarian tidak boleh kosong.');
    }
    if (this.isBusy) {
      if (Date.now() - this.busySince < 120000) {
        throw new Error('Chrome sedang sibuk. Tunggu beberapa detik.');
      }
      this.isBusy = false;
    }

    const targetMin = Math.max(1, Math.min(50, Number(minPosts) || 20));
    const targetMax = Math.max(targetMin, Number(maxPosts) || 30);
    const durationMs = Math.max(10, Math.min(180, Number(searchDurationSec) || 60)) * 1000;

    this.isBusy = true;
    this.busySince = Date.now();
    this.abortRequested = false;
    let page = null;
    try {
      const browser = await this.getOrCreateBrowser();
      page = await browser.newPage();
      await page.bringToFront();
      bringChromeToFront();

      const ownerUsername = (this.store.getSettings().threadsUsername || '').toLowerCase();
      const cutoffMs = maxAgeDays > 0 ? Date.now() - maxAgeDays * 86400 * 1000 : 0;
      const collectedMap = new Map();

      const extractPosts = async () =>
        page.evaluate(() => {
          const results = [];
          const seen = new Set();
          const postLinks = Array.from(document.querySelectorAll('a[href*="/post/"]'));

          const parseMetric = (str) => {
            if (!str) return 0;
            const s = str.trim().toLowerCase().replace(',', '.');
            if (s.endsWith('rb') || s.endsWith('k')) return Math.round(parseFloat(s) * 1000) || 0;
            if (s.endsWith('jt') || s.endsWith('m')) return Math.round(parseFloat(s) * 1000000) || 0;
            const n = parseInt(s.replace(/[^\d]/g, ''), 10);
            return Number.isFinite(n) ? n : 0;
          };

          for (const a of postLinks) {
            const href = a.getAttribute('href') || '';
            const match = href.match(/\/@([^/]+)\/post\/([A-Za-z0-9_-]+)/);
            if (!match) continue;
            const username = match[1];
            const postCode = match[2];
            const fullUrl = href.startsWith('http') ? href : `https://www.threads.com${href}`;
            if (seen.has(postCode)) continue;

            let container = a;
            for (let i = 0; i < 8 && container.parentElement; i++) {
              container = container.parentElement;
              if ((container.innerText || '').length > 40 && container.querySelectorAll('a[href*="/post/"]').length <= 3) {
                break;
              }
            }

            const timeEl = container.querySelector('time[datetime]');
            const datetime = timeEl ? timeEl.getAttribute('datetime') : null;
            const timeLabel = timeEl ? (timeEl.innerText || '').trim() : '';

            let likes = 0;
            let repliesCount = 0;
            const btns = Array.from(container.querySelectorAll('[role="button"], button'));
            for (const b of btns) {
              const title = b.querySelector('svg title')?.textContent?.trim() || '';
              const bText = (b.innerText || '').trim();
              if (/^(Suka|Like)$/i.test(title)) likes = parseMetric(bText);
              if (/^(Komentari|Comment|Reply|Balas)$/i.test(title)) repliesCount = parseMetric(bText);
            }

            const rawText = (container.innerText || '').trim();
            const lines = rawText
              .split('\n')
              .map((l) => l.trim())
              .filter(
                (l) =>
                  l &&
                  l !== username &&
                  !/^\d+(\s*(menit|jam|hari|minggu|detik|m|h|d|w))?$/i.test(l) &&
                  !/^(Terjemahkan|Translate|Ikuti|Follow|Balas|Reply)$/i.test(l)
              );

            const text = lines.join(' ').trim();
            if (!text || text.length < 10) continue;

            seen.add(postCode);
            results.push({
              id: postCode,
              username,
              text,
              permalink: fullUrl,
              timestamp: datetime || new Date().toISOString(),
              timeLabel,
              likes,
              repliesCount,
              engagementScore: likes + repliesCount * 2,
              source: 'chrome',
            });
          }
          return results;
        });

      const collectFromPage = async () => {
        const batch = await extractPosts();
        for (const p of batch) {
          if (ownerUsername && p.username.toLowerCase() === ownerUsername) continue;
          if (cutoffMs > 0 && p.timestamp) {
            const ts = new Date(p.timestamp).getTime();
            if (Number.isFinite(ts) && ts < cutoffMs) continue;
          }
          if (indonesiaOnly && !isLikelyIndonesian(p.text)) continue;
          const id = extractPostIdFromUrl(p.permalink) || p.id;
          if (!collectedMap.has(id)) {
            collectedMap.set(id, { ...p, id });
          }
        }
      };

      const searchDeadline = Date.now() + durationMs;
      const serpSequence =
        sortBy === 'recent' ? ['recent', 'default'] : ['default', 'recent'];

      for (const serpType of serpSequence) {
        if (this.abortRequested || collectedMap.size >= targetMin || Date.now() >= searchDeadline) break;

        const searchUrl = `https://www.threads.com/search?q=${encodeURIComponent(q)}&serp_type=${serpType}`;
        await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 35000 });
        await sleep(3000);
        await collectFromPage();

        // Deep-scroll loop until minPosts reached or time budget for this serpType expires
        let stagnantRounds = 0;
        while (!this.abortRequested && collectedMap.size < targetMin && Date.now() < searchDeadline && stagnantRounds < 4) {
          this.busySince = Date.now();
          const beforeSize = collectedMap.size;
          await page.evaluate(() => window.scrollBy(0, 1500));
          await sleep(2500);
          await collectFromPage();
          if (collectedMap.size === beforeSize) {
            stagnantRounds++;
          } else {
            stagnantRounds = 0;
          }
        }
      }

      let filtered = Array.from(collectedMap.values());

      // Sort by engagement and/or recency
      filtered.sort((a, b) => {
        if (sortBy === 'recent') {
          return new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime();
        }
        if (sortBy === 'engaging') {
          return (b.engagementScore || 0) - (a.engagementScore || 0);
        }
        const scoreDiff = (b.engagementScore || 0) - (a.engagementScore || 0);
        if (scoreDiff !== 0) return scoreDiff;
        return new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime();
      });

      return filtered.slice(0, targetMax);
    } finally {
      this.isBusy = false;
      if (page) {
        await page.close().catch(() => {});
      }
    }
  }
}

module.exports = { BrowserReplyService, findBrowserExecutable, saveDebugSnapshot };
