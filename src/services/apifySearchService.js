const ACTOR_ID = '2OT8K8RiEEWtaj2MW';
const ACTOR_RUN_TIMEOUT_SECS = 300;
const POLL_INTERVAL_MS = 3000;
const TERMINAL = new Set(['SUCCEEDED', 'FAILED', 'TIMED-OUT', 'ABORTED', 'ABORTING']);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractPostIdFromUrl(url) {
  if (!url) return '';
  const match = String(url).match(/\/post\/([A-Za-z0-9_-]+)/);
  return match ? match[1] : '';
}

const MALAYSIA_REGEX =
  /\b(nak|takde|korang|awak|kerja\s+kosong|temuduga|kwsp|epf|socso|perkeso|ringgit|myr|rm\s*\d+|malaysia|kuala\s+lumpur|selangor|johor|penang|pulau\s+pinang|perak|sabah|sarawak|melaka|kedah|kelantan|terengganu|pahang|negeri\s+sembilan|perlis|putrajaya|cyberjaya|semenyih|kajang|bangi|subang|petaling\s+jaya|shah\s+alam|ampang|cheras|klang|puchong|seremban|ipoh|kuching|kota\s+kinabalu)\b|(\+?601\d{8,9}|01[0-9]-\d{7,8})/i;

function isLikelyIndonesian(text) {
  if (!text) return false;
  return !MALAYSIA_REGEX.test(String(text));
}

function normalizeApifyItems(items, { indonesiaOnly = true } = {}) {
  if (!Array.isArray(items)) return [];
  const normalized = items
    .filter((item) => item && !item.is_summary && (item.text || item.post_text) && (item.url || item.post_url || item.link))
    .map((item, idx) => {
      const url = item.url || item.post_url || item.link || '';
      const rawUsername = item.author || item.username || item.author_username || 'user';
      const username = String(rawUsername).replace(/^@/, '');
      const id = String(item.post_id || item.id || extractPostIdFromUrl(url) || `apify_${Date.now()}_${idx}`);
      return {
        id,
        username,
        text: item.text || item.post_text || '',
        permalink: url,
        timestamp: item.date || item.published_at || item.timestamp || new Date().toISOString(),
        likes: Number(item.likes ?? item.like_count ?? 0),
        repliesCount: Number(item.replies ?? item.reply_count ?? 0),
        matchedKeywords: item.matched_keywords || item.keywords || [],
        source: 'apify',
      };
    });

  return indonesiaOnly ? normalized.filter((p) => isLikelyIndonesian(p.text)) : normalized;
}

class ApifySearchService {
  constructor(store) {
    this.store = store;
  }

  hasToken() {
    const s = this.store.getSettings();
    return Boolean(s.apifyToken && s.apifyToken.trim().length > 5);
  }

  async searchPosts({
    keywords,
    maxPostsPerKeyword = 15,
    matchMode = 'phrase',
    sinceDays = 7,
    includeReplies = false,
    indonesiaOnly = true,
  }) {
    const s = this.store.getSettings();
    const token = (s.apifyToken || '').trim();
    if (!token) {
      throw new Error('APIFY_TOKEN belum diisi. Masukkan token Apify Anda di Koneksi & Pengaturan.');
    }

    const kwList = Array.isArray(keywords)
      ? keywords.map((k) => String(k).trim()).filter(Boolean)
      : String(keywords || '')
          .split(',')
          .map((k) => k.trim())
          .filter(Boolean);

    if (!kwList.length) {
      throw new Error('Kata kunci pencarian tidak boleh kosong.');
    }

    const headers = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    };

    const input = {
      keywords: kwList.slice(0, 50),
      max_posts_per_keyword: String(maxPostsPerKeyword),
      match_mode: matchMode,
      since_days: String(sinceDays),
      include_replies: String(Boolean(includeReplies)),
    };

    // 1. Start Apify actor run
    const started = await fetch(
      `https://api.apify.com/v2/acts/${ACTOR_ID}/runs?timeout=${ACTOR_RUN_TIMEOUT_SECS}`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(30000),
      }
    );

    if (!started.ok) {
      const errBody = await started.json().catch(() => ({}));
      const msg = errBody?.error?.message || `Apify error (${started.status})`;
      throw new Error(msg);
    }

    const startData = await started.json();
    const runId = startData?.data?.id;
    let status = startData?.data?.status || 'READY';
    let datasetId = startData?.data?.defaultDatasetId;

    if (!runId) {
      throw new Error('Apify tidak mengembalikan run ID.');
    }

    // 2. Poll until terminal status (max 3 minutes)
    const deadline = Date.now() + 180000;
    while (!TERMINAL.has(status)) {
      if (Date.now() >= deadline) {
        throw new Error(`Pencarian Apify timeout (runId: ${runId}).`);
      }
      await sleep(POLL_INTERVAL_MS);
      const poll = await fetch(`https://api.apify.com/v2/actor-runs/${runId}`, {
        headers,
        signal: AbortSignal.timeout(20000),
      });
      if (!poll.ok) {
        throw new Error(`Gagal memeriksa status Apify (${poll.status}).`);
      }
      const pollData = await poll.json();
      status = pollData?.data?.status || status;
      datasetId = pollData?.data?.defaultDatasetId || datasetId;
    }

    if (status !== 'SUCCEEDED' || !datasetId) {
      throw new Error(`Apify run gagal dengan status: ${status}`);
    }

    // 3. Read dataset items
    const ds = await fetch(`https://api.apify.com/v2/datasets/${datasetId}/items?format=json`, {
      headers,
      signal: AbortSignal.timeout(20000),
    });
    if (!ds.ok) {
      throw new Error(`Gagal membaca dataset Apify (${ds.status}).`);
    }

    const items = await ds.json();
    return normalizeApifyItems(items, { indonesiaOnly });
  }
}

module.exports = { ApifySearchService, normalizeApifyItems, extractPostIdFromUrl, isLikelyIndonesian };
