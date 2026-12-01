const GRAPH_BASE = 'https://graph.threads.net/v1.0';
const GRAPH_ROOT = 'https://graph.threads.net';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizeThreadsText(text) {
  if (!text) return '';
  let clean = String(text)
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (clean.length > 500) {
    clean = clean.slice(0, 499) + '…';
  }
  return clean;
}

class ThreadsApiError extends Error {
  constructor(message, status = 500, details = null) {
    super(message);
    this.name = 'ThreadsApiError';
    this.status = status;
    this.details = details;
  }
}

class ThreadsApiService {
  constructor(store) {
    this.store = store;
  }

  isDemoMode() {
    const settings = this.store.getSettings();
    return Boolean(settings.demoMode || !settings.threadsAccessToken);
  }

  async request(url, options = {}) {
    const res = await fetch(url, options);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      const msg = data?.error?.message || `Threads API error (${res.status})`;
      throw new ThreadsApiError(msg, res.status, data.error || data);
    }
    return data;
  }

  async getProfile(accessTokenOverride) {
    const settings = this.store.getSettings();
    const token = accessTokenOverride || settings.threadsAccessToken;

    if (!token && this.isDemoMode()) {
      return {
        id: 'demo_user_001',
        username: settings.threadsUsername || 'akun_demo_threads',
        name: settings.threadsName || 'Akun Demo Threads',
        threads_profile_picture_url: '',
        demo: true,
      };
    }

    if (!token) {
      throw new ThreadsApiError('Threads Access Token belum diisi.', 400);
    }

    const url = `${GRAPH_BASE}/me?fields=id,username,name,threads_profile_picture_url&access_token=${encodeURIComponent(
      token
    )}`;
    return this.request(url);
  }

  async refreshAccessToken(accessTokenOverride) {
    const settings = this.store.getSettings();
    const token = accessTokenOverride || settings.threadsAccessToken;

    if (this.isDemoMode() && !accessTokenOverride) {
      return {
        access_token: 'demo_refreshed_token',
        token_type: 'bearer',
        expires_in: 5184000,
        demo: true,
      };
    }

    if (!token) {
      throw new ThreadsApiError('Threads Access Token belum diisi.', 400);
    }

    const url = `${GRAPH_ROOT}/refresh_access_token?grant_type=th_refresh_token&access_token=${encodeURIComponent(
      token
    )}`;
    const data = await this.request(url);
    if (data.access_token) {
      this.store.updateSettings({ threadsAccessToken: data.access_token });
      this.store.addLog('success', 'TOKEN_REFRESH', 'Berhasil memperpanjang masa berlaku Threads Access Token.');
    }
    return data;
  }

  async getUserThreads(limit = 10) {
    const settings = this.store.getSettings();

    if (this.isDemoMode()) {
      return this.store.getDemoThreads().slice(0, limit).map((t) => ({
        id: t.id,
        text: t.text,
        media_type: t.media_type,
        media_url: t.media_url,
        permalink: t.permalink,
        timestamp: t.timestamp,
        replyCount: (t.replies || []).length,
      }));
    }

    const userId = settings.threadsUserId || 'me';
    const url = `${GRAPH_BASE}/${encodeURIComponent(
      userId
    )}/threads?fields=id,text,media_type,media_url,permalink,timestamp,shortcode&limit=${limit}&access_token=${encodeURIComponent(
      settings.threadsAccessToken
    )}`;
    const data = await this.request(url);
    return data.data || [];
  }

  async getThreadReplies(threadId) {
    const settings = this.store.getSettings();

    if (this.isDemoMode()) {
      const thread = this.store.getDemoThreads().find((t) => t.id === threadId);
      return thread ? thread.replies || [] : [];
    }

    const url = `${GRAPH_BASE}/${encodeURIComponent(
      threadId
    )}/replies?fields=id,text,username,timestamp,permalink,has_replies,is_reply,hide_status&access_token=${encodeURIComponent(
      settings.threadsAccessToken
    )}`;
    const data = await this.request(url);
    return data.data || [];
  }

  async keywordSearch({ query, searchType = 'RECENT', searchMode = 'KEYWORD', limit = 10 }) {
    const settings = this.store.getSettings();
    const q = String(query || '').trim();
    if (!q) {
      throw new ThreadsApiError('Kata kunci pencarian tidak boleh kosong.', 400);
    }

    if (this.isDemoMode()) {
      const lower = q.toLowerCase();
      return this.store
        .getDemoPublicPosts()
        .filter((p) => (p.text || '').toLowerCase().includes(lower))
        .slice(0, limit);
    }

    const url = `${GRAPH_BASE}/keyword_search?q=${encodeURIComponent(
      q
    )}&search_type=${encodeURIComponent(searchType)}&search_mode=${encodeURIComponent(
      searchMode
    )}&fields=id,text,media_type,permalink,timestamp,username&limit=${limit}&access_token=${encodeURIComponent(
      settings.threadsAccessToken
    )}`;
    const data = await this.request(url);
    return data.data || [];
  }

  async publishReply({ replyToId, text, threadId }) {
    const settings = this.store.getSettings();
    const cleanText = sanitizeThreadsText(text);
    if (!cleanText) {
      throw new ThreadsApiError('Teks balasan tidak boleh kosong.', 400);
    }

    if (this.isDemoMode()) {
      const targetThreadId =
        threadId ||
        (this.store.getDemoThreads().find((t) => (t.replies || []).some((r) => r.id === replyToId)) || {}).id ||
        this.store.getDemoThreads()[0]?.id;
      const created = this.store.addDemoReplyFromOwner(targetThreadId, replyToId, cleanText);
      return { id: created?.id || `demo_reply_${Date.now()}`, text: cleanText, demo: true };
    }

    const userId = settings.threadsUserId || 'me';
    const token = settings.threadsAccessToken;

    // Step 1: Create reply container
    const createParams = new URLSearchParams({
      media_type: 'TEXT',
      text: cleanText,
      reply_to_id: replyToId,
      access_token: token,
    });
    const container = await this.request(`${GRAPH_BASE}/${encodeURIComponent(userId)}/threads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: createParams.toString(),
    });

    // Brief wait before publishing container (Threads recommends waiting for processing)
    await sleep(2500);

    // Step 2: Publish container with retry if still processing
    const publishParams = new URLSearchParams({
      creation_id: container.id,
      access_token: token,
    });

    let lastErr = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const published = await this.request(
          `${GRAPH_BASE}/${encodeURIComponent(userId)}/threads_publish`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: publishParams.toString(),
          }
        );
        return { id: published.id, text: cleanText, creationId: container.id };
      } catch (err) {
        lastErr = err;
        if (attempt < 3) {
          await sleep(4000);
        }
      }
    }
    throw lastErr;
  }

  async publishPost({ text, imageUrl }) {
    const settings = this.store.getSettings();
    const cleanText = sanitizeThreadsText(text);
    if (!cleanText) {
      throw new ThreadsApiError('Teks postingan tidak boleh kosong.', 400);
    }

    if (this.isDemoMode()) {
      const post = this.store.addDemoPost(cleanText, imageUrl ? 'IMAGE' : 'TEXT', imageUrl);
      return { id: post.id, text: cleanText, permalink: post.permalink, demo: true };
    }

    const userId = settings.threadsUserId || 'me';
    const token = settings.threadsAccessToken;

    const createParams = new URLSearchParams({
      media_type: imageUrl ? 'IMAGE' : 'TEXT',
      text: cleanText,
      access_token: token,
    });
    if (imageUrl) {
      createParams.append('image_url', imageUrl);
    }

    const container = await this.request(`${GRAPH_BASE}/${encodeURIComponent(userId)}/threads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: createParams.toString(),
    });

    await sleep(imageUrl ? 5000 : 2500);

    const publishParams = new URLSearchParams({
      creation_id: container.id,
      access_token: token,
    });
    const published = await this.request(
      `${GRAPH_BASE}/${encodeURIComponent(userId)}/threads_publish`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: publishParams.toString(),
      }
    );
    return { id: published.id, text: cleanText, creationId: container.id };
  }

  // Terbitkan cerita bersambung: bagian 1 sebagai postingan, bagian berikutnya
  // sebagai balasan ke bagian sebelumnya (thread berantai milik sendiri).
  async publishThreadChain({ parts, imageUrl, delayMs = 3000 }) {
    const cleanParts = (Array.isArray(parts) ? parts : [])
      .map((t) => sanitizeThreadsText(t))
      .filter(Boolean);
    if (!cleanParts.length) {
      throw new ThreadsApiError('Isi thread tidak boleh kosong.', 400);
    }

    const first = await this.publishPost({ text: cleanParts[0], imageUrl });
    const published = [{ id: first.id, text: cleanParts[0], permalink: first.permalink || '' }];

    let previousId = first.id;
    for (let i = 1; i < cleanParts.length; i++) {
      if (delayMs > 0) await sleep(this.isDemoMode() ? 0 : delayMs);
      try {
        let reply;
        if (this.isDemoMode()) {
          const created = this.store.addDemoReplyFromOwner(first.id, previousId, cleanParts[i]);
          reply = { id: created?.id || `demo_reply_${Date.now()}_${i}`, demo: true };
        } else {
          reply = await this.publishReply({ replyToId: previousId, text: cleanParts[i] });
        }
        published.push({ id: reply.id, text: cleanParts[i] });
        previousId = reply.id;
      } catch (err) {
        err.partialPublished = published;
        err.failedPart = i + 1;
        throw err;
      }
    }
    return { rootId: first.id, count: published.length, parts: published, demo: Boolean(first.demo) };
  }

  async getPublishingLimit() {
    const settings = this.store.getSettings();
    if (this.isDemoMode()) {
      const repliedCount = Object.keys(this.store.getRepliedMap() || {}).length;
      return {
        quota_usage: this.store.getDemoThreads().length,
        config: { quota_total: 250 },
        reply_quota_usage: repliedCount,
        reply_config: { quota_total: 1000 },
        demo: true,
      };
    }

    const userId = settings.threadsUserId || 'me';
    const url = `${GRAPH_BASE}/${encodeURIComponent(
      userId
    )}/threads_publishing_limit?fields=quota_usage,config,reply_quota_usage,reply_config&access_token=${encodeURIComponent(
      settings.threadsAccessToken
    )}`;
    const res = await this.request(url);
    return res.data?.[0] || res;
  }

  async exchangeOAuthCode({ appId, appSecret, redirectUri, code }) {
    // 1. Exchange code for short-lived token
    const shortParams = new URLSearchParams({
      client_id: appId,
      client_secret: appSecret,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
      code,
    });
    const shortData = await this.request(`${GRAPH_ROOT}/oauth/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: shortParams.toString(),
    });

    // 2. Exchange short-lived token for 60-day long-lived token
    const longUrl = `${GRAPH_ROOT}/access_token?grant_type=th_exchange_token&client_secret=${encodeURIComponent(
      appSecret
    )}&access_token=${encodeURIComponent(shortData.access_token)}`;
    const longData = await this.request(longUrl);

    return {
      accessToken: longData.access_token || shortData.access_token,
      userId: String(shortData.user_id || ''),
      expiresIn: longData.expires_in,
    };
  }
}

module.exports = { ThreadsApiService, ThreadsApiError, sanitizeThreadsText };
