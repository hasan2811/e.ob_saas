# Dokumentasi Arsitektur & Operasional: e-Obs SaaS (`app.hsse.tech`)

Dokumen ini merangkum seluruh arsitektur, alur bisnis, struktur kode, endpoint API, dan SOP deploy **e-Obs SaaS** (migrasi penuh dari Google Apps Script ke **Cloudflare Workers + Durable Objects + KV + Google Sheets/Drive REST API**).

---

* **Storefront & Payment:** `hsse.tech` (Astro + D1 + Lynk.id) — repo `hasan2811/hssetech`
* **e-Obs SaaS App:** `app.hsse.tech` (Worker `eobs-saas`) — repo **`hasan2811/e.ob_saas.git`**
* **Klien Pertama (Legacy):** `cgk5.site` (Worker `e-obs`) — **jangan disentuh**

---

## 1A. Dua Mode Workspace (Freemium SaaS)

1. **Mode Gratis — BYO Google Apps Script (`< 50 User`):**
   * User men-deploy Web App GAS di **akun Gmail mereka sendiri** (memanggil Library `eObs` Read-Only milik Owner + `runtimeConfig` via `getConfig_()`), sehingga **seluruh kuota eksekusi GAS (~30 *concurrent*) & Drive ditanggung Gmail masing-masing user**.
   * Pendaftaran lewat `POST /api/provision-free` (`https://app.hsse.tech/admin`) hanya meminta **Nama Project** + **URL Web App GAS (`/exec`)** — tanpa License Key.
   * Tracker `/<project>/tracker` otomatis berjalan dari 1 URL GAS utama lewat adapter `?action=getFeed` di [src/routes/tracker.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/src/routes/tracker.js) (atau opsional via Library `eObsTracker` di [tracker.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/tracker.js)).
2. **Mode Pro — Cloudflare Managed (`50+ User` & Audit SHA-256):**
   * Aktivasi memakai **License Key** sekali pakai (`EOBS-XXXX-XXXX-XXXX`) dari Lynk.id / `hsse.tech`.
   * Tanpa setup GAS; seluruh data tersimpan di Drive 5 TB Owner dengan kecepatan penuh Cloudflare Workers, proxy foto privat `/api/img`, Durable Object `TenantAuditSequencer`, dan `Audit_Ledger` HMAC-SHA256.

---

## 1B. Pemisahan 3 Layanan Cloudflare (Wajib Dijaga)

| Layanan | Domain | Worker Name | Akun Cloudflare | Fungsi |
| :--- | :--- | :--- | :--- | :--- |
| **Storefront & Payment** | `hsse.tech` / `www.hsse.tech` | `hsse-tech` | `2aa58bf9...` | Katalog produk Astro + D1 + checkout Lynk.id |
| **e-Obs SaaS App** | `app.hsse.tech` | `eobs-saas` | `2aa58bf9...` | Aplikasi multi-tenant, Portal Admin, Tracker, & Audit Chain |
| **Klien Pertama (Legacy)** | `cgk5.site` | `e-obs` | `semonpungkot` (`a2739426...`) | Sistem klien pertama yang sudah berjalan — **jangan disentuh** |

> **Aturan Emas:** Repository ini (`hasan2811/e.ob_saas.git`) hanya untuk Worker **`eobs-saas`** (`app.hsse.tech`). Jangan mengubah `"name"` di `wrangler.jsonc` kembali menjadi `"e-obs"` atau `"hsse-tech"`.

---

## 2. Arsitektur Multi-Tenant & Penyimpanan (5 TB Google Drive)

* **OAuth2 Terpusat:** Seluruh akses Google Sheets & Drive memakai **1 `GOOGLE_REFRESH_TOKEN`** milik akun `@gmail.com` 5 TB pemilik SaaS. Klien **tidak perlu** login Google OAuth dan tetap tidak menjadi *Owner* file (hak milik penuh tetap di Drive 5 TB Anda; email klien opsional diberi akses *Editor* pada Spreadsheet proyeknya saja).
* **KV Namespace (`KV_IAPPS`, ID: `fc9a4969b00f42f9a55dd169a86f4f4c`):**
  * `google_access_token` — Cache `access_token` OAuth2 (TTL ~50 menit).
  * `tenant:<client_id>` — Registry proyek (`spreadsheetId`, `folderId`, `projectStartDate`, `companyName`, `supportWhatsapp`, `active`, `tier`). Menjadi *kill-switch* lisensi (`active: false` → HTTP `403`).
  * `invite:<CODE>` — Lisensi aktivasi (`EOBS-XXXX-XXXX-XXXX`, `maxProjects`, `used`, `active`, `lastClientId`).
  * `cache:users:<client_id>` — Cache daftar user (`user!A:D`, TTL 120 detik).
  * `cache:settings:<client_id>` — Cache `Master_Settings!A:E` (TTL 300 detik).
  * `login_guard:<client_id>:<deviceId>` — Proteksi brute-force login (3x → 1 jam, 4x → 10 hari, 5x → permanen).
  * `feed_ver:<client_id>` — ETag & `lastUpdated` untuk *delta sync* `getFeed`.
  * `chain_head:<client_id>` — Jangkar (*anchor*) `seq` & `current_hash` terakhir untuk `Audit_Ledger`.
  * `checkpoint:<client_id>:<YYYY-MM-DD>` — Snapshot jangkar harian dari Cron `23:59 UTC`.
  * `rl:<scope>:<ip>` — Rate-limit counter per IP (`license_check`, `provision_license`, `provision_free`).

---

## 3. Struktur Kode (`src/` & `public/`)

### Backend (`src/`)
* [src/index.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/src/index.js) — Router utama Worker, cron `scheduled()`, serta ekspor Durable Object `TenantAuditSequencer`.
* [src/lib/http.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/src/lib/http.js) — Helper `jsonResponse` & `CORS_HEADERS`.
* [src/lib/googleClient.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/src/lib/googleClient.js) — OAuth token manager, `fetchWithRetry` (`429`/`503`), serta wrapper Sheets API v4 (`getSheetValues`, `appendSheetValues`, `updateSheetValues`, `clearSheetRange`, `deleteSheetRow`, `batchUpdateSpreadsheet`).
* [src/lib/driveClient.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/src/lib/driveClient.js) — Upload gambar Base64 *multipart* ke Drive + hitung `photo_sha256`, serta `fetchDriveImage`.
* [src/lib/jwt.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/src/lib/jwt.js) — Sign & verify JWT (HMAC-SHA256 via Web Crypto API, berlaku 24 jam).
* [src/lib/tenant.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/src/lib/tenant.js) — `getTenant()` & `getMasterSettingsForTenant()` (default `supportWhatsapp`: `6281366303014`).
* [src/lib/auth.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/src/lib/auth.js) — Middleware `authenticateRequest()` (validasi Bearer JWT + `tenant.active`).
* [src/lib/setupDatabase.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/src/lib/setupDatabase.js) — `ensureSpreadsheetStructure()` membuat 4 tab baku (`user`, `Master_Settings`, `Data_Observations`, `Audit_Ledger`).
* [src/lib/feed.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/src/lib/feed.js) — Cache edge terisolasi per `client_id` + *summary projection*.
* [src/lib/crypto.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/src/lib/crypto.js) — Enkripsi & dekripsi **AES-256-GCM** (`enc:v1:...`) untuk melindungi `aiApiKey` milik tenant di `KV_IAPPS`.
* [src/lib/aiClient.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/src/lib/aiClient.js) — Klien AI terpadu multi-provider (**Google Gemini**, **Groq**, **OpenAI**) dengan dekripsi key otomatis.
* [src/lib/rateLimit.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/src/lib/rateLimit.js) — Rate limiter berbasis IP (`CF-Connecting-IP`) di KV untuk proteksi brute-force lisensi, spam pendaftaran gratis, & `tracker-ai`.
* [src/lib/auditLedger.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/src/lib/auditLedger.js) — Algoritma HMAC-SHA256 chain (`valueInputOption: "RAW"`), `verifyTenantAuditChain()`, dan `verifyDrivePhotoIntegrity()`.
* [src/do/auditSequencer.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/src/do/auditSequencer.js) — Durable Object `TenantAuditSequencer` (antrean *single-threaded* per `client_id` untuk mencegah *race condition* / *forking*).
* [src/routes/login.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/src/routes/login.js) — `POST /api/login` (mendukung Mode Pro Sheets & Mode Gratis GAS + `isAdmin` claim).
* [src/routes/gateway.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/src/routes/gateway.js) — `GET /api/gateway` (`getSettings`, `getFeed`, `getDetail`, Mode Pro & Mode Gratis).
* [src/routes/gatewayWrite.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/src/routes/gatewayWrite.js) — `POST /api/gateway` (`newReport`, `editReport`, `updateReport`, `sendReminder`, `deleteReport`) dengan identitas pelaku dikunci dari `claims.name` JWT + pencatatan otomatis ke `Audit_Ledger`.
* [src/routes/img.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/src/routes/img.js) — `GET /api/img?id=<FILE_ID>&token=<JWT>` (proxy gambar privat Drive terautentikasi JWT, cache 24 jam, lolos firewall Wi-Fi kantor).
* [src/routes/provision.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/src/routes/provision.js) — `POST /api/admin/invites` (batch 1–100 lisensi), `GET /api/admin/invites`, `GET /api/invites/check` (rate-limited), `POST /api/provision` (Pro, rate-limited), & `POST /api/provision-free` (Gratis BYO GAS, rate-limited).
* [src/routes/tenantAdmin.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/src/routes/tenantAdmin.js) — `GET /api/tenant-admin/overview`, `POST /api/tenant-admin/users`, `POST /api/tenant-admin/settings` (khusus JWT `isAdmin: true`).
* [src/routes/tracker.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/src/routes/tracker.js) — `GET /api/tracker` multi-tenant (`?client=<client_id>`, mendukung Mode Pro & adapter `?action=getFeed` Mode Gratis) + `POST /api/tracker-ai` (Analisis Tren & Rekomendasi Eksekutif via Gemini/Groq/OpenAI).
* [src/routes/audit.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/src/routes/audit.js) — `GET /api/audit/verify`, `GET /api/audit/verify-photo`, `GET /api/audit/checkpoints`, & `runDailyAuditCheckpoints()`.
* [src/routes/tenantPwa.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/src/routes/tenantPwa.js) — Routing `/<client_id>` & `/<client_id>/manifest.webmanifest` dinamis per project.

### Frontend (`public/`)
* [public/index.html](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/public/index.html) — PWA Aplikasi Lapangan (dengan reset cache otomatis saat logout atau pindah project, serta *skeleton empty-state fix*).
* [public/admin.html](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/public/admin.html) — Portal Aktivasi Lisensi + Kelola Project (tombol `+ Tambah` mobile-friendly + panel Audit & Integrity SHA-256).
* [public/license-gen.html](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/public/license-gen.html) — Generator License Key massal khusus Owner (untuk dijual di Lynk.id).
* [public/tracker.html](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/public/tracker.html) — Live Tracker Dashboard (grafik Tren Observasi responsif + isolasi cache per `client_id`).
* [public/sw.js](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs%20-%20SAAS/public/sw.js) — Service Worker (`eobs-app-shell-v9`).

---

## 4. Alur Bisnis & Monetisasi (Lynk.id → `app.hsse.tech`)

```
[Owner] buka /license-gen (pakai JWT_SECRET / ADMIN_SECRET)
   └──► Generate 10–100 License Key acak (EOBS-XXXX-XXXX-XXXX, kuota 1)
   └──► Copy-paste ke daftar voucher produk di Lynk.id

[Pembeli] checkout di hsse.tech → Lynk.id → dapat License Key
   └──► Buka https://app.hsse.tech/admin
   └──► Input License Key, Nama Project, Start Date, Admin Name & PIN, (opsional Gmail)
   └──► Sistem otomatis:
         1. Buat Folder Drive & Spreadsheet di Drive 5 TB Owner
         2. Inisialisasi 4 tab (user, Master_Settings, Data_Observations, Audit_Ledger)
         3. Share Spreadsheet ke Gmail pembeli (opsional, Owner tetap Anda)
         4. Simpan tenant:<client_id> di KV_IAPPS & tandai lisensi Terpakai
   └──► Pembeli dapat link PWA unik:
         - Aplikasi Lapangan : https://app.hsse.tech/<client_id>
         - Tracker Dashboard : https://app.hsse.tech/<client_id>/tracker
         - Panel Admin       : https://app.hsse.tech/admin (Tab Kelola Project)
```

---

## 5. Secrets & SOP Pengembangan / Deploy

### Daftar Secrets Wajib (`.dev.vars` untuk lokal, `wrangler secret` untuk produksi)
* `GOOGLE_CLIENT_ID`
* `GOOGLE_CLIENT_SECRET`
* `GOOGLE_REFRESH_TOKEN`
* `JWT_SECRET` (penandatangan sesi JWT user lapangan)
* `ADMIN_SECRET` (kunci khusus Owner untuk `/license-gen`, `/api/admin/invites`, `/api/setup-db` — terpisah dari `JWT_SECRET`)
* `AUDIT_SECRET_KEY` (kunci HMAC-SHA256 untuk `Audit_Ledger`)
* `GROQ_API_KEY` (untuk AI HSE Assist — terkunci JWT di produksi)

### Perintah Penting
* **Testing Lokal:**
  ```powershell
  npx wrangler dev --port 8787 --test-scheduled
  ```
* **Deploy Update ke Produksi (`app.hsse.tech`):**
  ```powershell
  npx wrangler deploy
  ```
* **Push ke GitHub (`hasan2811/e.ob_saas.git`):**
  ```powershell
  git add .
  git commit -m "deskripsi perubahan"
  git push origin main
  ```

---

## 6. Catatan Skalabilitas Kuota Cloudflare (Mode Gratis)
* **Cloudflare Free:** 100.000 Worker request/hari, 1.000 KV write/hari, Static Assets unlimited.
* **Cloudflare Workers Paid (\$5/bulan):** 10 juta Worker request/bulan & 1 juta KV write/bulan.
* **Optimasi jika trafik Mode Gratis membesar:** (1) Perpanjang interval polling di `public/tracker.html` dari `15s` ke `45–60s`, (2) Cache pembacaan `tenant:<client_id>` di Edge Cache, atau (3) Arahkan read/write Mode Gratis langsung ke URL GAS masing-masing dari browser (hanya `login` & `AI` yang melewati Worker).

---

## 7. Panduan Penanganan Kendala (Troubleshooting & Recovery)

| Gejala / Error | Penyebab Umum | Solusi Cepat |
| :--- | :--- | :--- |
| **`Requested entity was not found`** atau **`Unable to parse range`** | Tab `user`/`Master_Settings`/`Data_Observations` belum ada, atau endpoint Pro dipanggil untuk tenant Mode Gratis | Untuk Mode Pro, panggil `POST /api/setup-db` (`X-Admin-Key`). Pastikan `tenant.mode === 'gas'` ditangani di cabang GAS. |
| **`401 Unauthorized`** di `/api/gateway`, `/api/img`, atau `aiAssist` | Token JWT kedaluwarsa (24 jam) atau request dikirim tanpa `Bearer` / `?token=` | Minta user login ulang. Pastikan `parseDriveImg()` di `public/index.html` menambahkan `&token=<JWT>` pada URL `/api/img`. |
| **Mode Gratis (Library `eObs`) masih baca Spreadsheet lama** | `PropertiesService` di GAS Library membaca properti milik Library, bukan pemanggil | Pastikan pemanggil mengirim `getConfig_()` ke `eObs.doGet(e, getConfig_())` & `eObs.doPost(e, getConfig_())`, lalu *Deploy New Version*. |
| **`429 Too Many Requests`** saat cek lisensi / daftar / AI | Melebihi batas rate limit IP (`rl:<scope>:<ip>` di `KV_IAPPS`) | Tunggu 10–60 menit hingga TTL key `rl:*` di KV habis, atau hapus key `rl:*` terkait dari Cloudflare KV Dashboard. |
| **Audit Chain berstatus `TAMPERED`** | Baris `Audit_Ledger` diedit/dihapus manual di Sheet, atau `GENESIS_HASH` terkonversi jadi angka `0` | Cek `failure.seq` & `failure.reason` di panel Audit `/admin`. Pastikan `appendAuditEvent()` selalu memakai `valueInputOption: "RAW"`. |
| **Tampilan PWA masih memunculkan data/UI lama** | Cache Service Worker (`sw.js`) atau `localStorage` belum terganti | Lakukan hard-refresh (`Ctrl+Shift+R`), atau naikkan versi `APP_SHELL_CACHE` di `public/sw.js` sebelum deploy. |
| **Perlu memblokir klien yang menunggak / melanggar** | Kill-switch lisensi di `KV_IAPPS` | Ubah `"active": false` pada key `tenant:<client_id>` di `KV_IAPPS` (seluruh akses langsung ditolak `403`). |
| **Gagal memanggil AI (`400` / `502`)** | Tenant Mode Gratis belum isi API Key, atau API Key Gemini/Groq/OpenAI tidak valid/limit | Cek atau perbarui **AI Provider & API Key** di `/admin` → Tab **Kelola Project** (otomatis terenkripsi AES-256-GCM). |

