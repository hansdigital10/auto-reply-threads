const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

const TAB_META = {
  dashboard: ['Dashboard', 'Pantau status auto-reply dan aktivitas akun Threads Anda.'],
  inbox: ['Inbox & Komentar', 'Lihat postingan Threads dan balas komentar secara otomatis atau manual.'],
  outreach: ['Cari & Balas Orang', 'Cari postingan publik berdasarkan kata kunci (mis. susah cari kerja) dan balas otomatis.'],
  rules: ['Aturan & AI', 'Atur kata kunci auto-reply, persona AI Gemini, dan uji balasan.'],
  autopost: ['Auto-Post AI', 'Buat & terbitkan postingan Threads dengan analisis Gemini AI (tanpa Telegram).'],
  settings: ['Koneksi & Pengaturan', 'Hubungkan akun Threads Anda dan atur Gemini API Key.'],
};

let currentState = { workerActive: false, demoMode: true };
const ACCOUNT_TYPE_LABEL = { cv: 'Jasa CV', affiliate: 'Affiliate', custom: 'Lainnya' };

function showToast(msg, isError = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.toggle('error', isError);
  el.classList.remove('hidden');
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.add('hidden'), 3500);
}

async function api(url, options = {}) {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `Request gagal (${res.status})`);
  }
  return data;
}

function formatTime(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    day: '2-digit',
    month: 'short',
  });
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Navigation
$$('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab;
    $$('.nav-btn').forEach((b) => b.classList.remove('active'));
    $$('.tab-panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    $(`#tab-${tab}`).classList.add('active');
    $('#pageTitle').textContent = TAB_META[tab][0];
    $('#pageSubtitle').textContent = TAB_META[tab][1];

    if (tab === 'inbox') loadInbox();
    if (tab === 'outreach') loadOutreach();
    if (tab === 'rules') loadRules();
    if (tab === 'settings') loadSettings();
  });
});

async function loadStatus() {
  try {
    const data = await api('/api/status');
    const { worker, account, stats } = data;
    currentState = { workerActive: worker.workerActive, demoMode: account.demoMode };

    $('#sidebarUsername').textContent = account.username ? `@${account.username}` : 'Belum Terhubung';
    $('#sidebarMode').textContent = account.demoMode ? 'Mode Demo / Sandbox' : 'Akun Threads Aktif';
    const dot = $('#accountBadge .dot');
    dot.className = `dot ${account.demoMode ? 'dot-demo' : 'dot-live'}`;

    $('#statWorker').textContent = worker.workerActive ? 'Aktif' : 'Berhenti';
    $('#statInterval').textContent = `Interval: ${worker.pollIntervalSeconds} detik`;
    $('#statReplied').textContent = stats.totalReplied;
    $('#statRules').textContent = `${stats.activeRules} / ${stats.totalRules}`;

    renderAccounts(data.accounts || [], data.activeAccount);
    const oq = data.outreachQuota;
    if (oq) {
      $('#statOutreach').textContent = oq.enabled ? `${oq.used} / ${oq.limit}` : 'Nonaktif';
      $('#statAccountType').textContent = `Jenis akun: ${ACCOUNT_TYPE_LABEL[data.activeAccount?.type] || '-'}`;
    }

    if (stats.quota) {
      const used = stats.quota.reply_quota_usage ?? 0;
      const total = stats.quota.reply_config?.quota_total ?? 1000;
      $('#statQuota').textContent = `${used} / ${total}`;
    }

    $('#statGemini').textContent = account.hasGeminiKey
      ? `Gemini AI: ${account.geminiModel}`
      : 'Gemini AI: Mode Fallback Lokal';

    const toggleBtn = $('#btnToggleWorker');
    toggleBtn.textContent = worker.workerActive ? 'Hentikan Auto-Reply' : 'Aktifkan Auto-Reply';
    toggleBtn.className = `btn ${worker.workerActive ? 'btn-danger' : 'btn-primary'}`;
  } catch (err) {
    console.error(err);
  }
}

async function loadLogs() {
  try {
    const data = await api('/api/logs?limit=40');
    const container = $('#logsContainer');
    if (!data.logs.length) {
      container.innerHTML = '<p class="muted">Belum ada aktivitas tercatat.</p>';
      return;
    }
    container.innerHTML = data.logs
      .map(
        (l) => `
      <div class="log-item ${escapeHtml(l.type)}">
        <div>
          ${l.account ? `<span class="log-account">@${escapeHtml(l.account)}</span>` : ''}<strong>[${escapeHtml(l.action)}]</strong> ${escapeHtml(l.message)}
        </div>
        <span class="log-time">${formatTime(l.timestamp)}</span>
      </div>`
      )
      .join('');
  } catch (err) {
    console.error(err);
  }
}

async function loadInbox() {
  const container = $('#inboxContainer');
  container.innerHTML = '<p class="muted">Memuat postingan &amp; komentar...</p>';
  try {
    const data = await api('/api/threads');
    const demoBox = $('#demoCommentBox');
    demoBox.classList.toggle('hidden', !data.demoMode);

    if (data.demoMode && data.threads.length) {
      $('#demoThreadSelect').innerHTML = data.threads
        .map((t) => `<option value="${escapeHtml(t.id)}">${escapeHtml((t.text || '').slice(0, 45))}...</option>`)
        .join('');
    }

    if (!data.threads.length) {
      container.innerHTML = '<p class="muted">Belum ada postingan Threads ditemukan.</p>';
      return;
    }

    container.innerHTML = data.threads
      .map(
        (t) => `
      <div class="thread-card">
        <p class="thread-text">${escapeHtml(t.text || '(Media Post)')}</p>
        <small class="muted">${formatTime(t.timestamp)} • ${(t.replies || []).length} komentar</small>
        ${(t.replies || [])
          .map(
            (r) => `
          <div class="reply-item">
            <div class="reply-head">
              <strong>@${escapeHtml(r.username || 'user')}</strong>
              <span class="badge ${r.alreadyReplied ? 'badge-success' : 'badge-warning'}">
                ${r.alreadyReplied ? 'Sudah Dibalas' : 'Belum Dibalas'}
              </span>
            </div>
            <div>${escapeHtml(r.text)}</div>
            ${
              r.repliedInfo
                ? `<div class="muted" style="margin-top:6px;font-size:12px;">Balasan terkirim (${escapeHtml(
                    r.repliedInfo.ruleName
                  )}): "${escapeHtml(r.repliedInfo.replyText)}"</div>`
                : `<div class="reply-actions">
                    <input type="text" id="replyInput-${escapeHtml(r.id)}" placeholder="Tulis balasan manual..." />
                    <button class="btn btn-secondary btn-sm" onclick="sendManualReply('${escapeHtml(
                      t.id
                    )}', '${escapeHtml(r.id)}', '${escapeHtml(r.username)}', '${escapeHtml(
                    r.text
                  )}', '${escapeHtml(t.text || '')}', false)">Kirim</button>
                    <button class="btn btn-primary btn-sm" onclick="sendManualReply('${escapeHtml(
                      t.id
                    )}', '${escapeHtml(r.id)}', '${escapeHtml(r.username)}', '${escapeHtml(
                    r.text
                  )}', '${escapeHtml(t.text || '')}', true)">Balas AI</button>
                  </div>`
            }
          </div>`
          )
          .join('')}
      </div>`
      )
      .join('');
  } catch (err) {
    container.innerHTML = `<p class="muted">Gagal memuat inbox: ${escapeHtml(err.message)}</p>`;
  }
}

window.sendManualReply = async (threadId, replyToId, username, commentText, postText, useAi) => {
  try {
    const input = $(`#replyInput-${replyToId}`);
    const text = input ? input.value.trim() : '';
    if (!useAi && !text) {
      return showToast('Tulis teks balasan atau klik Balas AI.', true);
    }
    await api(`/api/threads/${encodeURIComponent(threadId)}/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        replyToId,
        text,
        useAi,
        postText,
        commentText,
        commentUsername: username,
      }),
    });
    showToast('Balasan berhasil dikirim!');
    await Promise.all([loadInbox(), loadStatus(), loadLogs()]);
  } catch (err) {
    showToast(err.message, true);
  }
};

async function loadRules() {
  try {
    const [rulesData, settingsData] = await Promise.all([api('/api/rules'), api('/api/settings')]);
    $('#aiFallbackToggle').checked = Boolean(settingsData.settings.aiFallbackEnabled);
    $('#aiSystemPrompt').value = settingsData.settings.aiSystemPrompt || '';

    const list = $('#rulesList');
    if (!rulesData.rules.length) {
      list.innerHTML = '<p class="muted">Belum ada aturan keyword.</p>';
      return;
    }

    list.innerHTML = rulesData.rules
      .map(
        (r) => `
      <div class="rule-item">
        <div>
          <strong>${escapeHtml(r.name)}</strong>
          <span class="badge">${escapeHtml(r.mode)} • ${escapeHtml(r.matchType)}</span>
          <div class="muted" style="font-size:12px;">Keywords: ${escapeHtml((r.keywords || []).join(', '))}</div>
          <div class="muted" style="font-size:12px;">Balasan: ${escapeHtml(r.replyTemplate || '(Otomatis AI)')}</div>
        </div>
        <div class="btn-row">
          <button class="btn btn-secondary btn-sm" onclick="toggleRule('${escapeHtml(r.id)}', ${!r.enabled})">
            ${r.enabled ? 'Nonaktifkan' : 'Aktifkan'}
          </button>
          <button class="btn btn-danger btn-sm" onclick="deleteRule('${escapeHtml(r.id)}')">Hapus</button>
        </div>
      </div>`
      )
      .join('');
  } catch (err) {
    showToast(err.message, true);
  }
}

window.toggleRule = async (id, enabled) => {
  try {
    await api(`/api/rules/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
    loadRules();
    loadStatus();
  } catch (err) {
    showToast(err.message, true);
  }
};

window.deleteRule = async (id) => {
  try {
    await api(`/api/rules/${id}`, { method: 'DELETE' });
    showToast('Aturan dihapus.');
    loadRules();
    loadStatus();
  } catch (err) {
    showToast(err.message, true);
  }
};

async function loadSettings() {
  try {
    const { settings } = await api('/api/settings');
    $('#tokenStatusBadge').textContent = settings.hasThreadsToken
      ? `Tersimpan (${settings.threadsAccessTokenMasked})`
      : 'Belum ada';
    $('#geminiStatusBadge').textContent = settings.hasGeminiApiKey
      ? `Tersimpan (${settings.geminiApiKeyMasked})`
      : 'Belum ada';
    $('#apifyStatusBadge').textContent = settings.hasApifyToken
      ? `Tersimpan (${settings.apifyTokenMasked})`
      : 'Belum ada';
    $('#setAppId').value = settings.threadsAppId || '';
    $('#setGeminiModel').value = settings.geminiModel || 'gemini-3.8-flash';
    if ($('#setOllamaUrl')) $('#setOllamaUrl').value = settings.ollamaUrl || 'http://localhost:11434';
    if ($('#setOllamaModel')) $('#setOllamaModel').value = settings.ollamaModel || 'qwen2.5:1.5b';
    if ($('#setAiProvider')) $('#setAiProvider').value = settings.aiProvider || 'auto';
    if ($('#postProvider')) $('#postProvider').value = settings.aiProvider === 'gemini' ? 'gemini' : 'ollama';
    if ($('#storyProvider')) $('#storyProvider').value = settings.aiProvider === 'gemini' ? 'gemini' : 'ollama';
    api('/api/ollama/status')
      .then((ol) => {
        const badge = $('#ollamaStatusBadge');
        if (!badge) return;
        if (ol.connected) {
          badge.textContent = `✓ Terhubung (${(ol.models || []).join(', ') || ol.activeModel})`;
          badge.className = 'badge badge-success';
        } else {
          badge.textContent = 'Tidak aktif';
          badge.className = 'badge badge-warning';
        }
      })
      .catch(() => {});
    $('#setPollInterval').value = settings.pollIntervalSeconds || 60;
    $('#setMaxReplies').value = settings.maxRepliesPerRun || 10;
    $('#setDemoMode').checked = Boolean(settings.demoMode);
    $('#setDryRun').checked = Boolean(settings.dryRun);
    $('#postCustomPrompt').value = settings.autoPostPrompt || '';
    $('#setOfferText').value = settings.offerText || '';
    $('#setOutreachPrompt').value = settings.outreachPrompt || '';
    $('#setMaxOutreachPerDay').value = settings.maxOutreachPerDay ?? 0;
    $('#setOutreachDelay').value = settings.outreachDelaySeconds ?? 45;
    $('#setOutreachCooldown').value = settings.outreachCooldownDays ?? 14;
  } catch (err) {
    showToast(err.message, true);
  }
}

// Event Listeners
$('#btnScanNow').addEventListener('click', async () => {
  const btn = $('#btnScanNow');
  btn.disabled = true;
  btn.textContent = 'Memindai...';
  try {
    const res = await api('/api/worker/scan-now', { method: 'POST' });
    const s = res.summary;
    showToast(`Scan selesai: ${s.replied} komentar dibalas, ${s.skipped} dilewati.`);
    await Promise.all([loadStatus(), loadLogs()]);
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Scan & Balas Sekarang';
  }
});

$('#btnStopScan').addEventListener('click', async () => {
  try {
    await api('/api/worker/stop', { method: 'POST' });
    const scanBtn = $('#btnScanNow');
    scanBtn.disabled = false;
    scanBtn.textContent = 'Scan & Balas Sekarang';
    showToast('Scan & Worker dihentikan.');
    await Promise.all([loadStatus(), loadLogs()]);
  } catch (err) {
    showToast(err.message, true);
  }
});

$('#btnToggleWorker').addEventListener('click', async () => {
  try {
    const endpoint = currentState.workerActive ? '/api/worker/stop' : '/api/worker/start';
    await api(endpoint, { method: 'POST' });
    showToast(currentState.workerActive ? 'Worker dihentikan.' : 'Worker auto-reply aktif!');
    await Promise.all([loadStatus(), loadLogs()]);
  } catch (err) {
    showToast(err.message, true);
  }
});

$('#btnClearLogs').addEventListener('click', async () => {
  await api('/api/logs', { method: 'DELETE' });
  loadLogs();
});

$('#btnRefreshInbox').addEventListener('click', loadInbox);

$('#btnAddDemoComment').addEventListener('click', async () => {
  try {
    const threadId = $('#demoThreadSelect').value;
    const username = $('#demoUsername').value.trim() || 'netizen_baru';
    const text = $('#demoCommentText').value.trim();
    if (!text) return showToast('Tulis isi komentar simulasi.', true);

    await api('/api/demo/comment', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ threadId, username, text }),
    });
    $('#demoCommentText').value = '';
    showToast('Komentar simulasi ditambahkan!');
    loadInbox();
    loadLogs();
  } catch (err) {
    showToast(err.message, true);
  }
});

$('#ruleForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/rules', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: $('#ruleName').value,
        keywords: $('#ruleKeywords').value,
        matchType: $('#ruleMatchType').value,
        mode: $('#ruleMode').value,
        replyTemplate: $('#ruleTemplate').value,
      }),
    });
    $('#ruleForm').reset();
    showToast('Aturan baru berhasil disimpan!');
    loadRules();
    loadStatus();
  } catch (err) {
    showToast(err.message, true);
  }
});

$('#btnSimulate').addEventListener('click', async () => {
  try {
    const res = await api('/api/simulate-reply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        postText: $('#simPostText').value,
        commentUsername: $('#simUsername').value,
        commentText: $('#simCommentText').value,
      }),
    });
    const box = $('#simResult');
    box.classList.remove('hidden');
    if (!res.replyText) {
      box.innerHTML = `<strong>Tidak dibalas:</strong> ${escapeHtml(res.reason)}`;
    } else {
      box.innerHTML = `
        <div><strong>Aturan Cocok:</strong> ${escapeHtml(res.ruleName)} (${escapeHtml(res.source)})</div>
        <div style="margin-top:6px;"><strong>Hasil Balasan:</strong><br/>${escapeHtml(res.replyText)}</div>
      `;
    }
  } catch (err) {
    showToast(err.message, true);
  }
});

$('#btnSaveAiPrompt').addEventListener('click', async () => {
  try {
    await api('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        aiFallbackEnabled: $('#aiFallbackToggle').checked,
        aiSystemPrompt: $('#aiSystemPrompt').value,
      }),
    });
    showToast('Pengaturan AI disimpan!');
  } catch (err) {
    showToast(err.message, true);
  }
});

$('#autoPostForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#btnGeneratePost');
  btn.disabled = true;
  btn.textContent = 'Membuat caption...';
  try {
    const formData = new FormData();
    const file = $('#postImageFile').files[0];
    if (file) formData.append('image', file);
    formData.append('topic', $('#postTopic').value);
    formData.append('customPrompt', $('#postCustomPrompt').value);
    if ($('#postProvider')) formData.append('provider', $('#postProvider').value);

    const res = await fetch('/api/autopost/generate', { method: 'POST', body: formData });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Gagal generate caption');

    $('#postPreviewText').value = data.text;
    $('#postCharCount').textContent = `${data.text.length} / 500 karakter`;
    showToast(`Caption dibuat (${data.source})!`);
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Generate Caption AI';
  }
});

$('#postPreviewText').addEventListener('input', () => {
  $('#postCharCount').textContent = `${$('#postPreviewText').value.length} / 500 karakter`;
});

$('#btnPublishPost').addEventListener('click', async () => {
  try {
    const text = $('#postPreviewText').value.trim();
    const imageUrl = $('#postImageUrl').value.trim();
    if (!text) return showToast('Teks postingan masih kosong.', true);

    await api('/api/autopost/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, imageUrl }),
    });
    showToast('Postingan berhasil diterbitkan ke Threads!');
    loadStatus();
    loadLogs();
  } catch (err) {
    showToast(err.message, true);
  }
});

$('#btnVerifyAccount').addEventListener('click', async () => {
  try {
    const token = $('#setThreadsToken').value.trim();
    const res = await api('/api/account/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ threadsAccessToken: token || undefined }),
    });
    $('#setThreadsToken').value = '';
    showToast(`Akun @${res.profile.username} berhasil terhubung!`);
    loadStatus();
    loadSettings();
  } catch (err) {
    showToast(err.message, true);
  }
});

$('#btnRefreshToken').addEventListener('click', async () => {
  try {
    await api('/api/account/refresh-token', { method: 'POST' });
    showToast('Token berhasil diperpanjang!');
  } catch (err) {
    showToast(err.message, true);
  }
});

$('#btnOAuthConnect').addEventListener('click', async () => {
  try {
    await api('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        threadsAppId: $('#setAppId').value.trim(),
        threadsAppSecret: $('#setAppSecret').value.trim(),
      }),
    });
    const res = await api('/api/oauth/url');
    window.open(res.authUrl, '_blank');
  } catch (err) {
    showToast(err.message, true);
  }
});

$('#btnSaveSettings').addEventListener('click', async () => {
  try {
    await api('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        geminiApiKey: $('#setGeminiKey').value.trim() || undefined,
        apifyToken: $('#setApifyToken').value.trim() || undefined,
        geminiModel: $('#setGeminiModel').value,
        ollamaUrl: $('#setOllamaUrl')?.value.trim() || 'http://localhost:11434',
        ollamaModel: $('#setOllamaModel')?.value.trim() || 'qwen2.5:1.5b',
        aiProvider: $('#setAiProvider')?.value || 'auto',
        pollIntervalSeconds: Number($('#setPollInterval').value) || 60,
        maxRepliesPerRun: Number($('#setMaxReplies').value) || 10,
        demoMode: $('#setDemoMode').checked,
        dryRun: $('#setDryRun').checked,
      }),
    });
    $('#setGeminiKey').value = '';
    $('#setApifyToken').value = '';
    showToast('Semua pengaturan berhasil disimpan!');
    loadStatus();
    loadSettings();
  } catch (err) {
    showToast(err.message, true);
  }
});

// Initial load & auto-refresh dashboard every 10s
async function loadOutreach() {
  try {
    const [sData, rData, bData] = await Promise.all([
      api('/api/settings'),
      api('/api/search-rules'),
      api('/api/browser/status'),
    ]);
    $('#outreachEnabledToggle').checked = Boolean(sData.settings.keywordSearchEnabled);
    $('#outreachMaxReplies').value = sData.settings.maxPublicRepliesPerRun || 5;
    $('#apifySearchNotice').innerHTML = sData.settings.hasApifyToken
      ? '<span style="color:var(--success);">✓ Apify Token aktif</span> — pencarian menggunakan Mamba Labs (<code>2OT8K8RiEEWtaj2MW</code>).'
      : 'Apify Token belum diisi. Isi <strong>Apify API Token</strong> di tab <strong>Koneksi &amp; Pengaturan</strong> untuk mencari postingan publik tanpa Meta App Review.';
    const bBadge = $('#browserStatusBadge');
    if (bBadge) {
      if (!bData.available) {
        bBadge.textContent = 'Edge/Chrome tidak ditemukan';
        bBadge.className = 'badge badge-warning';
      } else if (bData.profileInitialized) {
        bBadge.textContent = '✓ Sesi Browser Siap (Sudah Pernah Login)';
        bBadge.className = 'badge badge-success';
      } else {
        bBadge.textContent = 'Belum Login Browser';
        bBadge.className = 'badge badge-warning';
      }
    }

    const list = $('#searchRulesList');
    if (!rData.rules.length) {
      list.innerHTML = '<p class="muted">Belum ada target pencarian.</p>';
      return;
    }

    list.innerHTML = rData.rules
      .map(
        (r) => `
      <div class="rule-item">
        <div>
          <strong>${escapeHtml(r.name)}</strong>
          <span class="badge">${escapeHtml(r.mode)}</span>
          <div class="muted" style="font-size:12px;">Kata kunci: ${escapeHtml((r.keywords || []).join(', '))}</div>
          <div class="muted" style="font-size:12px;">Balasan: ${escapeHtml(r.replyTemplate || '(Otomatis AI)')}</div>
        </div>
        <div class="btn-row">
          <button class="btn btn-secondary btn-sm" onclick="toggleSearchRule('${escapeHtml(r.id)}', ${!r.enabled})">
            ${r.enabled ? 'Nonaktifkan' : 'Aktifkan'}
          </button>
          <button class="btn btn-danger btn-sm" onclick="deleteSearchRule('${escapeHtml(r.id)}')">Hapus</button>
        </div>
      </div>`
      )
      .join('');
  } catch (err) {
    showToast(err.message, true);
  }
}

window.toggleSearchRule = async (id, enabled) => {
  try {
    await api(`/api/search-rules/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
    loadOutreach();
  } catch (err) {
    showToast(err.message, true);
  }
};

window.deleteSearchRule = async (id) => {
  try {
    await api(`/api/search-rules/${id}`, { method: 'DELETE' });
    showToast('Target pencarian dihapus.');
    loadOutreach();
  } catch (err) {
    showToast(err.message, true);
  }
};

$('#btnSaveOutreachConfig').addEventListener('click', async () => {
  try {
    await api('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        keywordSearchEnabled: $('#outreachEnabledToggle').checked,
        maxPublicRepliesPerRun: Number($('#outreachMaxReplies').value) || 5,
      }),
    });
    showToast('Pengaturan outreach disimpan!');
  } catch (err) {
    showToast(err.message, true);
  }
});

$('#searchRuleForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/search-rules', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: $('#sRuleName').value,
        keywords: $('#sRuleKeywords').value,
        mode: $('#sRuleMode').value,
        replyTemplate: $('#sRuleTemplate').value,
      }),
    });
    $('#searchRuleForm').reset();
    showToast('Target pencarian baru disimpan!');
    loadOutreach();
  } catch (err) {
    showToast(err.message, true);
  }
});

window.draftOutreachAi = async (postId, username, postText) => {
  try {
    const input = $(`#replyInput-${postId}`);
    if (input) input.value = 'Sedang membuat balasan AI...';
    const res = await api('/api/outreach/draft-reply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ postText, username }),
    });
    if (input) input.value = res.replyText;
    showToast(`Draft AI dibuat (${res.source})!`);
  } catch (err) {
    showToast(err.message, true);
  }
};

window.sendOutreachReply = async (postId, postUrl, username, postText, useAi) => {
  try {
    const input = $(`#replyInput-${postId}`);
    const text = input ? input.value.trim() : '';
    if (!useAi && !text) {
      return showToast('Tulis teks balasan atau klik Balas Langsung (AI).', true);
    }
    showToast('Mengirim balasan langsung ke Threads...');
    const res = await api('/api/outreach/reply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        postId,
        postUrl,
        username,
        postText,
        text,
        useAi,
      }),
    });
    showToast(`Balasan terkirim: "${res.replyText.slice(0, 45)}..."`);
    loadLogs();
    loadStatus();
  } catch (err) {
    showToast(err.message, true);
  }
};

$('#btnBrowserLogin').addEventListener('click', async () => {
  try {
    const res = await api('/api/browser/login', { method: 'POST' });
    showToast(res.message);
    loadOutreach();
  } catch (err) {
    showToast(err.message, true);
  }
});

let lastSearchPosts = [];

$('#btnBatchReply').addEventListener('click', async () => {
  const unreplied = lastSearchPosts.filter((p) => !p.alreadyReplied);
  if (!unreplied.length) {
    return showToast('Semua postingan di hasil ini sudah dibalas.', true);
  }
  const btn = $('#btnBatchReply');
  btn.disabled = true;
  btn.textContent = `Membalas ${unreplied.length} postingan...`;
  try {
    const res = await api('/api/outreach/reply-batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ posts: unreplied, maxCount: 15, useAi: true }),
    });
    showToast(`Balas massal selesai: ${res.sent} terkirim, ${res.failed} gagal.`);
    const resultMap = new Map(res.results.map((r) => [r.postId, r]));
    lastSearchPosts = lastSearchPosts.map((p) => {
      const r = resultMap.get(p.id);
      if (r && r.ok) {
        return { ...p, alreadyReplied: true, repliedInfo: { replyText: r.replyText } };
      }
      return p;
    });
    renderSearchPosts(lastSearchPosts, $('#searchProvider')?.value || 'chrome');
    loadLogs();
    loadStatus();
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Balas Semua Hasil (AI)';
  }
});

function renderSearchPosts(posts, providerLabel) {
  const box = $('#searchPostsResult');
  const bar = $('#batchActionBar');
  const unrepliedCount = posts.filter((p) => !p.alreadyReplied).length;
  if (bar) {
    bar.classList.toggle('hidden', !posts.length);
    $('#searchCountLabel').textContent = `${posts.length} ditemukan (${unrepliedCount} belum dibalas)`;
  }
  if (!posts.length) {
    box.innerHTML = '<p class="muted">Tidak ada postingan ditemukan untuk kata kunci ini.</p>';
    return;
  }
  box.innerHTML = posts
    .map(
      (p) => `
    <div class="reply-item">
      <div class="reply-head">
        <strong>@${escapeHtml(p.username || 'publik')}</strong>
        <span class="badge ${p.alreadyReplied ? 'badge-success' : 'badge-warning'}">
          ${p.alreadyReplied ? 'Sudah Dibalas' : escapeHtml(providerLabel || 'publik')}
        </span>
      </div>
      <div>${escapeHtml(p.text || '')}</div>
      <div class="muted" style="font-size:11px;margin-top:4px;">
        ${p.timeLabel ? `🕒 ${escapeHtml(p.timeLabel)} • ` : ''}
        ${p.likes !== undefined ? `❤️ ${p.likes} • 💬 ${p.repliesCount ?? 0} • ` : ''}
        ${p.permalink ? `<a href="${escapeHtml(p.permalink)}" target="_blank" style="color:var(--primary);">Buka di Threads ↗</a>` : ''}
      </div>
      ${
        p.repliedInfo
          ? `<div class="muted" style="margin-top:6px;font-size:12px;">Balasan terkirim: "${escapeHtml(p.repliedInfo.replyText)}"</div>`
          : `<div class="reply-actions">
              <input type="text" id="replyInput-${escapeHtml(p.id)}" placeholder="Tulis atau generate draft AI..." />
              <button class="btn btn-secondary btn-sm" onclick="draftOutreachAi('${escapeHtml(
                p.id
              )}', '${escapeHtml(p.username || 'kak')}', '${escapeHtml(
              (p.text || '').replace(/'/g, ' ')
            )}')">Draft AI</button>
              <button class="btn btn-secondary btn-sm" onclick="sendOutreachReply('${escapeHtml(
                p.id
              )}', '${escapeHtml(p.permalink || '')}', '${escapeHtml(p.username || 'kak')}', '${escapeHtml(
              (p.text || '').replace(/'/g, ' ')
            )}', false)">Kirim Langsung</button>
              <button class="btn btn-primary btn-sm" onclick="sendOutreachReply('${escapeHtml(
                p.id
              )}', '${escapeHtml(p.permalink || '')}', '${escapeHtml(p.username || 'kak')}', '${escapeHtml(
              (p.text || '').replace(/'/g, ' ')
            )}', true)">Balas Langsung (AI)</button>
            </div>`
      }
    </div>`
    )
    .join('');
}

async function stopOutreachTask() {
  try {
    await api('/api/outreach/stop', { method: 'POST' });
    showToast('Permintaan Stop dikirim ke Chrome (menunggu siklus saat ini berhenti)...');
    loadLogs();
  } catch (err) {
    showToast(err.message, true);
  }
}

$('#btnStopOutreach').addEventListener('click', stopOutreachTask);
$('#btnStopBatch').addEventListener('click', stopOutreachTask);

$('#btnManualSearch').addEventListener('click', async () => {
  const q = $('#manualSearchQuery').value.trim();
  if (!q) return showToast('Masukkan kata kunci pencarian.', true);
  const provider = $('#searchProvider')?.value || 'chrome';
  const matchMode = $('#searchMatchMode')?.value || 'all_words';
  const sortBy = $('#searchSortBy')?.value || 'recent_engaging';
  const maxAgeDays = Number($('#searchMaxAge')?.value || 7);
  const minPosts = Number($('#searchMinPosts')?.value || 20);
  const searchDurationSec = Number($('#searchDurationSec')?.value || 60);
  const indonesiaOnly = $('#searchIndonesiaOnly') ? $('#searchIndonesiaOnly').checked : true;
  const box = $('#searchPostsResult');
  box.innerHTML = `<p class="muted">Bot sedang mencari &amp; menganalisis postingan via ${
    provider === 'chrome'
      ? `Chrome Login (target minimal ${minPosts} postingan, maks ${searchDurationSec} detik)...`
      : 'Apify (~15-30 detik)...'
  }</p>`;
  try {
    const res = await api('/api/search-posts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: q, provider, matchMode, sortBy, maxAgeDays, minPosts, searchDurationSec, indonesiaOnly }),
    });
    lastSearchPosts = res.posts || [];
    renderSearchPosts(lastSearchPosts, res.provider);
  } catch (err) {
    box.innerHTML = `<p class="muted">Error pencarian: ${escapeHtml(err.message)}</p>`;
  }
});

// ---------------------------------------------------------------
// Multi-akun
// ---------------------------------------------------------------
function renderAccounts(accounts, active) {
  const switcher = $('#accountSwitcher');
  const activeId = active?.id;
  const signature = JSON.stringify(accounts.map((a) => [a.id, a.label, a.username, a.type, a.isActive, a.hasToken]));
  if (switcher.dataset.sig === signature) return;
  switcher.dataset.sig = signature;

  switcher.innerHTML = accounts
    .map(
      (a) =>
        `<option value="${escapeHtml(a.id)}" ${a.id === activeId ? 'selected' : ''}>${escapeHtml(a.label)}${
          a.username ? ` (@${escapeHtml(a.username)})` : ''
        }</option>`
    )
    .join('');

  $('#accountList').innerHTML = accounts
    .map(
      (a) => `
      <div class="rule-item">
        <div>
          <strong>${escapeHtml(a.label)}</strong>
          <span class="acc-type">${escapeHtml(ACCOUNT_TYPE_LABEL[a.type] || a.type)}</span>
          ${a.isActive ? '<span class="badge badge-success">Aktif</span>' : ''}
          <div class="muted">${a.username ? `@${escapeHtml(a.username)}` : 'Belum terhubung'} · ${
            a.hasToken ? 'token tersimpan' : 'belum ada token'
          }</div>
        </div>
        <div class="btn-row">
          ${
            a.isActive
              ? ''
              : `<button class="btn btn-secondary btn-sm" data-acc-activate="${escapeHtml(a.id)}">Pakai</button>
                 <button class="btn btn-ghost btn-sm" data-acc-delete="${escapeHtml(a.id)}">Hapus</button>`
          }
        </div>
      </div>`
    )
    .join('');
}

function refreshAfterAccountChange() {
  $('#accountSwitcher').dataset.sig = '';
  loadStatus();
  loadLogs();
  loadSettings();
  loadProducts();
  const activeTab = document.querySelector('.nav-btn.active')?.dataset.tab;
  if (activeTab === 'inbox') loadInbox();
  if (activeTab === 'outreach') loadOutreach();
  if (activeTab === 'rules') loadRules();
}

async function activateAccount(id) {
  try {
    const res = await api(`/api/accounts/${encodeURIComponent(id)}/activate`, { method: 'POST' });
    showToast(
      res.workerStopped
        ? `Pindah ke "${res.account.label}". Auto-reply dihentikan, aktifkan lagi jika perlu.`
        : `Pindah ke "${res.account.label}".`
    );
  } catch (err) {
    showToast(err.message, true);
  } finally {
    refreshAfterAccountChange();
  }
}

$('#accountSwitcher').addEventListener('change', (e) => activateAccount(e.target.value));

$('#accountList').addEventListener('click', async (e) => {
  const activateId = e.target.dataset?.accActivate;
  const deleteId = e.target.dataset?.accDelete;
  if (activateId) return activateAccount(activateId);
  if (deleteId) {
    if (!confirm('Hapus akun ini beserta aturan, riwayat, dan produknya? Tindakan ini tidak bisa dibatalkan.')) return;
    try {
      await api(`/api/accounts/${encodeURIComponent(deleteId)}`, { method: 'DELETE' });
      showToast('Akun dihapus.');
      refreshAfterAccountChange();
    } catch (err) {
      showToast(err.message, true);
    }
  }
});

$('#btnAddAccount').addEventListener('click', async () => {
  const btn = $('#btnAddAccount');
  btn.disabled = true;
  try {
    await api('/api/accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        label: $('#newAccLabel').value.trim(),
        type: $('#newAccType').value,
        threadsAccessToken: $('#newAccToken').value.trim(),
      }),
    });
    $('#newAccLabel').value = '';
    $('#newAccToken').value = '';
    showToast('Akun ditambahkan. Klik "Pakai" untuk beralih ke akun tersebut.');
    refreshAfterAccountChange();
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

$('#btnSavePersona').addEventListener('click', async () => {
  try {
    await api('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        offerText: $('#setOfferText').value,
        outreachPrompt: $('#setOutreachPrompt').value,
        maxOutreachPerDay: Math.max(0, Number($('#setMaxOutreachPerDay').value) || 0),
        outreachDelaySeconds: Math.max(10, Number($('#setOutreachDelay').value) || 45),
        outreachCooldownDays: Math.max(0, Number($('#setOutreachCooldown').value) || 0),
      }),
    });
    showToast('Persona & batas outreach disimpan untuk akun aktif.');
    loadStatus();
  } catch (err) {
    showToast(err.message, true);
  }
});

// ---------------------------------------------------------------
// Produk affiliate & cerita berantai
// ---------------------------------------------------------------
let storyProducts = [];

async function loadProducts() {
  try {
    const { products } = await api('/api/products');
    storyProducts = products || [];
    const sel = $('#storyProduct');
    sel.innerHTML = storyProducts.length
      ? storyProducts
          .map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}${p.link ? '' : ' (tanpa link)'}</option>`)
          .join('')
      : '<option value="">Belum ada produk, tambahkan dulu</option>';
  } catch (err) {
    console.error(err);
  }
}

$('#btnAddProduct').addEventListener('click', async () => {
  try {
    await api('/api/products', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: $('#prodName').value,
        link: $('#prodLink').value,
        notes: $('#prodNotes').value,
      }),
    });
    $('#prodName').value = '';
    $('#prodLink').value = '';
    $('#prodNotes').value = '';
    showToast('Produk disimpan.');
    loadProducts();
  } catch (err) {
    showToast(err.message, true);
  }
});

$('#btnDeleteProduct').addEventListener('click', async () => {
  const id = $('#storyProduct').value;
  if (!id) return showToast('Pilih produk dulu.', true);
  if (!confirm('Hapus produk terpilih?')) return;
  try {
    await api(`/api/products/${encodeURIComponent(id)}`, { method: 'DELETE' });
    showToast('Produk dihapus.');
    loadProducts();
  } catch (err) {
    showToast(err.message, true);
  }
});

function renderStoryParts(parts) {
  const box = $('#storyPartsBox');
  box.innerHTML = parts
    .map(
      (t, i) => `
      <div class="story-part">
        <div class="story-part-head">
          <strong>${i === 0 ? 'Postingan utama' : `Balasan ${i}`}</strong>
          <span class="muted"><span data-count="${i}">${t.length}</span> / 500</span>
        </div>
        <textarea rows="4" maxlength="500" data-story-part="${i}">${escapeHtml(t)}</textarea>
      </div>`
    )
    .join('');
  $('#btnPublishStory').classList.toggle('hidden', !parts.length);
}

$('#storyPartsBox').addEventListener('input', (e) => {
  const idx = e.target.dataset?.storyPart;
  if (idx === undefined) return;
  const counter = document.querySelector(`[data-count="${idx}"]`);
  if (counter) counter.textContent = e.target.value.length;
});

$('#btnGenerateStory').addEventListener('click', async () => {
  const productId = $('#storyProduct').value;
  if (!productId) return showToast('Tambahkan dan pilih produk dulu.', true);
  const btn = $('#btnGenerateStory');
  btn.disabled = true;
  btn.textContent = 'Menulis cerita...';
  try {
    const res = await api('/api/autopost/story/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productId,
        angle: $('#storyAngle').value,
        audience: $('#storyAudience').value,
        tone: $('#storyTone').value,
        partsCount: Number($('#storyParts').value) || 4,
        linkMode: $('#storyLinkMode').value,
        disclosure: $('#storyDisclosure').checked,
        provider: $('#storyProvider')?.value || 'auto',
      }),
    });
    renderStoryParts(res.parts);
    const metaInfo = res.model ? `<p class="muted">✓ Dibuat oleh <strong>${escapeHtml(res.source)}</strong> (${escapeHtml(res.model)}, ${(res.durationMs / 1000).toFixed(1)}s)</p>` : '';
    $('#storyWarnings').innerHTML =
      metaInfo + (res.warnings || []).map((w) => `<p>⚠️ ${escapeHtml(w)}</p>`).join('');
    showToast(`Cerita dibuat (${res.source} • ${res.model || ''}). Cek & edit dulu sebelum terbit.`);
  } catch (err) {
    renderStoryParts([]);
    $('#storyWarnings').innerHTML = `<p style="color:var(--danger);">❌ ${escapeHtml(err.message)}</p>`;
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Generate Cerita';
  }
});

$('#btnPublishStory').addEventListener('click', async () => {
  const parts = Array.from(document.querySelectorAll('[data-story-part]'))
    .map((el) => el.value.trim())
    .filter(Boolean);
  if (!parts.length) return showToast('Isi thread masih kosong.', true);
  const who = $('#sidebarUsername').textContent;
  if (!confirm(`Terbitkan ${parts.length} bagian thread ke ${who}?`)) return;
  const btn = $('#btnPublishStory');
  btn.disabled = true;
  btn.textContent = 'Menerbitkan...';
  try {
    const res = await api('/api/autopost/story/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parts, imageUrl: $('#postImageUrl').value.trim() || undefined }),
    });
    showToast(`Thread ${res.published.count} bagian berhasil diterbitkan!`);
    loadStatus();
    loadLogs();
  } catch (err) {
    showToast(err.message, true);
    loadLogs();
  } finally {
    btn.disabled = false;
    btn.textContent = 'Terbitkan Thread Berantai';
  }
});

loadStatus();
loadLogs();
loadSettings();
loadProducts();
setInterval(() => {
  if ($('#tab-dashboard').classList.contains('active')) {
    loadStatus();
    loadLogs();
  }
}, 10000);
