# Threads Auto-Reply & AI Studio

Aplikasi web lengkap untuk **Auto-Reply Komentar Threads** dan **Auto-Post Threads dengan Gemini AI** — **tanpa Telegram** dan **tanpa n8n**.

## Fitur Utama
- **Auto-Reply Komentar Threads Otomatis**:
  - Background worker yang memantau komentar baru pada postingan Threads Anda secara berkala.
  - **Aturan Keyword** (`contains`, `exact`, `regex`) dengan balasan Template (`{username}`) atau **AI (Google Gemini)**.
  - **AI Fallback**: Jika komentar tidak cocok dengan keyword manapun, Gemini AI dapat membalas secara kontekstual dan ramah (< 500 karakter).
  - Anti double-reply (riwayat komentar tersimpan lokal di `data/db.json`) dan otomatis melewati komentar milik sendiri.
- **Auto-Post AI (Tanpa Telegram)**:
  - Upload gambar/screenshot produk atau tulis topik -> Gemini Vision/Text membuatkan caption Threads (< 450 karakter) -> Publish langsung ke akun Threads Anda.
- **Mode Demo / Sandbox**:
  - Bisa langsung dicoba & disimulasikan tanpa risiko memposting ke akun asli sebelum token dimasukkan.

## Cara Menjalankan
```bash
npm install
npm start
```
Lalu buka browser ke: **http://localhost:3456**

## Cara Menghubungkan ke Akun Threads Anda
1. Buka tab **Koneksi & Pengaturan** di dashboard.
2. Masukkan **Threads Access Token** Anda (dari Meta for Developers dengan izin `threads_basic`, `threads_content_publish`, `threads_manage_replies`), lalu klik **Verifikasi & Hubungkan**.
   - Atau gunakan opsi **OAuth** (isi Threads App ID & App Secret, lalu klik **Buka Halaman Login Threads OAuth**).
3. Masukkan **Google Gemini API Key** agar balasan AI & Auto-Post menggunakan Gemini.
4. Matikan centang **Mode Demo / Sandbox**, lalu klik **Simpan Semua Pengaturan**.
5. Kembali ke **Dashboard** dan klik **Aktifkan Auto-Reply**.

## Menjalankan Pengujian (Tests)
```bash
npm test
```
