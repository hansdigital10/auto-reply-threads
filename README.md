# Threads Auto-Reply & AI Studio

Aplikasi lokal untuk **auto-reply komentar Threads**, **auto-post dengan Gemini AI**, dan **cerita affiliate berantai**, mendukung **banyak akun Threads** (mis. akun jasa CV dan akun affiliate). Tanpa Telegram dan tanpa n8n.

## Menjalankan
```bash
npm install
npm start
```
Buka **http://localhost:3456** (server hanya menerima koneksi dari komputer ini). Di Windows bisa pakai `start-app.bat`.

## Multi-akun
- Pilih akun aktif lewat dropdown **Akun aktif** di sidebar. Tambah akun di **Koneksi & Pengaturan → Akun Threads**.
- Setiap akun punya data sendiri: token, aturan balasan, aturan pencarian, riwayat balasan, produk, persona AI, batas outreach, dan **profil login browser** sendiri.
- Pengaturan global (bersama): Gemini API Key, model, Apify, interval worker, Dry-Run.
- Saat pindah akun, auto-reply otomatis **dihentikan** supaya tidak membalas dari akun yang salah. Aktifkan lagi dari dashboard.
- Jenis akun menentukan preset awal:
  - **Jasa CV**: aturan tanya harga/link, outreach ke orang yang cari kerja (batas awal 15 per 24 jam).
  - **Affiliate**: aturan tanya link/cocok-buat-siapa, **outreach nonaktif** (batas 0), fokus ke cerita.
  - **Lainnya**: kosong.
- Upgrade dari versi satu-akun: `data/db.json` lama otomatis dipindah menjadi akun `default` (salinan cadangan: `data/db.json.cadangan-sebelum-multi-akun`).

## Cerita Affiliate (Auto-Post AI → Cerita Affiliate)
1. Tambah produk (nama, link affiliate, catatan keunggulan **asli**).
2. Isi sudut cerita, target pembaca, jumlah bagian, lalu **Generate Cerita**.
3. Edit tiap bagian, lalu **Terbitkan Thread Berantai** (bagian 1 jadi postingan, bagian berikutnya balasan berantai).

Aturan penting: link **dipasang aplikasi, bukan AI**; AI dilarang mengarang testimoni/angka hasil/klaim di luar catatan produk; keterangan "(link affiliate)" ditambahkan secara default.

## Balas komentar & outreach
- **Balas komentar di postingan sendiri** lewat API resmi Threads (aturan keyword `contains`/`exact`/`regex`, template `{username}` atau AI, AI Fallback).
- **Outreach** (balas postingan orang lain lewat browser) punya pengaman: batas per 24 jam per akun, jeda acak antar balasan, cooldown per orang (default 14 hari), dan pengecekan akun yang login di browser sama dengan akun aktif. Outreach lewat browser melanggar ketentuan otomatisasi platform dan bisa membuat akun dibatasi, gunakan dengan hemat dan jangan pakai akun utama untuk uji coba.

## Menghubungkan akun
1. **Koneksi & Pengaturan**, masukkan **Threads Access Token** (izin `threads_basic`, `threads_content_publish`, `threads_manage_replies`, opsional `threads_keyword_search`) lalu **Verifikasi & Hubungkan**, atau tambah akun baru dengan token langsung dari form **Tambah akun baru**.
2. Masukkan **Gemini API Key**, matikan **Mode Demo**, simpan.
3. Untuk outreach/pencarian via browser: klik **Login Threads** (tab Cari & Balas Orang) dan login ke akun yang sedang aktif.

## Pengujian
```bash
npm test
```

## Catatan keamanan
- `data/db.json` berisi token dan API key dalam bentuk teks biasa; folder `data/` sudah di-`.gitignore`. Jangan di-commit atau dibagikan.
- Jika token pernah terkirim ke tempat lain, buat ulang token di Meta for Developers.
