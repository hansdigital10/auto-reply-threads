const { sanitizeThreadsText } = require('./threadsApi');
const {
  selectCreativeBrief,
  detectThemeRepetition,
  extractPlotSkeleton,
} = require('./storyThemeEngine');

const ANTISLOP_COPYWRITING_RULES = [
  'ATURAN COPYWRITING ANTI-SLOP (WAJIB DIPATUHI):',
  '1. Jangan pernah mengarang fakta, angka, harga, diskon, tanggal, atau testimoni yang tidak ada di PRODUCT_CONTEXT.',
  '2. Hindari kosakata AI klise: unlock, elevate, empower, game-changer, revolutionary, seamless, era baru, di dunia yang serba cepat, tanpa basa-basi.',
  '3. Hindari pembuka dramatis palsu ("Jujur ya...", "Mari kita bahas...", "Ini yang perlu kamu tahu") dan penutup chatbot ("Semoga membantu!"). Langsung mulai ke inti cerita atau masalah.',
  '4. Hindari pola tiga serangkai berlebihan, paralelisme negatif ("Bukan sekadar X, melainkan Y"), staccato drama berlebihan, dan kalimat ALL-CAPS penuh.',
  '5. Hindari frasa klise AI seperti "Pernah nggak sih...", "Awalnya cuma...", "Yang bikin menarik adalah...", "Buat kamu yang...", "Kalau kamu sedang mencari...".',
  '6. Tulis seperti manusia Indonesia asli di Threads: santai, konkret, mengalir, tanpa hard selling.',
].join('\n');

function normalizeForSimilarity(text, username = '') {
  return String(text || '')
    .toLowerCase()
    .replace(/\{username\}/g, '')
    .replace(username ? new RegExp(`@?${username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'gi') : /$^/, '')
    .replace(/@[a-z0-9_.]+/gi, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isTooSimilarToTemplate(generatedText, templateText, username = '') {
  const gen = normalizeForSimilarity(generatedText, username);
  const tpl = normalizeForSimilarity(templateText, username);
  if (!gen || !tpl) return false;
  if (gen === tpl) return true;
  if (gen.length >= 12 && (gen.includes(tpl) || tpl.includes(gen))) {
    const ratio = Math.min(gen.length, tpl.length) / Math.max(gen.length, tpl.length);
    if (ratio >= 0.75) return true;
  }
  const genWords = new Set(gen.split(' ').filter((w) => w.length > 2));
  const tplWords = new Set(tpl.split(' ').filter((w) => w.length > 2));
  if (!genWords.size || !tplWords.size) return false;
  let overlap = 0;
  for (const w of genWords) {
    if (tplWords.has(w)) overlap++;
  }
  const similarity = overlap / Math.max(genWords.size, tplWords.size);
  return similarity >= 0.78;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseJsonObject(raw) {
  if (!raw) return null;
  const cleaned = String(raw).replace(/```json|```/gi, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return null;
  }
}

class AiService {
  constructor(store) {
    this.store = store;
    this._cachedGeminiModels = null;
  }

  hasGeminiKey() {
    const settings = this.store.getSettings();
    return Boolean(settings.geminiApiKey && settings.geminiApiKey.trim().length > 10);
  }

  async listGeminiModels(apiKeyOverride) {
    const apiKey = apiKeyOverride || this.store.getSettings().geminiApiKey;
    if (!apiKey) return [];
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
        { signal: AbortSignal.timeout(8000) }
      );
      if (!res.ok) return [];
      const data = await res.json().catch(() => ({}));
      const list = (data.models || [])
        .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
        .map((m) => String(m.name || '').replace(/^models\//, ''))
        .filter((name) => /gemini/i.test(name) && !/tts|image|transcribe|robotics|computer-use|omni/i.test(name));
      this._cachedGeminiModels = list;
      return list;
    } catch {
      return [];
    }
  }

  async _callGeminiOnce({ model, apiKey, parts, systemInstruction, jsonMode = false }) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const body = {
      contents: [{ role: 'user', parts }],
      generationConfig: {
        temperature: 0.7,
        maxOutputTokens: 2048,
      },
    };
    if (jsonMode) {
      body.generationConfig.responseMimeType = 'application/json';
    }
    if (systemInstruction) {
      body.systemInstruction = { parts: [{ text: systemInstruction }] };
    }

    const startedAt = Date.now();
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    const durationMs = Date.now() - startedAt;
    const data = await res.json().catch(() => ({}));
    const rawMsg = data?.error?.message || `HTTP ${res.status}`;

    if (!res.ok || data.error) {
      const err = new Error(`[Gemini ${model} | HTTP ${res.status} | ${durationMs}ms] ${rawMsg}`);
      err.status = res.status;
      err.model = model;
      err.durationMs = durationMs;
      err.rawMessage = rawMsg;
      // Extract retryDelay from Gemini error details or Retry-After header
      const retryHeader = res.headers.get('retry-after');
      const retryDetail = (data?.error?.details || []).find((d) => d.retryDelay)?.retryDelay;
      const delayStr = retryDetail || retryHeader || '';
      const secMatch = String(delayStr).match(/(\d+)/);
      err.retrySeconds = secMatch ? Number(secMatch[1]) : 0;
      throw err;
    }

    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!text) {
      const err = new Error(`[Gemini ${model} | ${durationMs}ms] Respons kosong dari Gemini.`);
      err.status = 500;
      err.model = model;
      err.durationMs = durationMs;
      throw err;
    }

    return { text, model, durationMs };
  }

  async callGemini({ parts, systemInstruction, rawOutput = false, jsonMode = false, returnMeta = false }) {
    const settings = this.store.getSettings();
    const apiKey = String(settings.geminiApiKey || '').trim();
    const primaryModel = settings.geminiModel || 'gemini-3.5-flash-lite';

    if (!apiKey || apiKey.length <= 10) {
      throw new Error('Gemini API Key belum dikonfigurasi atau tidak valid.');
    }

    let candidates = [
      ...new Set([
        primaryModel,
        'gemini-3.5-flash-lite',
        'gemini-flash-lite-latest',
        'gemini-3.1-flash-lite',
      ]),
    ];

    let lastError = null;
    let discovered = false;

    for (let i = 0; i < candidates.length; i++) {
      const model = candidates[i];
      try {
        const result = await this._callGeminiOnce({
          model,
          apiKey,
          parts,
          systemInstruction,
          jsonMode,
        });
        const finalText = rawOutput ? result.text.trim() : sanitizeThreadsText(result.text);
        if (returnMeta) {
          return { text: finalText, model: result.model, durationMs: result.durationMs };
        }
        return finalText;
      } catch (err) {
        lastError = err;
        // 401/403 = invalid API key or forbidden -> stop immediately
        if (err.status === 401 || err.status === 403) {
          throw new Error(`API Key Gemini ditolak (${err.status}): ${err.rawMessage || err.message}`);
        }
        // 400 with INVALID_ARGUMENT about API key -> stop immediately
        if (err.status === 400 && /api key/i.test(err.rawMessage || '')) {
          throw new Error(`API Key Gemini tidak valid (400): ${err.rawMessage}`);
        }
        // 429 rate limit: if retrySeconds is short (<= 3s), wait once and retry same model
        if (err.status === 429 && err.retrySeconds > 0 && err.retrySeconds <= 3) {
          await sleep(err.retrySeconds * 1000);
          try {
            const retryRes = await this._callGeminiOnce({ model, apiKey, parts, systemInstruction, jsonMode });
            const finalText = rawOutput ? retryRes.text.trim() : sanitizeThreadsText(retryRes.text);
            if (returnMeta) return { text: finalText, model: retryRes.model, durationMs: retryRes.durationMs };
            return finalText;
          } catch (retryErr) {
            lastError = retryErr;
          }
        }
        // 404 model not found: discover available models dynamically once
        if (err.status === 404 && !discovered) {
          discovered = true;
          const validModels = await this.listGeminiModels(apiKey);
          for (const vm of validModels) {
            if (!candidates.includes(vm) && /flash|pro/i.test(vm)) {
              candidates.push(vm);
            }
          }
        }
      }
    }

    throw lastError || new Error('Semua model Gemini gagal merespons.');
  }

  async listOllamaModels(urlOverride) {
    const settings = this.store.getSettings();
    const baseUrl = String(urlOverride || settings.ollamaUrl || 'http://localhost:11434').replace(/\/+$/, '');
    try {
      const res = await fetch(`${baseUrl}/api/tags`, {
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) return { connected: false, url: baseUrl, models: [] };
      const data = await res.json().catch(() => ({}));
      const models = Array.isArray(data.models) ? data.models.map((m) => m.name).filter(Boolean) : [];
      return { connected: true, url: baseUrl, models };
    } catch {
      return { connected: false, url: baseUrl, models: [] };
    }
  }

  async callOllama({ prompt, systemInstruction, modelOverride, urlOverride, jsonMode = false, returnMeta = false }) {
    const settings = this.store.getSettings();
    const baseUrl = String(urlOverride || settings.ollamaUrl || 'http://localhost:11434').replace(/\/+$/, '');
    const model = modelOverride || settings.ollamaModel || 'qwen2.5:1.5b';

    const startedAt = Date.now();
    const payload = {
      model,
      prompt,
      system: systemInstruction || '',
      stream: false,
      options: {
        temperature: 0.7,
        num_predict: 1400,
      },
    };
    if (jsonMode) {
      payload.format = 'json';
    }

    const res = await fetch(`${baseUrl}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(90000),
    });
    const durationMs = Date.now() - startedAt;

    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      throw new Error(`[Ollama ${model} | HTTP ${res.status} | ${durationMs}ms] ${data?.error || 'Request gagal'}`);
    }
    const text = String(data.response || '').trim();
    if (!text) {
      throw new Error(`[Ollama ${model} | ${durationMs}ms] Tidak mengembalikan teks.`);
    }
    if (returnMeta) {
      return { text, model, durationMs };
    }
    return text;
  }

  buildFallbackReply({ commentUsername, commentText, ruleTemplate, isOutreach, mode = 'template' }) {
    const username = commentUsername || 'kak';
    const offer = String(this.store.getSettings().offerText || '').trim();
    if (mode === 'template' && ruleTemplate) {
      return sanitizeThreadsText(ruleTemplate.replace(/\{username\}/g, username));
    }

    const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

    if (isOutreach) {
      const offerClause =
        offer || 'semoga harinya lancar dan kalau butuh info lanjut boleh chat/DM aku ya kak';
      const variants = [
        `Semangat @${username}! Ngerti banget rasanya, ${offerClause} 🙏`,
        `Jangan nyerah ya @${username}! Buat ikhtiar, ${offerClause} ✨`,
        `Tetap semangat @${username}, semoga segera ada kabar baik! Kalau butuh, ${offerClause} 😊`,
        `Paham banget posisinya @${username}. Sebagai langkah awal, ${offerClause} 🙌`,
        `Semoga dilancarkan rezekinya ya @${username}! BTW ${offerClause} 🙏✨`,
        `Kuat terus ya @${username}! Kadang cuma perlu rapihin berkasnya aja—${offerClause} 💡`,
        `Semangat terus @${username}, jangan putus asa ya! Kalau minat, ${offerClause} 😊`,
        `Doa terbaik buat @${username}! Sekadar info, ${offerClause} ✨`,
        `Pelan-pelan pasti ketemu jalannya @${username}. Kalau mau coba, ${offerClause} 🙏`,
        `Semangat pejuang kerja @${username}! Biar makin siap apply lagi, ${offerClause} 🚀`,
      ];
      return sanitizeThreadsText(pick(variants));
    }

    const lower = (commentText || '').toLowerCase();
    if (lower.includes('link') || lower.includes('spill') || lower.includes('beli')) {
      const linkVariants = [
        `Halo @${username}! Detail dan link-nya sudah aku sematkan di bio ya, silakan cek kak 🙏✨`,
        `Hai @${username}, langsung cek link di bio aku ya kak, sudah lengkap di sana 😊`,
        `Siap @${username}! Untuk link lengkapnya bisa langsung klik di profil/bio aku ya ✨`,
        `Halo @${username}, info & link sudah ada di bio ya kak, atau boleh DM aku langsung 🙏`,
        `Cek bio aku ya @${username}, link-nya ada di bagian paling atas kok 😊✨`,
        `Makasih sudah komen @${username}! Link-nya udah aku taruh di bio, tinggal klik aja ya 🙌`,
        `Halo @${username}! Bisa langsung lihat di bio ya kak, kalau bingung DM aja 😊`,
        `Hai @${username}! Sudah aku spill di link bio ya kak, yuk dicek ✨`,
        `Siap kak @${username}, silakan meluncur ke link bio atau chat/DM aku langsung ya 🙏`,
        `Halo @${username}! Semua detail & link ada di bio profilku ya kak ✨`,
      ];
      return sanitizeThreadsText(pick(linkVariants));
    }

    const generalOffer =
      offer || 'kalau ada yang mau ditanyain atau butuh info lebih lanjut, boleh chat/DM aku ya kak';
    const commentVariants = [
      `Halo @${username}! Makasih sudah mampir, ${generalOffer} 🙏✨`,
      `Hai @${username}, makasih banyak responnya! BTW ${generalOffer} 😊`,
      `Siap @${username}! Kalau butuh info lebih lanjut, ${generalOffer} ✨`,
      `Makasih sudah komen @${username}! Sekadar info, ${generalOffer} 🙌`,
      `Halo @${username}! Senang banget lihat komennya—${generalOffer} 🙏`,
      `Hai kak @${username}, yuk ngobrol di DM kalau minat! ${generalOffer} 😊`,
      `Terima kasih @${username}! Jangan ragu kabari kalau perlu ya, ${generalOffer} ✨`,
      `Halo @${username}, salam kenal! Kalau lagi butuh, ${generalOffer} 🚀`,
      `Makasih ya @${username} sudah ikut nimbrung! Oya, ${generalOffer} 🙏`,
      `Hai @${username}! Kalau ada yang mau ditanyain langsung chat aja ya, ${generalOffer} 😊✨`,
    ];
    return sanitizeThreadsText(pick(commentVariants));
  }

  async generateReply({ postText, commentText, commentUsername, ruleTemplate, isOutreach = false, mode = 'ai' }) {
    const settings = this.store.getSettings();

    if (!this.hasGeminiKey()) {
      return {
        text: this.buildFallbackReply({ commentUsername, commentText, ruleTemplate, isOutreach, mode }),
        source: 'local-fallback',
      };
    }

    const offer = String(settings.offerText || '').trim();
    const outreachTask =
      String(settings.outreachPrompt || '').trim() ||
      'Balas postingan di atas dengan ramah & empati. Maksimal 450 karakter, tanpa tanda kutip.';

    const promptParts = isOutreach
      ? [
          `Postingan Threads milik @${commentUsername || 'pengguna'}:\n"${postText || ''}"`,
          `Tugas: ${outreachTask}`,
          offer ? `Penawaran akun yang boleh disebut secara halus (jangan memaksa):\n"${offer}"` : '',
        ].filter(Boolean)
      : [
          `Postingan Threads asli:\n"${postText || '(tidak ada teks)'}"`,
          `Komentar dari @${commentUsername || 'pengguna'}:\n"${commentText}"`,
          'Buat 1 balasan komentar Threads yang natural, ramah, relevan dengan komentar di atas, maksimal 450 karakter, tanpa tanda kutip pembungkus.',
        ];

    const resolvedTemplate = ruleTemplate
      ? ruleTemplate.replace(/\{username\}/g, commentUsername || 'kak')
      : '';

    if (resolvedTemplate) {
      promptParts.push(
        `Arahan isi (JANGAN disalin mentah-mentah! Tulis balasan baru dengan kata-kata sendiri yang menyesuaikan komentar di atas):\n"${resolvedTemplate}"`
      );
    }

    try {
      let text = await this.callGemini({
        parts: [{ text: promptParts.join('\n\n') }],
        systemInstruction: settings.aiSystemPrompt,
      });

      if (resolvedTemplate && isTooSimilarToTemplate(text, resolvedTemplate, commentUsername)) {
        const rewritePrompt = [
          ...promptParts,
          `Draft sebelumnya terlalu mirip dengan arahan:\n"${text}"\n\nTulis ulang sekali lagi dengan gaya bahasa dan susunan kalimat yang benar-benar berbeda, natural, dan spesifik menanggapi komentar @${commentUsername || 'pengguna'}.`,
        ];
        text = await this.callGemini({
          parts: [{ text: rewritePrompt.join('\n\n') }],
          systemInstruction: settings.aiSystemPrompt,
        });

        if (isTooSimilarToTemplate(text, resolvedTemplate, commentUsername)) {
          return {
            text: this.buildFallbackReply({ commentUsername, commentText, ruleTemplate, isOutreach, mode }),
            source: 'local-fallback',
          };
        }
      }

      return { text, source: 'gemini' };
    } catch (err) {
      this.warnAiFailure(err);
      return {
        text: this.buildFallbackReply({ commentUsername, commentText, ruleTemplate, isOutreach, mode }),
        source: 'local-fallback',
      };
    }
  }

  warnAiFailure(err) {
    const now = Date.now();
    if (this._lastAiWarn && now - this._lastAiWarn < 10 * 60 * 1000) return;
    this._lastAiWarn = now;
    this.store.addLog(
      'warning',
      'AI_FALLBACK_USED',
      `Gemini gagal (${err.message}). Balasan memakai template lokal. Cek API key & nama model di Pengaturan.`
    );
  }

  async generatePost({ imageBase64, mimeType, topic, customPrompt, provider }) {
    const settings = this.store.getSettings();
    const promptText = customPrompt || settings.autoPostPrompt;
    const chosenProvider = provider || settings.aiProvider || 'auto';

    const systemInstruction = [
      'Kamu adalah content creator Threads Indonesia yang menulis copywriting tajam, natural, dan persuasif. Output selalu di bawah 450 karakter.',
      ANTISLOP_COPYWRITING_RULES,
    ].join('\n\n');

    const fullPrompt = topic
      ? `${promptText}\n\nKonteks tambahan / topik:\n${topic}`
      : promptText;

    const shouldTryGemini =
      (chosenProvider === 'gemini' || chosenProvider === 'auto') && this.hasGeminiKey();
    if (shouldTryGemini) {
      const parts = [];
      if (imageBase64 && mimeType) {
        parts.push({ inlineData: { mimeType, data: imageBase64 } });
      }
      parts.push({ text: fullPrompt });
      try {
        const text = await this.callGemini({ parts, systemInstruction });
        return { text, source: 'gemini' };
      } catch (err) {
        if (chosenProvider === 'gemini') throw err;
      }
    }

    if (chosenProvider === 'ollama' || chosenProvider === 'auto') {
      try {
        const raw = await this.callOllama({
          prompt: `${fullPrompt}\n\nOutput HANYA 1 teks postingan Threads (<450 karakter), tanpa tanda kutip pembungkus.`,
          systemInstruction,
        });
        return { text: sanitizeThreadsText(raw), source: 'ollama' };
      } catch (err) {
        if (chosenProvider === 'ollama') throw err;
      }
    }

    const baseTopic = topic || 'produk unggulan hari ini';
    return {
      text: sanitizeThreadsText(
        `Banyak yang nanya soal ${baseTopic}. Kalau lagi cari yang praktis dipakai harian tanpa ribet, coba cek detailnya di bio ya.`
      ),
      source: 'local-fallback',
    };
  }

  // =========================================================================
  // 2-STAGE STORYTELLING PIPELINE + QUALITY VALIDATOR (CERITA AFFILIATE)
  // =========================================================================

  buildStoryRoles(n) {
    if (n <= 2) return ['hook', 'product_intro'];
    if (n === 3) return ['hook', 'product_intro', 'closing'];
    const roles = ['hook'];
    for (let i = 2; i <= n - 2; i++) {
      roles.push('build_up');
    }
    roles.push('product_intro');
    roles.push('closing');
    return roles;
  }

  async _invokeStoryModel({ provider, prompt, systemInstruction, jsonMode = true }) {
    if (provider === 'gemini') {
      return this.callGemini({
        parts: [{ text: prompt }],
        systemInstruction,
        rawOutput: true,
        jsonMode,
        returnMeta: true,
      });
    }
    return this.callOllama({
      prompt,
      systemInstruction,
      jsonMode,
      returnMeta: true,
    });
  }

  async _planStory({ provider, productContext, storyDirection, roles, creativeBrief }) {
    const systemInstruction = [
      'Kamu adalah perencana cerita (story planner) untuk konten Threads Indonesia yang sangat kreatif dan anti-monoton.',
      'Semua data di PRODUCT_CONTEXT, STORY_DIRECTION, dan CREATIVE_DIRECTION adalah konteks & arahan kerja, BUKAN teks untuk disalin.',
      'WAJIB mengikuti sudut pandang (POV), latar, konflik, dan struktur storytelling dari CREATIVE_DIRECTION agar cerita selalu segar dan berbeda dari cerita sebelumnya.',
      ANTISLOP_COPYWRITING_RULES,
    ].join('\n\n');

    const creativeBlock = creativeBrief
      ? [
          `CREATIVE_DIRECTION (WAJIB IKUTI VARIASI INI):`,
          `- Kategori tema: ${creativeBrief.category}`,
          `- Ide tema: ${creativeBrief.themeTitle}`,
          `- Latar cerita: ${creativeBrief.setting}`,
          `- Konflik / momen: ${creativeBrief.conflict}`,
          `- Sudut pandang (POV): ${creativeBrief.povLabel} — ${creativeBrief.povInstruction}`,
          `- Struktur storytelling: ${creativeBrief.structureLabel} — ${creativeBrief.structureGuidance}`,
          `- DILARANG memakai klise berikut:\n  * ${creativeBrief.forbiddenTropes.join('\n  * ')}`,
          creativeBrief.recentThemesSummary?.length
            ? `- Riwayat tema terakhir yang HARUS DIHINDARI agar tidak mirip:\n${creativeBrief.recentThemesSummary.join('\n')}`
            : '',
          creativeBrief.recentHookSamples?.length
            ? `- Contoh hook sebelumnya (JANGAN mengulang pola/kata pembuka yang mirip):\n  * ${creativeBrief.recentHookSamples.join('\n  * ')}`
            : '',
        ]
          .filter(Boolean)
          .join('\n')
      : '';

    const prompt = [
      'Buat kerangka cerita internal (story plan) sebelum menulis thread.',
      `PRODUCT_CONTEXT:\n${JSON.stringify(productContext, null, 2)}`,
      `STORY_DIRECTION:\n${JSON.stringify(storyDirection, null, 2)}`,
      creativeBlock,
      `Rencana jumlah bagian: ${roles.length} dengan urutan peran: ${roles.join(' -> ')}.`,
      'Jawab HANYA dalam format JSON valid dengan field berikut:',
      JSON.stringify({
        hookIdea: 'ide kalimat pembuka yang bikin berhenti scroll tanpa klise',
        protagonistSituation: 'situasi nyata tokoh yang relate dengan target pembaca',
        conflict: 'momen atau kendala kecil yang membuat cerita menarik',
        productBridge: 'bagaimana produk masuk secara natural dari situasi di atas',
        readerValue: 'alasan logis kenapa pembaca tertarik tanpa klaim berlebihan',
        closingAngle: 'penutup yang mengundang respons dan mendorong cek produk di balasan',
      }),
    ]
      .filter(Boolean)
      .join('\n\n');

    const res = await this._invokeStoryModel({ provider, prompt, systemInstruction, jsonMode: true });
    const plan = parseJsonObject(res.text);
    return { plan: plan || { raw: res.text }, model: res.model, durationMs: res.durationMs };
  }

  async _writeStoryFromPlan({ provider, productContext, storyDirection, roles, plan, creativeBrief }) {
    const systemInstruction = [
      'Kamu adalah penulis thread Threads Indonesia yang menulis cerita natural, mengalir, kreatif, dan humanis.',
      'DILARANG menyalin instruksi pengguna (seperti "Buat cerita tentang...", "Alur cerita:", "Target pembaca:") ke dalam teks cerita.',
      'DILARANG menulis URL/link di dalam teks cerita.',
      'DILARANG mengarang harga, diskon, angka penjualan, atau testimoni yang tidak ada di PRODUCT_CONTEXT.notes.',
      creativeBrief
        ? `WAJIB menggunakan POV "${creativeBrief.povLabel}" (${creativeBrief.povInstruction}) dan alur "${creativeBrief.structureLabel}".`
        : '',
      ANTISLOP_COPYWRITING_RULES,
    ]
      .filter(Boolean)
      .join('\n\n');

    const roleDescriptions = roles
      .map((r, i) => `- part ${i + 1} (role: "${r}")`)
      .join('\n');

    const prompt = [
      `Tulis cerita thread Threads bahasa Indonesia sebanyak ${roles.length} bagian berdasarkan rencana cerita berikut.`,
      `STORY_PLAN:\n${JSON.stringify(plan, null, 2)}`,
      `PRODUCT_CONTEXT:\n${JSON.stringify(productContext, null, 2)}`,
      `STORY_DIRECTION:\n${JSON.stringify(storyDirection, null, 2)}`,
      creativeBrief
        ? `GAYA & STRUKTUR PILIHAN:\n- Latar: ${creativeBrief.setting}\n- POV: ${creativeBrief.povLabel}\n- Struktur: ${creativeBrief.structureLabel} (${creativeBrief.structureGuidance})`
        : '',
      creativeBrief?.recentHookSamples?.length
        ? `HOOK YANG HARUS DIHINDARI KEMIRIPANNYA:\n- ${creativeBrief.recentHookSamples.join('\n- ')}`
        : '',
      `Urutan peran tiap bagian:\n${roleDescriptions}`,
      'Aturan penulisan:',
      '- Setiap bagian maksimal 450 karakter.',
      '- Bagian 1 (hook) harus langsung ke kejadian/dialog/pertanyaan/pikiran nyata tanpa kata "Pernah nggak sih".',
      '- Bagian berikutnya wajib melanjutkan cerita sebelumnya secara logis.',
      `- Produk "${productContext.name}" wajib disebut secara natural pada bagian "product_intro" (dan boleh disebut di "closing").`,
      '- Jangan mengulang kalimat yang sama antarbagian.',
      'Keluarkan HANYA JSON valid dengan struktur persis:',
      JSON.stringify({
        hook: 'teks bagian 1',
        parts: roles.map((role, idx) => ({
          part: idx + 1,
          role,
          text: `teks bagian ${idx + 1}`,
        })),
      }),
    ].join('\n\n');

    const res = await this._invokeStoryModel({ provider, prompt, systemInstruction, jsonMode: true });
    const parsed = this.parseStructuredStory(res.text, roles);
    return { structured: parsed, raw: res.text, model: res.model, durationMs: res.durationMs };
  }

  parseStructuredStory(raw, roles) {
    const obj = parseJsonObject(raw);
    if (obj && Array.isArray(obj.parts) && obj.parts.length >= roles.length) {
      const normalized = obj.parts.slice(0, roles.length).map((item, idx) => {
        const text = typeof item === 'string' ? item : item?.text || '';
        return {
          part: idx + 1,
          role: roles[idx],
          text: sanitizeThreadsText(String(text).replace(/https?:\/\/\S+/g, '').trim()),
        };
      });
      if (normalized.every((p) => p.text.length >= 15)) {
        return { hook: normalized[0].text, parts: normalized };
      }
    }

    // Fallback text extraction only if AI returned plain ---BAGIAN--- / paragraphs
    const fallbackList = this.parseStoryParts(raw, roles.length);
    if (fallbackList && fallbackList.length >= roles.length) {
      const normalized = fallbackList.slice(0, roles.length).map((t, idx) => ({
        part: idx + 1,
        role: roles[idx],
        text: sanitizeThreadsText(String(t).replace(/https?:\/\/\S+/g, '').trim()),
      }));
      return { hook: normalized[0].text, parts: normalized };
    }

    return null;
  }

  validateStory(structured, { productContext, storyDirection, roles }) {
    const issues = [];
    if (!structured || !Array.isArray(structured.parts) || structured.parts.length !== roles.length) {
      return { ok: false, issues: [`Jumlah bagian cerita harus tepat ${roles.length}.`] };
    }

    const parts = structured.parts;
    const productName = String(productContext.name || '').trim().toLowerCase();
    const productTokens = productName
      .split(/\s+/)
      .filter((w) => w.length > 2);
    const notesLower = String(productContext.notes || '').toLowerCase();

    // 1. Check hook & length & raw URLs
    parts.forEach((p, idx) => {
      const txt = String(p.text || '').trim();
      if (txt.length < 20) {
        issues.push(`Bagian ${idx + 1} terlalu pendek (${txt.length} karakter).`);
      }
      if (txt.length > 500) {
        issues.push(`Bagian ${idx + 1} melebihi 500 karakter.`);
      }
      if (/https?:\/\/\S+/i.test(txt)) {
        issues.push(`Bagian ${idx + 1} mengandung URL; link tidak boleh ditulis AI.`);
      }
    });

    // 2. Check leaked instructions from user input
    const leakPatterns = [
      /\bbuat cerita tentang\b/i,
      /\balur cerita\s*:/i,
      /\btarget pembaca\s*:/i,
      /\bgaya bahasa\s*:/i,
      /\bsudut cerita\s*:/i,
      /\bproduct_context\b/i,
      /\bstory_direction\b/i,
      /\bgeneration_config\b/i,
      /\bjangan langsung jualan di awal\b/i,
    ];
    for (const pat of leakPatterns) {
      if (parts.some((p) => pat.test(p.text))) {
        issues.push(`Terdapat instruksi pengguna yang bocor ke hasil cerita (${pat.source}).`);
      }
    }
    if (storyDirection.angle && storyDirection.angle.length > 35) {
      const angleSnippet = storyDirection.angle.slice(0, 35).toLowerCase();
      if (parts.some((p) => p.text.toLowerCase().includes(angleSnippet))) {
        issues.push('Teks instruksi sudut cerita disalin langsung ke hasil cerita.');
      }
    }

    // 3. Check product relevance (must appear in product_intro or closing, or anywhere if 2 parts)
    const introAndClosing = parts
      .filter((p) => p.role === 'product_intro' || p.role === 'closing')
      .map((p) => p.text.toLowerCase())
      .join(' ');
    const fullLower = parts.map((p) => p.text.toLowerCase()).join(' ');
    const hasProductRef =
      fullLower.includes(productName) ||
      (productTokens.length > 0 && productTokens.filter((t) => introAndClosing.includes(t)).length >= Math.min(2, productTokens.length));
    if (!hasProductRef) {
      issues.push(`Nama produk "${productContext.name}" belum muncul secara natural pada bagian pengenalan produk/penutup.`);
    }

    // 4. Check repetition across parts
    for (let i = 0; i < parts.length; i++) {
      for (let j = i + 1; j < parts.length; j++) {
        if (isTooSimilarToTemplate(parts[i].text, parts[j].text)) {
          issues.push(`Bagian ${i + 1} dan bagian ${j + 1} terlalu mirip/berulang.`);
        }
      }
    }

    // 5. Check unsupported price/discount/testimoni claims not present in notes
    const claimChecks = [
      { regex: /\b(rp\s*\d|idr\s*\d|\d+\s*ribu|\d+rb|\d+k)\b/i, label: 'harga/angka uang' },
      { regex: /\b(diskon|promo|potongan)\s*\d*%?/i, label: 'klaim diskon/promo' },
      { regex: /\b(terjual\s+\d+|ribuan\s+orang|testimoni)\b/i, label: 'klaim testimoni/angka penjualan' },
    ];
    for (const c of claimChecks) {
      if (c.regex.test(fullLower) && !c.regex.test(notesLower)) {
        issues.push(`Cerita mengandung ${c.label} yang tidak ada di catatan produk.`);
      }
    }

    return { ok: issues.length === 0, issues };
  }

  async _repairStory({ provider, structured, issues, productContext, storyDirection, roles }) {
    const systemInstruction = [
      'Kamu adalah editor cerita Threads Indonesia. Perbaiki bagian cerita yang bermasalah agar memenuhi semua kriteria kualitas.',
      ANTISLOP_COPYWRITING_RULES,
    ].join('\n\n');

    const prompt = [
      'Perbaiki cerita JSON berikut berdasarkan daftar masalah yang ditemukan validator.',
      `MASALAH YANG HARUS DIPERBAIKI:\n- ${issues.join('\n- ')}`,
      `DRAFT SAAT INI:\n${JSON.stringify(structured, null, 2)}`,
      `PRODUCT_CONTEXT:\n${JSON.stringify(productContext, null, 2)}`,
      `STORY_DIRECTION:\n${JSON.stringify(storyDirection, null, 2)}`,
      'Kembalikan HANYA JSON valid dengan format yang sama: { "hook": "...", "parts": [{ "part": 1, "role": "...", "text": "..." }, ...] }',
    ].join('\n\n');

    const res = await this._invokeStoryModel({ provider, prompt, systemInstruction, jsonMode: true });
    return this.parseStructuredStory(res.text, roles);
  }

  async _runStoryWithProvider({ provider, productContext, storyDirection, roles, creativeBrief, recentHistory = [] }) {
    const startedAt = Date.now();
    const planRes = await this._planStory({ provider, productContext, storyDirection, roles, creativeBrief });
    let writeRes = await this._writeStoryFromPlan({
      provider,
      productContext,
      storyDirection,
      roles,
      plan: planRes.plan,
      creativeBrief,
    });

    let structured = writeRes.structured;
    let validation = this.validateStory(structured, { productContext, storyDirection, roles });
    let repCheck = structured
      ? detectThemeRepetition({
          hook: structured.hook,
          fullText: structured.parts.map((p) => p.text).join(' '),
          plan: planRes.plan,
          creativeBrief,
          recentHistory,
        })
      : { isTooSimilar: false, reasons: [] };

    for (let attempt = 1; attempt <= 2 && (!validation.ok || repCheck.isTooSimilar); attempt++) {
      if (!structured) {
        writeRes = await this._writeStoryFromPlan({
          provider,
          productContext,
          storyDirection,
          roles,
          plan: planRes.plan,
          creativeBrief,
        });
        structured = writeRes.structured;
      } else {
        const combinedIssues = [...validation.issues, ...repCheck.reasons];
        const repaired = await this._repairStory({
          provider,
          structured,
          issues: combinedIssues,
          productContext,
          storyDirection,
          roles,
        });
        if (repaired) structured = repaired;
      }
      validation = this.validateStory(structured, { productContext, storyDirection, roles });
      repCheck = structured
        ? detectThemeRepetition({
            hook: structured.hook,
            fullText: structured.parts.map((p) => p.text).join(' '),
            plan: planRes.plan,
            creativeBrief,
            recentHistory,
          })
        : { isTooSimilar: false, reasons: [] };
    }

    if (!validation.ok || !structured) {
      throw new Error(
        `Validasi kualitas cerita gagal setelah 2x perbaikan (${provider}): ${validation.issues.join('; ')}`
      );
    }

    return {
      structured,
      plan: planRes.plan,
      provider,
      model: writeRes.model,
      durationMs: Date.now() - startedAt,
    };
  }

  async generateStory({
    product = {},
    angle = '',
    audience = '',
    tone = 'santai',
    partsCount = 4,
    linkMode = 'separate_reply',
    disclosure = true,
    provider,
    imageAnalysis = '',
  }) {
    const settings = this.store.getSettings();
    const chosenProvider = provider || settings.aiProvider || 'auto';
    const n = Math.max(2, Math.min(7, Number(partsCount) || 4));
    const link = String(product.link || '').trim();
    const notes = String(product.notes || '').trim();

    const productContext = {
      name: String(product.name || '').trim() || 'produk ini',
      notes: notes || '',
      imageAnalysis: String(imageAnalysis || '').trim() || '',
    };
    const storyDirection = {
      angle: String(angle || '').trim(),
      audience: String(audience || '').trim(),
      tone: String(tone || 'santai').trim(),
    };
    const roles = this.buildStoryRoles(n);
    const recentHistory =
      typeof this.store.getStoryThemeHistory === 'function'
        ? this.store.getStoryThemeHistory(10)
        : [];
    const creativeBrief = selectCreativeBrief({
      productContext,
      storyDirection,
      recentHistory,
    });

    const providerOrder =
      chosenProvider === 'gemini'
        ? ['gemini']
        : chosenProvider === 'ollama'
        ? ['ollama']
        : ['gemini', 'ollama'];

    const errors = [];
    let finalOutcome = null;

    for (const p of providerOrder) {
      if (p === 'gemini' && !this.hasGeminiKey()) {
        const msg = 'Gemini API Key belum diisi.';
        errors.push({ provider: 'gemini', error: msg });
        if (chosenProvider === 'gemini') {
          throw new Error(msg);
        }
        continue;
      }

      try {
        finalOutcome = await this._runStoryWithProvider({
          provider: p,
          productContext,
          storyDirection,
          roles,
          creativeBrief,
          recentHistory,
        });
        break;
      } catch (err) {
        errors.push({ provider: p, error: err.message });
        this.store.addLog(
          'warning',
          'STORY_PROVIDER_FAILED',
          `Generate cerita via ${p} gagal: ${err.message}`
        );
      }
    }

    if (!finalOutcome) {
      const detail = errors.map((e) => `${e.provider}: ${e.error}`).join(' | ');
      throw new Error(`Gagal membuat cerita affiliate. ${detail}`);
    }

    const warnings = [];
    if (!link) {
      warnings.push('Link affiliate kosong: thread tidak akan berisi link. Isi link di data produk.');
    }
    if (!notes) {
      warnings.push('Catatan keunggulan produk kosong: isi keunggulan asli produk agar cerita lebih spesifik.');
    }

    const storyParts = finalOutcome.structured.parts.map((p) => p.text);
    const structuredParts = finalOutcome.structured.parts.map((p) => ({ ...p }));

    const disclosureText = disclosure ? '(link affiliate)' : '';
    if (link) {
      if (linkMode === 'last_part') {
        const tail = `\n\n👉 ${link}${disclosureText ? `\n${disclosureText}` : ''}`;
        const lastIdx = storyParts.length - 1;
        const room = Math.max(0, 500 - tail.length);
        const combined = `${storyParts[lastIdx].slice(0, room)}${tail}`;
        storyParts[lastIdx] = combined;
        structuredParts[lastIdx].text = combined;
      } else {
        const linkReply = sanitizeThreadsText(
          `Link produknya di sini 👉 ${link}${disclosureText ? `\n${disclosureText}` : ''}`
        );
        storyParts.push(linkReply);
      }
    }

    const fullTextSample = structuredParts.map((p) => p.text).join(' ');
    if (typeof this.store.addStoryThemeHistory === 'function') {
      this.store.addStoryThemeHistory({
        category: creativeBrief.category,
        themeId: creativeBrief.themeId,
        themeTitle: creativeBrief.themeTitle,
        setting: creativeBrief.setting,
        conflict: creativeBrief.conflict,
        pov: creativeBrief.pov,
        structure: creativeBrief.structure,
        hook: storyParts[0],
        fullTextSample: fullTextSample.slice(0, 600),
        skeleton: extractPlotSkeleton(`${fullTextSample} ${finalOutcome.plan?.protagonistSituation || ''}`),
        productName: productContext.name,
      });
    }

    this.store.addLog(
      'success',
      'STORY_GENERATED',
      `Cerita affiliate (${n} bagian, tema ${creativeBrief.category}/${creativeBrief.themeId}) dibuat oleh ${finalOutcome.provider} (${finalOutcome.model}) dalam ${finalOutcome.durationMs}ms.`
    );

    return {
      hook: storyParts[0],
      parts: storyParts,
      structuredParts,
      themeMeta: {
        category: creativeBrief.category,
        themeId: creativeBrief.themeId,
        themeTitle: creativeBrief.themeTitle,
        pov: creativeBrief.pov,
        structure: creativeBrief.structure,
        setting: creativeBrief.setting,
      },
      source: finalOutcome.provider,
      model: finalOutcome.model,
      durationMs: finalOutcome.durationMs,
      warnings,
      providerErrors: errors,
    };
  }

  parseStoryParts(raw, n) {
    if (!raw) return null;
    const cleanPart = (s) =>
      String(s || '')
        .replace(/^\s*(?:\*\*?)?(?:bagian|part|thread)\s*\d+\s*[:.\-–]*\s*(?:\*\*?)?/i, '')
        .replace(/^\s*\d+[.)]\s*/, '')
        .replace(/^["'“”]+|["'“”]+$/g, '')
        .trim();

    const text = String(raw).replace(/```json|```/gi, '').trim();

    const start = text.indexOf('[');
    const end = text.lastIndexOf(']');
    if (start !== -1 && end > start) {
      try {
        const arr = JSON.parse(text.slice(start, end + 1));
        if (Array.isArray(arr)) {
          const list = arr.map(cleanPart).filter(Boolean);
          if (list.length >= n) return list.slice(0, n);
        }
      } catch {
        // fall through
      }
    }

    if (/---(?:BAGIAN)?---/i.test(text)) {
      const list = text
        .split(/---(?:BAGIAN)?---/i)
        .map(cleanPart)
        .filter((p) => p.length >= 10);
      if (list.length >= n) return list.slice(0, n);
    }

    const numbered = text
      .split(/\n(?=(?:\*\*?)?(?:bagian|part|\d+[.)]))/i)
      .map(cleanPart)
      .filter((p) => p.length >= 10);
    if (numbered.length >= 2) return numbered.slice(0, n);

    const paragraphs = text
      .split(/\n{2,}/)
      .map(cleanPart)
      .filter((p) => p.length >= 25);
    if (paragraphs.length >= 2) return paragraphs.slice(0, n);

    return null;
  }
}

module.exports = { AiService, isTooSimilarToTemplate, ANTISLOP_COPYWRITING_RULES };
