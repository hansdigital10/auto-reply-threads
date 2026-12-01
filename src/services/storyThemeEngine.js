const crypto = require('crypto');

const STORY_STRUCTURES = [
  {
    id: 'hook_konflik_twist',
    label: 'Hook -> Konflik -> Twist -> Product Intro -> Closing',
    guidance:
      'Mulai dengan kejadian tak terduga (hook), lanjutkan dengan konflik/kendala kecil, beri twist yang bikin senyum/kaget, baru perkenalkan produk secara natural sebagai pemicu twist, tutup dengan pertanyaan ringan.',
  },
  {
    id: 'pov_situasi_discovery',
    label: 'POV -> Situasi Lucu -> Product Discovery -> Closing',
    guidance:
      'Gunakan sudut pandang spesifik (POV), bangun situasi lucu atau absurd yang akrab di kehidupan sosial, ceritakan momen penemuan produk tanpa terkesan jualan, tutup dengan ajakan santai.',
  },
  {
    id: 'pertanyaan_cerita_rekomendasi',
    label: 'Pertanyaan Menarik -> Cerita -> Rekomendasi',
    guidance:
      'Buka dengan pertanyaan pemantik rasa penasaran (bukan "Pernah nggak sih"), lanjutkan cerita singkat yang menjawab pertanyaan itu, lalu selipkan produk sebagai rekomendasi natural.',
  },
  {
    id: 'dialog_konflik_solusi',
    label: 'Dialog -> Konflik -> Solusi/Rekomendasi',
    guidance:
      'Awali dengan potongan dialog singkat dua orang (teman/pasangan/keluarga), kembangkan perbedaan selera atau dilema kecil di antara mereka, lalu produk muncul sebagai titik temu.',
  },
  {
    id: 'hipotetis_kejadian_produk',
    label: 'Pengalaman Hipotetis -> Kejadian Menarik -> Produk',
    guidance:
      'Mulai dengan skenario andai/bayangkan yang unik dan spesifik, kembangkan jadi kejadian menarik atau kocak, lalu kaitkan ke produk di bagian akhir.',
  },
  {
    id: 'perbandingan_dilema_penutup',
    label: 'Perbandingan -> Dilema -> Penutup',
    guidance:
      'Bandingkan dua kebiasaan atau dua tipe orang, munculkan dilema memilih yang bikin geregetan tapi lucu, lalu tutup dengan produk sebagai pilihan paling masuk akal.',
  },
  {
    id: 'curiosity_buildup_reveal',
    label: 'Curiosity -> Build-up -> Reveal -> Closing',
    guidance:
      'Bangun rasa penasaran di awal tanpa langsung menyebut nama produk, perkuat dengan detail reaksi/kejadian di build-up, ungkap produknya di bagian product_intro, lalu tutup dengan CTA ringan.',
  },
];

const POV_OPTIONS = [
  {
    id: 'first_person',
    label: 'Orang Pertama (aku/gue)',
    instruction: 'Gunakan sudut pandang orang pertama ("aku" atau "gue"), tetapi hindari latar pulang kerja atau rebahan di kamar.',
  },
  {
    id: 'observer_third',
    label: 'Pengamat / Orang Ketiga (teman, pasangan, adik, rekan)',
    instruction: 'Ceritakan dari sudut pandang mengamati tingkah teman, pasangan, adik, atau orang sekitar terhadap produk (bukan pengalaman pribadi pulang kerja).',
  },
  {
    id: 'dialogue_driven',
    label: 'Berbasis Dialog Singkat',
    instruction: 'Gunakan potongan percakapan nyata antar dua orang sebagai penggerak cerita.',
  },
  {
    id: 'second_person',
    label: 'Orang Kedua (POV kamu/kalian)',
    instruction: 'Ajak pembaca masuk langsung ke skenario menggunakan "kamu" atau format POV yang hidup.',
  },
  {
    id: 'collective_pov',
    label: 'POV Kolektif / Kebiasaan Netizen',
    instruction: 'Angkat kebiasaan unik banyak orang ("tipe orang yang...", "kita semua pasti punya teman yang...") yang mengarah ke produk.',
  },
];

const THEME_CATALOG = [
  // A. DAILY LIFE (explicitly avoiding pulang kantor / duduk di kamar)
  {
    id: 'daily_antre_kafe',
    category: 'daily_life',
    setting: 'di kafe atau meja nongkrong akhir pekan',
    conflict: 'nunggu teman yang telat datang lalu melihat sesuatu menarik',
    themeTitle: 'Kejadian random saat nunggu teman di luar',
    domains: ['all'],
  },
  {
    id: 'daily_scrolling_grup',
    category: 'daily_life',
    setting: 'di grup chat keluarga atau teman',
    conflict: 'salah fokus sama foto atau link random yang dikirim orang lain',
    themeTitle: 'Salah fokus di grup chat',
    domains: ['all'],
  },
  {
    id: 'daily_jalan_santai',
    category: 'daily_life',
    setting: 'saat jalan-jalan santai di akhir pekan',
    conflict: 'niat awal cuma cari angin tapi ketemu detail kecil yang mencuri perhatian',
    themeTitle: 'Temuan tak terduga saat jalan akhir pekan',
    domains: ['collectible_decor', 'fashion_beauty', 'food_beverage', 'general'],
  },
  {
    id: 'daily_beres_minggu',
    category: 'daily_life',
    setting: 'saat beres-beres rak atau sudut ruangan di hari Minggu',
    conflict: 'sadar ada ruang kosong atau barang lama yang bikin suasana terasa hambar',
    themeTitle: 'Momen beres-beres akhir pekan yang memicu ide baru',
    domains: ['collectible_decor', 'workspace_tech', 'general'],
  },

  // B. RELATIONSHIP & SOCIAL
  {
    id: 'social_kado_teman',
    category: 'relationship_social',
    setting: 'saat bingung mencari kado ulang tahun atau apresiasi untuk teman',
    conflict: 'semua ide kado terasa membosankan dan terlalu pasaran',
    themeTitle: 'Misi mencari kado unik biar nggak pasaran',
    domains: ['collectible_decor', 'fashion_beauty', 'food_beverage', 'general'],
  },
  {
    id: 'social_reaksi_tamu',
    category: 'relationship_social',
    setting: 'saat teman atau kerabat mampir dan memperhatikan isi meja/rak',
    conflict: 'benda kecil justru lebih mencuri perhatian tamu daripada barang mahal',
    themeTitle: 'Reaksi orang lain yang malah salfok',
    domains: ['collectible_decor', 'workspace_tech', 'general'],
  },
  {
    id: 'social_rekomendasi_pasangan',
    category: 'relationship_social',
    setting: 'obrolan santai dengan pasangan atau saudara',
    conflict: 'awalnya ngeledek selera pasangan, ujung-ujungnya malah ikutan tertarik',
    themeTitle: 'Kena racun selera pasangan atau saudara',
    domains: ['all'],
  },
  {
    id: 'social_adu_favorit',
    category: 'relationship_social',
    setting: 'diskusi seru bareng teman satu hobi',
    conflict: 'debat ringan soal pilihan mana yang paling lucu atau paling worth it',
    themeTitle: 'Adu selera dan pilihan favorit bareng teman',
    domains: ['collectible_decor', 'food_beverage', 'fashion_beauty', 'general'],
  },

  // C. HUMOR & COMEDY
  {
    id: 'humor_dilema_varian',
    category: 'humor_comedy',
    setting: 'di halaman pilihan varian marketplace',
    conflict: 'niat cuma pilih satu tapi malah berdebat sama diri sendiri selama berhari-hari',
    themeTitle: 'Dilema memilih varian yang sama-sama menggemaskan',
    domains: ['collectible_decor', 'food_beverage', 'fashion_beauty', 'general'],
  },
  {
    id: 'humor_gagal_puasa_checkout',
    category: 'humor_comedy',
    setting: 'momen janji ke diri sendiri buat hemat bulan ini',
    conflict: 'pertahanan dompet runtuh cuma gara-gara lihat sesuatu yang terlalu lucu/berguna',
    themeTitle: 'Perang batin antara niat hemat dan godaan checkout',
    domains: ['all'],
  },
  {
    id: 'humor_antijualan_jadi_fans',
    category: 'humor_comedy',
    setting: 'awal yang skeptis dan merasa nggak butuh barang beginian',
    conflict: 'kena karma omongan sendiri setelah lihat langsung wujud aslinya',
    themeTitle: 'Dulu bilang nggak butuh, sekarang malah paling semangat',
    domains: ['all'],
  },
  {
    id: 'humor_situasi_absurd',
    category: 'humor_comedy',
    setting: 'momen absurd saat barang kecil punya efek kelewat besar ke mood',
    conflict: 'hal sepele yang harusnya biasa saja malah jadi bahan ketawa seharian',
    themeTitle: 'Situasi absurd tapi terlalu relatable',
    domains: ['all'],
  },

  // D. POV STORYTELLING
  {
    id: 'pov_kolektor_dadakan',
    category: 'pov_storytelling',
    setting: 'sudut pandang orang yang awalnya cuma beli satu buat pajangan',
    conflict: 'satu benda terlihat kesepian kalau nggak ada temannya',
    themeTitle: 'POV beli satu tapi terasa kurang kalau nggak ada temannya',
    domains: ['collectible_decor', 'food_beverage', 'general'],
  },
  {
    id: 'pov_benda_ikonik',
    category: 'pov_storytelling',
    setting: 'POV jadi orang yang mejanya paling sering ditanya "beli di mana?"',
    conflict: 'benda utama nggak pernah ditanya, justru detail kecilnya yang viral di tongkrongan',
    themeTitle: 'POV punya satu detail unik yang selalu bikin orang kepo',
    domains: ['collectible_decor', 'workspace_tech', 'fashion_beauty', 'general'],
  },
  {
    id: 'pov_anti_ribet',
    category: 'pov_storytelling',
    setting: 'POV orang yang malas ribet tapi pengen hasil rapi/estetik',
    conflict: 'pengen suasana baru tanpa harus bongkar ulang semuanya',
    themeTitle: 'POV pengen upgrade suasana tanpa ribet',
    domains: ['workspace_tech', 'collectible_decor', 'service_digital', 'general'],
  },

  // E. PRODUCT DISCOVERY
  {
    id: 'discovery_kena_racun_meja_orang',
    category: 'product_discovery',
    setting: 'di meja belajar/kerja milik teman atau di video singkat orang lain',
    conflict: 'fokus buyar gara-gara ngelihat satu benda unik di pojokan frame',
    themeTitle: 'Ketemu produk gara-gara salfok di tempat orang lain',
    domains: ['collectible_decor', 'workspace_tech', 'general'],
  },
  {
    id: 'discovery_bandingkan_opsi',
    category: 'product_discovery',
    setting: 'saat membandingkan beberapa alternatif barang sejenis',
    conflict: 'banyak pilihan mirip tapi cuma satu yang punya karakter atau fungsi pas',
    themeTitle: 'Proses membandingkan pilihan sampai nemu yang klik',
    domains: ['all'],
  },
  {
    id: 'discovery_desain_mencuri_hati',
    category: 'product_discovery',
    setting: 'saat cari barang lain tapi malah ketemu desain yang bikin berhenti scroll',
    conflict: 'tujuan awal cari barang serius, malah nyasar ke benda yang bikin senyum',
    themeTitle: 'Nyasar ke barang unik gara-gara desainnya',
    domains: ['collectible_decor', 'fashion_beauty', 'general'],
  },

  // F. LIFESTYLE
  {
    id: 'lifestyle_detoks_layar',
    category: 'lifestyle',
    setting: 'mengisi waktu luang di akhir pekan tanpa terus-terusan lihat layar HP',
    conflict: 'bosan scrolling media sosial tapi bingung aktivitas santai yang ringan',
    themeTitle: 'Aktivitas ringan pengisi waktu luang biar nggak melototin HP terus',
    domains: ['collectible_decor', 'food_beverage', 'general'],
  },
  {
    id: 'lifestyle_upgrade_sudut_belajar',
    category: 'lifestyle',
    setting: 'menata ulang meja belajar atau sudut baca agar lebih hidup',
    conflict: 'meja terasa kaku dan terlalu serius, butuh sentuhan karakter atau fungsi baru',
    themeTitle: 'Bikin meja belajar/hobi punya karakter sendiri',
    domains: ['collectible_decor', 'workspace_tech', 'general'],
  },
  {
    id: 'lifestyle_hobi_baru',
    category: 'lifestyle',
    setting: 'mencoba hobi kecil baru yang nggak butuh modal atau ruang besar',
    conflict: 'pengen punya koleksi atau rutinitas kecil yang bikin senang tiap dilihat',
    themeTitle: 'Mulai hobi koleksi kecil yang ramah ruang',
    domains: ['collectible_decor', 'food_beverage', 'general'],
  },

  // G. CREATIVE FICTION & WILDCARD
  {
    id: 'fiction_misi_rahasia_kado',
    category: 'creative_fiction',
    setting: 'skenario fiktif ringan tentang misi menyelamatkan acara tukar kado dadakan',
    conflict: 'waktu mepet dan semua toko penuh barang generik',
    themeTitle: 'Cerita mini: misi penyelamatan tukar kado dadakan',
    domains: ['collectible_decor', 'fashion_beauty', 'food_beverage', 'general'],
  },
  {
    id: 'fiction_plot_twist_diremehkan',
    category: 'creative_fiction',
    setting: 'skenario fiktif ringan tentang benda yang awalnya diremehkan',
    conflict: 'semua orang mengira barang itu cuma pajangan biasa, ternyata jadi rebutan',
    themeTitle: 'Cerita mini dengan plot twist benda yang awalnya diremehkan',
    domains: ['all'],
  },
  {
    id: 'creative_wildcard',
    category: 'creative_wildcard',
    setting: 'latar bebas di luar rutinitas kerja/kamar (mis. kedai kopi, perpustakaan, acara komunitas, perjalanan kereta, atau obrolan nongkrong)',
    conflict: 'konflik orisinal yang diciptakan khusus mengikuti keunikan produk',
    themeTitle: 'Tema orisinal bebas di luar daftar standar',
    domains: ['all'],
  },
];

const FORBIDDEN_TROPES = [
  'pulang kantor atau selesai bekerja lalu duduk di kamar',
  'rebahan di kasur sambil scrolling tanpa konteks baru',
  'membuka cerita dengan "Pernah nggak sih"',
  'pola klise "awalnya cuma dibiarin, eh lama-lama..."',
  'review produk kaku seperti brosur spesifikasi',
];

const STOPWORDS_ID = new Set([
  'yang', 'dan', 'di', 'ke', 'dari', 'ini', 'itu', 'untuk', 'dengan', 'pada', 'atau',
  'jadi', 'karena', 'kalau', 'sama', 'buat', 'tapi', 'juga', 'aja', 'nih', 'sih', 'kok',
  'ya', 'yg', 'ga', 'nggak', 'tidak', 'ada', 'bisa', 'mau', 'lagi', 'udah', 'sudah',
  'aku', 'gue', 'kamu', 'kita', 'mereka', 'satu', 'dua', 'baru', 'lebih', 'banget',
  'seperti', 'saat', 'pas', 'waktu', 'hari', 'orang', 'hal', 'barang', 'produk',
]);

function randomPick(items) {
  if (!Array.isArray(items) || !items.length) return null;
  const idx = crypto.randomInt(0, items.length);
  return items[idx];
}

function classifyProductCategory(productContext = {}, storyDirection = {}) {
  const haystack = `${productContext.name || ''} ${productContext.notes || ''} ${storyDirection.angle || ''}`.toLowerCase();
  if (/\b(brick|bricks|lego|miniatur|figure|figur|koleksi|pajangan|dekor|boneka|lucu|keychain|gantungan)\b/i.test(haystack)) {
    return 'collectible_decor';
  }
  if (/\b(meja|kursi|lampu|keyboard|mouse|monitor|desk|laptop|stand|charger|rak|kerja|wfh)\b/i.test(haystack)) {
    return 'workspace_tech';
  }
  if (/\b(kopi|teh|snack|cemilan|camilan|makan|minum|minuman|sachet|coklat|matcha|rasa|pedas)\b/i.test(haystack)) {
    return 'food_beverage';
  }
  if (/\b(cv|ats|jasa|template|ebook|kursus|desain|editing|aplikasi|software|review)\b/i.test(haystack)) {
    return 'service_digital';
  }
  if (/\b(baju|kaos|sepatu|tas|skincare|parfum|lip|serum|outfit|jam tangan)\b/i.test(haystack)) {
    return 'fashion_beauty';
  }
  return 'general';
}

function tokenizeMeaningful(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS_ID.has(w));
}

function jaccardSimilarity(tokensA, tokensB) {
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  if (!setA.size || !setB.size) return 0;
  let intersection = 0;
  for (const t of setA) {
    if (setB.has(t)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union ? intersection / union : 0;
}

function extractPlotSkeleton(text) {
  const lower = String(text || '').toLowerCase();
  const tags = [];
  if (/(pulang kerja|pulang kantor|selesai kerja|habis kerja|lembur|pulang kuliah|habis kuliah)/i.test(lower)) {
    tags.push('after_work_or_class');
  }
  if (/(di kamar|kamar kos|rebahan|kasur)/i.test(lower)) {
    tags.push('bedroom_setting');
  }
  if (/(kafe|kopi|nongkrong|mal|mall|toko|kereta|antre)/i.test(lower)) {
    tags.push('outside_setting');
  }
  if (/(kado|hadiah|ulang tahun|tukar kado|teman|pasangan|adik|kakak)/i.test(lower)) {
    tags.push('social_gift_or_friend');
  }
  if (/(dialog|"[^"]{5,}")/i.test(lower)) {
    tags.push('dialogue_pattern');
  }
  if (/(varian|milih|pilih yang mana|bingung pilih|dilema)/i.test(lower)) {
    tags.push('choice_dilemma');
  }
  if (/(checkout|keranjang|khilaf|diskon|hemat)/i.test(lower)) {
    tags.push('impulse_checkout');
  }
  if (/(pajangan|rak|meja belajar|meja kerja|koleksi)/i.test(lower)) {
    tags.push('display_or_collection');
  }
  if (/(lihat|nemu|ketemu|scroll).{0,60}(beli|checkout|bungkus|order)/i.test(lower)) {
    tags.push('see_then_buy_arc');
  }
  return tags;
}

function selectCreativeBrief({ productContext = {}, storyDirection = {}, recentHistory = [] } = {}) {
  const domain = classifyProductCategory(productContext, storyDirection);
  const history = Array.isArray(recentHistory) ? recentHistory.slice(-10) : [];

  const recentThemeIds = new Set(history.slice(-6).map((h) => h.themeId).filter(Boolean));
  const recentCategories = history.slice(-3).map((h) => h.category).filter(Boolean);
  const recentStructures = new Set(history.slice(-3).map((h) => h.structure).filter(Boolean));
  const recentPovs = new Set(history.slice(-2).map((h) => h.pov).filter(Boolean));
  const recentSettings = new Set(history.slice(-4).map((h) => h.setting).filter(Boolean));

  const domainCandidates = THEME_CATALOG.filter(
    (t) => t.domains.includes('all') || t.domains.includes(domain)
  );

  // Score candidates: lower penalty = fresher
  const scoredThemes = domainCandidates.map((t) => {
    let penalty = 0;
    if (recentThemeIds.has(t.id)) penalty += 100;
    if (recentCategories.includes(t.category)) penalty += 30;
    if (recentCategories[recentCategories.length - 1] === t.category) penalty += 40;
    if (recentSettings.has(t.setting)) penalty += 25;
    // Slight preference for product-specific themes over generic 'all' when equally fresh
    if (!t.domains.includes('all')) penalty -= 5;
    return { theme: t, penalty, jitter: crypto.randomInt(0, 18) };
  });

  scoredThemes.sort((a, b) => a.penalty + a.jitter - (b.penalty + b.jitter));
  const topPool = scoredThemes.slice(0, Math.min(4, scoredThemes.length));
  const pickedTheme = randomPick(topPool).theme;

  const freshStructures = STORY_STRUCTURES.filter((s) => !recentStructures.has(s.id));
  const pickedStructure = randomPick(freshStructures.length ? freshStructures : STORY_STRUCTURES);

  const freshPovs = POV_OPTIONS.filter((p) => !recentPovs.has(p.id));
  const pickedPov = randomPick(freshPovs.length ? freshPovs : POV_OPTIONS);

  const recentHookSamples = history
    .slice(-5)
    .map((h) => h.hook)
    .filter(Boolean);

  const recentThemesSummary = history
    .slice(-5)
    .map((h) => `- [${h.category || '?'}] ${h.themeTitle || h.themeId} (latar: ${h.setting || '-'}, struktur: ${h.structure || '-'})`)
    .filter(Boolean);

  return {
    domain,
    themeId: pickedTheme.id,
    category: pickedTheme.category,
    themeTitle: pickedTheme.themeTitle,
    setting: pickedTheme.setting,
    conflict: pickedTheme.conflict,
    pov: pickedPov.id,
    povLabel: pickedPov.label,
    povInstruction: pickedPov.instruction,
    structure: pickedStructure.id,
    structureLabel: pickedStructure.label,
    structureGuidance: pickedStructure.guidance,
    forbiddenTropes: FORBIDDEN_TROPES,
    recentThemesSummary,
    recentHookSamples,
  };
}

function detectThemeRepetition({ hook = '', fullText = '', plan = null, creativeBrief = null, recentHistory = [] } = {}) {
  const history = Array.isArray(recentHistory) ? recentHistory : [];
  if (!history.length) {
    return { isTooSimilar: false, reasons: [] };
  }

  const reasons = [];
  const currentHookTokens = tokenizeMeaningful(hook);
  const currentFullTokens = tokenizeMeaningful(fullText);
  const currentSkeleton = new Set(extractPlotSkeleton(`${fullText} ${plan?.protagonistSituation || ''} ${plan?.conflict || ''}`));

  // Detect cliché work/bedroom trope even if not in history when overused
  const hasWorkBedroomCliché =
    currentSkeleton.has('after_work_or_class') && currentSkeleton.has('bedroom_setting');
  const recentWorkBedroomCount = history.filter((h) => {
    const sk = new Set(h.skeleton || extractPlotSkeleton(`${h.setting || ''} ${h.conflict || ''} ${h.hook || ''}`));
    return sk.has('after_work_or_class') || sk.has('bedroom_setting');
  }).length;

  if (hasWorkBedroomCliché && recentWorkBedroomCount >= 1) {
    reasons.push('Latar masih mengulang pola pulang kerja/kuliah atau di kamar yang sudah dipakai sebelumnya.');
  }

  for (const prev of history.slice(-6)) {
    // 1. Hook similarity
    if (prev.hook) {
      const prevHookTokens = tokenizeMeaningful(prev.hook);
      const hookSim = jaccardSimilarity(currentHookTokens, prevHookTokens);
      if (hookSim >= 0.45) {
        reasons.push(`Hook terlalu mirip dengan cerita sebelumnya ("${prev.hook.slice(0, 60)}...").`);
        break;
      }
      const curStart = String(hook || '').trim().toLowerCase().split(/\s+/).slice(0, 3).join(' ');
      const prevStart = String(prev.hook || '').trim().toLowerCase().split(/\s+/).slice(0, 3).join(' ');
      if (curStart && prevStart && curStart === prevStart) {
        reasons.push(`Pembukaan hook mengulang frasa awal yang sama ("${curStart}").`);
        break;
      }
    }

    // 2. Full story token + plot skeleton similarity
    if (prev.fullTextSample) {
      const prevFullTokens = tokenizeMeaningful(prev.fullTextSample);
      const fullSim = jaccardSimilarity(currentFullTokens, prevFullTokens);
      const prevSkeleton = new Set(prev.skeleton || extractPlotSkeleton(prev.fullTextSample));
      let sharedSkeleton = 0;
      for (const tag of currentSkeleton) {
        if (prevSkeleton.has(tag)) sharedSkeleton++;
      }
      if (fullSim >= 0.42 || (sharedSkeleton >= 2 && fullSim >= 0.25)) {
        reasons.push(`Alur, latar, dan konflik terlalu mirip dengan tema "${prev.themeTitle || prev.themeId}".`);
        break;
      }
    }
  }

  // 3. Check if structure & POV both match the immediately previous item
  const last = history[history.length - 1];
  if (last && creativeBrief) {
    if (last.themeId && last.themeId === creativeBrief.themeId && history.length >= 2) {
      reasons.push(`Tema "${creativeBrief.themeId}" baru saja digunakan.`);
    }
  }

  return {
    isTooSimilar: reasons.length > 0,
    reasons,
  };
}

module.exports = {
  STORY_STRUCTURES,
  POV_OPTIONS,
  THEME_CATALOG,
  FORBIDDEN_TROPES,
  classifyProductCategory,
  selectCreativeBrief,
  detectThemeRepetition,
  extractPlotSkeleton,
};
