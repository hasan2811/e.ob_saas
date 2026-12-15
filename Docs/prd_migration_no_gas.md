# PRD: Migrasi Backend `iApps` (e-Obs HSE) dari Google Apps Script ke Cloudflare Functions + Google Sheets/Drive REST API

## 1. Konteks & Masalah Utama
* **Aplikasi:** `iApps` (e-Obs HSE Safety Observation & CAPA PWA) — *mobile-first* PWA (`index.html`, `sw.js`, `manifest.webmanifest`) yang di-hosting di **Cloudflare Pages/Workers** dengan **Cloudflare Functions** (`/api/gateway`) untuk manajemen cache dan penyimpanan *secrets* (termasuk `GROQ_API_KEY` untuk AI HSE Assist).
* **Masalah Saat Ini:** Backend masih bergantung pada **Google Apps Script (GAS) Web App** (`Execute as: Me`). Hal ini memicu *bottleneck* batas **30 eksekusi bersamaan (*concurrent executions*)**, kuota waktu eksekusi harian, *cold start* lambat, dan upload foto Base64 yang rentan *timeout*.
* **Konteks Bisnis & Infrastruktur:**
  * Aplikasi dijual ke **banyak klien dengan akun `@gmail.com` masing-masing**.
  * Klien **tidak boleh** diminta login Google OAuth (menghindari kewajiban *Google OAuth App Verification* untuk *restricted scopes*) dan **tidak boleh** dibebani setup/deploy Apps Script manual.
  * Pemilik aplikasi memiliki **5 TB Google Drive pada akun `@gmail.com` personal (Google One / Gemini Pro — bukan Google Workspace)**.
  * Sistem login existing menggunakan **Username (Kolom 1) dan Password/PIN (Kolom 2)** pada sheet `user` di dalam Google Spreadsheet.

## 2. Tujuan & Prinsip Arsitektur Baru
1. **Menghapus ketergantungan Google Apps Script (`Code.gs`) 100%** dan memindahkan seluruh logika bisnis ke **Cloudflare Functions**.
2. **Sentralisasi Penyimpanan di Drive 5 TB Pemilik:** Seluruh Spreadsheet klien dan subfolder foto observasi tersimpan di akun Drive 5 TB pemilik menggunakan **1 OAuth2 `REFRESH_TOKEN` permanen** (status OAuth Consent Screen: *External + In Production* tanpa verifikasi publik). *Catatan: Jangan gunakan Service Account karena akun `@gmail.com` personal tidak memiliki Shared Drive (`storageQuotaExceeded`).*
3. **Isolasi Multi-Klien via Cloudflare KV:** Setiap klien diidentifikasi dengan `client_id` yang dipetakan ke `spreadsheetId`, `folderId`, `active`, dan `projectStartDate` di Cloudflare KV.
4. **Backward-Compatible dengan UI PWA:** Kontrak request/response pada frontend (`index.html`, `sw.js`, *offline outbox queue*) dipertahankan semaksimal mungkin agar tidak merusak UI yang sudah berjalan.

---

## 3. Spesifikasi Infrastruktur & Secrets

### A. Cloudflare Environment Secrets (Wajib)
* `GOOGLE_CLIENT_ID` — OAuth Client ID dari Google Cloud Console.
* `GOOGLE_CLIENT_SECRET` — OAuth Client Secret.
* `GOOGLE_REFRESH_TOKEN` — Refresh token permanen milik akun `@gmail.com` 5 TB (scope: `https://www.googleapis.com/auth/spreadsheets` dan `https://www.googleapis.com/auth/drive`).
* `JWT_SECRET` — Secret acak (min. 32 karakter) untuk menandatangani session token user lapangan.
* `GROQ_API_KEY` — Secret existing untuk AI HSE Assist.

### B. Cloudflare KV Namespace (`KV_IAPPS`)
Digunakan untuk 2 fungsi:
1. **Tenant Registry (`tenant:<client_id>`):**
   ```json
   {
     "client_id": "pt-maju",
     "spreadsheetId": "1ABC...",
     "folderId": "1XYZ...",
     "projectStartDate": "2026-05-04",
     "active": true,
     "tier": "pro"
   }
   ```
   *(Menjadi kill-switch lisensi: jika `active: false`, seluruh request ditolak HTTP `403`).*
2. **Google Access Token Cache (`google_access_token`):**
   * Menyimpan `access_token` hasil *exchange* `GOOGLE_REFRESH_TOKEN` dengan `expirationTtl: 3000` (50 menit) agar tidak menembak endpoint OAuth Google pada setiap request.

---

## 4. Spesifikasi Endpoint Cloudflare Functions (`/functions/api/...`)

### 1. Modul Shared: Google Auth & Retry (`_lib/googleClient.js`)
* Fungsi `getAccessToken(env)`: Cek `KV_IAPPS.get('google_access_token')`. Jika kosong, panggil `https://oauth2.googleapis.com/token` dengan `grant_type=refresh_token` dan simpan hasilnya ke KV (TTL 3000 detik).
* Fungsi `fetchWithRetry(url, options)`: Menangani error `429` (Rate Limit 60 *write*/menit Sheets API) atau `503` dengan *exponential backoff* (500ms, 1000ms, 2000ms).

### 2. Endpoint Login (`POST /api/login`)
* **Input:** `{ client_id, username, password }`
* **Proses:**
  1. Validasi `tenant:<client_id>` di `KV_IAPPS` (`active === true`).
  2. Baca `user!A:D` dari Sheets REST API (`https://sheets.googleapis.com/v4/spreadsheets/{spreadsheetId}/values/user!A:D`). Hasil baca sheet `user` di-cache di Cloudflare (`caches.default` atau KV) selama **120 detik** dengan key `cache:users:{client_id}` untuk menghemat kuota saat jam masuk kerja.
  3. Cocokkan `username` (Kolom A / index 0) dan `password` (Kolom B / index 1) **di sisi server Cloudflare**. **Dilarang keras mengirim data kolom password ke browser.**
  4. Jika cocok, ambil role/contractor/metadata user (Kolom C–D) dan buat **JWT** (HMAC-SHA256 via Web Crypto API, berlaku 24 jam) berisi `{ client_id, username, role, exp }`.
* **Output:** `{ ok: true, token: "<JWT>", user: { username, role, ... } }`

### 3. Endpoint Gateway Baca & Cache (`GET /api/gateway`)
* **Auth:** Wajib menyertakan header `Authorization: Bearer <JWT>`. Verifikasi JWT dan pastikan `tenant.active === true`.
* **Isolasi Cache Key (KRUSIAL):**
  * Key Cloudflare Cache (`caches.default`) **wajib** menyertakan `client_id`, `action`, dan query parameter:
    `https://cache.internal/{client_id}/{action}?{sortedParams}`
  * Dukung parameter `?nocache=1` untuk *bypass* cache saat user menekan tombol *Refresh* manual.
* **Actions:**
  * `getSettings`: Baca `Master_Settings` (cache TTL: 300 detik) & daftar `user` non-sensitif tanpa password untuk *Smart Cascading Filter* (`Contractor` -> `Assign To`).
  * `getDashboard`: Baca `Data_Observations` (cache TTL: 20–30 detik) dan kembalikan JSON yang formatnya identik dengan output `Code.gs` sebelumnya.

### 4. Endpoint Gateway Tulis & Upload Foto (`POST /api/gateway`)
* **Auth:** Wajib validasi JWT + `tenant.active === true`.
* **Logika Bisnis (Migrasi dari `Code.gs`):**
  * Hitung nomor **Week** otomatis berdasarkan `tenant.projectStartDate`.
  * Generate **Observation ID** unik & set status awal `Auto: Open` (atau `Auto: Closed` saat `Confirm & Rate` selesai).
* **Upload Foto ke Drive 5 TB:**
  * Terima file gambar (dari `multipart/form-data` atau Base64 dari *offline outbox* PWA).
  * Upload langsung ke `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart` dengan `parents: [tenant.folderId]`.
  * Ambil `fileId` hasil upload, lalu simpan link gambar ke kolom Google Sheet.
* **Update/Append ke Google Sheet:**
  * Gunakan `POST .../values/Data_Observations!A:Z:append?valueInputOption=USER_ENTERED` untuk temuan baru, atau `PUT .../values/Data_Observations!A{row}:Z{row}` untuk update CAPA / *rating*.
  * Setelah tulis sukses, hapus/invalidate cache `getDashboard` milik `client_id` tersebut.
* **AI HSE Assist:** Tetap berjalan di endpoint ini menggunakan `env.GROQ_API_KEY`, hanya dapat diakses jika JWT valid dan `tenant.active === true`.

### 5. Pengiriman Gambar Anti-Blokir Wi-Fi Kantor (`GET /api/img`)
Untuk mengatasi firewall Wi-Fi kantor yang sering memblokir `drive.google.com` atau `googleusercontent.com`:
* **Opsi Default Cepat:** Folder foto klien di Drive disetel *Anyone with the link: Viewer*, dan PWA merender `https://lh3.googleusercontent.com/d/<FILE_ID>=w1000`.
* **Opsi Proxy Anti-Blokir & Privasi Penuh (Direkomendasikan):**
  * Endpoint `GET /api/img?id=<FILE_ID>` memvalidasi format `<FILE_ID>` (`^[A-Za-z0-9_-]+$`), mengambil biner gambar dari `https://www.googleapis.com/drive/v3/files/{fileId}?alt=media` memakai `access_token` pemilik, lalu mengembalikannya dengan header `Cache-Control: public, max-age=86400`.
  * File Drive tetap **100% Private** dan pasti lolos firewall Wi-Fi kantor karena dimuat dari domain Cloudflare sendiri.

---

## 5. Panduan Integrasi Antigravity & MCP
* **Penggunaan MCP di Antigravity:**
  * Pastikan MCP Google Sheets & Google Drive di Antigravity terhubung ke akun `@gmail.com` 5 TB yang sama agar Antigravity dapat membaca struktur kolom aktual (`user`, `Master_Settings`, `Data_Observations`) dan membuat salinan template untuk klien baru (`drive.files.copy`).
  * **Pemisahan Tanggung Jawab:** MCP hanya digunakan oleh developer/Antigravity saat *development*, inspeksi skema, dan *provisioning* klien baru. Aplikasi produksi (`iApps`) **tidak** memanggil MCP, melainkan memanggil Cloudflare Functions.
* **Local Development:**
  * Gunakan `wrangler pages dev` dengan file `.dev.vars` (berisi 5 *secrets* di atas) dan binding lokal KV `--kv KV_IAPPS` agar pengujian sebelum *deploy* identik dengan produksi Cloudflare.

---

## 6. Rencana Eksekusi Migrasi Bertahap

1. **Fase 1 — Setup Google Cloud & Cloudflare KV:**
   * Aktifkan Sheets API & Drive API, set OAuth Consent ke *In Production*, ambil `GOOGLE_REFRESH_TOKEN`, simpan semua *Secrets* & buat namespace `KV_IAPPS` di Cloudflare.
2. **Fase 2 — Auth & Token Manager:**
   * Implementasikan `_lib/googleClient.js` (KV token cache + retry 429) dan `POST /api/login` (validasi kolom 1–2 + JWT Web Crypto).
3. **Fase 3 — Read & Isolated Cache Layer:**
   * Implementasikan `GET /api/gateway` (`getSettings`, `getDashboard`) dengan isolasi cache key per `client_id`. Uji kesamaan struktur JSON terhadap frontend existing.
4. **Fase 4 — Write, Drive Multipart Upload & Image Proxy:**
   * Implementasikan `POST /api/gateway` (hitung Week, Drive upload ke `folderId`, Sheets append/update) dan `GET /api/img`. Uji juga *offline outbox sync* di PWA.
5. **Fase 5 — Uji Beban & Cutover:**
   * Uji simulasi login bersamaan & submit foto dari jaringan Wi-Fi terbatas/kantor, pastikan tidak ada kebocoran cache antar `client_id`, lalu nonaktifkan routing ke URL Apps Script lama.
