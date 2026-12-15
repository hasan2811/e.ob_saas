# e.Obs | HSE Observations Mobile App

Aplikasi pelaporan dan pemantauan observasi K3 (**Health, Safety & Environment**) berbasis mobile-first PWA yang dirancang untuk kerja lapangan dengan koneksi tidak stabil. Menggunakan **IndexedDB Stale-While-Revalidate**, **Netlify Edge Cache & Load Balancer**, **Google Apps Script + Google Sheets**, serta **AI HSE Assist (Groq)**.

---

## Fitur Utama

1. **Arsitektur Caching 5-Lapis & Zero-Latency**:
   - **IndexedDB SWR (`eobs_swr_db`)**: Render instan `< 20 ms` saat aplikasi dibuka, lalu sinkronisasi di latar belakang.
   - **Delta Sync (`?etag=...`)**: Backend mengecek versi di `PropertiesService` dan membalas `not_modified` (`< 1 KB`) tanpa membaca Spreadsheet jika data belum berubah.
   - **Netlify Edge Cache**: Header `Cache-Control: public, max-age=0, s-maxage=30, stale-while-revalidate=300` pada `/api/gateway`.
   - **GAS Multi-Tier Cache (`CacheService` + Chunking)**: Data dipecah `< 100 KB` per key (`FEED_CHUNK_0..N`) dan otomatis di-invalidate pada setiap `doPost`.
   - **Service Worker (`sw.js`)**: App Shell precaching agar tetap terbuka saat sinyal lemah/offline.

2. **Cursor Pagination & Infinite Scroll**:
   - Backend membaca dari baris terbaru dengan `?cursor=OBS_ID&limit=25` dan proyeksi ringkas (`?fields=summary`).
   - Frontend merender bertahap per 25 kartu via `IntersectionObserver`, serta melakukan *lazy-fetch* (`?action=getDetail&id=...`) saat detail observasi dibuka.

3. **Load Balancer Google Apps Script & Cache Settings**:
   - **Write Split**: Semua `POST` dikirim ke `GAS_PRIMARY_URL` (dilindungi `LockService`).
   - **Read Split & Failover**: Semua `GET` didistribusikan Round-Robin ke `GAS_NODES` dengan *automatic failover* jika node sibuk/timeout.
   - `Master_Settings` di-cache di `CacheService` (`SETTINGS_CACHE`) selama 10 menit, dan `appsscript.json` memakai timezone `Asia/Makassar` (WITA / UTC+8).
   - URL GAS dan API key tersembunyi sepenuhnya di server (tidak ada di `index.html`).

4. **Installable Mobile PWA & Native UX**:
   - **PWA Siap Install**: Lengkap dengan `manifest.webmanifest`, ikon (`icons/icon-192.png`, `icon-512.png`, `apple-touch-icon.png`, `icon.svg`), dan tombol **Install App** (`beforeinstallprompt`).
   - **Splash Screen + Early Preload**: Animasi **HSSE Technology** menyamarkan proses preload `IndexedDB` dan *warm-up* GAS di latar belakang sejak `DOMContentLoaded`.
   - **Offline Outbox & Auto-Sync**: Laporan baru dan *follow-up action* yang dibuat saat offline otomatis masuk antrean `outbox` IndexedDB dan terkirim saat koneksi kembali.
   - **Native Feel**: Bottom Navigation Bar (**All Obs** | **`+`** | **Tracker**), Pull-to-Refresh, *haptic feedback* (`navigator.vibrate`), banner mode offline, serta tombol **Support WhatsApp** di halaman login (nomor WA diatur terpusat lewat `SUPPORT_WHATSAPP_NUMBER` di `code.js`).
   - **Live Analytics Tracker (`public/tracker.html` & `tracker.js`)**: Dapat diakses dari tombol kanan Bottom Bar (**Tracker**, header tunggal), menampilkan KPI **Negative** (`Total UA + UC`), dan di-preload secara *deferred* di latar belakang setelah `index.html` siap agar tidak memperlambat loading awal.

5. **Form Observasi Cerdas & AI HSE Assist**:
   - **Urutan Form Terstruktur**: `Contractor` -> `Location` -> `Date & Time` (otomatis *current timestamp* dengan toggle `Custom`) -> `Observation Detail` -> `Type of Finding` -> `Type of Hazard`.
   - **Filter `Assign To` per Company**: Dropdown PIC otomatis hanya menampilkan user dari company/contractor yang dipilih.
   - **AI HSE Assist (Groq)**: Memperbaiki tata bahasa & typo teks observasi (`refinedDescription`) sekaligus mengisi otomatis *Type of Finding*, *Type of Hazard*, *Severity*, dan *Recommendation Action* layaknya Senior HSE Expert.
   - **Skala Warna Severity & Tanggal**: Badge severity pada detail memakai skala warna (`Minor` kuning, `Major` orange, `Serious` merah, `Positive Observation` hijau). Kartu menampilkan waktu relatif (`Just now`, `5m`, `2h`) untuk `< 24 jam`, dan format pendek (`27 Nov 26`) untuk `>= 1 hari`.

---

## Struktur Proyek

```text
e.Obs/
├── index.html                        # Frontend PWA (UI, IndexedDB SWR + Outbox, Splash Preload, AI Assist)
├── manifest.webmanifest              # Web App Manifest untuk Install PWA di Android & iOS
├── icons/                            # Ikon PWA (icon.svg, icon-192.png, icon-512.png, apple-touch-icon.png)
├── sw.js                             # Service Worker (App Shell, Manifest, Icons & CDN Caching)
├── code.js                           # Google Apps Script Backend Utama (API, CacheService Chunking, Settings Cache)
├── tracker.js                        # Google Apps Script Backend untuk Tracker Live Analytics (?action=list)
├── appsscript.json                   # Konfigurasi Manifest Apps Script (TimeZone Asia/Makassar)
├── netlify.toml                      # Konfigurasi Redirect /api/* & Cache Headers
├── netlify/
│   └── functions/
│       └── gateway.js                # Netlify Function: Load Balancer, Edge Proxy & Groq AI Gateway
├── functions/
│   └── api/
│       ├── gateway.js                # Cloudflare Pages Function: Load Balancer, Edge Cache & Groq AI
│       └── data.js                   # Alias route /api/data untuk Cloudflare Pages
├── dev-server.js                     # Server lokal zero-dependency untuk development
├── .env.example                      # Template environment variables
├── .gitignore                        # Mengecualikan .env dan folder build/cache
├── DEPLOY_NETLIFY.md                 # Panduan lengkap hosting & deploy di Netlify
├── DEPLOY_CLOUDFLARE.md              # Panduan lengkap hosting & deploy di Cloudflare Pages
├── PRD.md                            # Product Requirements Document & Blueprint Sistem
└── AI_RULES_AND_SKILLS.md            # Pedoman Rules, Kontrak API & Playbook untuk AI Assistant
```

---

## Menjalankan di Lokal (Development)

1. Salin `.env.example` menjadi `.env` lalu isi nilainya:
   ```powershell
   Copy-Item .env.example .env
   ```
   Isi `GAS_PRIMARY_URL`, `GAS_NODES`, dan `GROQ_API_KEY` di `.env`.
2. Jalankan server lokal:
   ```powershell
   node dev-server.js
   ```
3. Buka browser dan akses `http://localhost:8888`.
   *(Jangan membuka `index.html` langsung via `file://`, karena `/api/gateway` membutuhkan HTTP server).*

---

## Deploy ke Produksi

### 1. Google Apps Script (`code.js`)
1. Buka project Google Apps Script Anda, tempel isi `code.js` dan `appsscript.json`.
2. Jalankan fungsi `setupDatabaseStructure()` sekali untuk memastikan tab `user`, `Master_Settings`, dan `Data_Observations` tersedia.
3. Klik **Deploy > New deployment** (atau **Manage deployments > Edit > New version**) sebagai **Web App** (`Execute as: Me`, `Who has access: Anyone`).
4. Salin URL Web App. *(Opsional: buat 1–2 deployment tambahan di akun Google lain untuk `GAS_NODES` Read Load Balancing).*

### 2. Hosting Frontend & API Gateway (Pilih Salah Satu)
- **[DEPLOY_NETLIFY.md](./DEPLOY_NETLIFY.md)** — Panduan lengkap deploy di **Netlify** (`netlify/functions/gateway.js`).
- **[DEPLOY_CLOUDFLARE.md](./DEPLOY_CLOUDFLARE.md)** — Panduan lengkap deploy di **Cloudflare Workers** (`src/index.js` + `wrangler.jsonc`).

---

## Dokumentasi Tambahan

- **[PRD.md](./PRD.md)** — Spesifikasi lengkap produk, arsitektur caching, state-machine, dan skema Google Sheets.
- **[AI_RULES_AND_SKILLS.md](./AI_RULES_AND_SKILLS.md)** — Aturan teknis, kontrak API `/api/gateway`, dan panduan pengembangan lanjutan.
- **[DEPLOY_NETLIFY.md](./DEPLOY_NETLIFY.md)** — Panduan hosting di Netlify.
- **[DEPLOY_CLOUDFLARE.md](./DEPLOY_CLOUDFLARE.md)** — Panduan hosting di Cloudflare Workers.
