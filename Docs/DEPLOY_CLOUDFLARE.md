# Panduan Hosting & Deploy di Cloudflare Workers — e.Obs

Panduan lengkap untuk men-deploy aplikasi **e.Obs (HSE Observations Mobile App)** ke **Cloudflare Workers** (melayani aset statis `./public` sekaligus API Gateway `/api/gateway` melalui `src/index.js`).

> **Catatan**: Repository ini sudah dikonfigurasi dengan [`wrangler.jsonc`](./wrangler.jsonc), [`src/index.js`](./src/index.js), dan [`public/`](./public), sehingga langsung siap di-deploy oleh `npx wrangler deploy` sekaligus tetap kompatibel penuh dengan **Netlify** (`netlify.toml` + `netlify/functions/gateway.js`).

---

## 1. Prasyarat
1. **Google Apps Script (`code.js` & `appsscript.json`)** sudah di-deploy sebagai **Web App** (`Execute as: Me`, `Who has access: Anyone`).
2. Kode terbaru sudah di-push ke GitHub (`git push -u origin main`).
3. Anda memiliki akun [Cloudflare](https://dash.cloudflare.com) yang terhubung ke GitHub.

---

## 2. Langkah Deploy di Cloudflare Workers

1. Login ke [dash.cloudflare.com](https://dash.cloudflare.com).
2. Di menu kiri, pilih **Workers & Pages > Create > Import a repository (Git)**, lalu pilih **`semonpungkot-hsse/e-Obs`**.
3. Pengaturan build otomatis membaca [`wrangler.jsonc`](./wrangler.jsonc):
   - **Project name**: `e-obs`
   - **Deploy command**: `npx wrangler deploy`
   - **Static assets**: `./public`
   - **Worker entrypoint**: `src/index.js`
4. Buka **Settings > Variables and Secrets** (atau bagian **Environment variables** saat setup), lalu tambahkan variabel berikut:
   - `GAS_PRIMARY_URL`: URL Web App GAS utama (Read/Write dengan `LockService`).
   - `GAS_NODES`: Daftar URL Web App GAS dipisahkan koma untuk Load Balancing `GET`. Jika baru punya 1 akun GAS, isi sama dengan `GAS_PRIMARY_URL`.
   - `GROQ_API_KEY`: API key Groq Anda untuk fitur **AI HSE Assist** *(disarankan bertipe **Secret**)*.
   - `TRACKER_GAS_URL` *(opsional)*: URL Web App GAS khusus untuk dashboard **Tracker** (`/api/tracker`). Jika kosong, otomatis menggunakan `GAS_PRIMARY_URL`.
   *(Catatan: [`wrangler.jsonc`](./wrangler.jsonc) sudah menyertakan `"keep_vars": true` agar variabel/secret di Dashboard tidak terhapus saat `git push`.)*
5. Klik **Deploy** (atau **Retry build** jika Worker sudah dibuat sebelumnya). Build akan selesai dalam ±30 detik dan aplikasi langsung aktif!

---

## 3. Cara Update & Custom Domain

- **Auto-Deploy**: Setiap `git push` ke branch `main`, Cloudflare otomatis men-deploy versi baru.
- **Jika mengubah Variables / Secrets**: Tambahkan atau ubah di **Settings > Variables and Secrets**, lalu klik **Retry build / Deploy** agar Worker memuat nilai terbaru.
- **Custom Domain**: Di tab **Settings > Domains & Routes**, Anda bisa menautkan domain perusahaan (mis. `obs.perusahaananda.com`) secara gratis dengan SSL otomatis.

---

## 4. Perbandingan Singkat: Cloudflare Workers vs Netlify

| Fitur | Cloudflare Workers | Netlify |
| :--- | :--- | :--- |
| **Bandwidth Gratis** | **Unlimited** (untuk static assets & worker) | 100 GB / bulan |
| **Limit Request Gratis** | **100.000 request / hari** (~3 juta / bulan) | 125.000 request / bulan |
| **Edge Cache (`caches.default`)** | Sangat cepat di jaringan Edge global Cloudflare | Sangat baik (`s-maxage` CDN Netlify) |
| **Setup `.env` dari GitHub** | Input di Dashboard (**Variables and Secrets**) | Otomatis deteksi `.env.example` (*Paste a .env file*) |
