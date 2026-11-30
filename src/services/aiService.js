const { sanitizeThreadsText } = require('./threadsApi');

class AiService {
  constructor(store) {
    this.store = store;
  }

  hasGeminiKey() {
    const settings = this.store.getSettings();
    return Boolean(settings.geminiApiKey && settings.geminiApiKey.trim().length > 10);
  }

  async callGemini({ parts, systemInstruction }) {
    const settings = this.store.getSettings();
    const apiKey = settings.geminiApiKey;
    const primaryModel = settings.geminiModel || 'gemini-3.8-flash';

    if (!apiKey) {
      throw new Error('Gemini API Key belum dikonfigurasi.');
    }

    const candidates = [
      ...new Set([primaryModel, 'gemini-3.8-flash', 'gemini-3-flash-preview', 'gemini-2.5-flash-lite']),
    ];

    let lastError = null;
    for (const model of candidates) {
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

      if (systemInstruction) {
        body.systemInstruction = {
          parts: [{ text: systemInstruction }],
        };
      }

      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(25000),
        });

        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.error) {
          lastError = new Error(data?.error?.message || `Gemini API error (${res.status})`);
          continue;
        }

        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        if (!text) {
          lastError = new Error('Gemini tidak mengembalikan teks.');
          continue;
        }

        return sanitizeThreadsText(text);
      } catch (err) {
        lastError = err;
      }
    }

    throw lastError || new Error('Semua model Gemini gagal merespons.');
  }

  buildFallbackReply({ commentUsername, commentText, ruleTemplate, isOutreach }) {
    const username = commentUsername || 'kak';
    if (ruleTemplate) {
      return sanitizeThreadsText(ruleTemplate.replace(/\{username\}/g, username));
    }
    if (isOutreach) {
      return sanitizeThreadsText(
        `Semangat @${username}! Kalau mau bikin CV bahasa Indonesia dan bahasa Inggris dengan format ATS (harga murah & keyword disesuaikan biar potensi dipanggil interview lebih besar), boleh chat/DM aku ya kak 🙏✨`
      );
    }
    const lower = (commentText || '').toLowerCase();
    if (lower.includes('link') || lower.includes('spill') || lower.includes('beli')) {
      return sanitizeThreadsText(
        `Halo @${username}! Untuk detail dan link-nya sudah aku taruh di bio ya, atau langsung DM aku aja kak 🙏✨`
      );
    }
    if (lower.includes('harga') || lower.includes('berapa') || lower.includes('order') || lower.includes('cv') || lower.includes('mau')) {
      return sanitizeThreadsText(
        `Halo @${username}! Harganya murah banget kak, langsung dibikinin CV bahasa Indonesia & Inggris format ATS. Boleh chat/DM aku ya kak! 😊`
      );
    }
    return sanitizeThreadsText(
      `Halo @${username}! Kalau mau bikin CV bahasa Indonesia dan bahasa Inggris dengan format ATS, boleh chat/DM aku ya kak 🙏✨`
    );
  }

  async generateReply({ postText, commentText, commentUsername, ruleTemplate, isOutreach = false }) {
    const settings = this.store.getSettings();

    if (!this.hasGeminiKey()) {
      return {
        text: this.buildFallbackReply({ commentUsername, commentText, ruleTemplate, isOutreach }),
        source: 'local-fallback',
      };
    }

    const promptParts = isOutreach
      ? [
          `Postingan Threads milik @${commentUsername || 'pengguna'}:\n"${postText || ''}"`,
          'Tugas: Balas postingan di atas dengan ramah & empati, lalu tawarkan secara halus bahwa kalau mau bikin CV bahasa Indonesia dan bahasa Inggris dengan format ATS (harga murah & keyword disesuaikan untuk potensi dapat panggilan interview), boleh chat/DM aku ya kak. Jangan bilang "terima kasih sudah mampir/komen". Maksimal 450 karakter, tanpa tanda kutip.',
        ]
      : [
          `Postingan Threads asli:\n"${postText || '(tidak ada teks)'}"`,
          `Komentar dari @${commentUsername || 'pengguna'}:\n"${commentText}"`,
          'Buat 1 balasan komentar Threads yang natural, ramah, relevan dengan komentar di atas, maksimal 450 karakter, tanpa tanda kutip pembungkus.',
        ];

    if (ruleTemplate) {
      promptParts.push(
        `Panduan/referensi jawaban yang diinginkan:\n"${ruleTemplate.replace(
          /\{username\}/g,
          commentUsername || 'kak'
        )}"`
      );
    }

    try {
      const text = await this.callGemini({
        parts: [{ text: promptParts.join('\n\n') }],
        systemInstruction: settings.aiSystemPrompt,
      });

      return { text, source: 'gemini' };
    } catch {
      return {
        text: this.buildFallbackReply({ commentUsername, commentText, ruleTemplate, isOutreach }),
        source: 'local-fallback',
      };
    }
  }

  async generatePost({ imageBase64, mimeType, topic, customPrompt }) {
    const settings = this.store.getSettings();
    const promptText = customPrompt || settings.autoPostPrompt;

    if (!this.hasGeminiKey()) {
      const baseTopic = topic || 'produk unggulan hari ini';
      return {
        text: sanitizeThreadsText(
          `Kok bisa ya ${baseTopic} seramai ini peminatnya? Gila sih ini, banyak banget yang nyari karena kualitasnya memang beda. Kalian udah coba belum? Cek detailnya di bio ya! 🔥`
        ),
        source: 'local-fallback',
      };
    }

    const parts = [];
    if (imageBase64 && mimeType) {
      parts.push({
        inlineData: {
          mimeType,
          data: imageBase64,
        },
      });
    }

    const fullPrompt = topic
      ? `${promptText}\n\nKonteks tambahan / topik:\n${topic}`
      : promptText;

    parts.push({ text: fullPrompt });

    const text = await this.callGemini({
      parts,
      systemInstruction:
        'Kamu adalah content creator Threads Indonesia yang jago membuat hook viral, informatif, dan call-to-action yang natural. Output selalu di bawah 450 karakter.',
    });

    return { text, source: 'gemini' };
  }
}

module.exports = { AiService };
