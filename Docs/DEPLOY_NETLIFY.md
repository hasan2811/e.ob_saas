# Panduan Hosting & Deploy di Netlify — e.Obs

Panduan lengkap untuk men-deploy aplikasi **e.Obs (HSE Observations Mobile App)** ke **Netlify** menggunakan GitHub repository Anda.

---

## 1. Prasyarat
1. **Google Apps Script (`code.js` & `appsscript.json`)** sudah di-deploy sebagai **Web App** (`Execute as: Me`, `Who has access: Anyone`) dan Anda sudah memiliki URL `https://script.google.com/macros/s/.../exec`.
2. Kode terbaru sudah di-push ke GitHub (`git push -u origin main`).
3. Anda memiliki akun [Netlify](https://app.netlify.com) yang terhubung ke GitHub.

---

## 2. Langkah Deploy Pertama Kali di Netlify

1. Login ke [app.netlify.com](https://app.netlify.com).
2. Klik **Add new site > Import an existing project**.
3. Pilih **GitHub**, lalu pilih repository **`semonpungkot-hsse/e-Obs`**.
4. Pengaturan build otomatis terbaca dari file [netlify.toml](./netlify.toml):
   - **Build command**: *(kosong)*
   - **Publish directory**: `public`
   - **Functions directory**: `netlify/functions`
5. Pada bagian **Environment variables** (atau **KEYS AND SECRETS**):
   - Klik **Paste a .env file** (atau tambahkan satu per satu):
     - `GAS_PRIMARY_URL`: URL Web App GAS utama (Read/Write dengan `LockService`).
     - `GAS_NODES`: Daftar URL Web App GAS dipisahkan koma (untuk Load Balancing `GET`). Jika baru punya 1 akun GAS, isi sama dengan `GAS_PRIMARY_URL`.
     - `GROQ_API_KEY`: API key Groq Anda untuk fitur **AI HSE Assist**.
     - `TRACKER_GAS_URL` *(opsional)*: URL Web App GAS khusus untuk dashboard **Tracker** (`/api/tracker`). Jika kosong, otomatis menggunakan `GAS_PRIMARY_URL`.
6. Klik **Start building** / **Deploy site** dan tunggu ±30 detik hingga status menjadi **Published**.

---

## 3. Membuat Site Publik (Wajib untuk Tim Lapangan)

Secara default, preview site baru di Netlify terkadang berstatus **Private** (hanya bisa dibuka oleh akun Netlify Anda).
- Klik tombol **`Make public`** pada toolbar bawah (atau masuk ke **Site configuration > General > Access**), agar seluruh tim di lapangan bisa langsung membuka `https://e-obs.netlify.app` dan meng-install PWA di HP.

---

## 4. Cara Update & Redeploy

- **Setiap kali ada perubahan kode di GitHub (`git push`)**: Netlify otomatis mem-build dan mempublikasikan versi terbaru dalam ~30 detik.
- **Jika Anda mengubah Environment Variables** (`GAS_PRIMARY_URL`, `GAS_NODES`, `GROQ_API_KEY`): Masuk ke tab **Deploys > Trigger deploy > Deploy site** agar function `netlify/functions/gateway.js` membaca nilai terbaru.

---

## 5. Keunggulan & Catatan Teknis Netlify
- **Proxy & URL Hiding**: `/api/gateway` dan `/api/data` otomatis diarahkan ke `/.netlify/functions/gateway` oleh `netlify.toml`.
- **Edge Cache**: Respons `GET` memakai `Cache-Control: public, max-age=0, s-maxage=30, stale-while-revalidate=300`.
- **Limit Gratis Netlify**: 125.000 pemanggilan function/bulan dan 100 GB bandwidth/bulan (sangat cukup untuk tim lapangan dengan caching 5-lapis).
