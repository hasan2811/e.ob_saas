# AI Development Rules, API Contracts & Skills — e.Obs

Dokumen ini adalah **pedoman wajib bagi AI Assistant** saat membaca, memodifikasi, atau menambahkan fitur baru di proyek **e.Obs**.

---

## 1. Aturan Keras (Hard Rules)

1. **Jangan pernah menaruh secret/URL backend/ID sensitif di kode yang di-commit ke GitHub**:
   - Dilarang menaruh URL `https://script.google.com/macros/s/.../exec` atau `GROQ_API_KEY` di client-side (`public/index.html`, `public/tracker.html`, `public/sw.js`).
   - Dilarang meng-commit `SPREADSHEET_ID` atau `FOLDER_ID` asli di `code.js` maupun `tracker.js` — selalu gunakan placeholder (`YOUR_PRIMARY_SPREADSHEET_ID`, `YOUR_DRIVE_FOLDER_ID`, `YOUR_TRACKER_SPREADSHEET_ID`) di repo GitHub dan isi ID asli langsung di editor Google Apps Script.
   - Semua panggilan API observasi wajib melalui `SCRIPT_URL = '/api/gateway'`, dan dashboard Tracker wajib melalui `/api/tracker`.
   - `public/tracker.html` dimuat secara *lazy* di `#trackerView` dan hanya di-preload di latar belakang (`scheduleTrackerBackgroundPreload`) setelah `index.html` selesai dimuat agar tidak memperlambat startup utama.
2. **Jangan merusak mekanisme Caching, Offline Outbox & Optimistic UI**:
   - Semua operasi tulis di `code.js` (`doPost`) **wajib** memanggil `invalidateFeedCache()` setelah `SpreadsheetApp.flush()` jika `res.status === 'Success'`.
   - `CacheService.getScriptCache()` memiliki batas **100 KB per key**; selalu pertahankan mekanisme chunking (`FEED_CACHE_CHUNK_SIZE = 90000`) dan `SETTINGS_CACHE` (600 detik).
   - Di `index.html`, mutasi lokal wajib memperbarui `allFeedData`, `obsDB` (via `saveFeedToCache` + `enqueueOutbox` saat offline), dan `pendingLocalMutations` dengan mekanisme rollback jika server menolak.
   - **Consumer GAS Guardrails (Acuan: `Google_Apps_Script_Consumer_Quotas_and_Limits_Reference-v2.md`)**:
     - Google One / Gemini Pro (5 TB) **hanya** menambah storage Drive, **bukan** kuota Apps Script (tetap batas `@gmail.com`: 30 eksekusi paralel, 50.000 `PropertiesService`/hari, 20.000 `UrlFetchApp`/hari, 100 email/hari, 100 KB/key `CacheService`).
     - Wajib simpan versi/etag di `CacheService` (`FEED_VERSION_CACHE`) agar `doGet` tidak memboroskan kuota `PropertiesService`.
     - Upload Drive (`processAndSaveImage`) wajib dieksekusi **di luar** `LockService`, dan `handleLogin()` tidak boleh ditahan oleh `ScriptLock`.
     - Gunakan chunking `<= 90.000` karakter di `CacheService` baik pada `code.js` maupun `tracker.js`.
     - Gateway (`src/index.js` & `netlify/functions/gateway.js`) wajib melakukan *failover* otomatis bila menerima pesan kuota resmi Google (`Service invoked too many times`, `too many scripts running simultaneously`, `Exceeded maximum execution time`).
   - Setiap perubahan aset shell/ikon wajib menaikkan versi cache di `sw.js` (`APP_SHELL_CACHE`) agar client PWA mendapat update bersih.
   - **UI/UX Z-Index & PWA Safe-Area**: `.bottom-nav-bar` wajib tetap di `z-index: 40` (selalu di bawah modal `z-[60]`–`z-[95]`), seluruh modal/footer aksi wajib mempertahankan `env(safe-area-inset-bottom)`, dan `apple-mobile-web-app-status-bar-style` wajib `"default"` agar tidak ada tombol yang tertimpa di mode Installed PWA.
   - **Pemblokir Badge Netlify (`<head>`)**: Baik `public/index.html` maupun `public/tracker.html` memakai `MutationObserver` untuk menghapus elemen asing di luar `.app-container` (dan `#toastContainer` / `#advancedFilterModal` di `tracker.html`). Jangan pernah memanggil `.innerText` saat parsing HTML, dan jika menambah container baru langsung di bawah `<body>`, daftarkan ke whitelist atau letakkan di dalam `.app-container`.
3. **Pertahankan aturan bisnis Form & Role**:
   - Dropdown `#assignedTo` **wajib** selalu terfilter berdasarkan `#contractor` (`isSameCompany`). Jangan pernah menampilkan semua user dari semua perusahaan di dropdown `Assign To`.
   - Urutan form `Observation Info`: `Contractor` -> `Location` -> `Date & Time` (dengan `#customDateToggle`) -> `Observation Detail` (dengan `#btnAiAnalyze`) -> `Type of Finding` -> `Type of Hazard`.
   - Setiap perubahan `#findingType` (termasuk dari hasil AI) wajib memanggil `handleFindingTypeChange()`.
   - Status kanonik observasi adalah **`Open`**, **`In Progress`**, dan **`Closed`** (`normalizeStatus()` tetap memetakan nilai lama `"Pending"` dari Google Sheets ke `"In Progress"` agar backward-compatible).
   - **Defensive Default Fallbacks**: Semua pemetaan warna, badge, dan ikon untuk dropdown dinamis dari `Master_Settings` (`getFindingTypeBadge`, `getSeverityBadgeClass`, `getHazardLucideIcon`) **wajib** memiliki fallback default (`slate` / `shield-alert` / inisial 2 huruf) agar penambahan atau perubahan item dropdown di Google Sheets tidak pernah menyebabkan crash.
4. **Kompatibilitas Single-File Frontend**:
   - `index.html` dirancang tanpa *build step* (Tailwind CDN + Vanilla JS). Jangan menambahkan `import`/`export` ES module yang membutuhkan bundler kecuali diminta eksplisit untuk migrasi arsitektur.

---

## 2. Kontrak API (`/api/gateway`)

### A. `GET /api/gateway?action=getFeed`
- **Query Params**:
  - `etag` (opsional): versi cache lokal client.
  - `since` (opsional): epoch ms terakhir.
  - `cursor` (opsional): `Observation_ID` terakhir untuk pagination.
  - `limit` (opsional, default/max 500): jumlah item per halaman (biasa `50` awal, `25` load-more).
  - `fields` (`summary` | `full`): `summary` memproyeksikan field ringkas untuk kartu feed.
  - `force` (`1` | `true`): melewati pengecekan `etag` dan membaca ulang Sheet.
- **Responses**:
  - Jika tidak berubah: `{ "status": "not_modified", "etag": "...", "lastUpdated": 123456789 }`
  - Jika ada data: `{ "status": "Success", "etag": "...", "lastUpdated": 123456789, "total": 120, "next_cursor": "OBS-...", "has_more": true, "items": [...] }`

### B. `GET /api/gateway?action=getDetail&id=<OBS_ID>`
- Mengembalikan record lengkap satu observasi: `{ "status": "Success", "etag": "...", "item": { ... } }`.

### C. `GET /api/gateway?action=getSettings`
- Mengembalikan master dropdown dari tab `Master_Settings` beserta konfigurasi terpusat: `{ "status": "Success", "settings": { contractors, locations, findingTypes, hazardTypes, severities, supportWhatsapp, projectStartDate } }`.
- Untuk mengubah nomor WhatsApp Support, cukup ubah `SUPPORT_WHATSAPP_NUMBER` di `code.js`.
- Untuk mengubah tanggal mulai proyek (Week 1 dimulai otomatis pada `PROJECT_START_DATE`, default `'2026-05-04'`), cukup ubah `PROJECT_START_DATE` di `code.js` (`computeProjectWeekServer()`).

### D. `POST /api/gateway` (`action: 'aiAssist'`)
- Ditangani langsung di `netlify/functions/gateway.js` (`handleGroqAiAssist`) tanpa menyentuh GAS.
- **Request**:
  ```json
  {
    "action": "aiAssist",
    "data": {
      "description": "string (>= 5 chars)",
      "contractor": "string",
      "location": "string",
      "findingTypes": ["..."],
      "hazardTypes": ["..."],
      "severities": ["..."]
    }
  }
  ```
- **Response**:
  ```json
  {
    "status": "Success",
    "result": {
      "refinedDescription": "...",
      "findingType": "...",
      "hazardType": "...",
      "severity": "...",
      "recommendationAction": "..."
    }
  }
  ```

### E. `POST /api/gateway` (Transaksi GAS)
- `action`: `'login'`, `'newReport'`, `'editReport'`, `'updateReport'`, `'deleteReport'`, `'sendReminder'`.
- Seluruhnya diteruskan ke `GAS_PRIMARY_URL` dan dilindungi `LockService`.

### F. `GET /api/tracker` (Live Analytics Tracker)
- Diteruskan oleh `src/index.js` (Cloudflare) dan `netlify/functions/gateway.js` (Netlify) ke `TRACKER_GAS_URL` (otomatis fallback ke `GAS_PRIMARY_URL` jika `TRACKER_GAS_URL` kosong).
- Backend GAS Tracker didokumentasikan di `tracker.js` (`?action=list`, mengembalikan `{ ok: true, data: [...] }`).
- Digunakan oleh `public/tracker.html` dan background preloader (`scheduleTrackerBackgroundPreload()`).
- **Aturan Perhitungan KPI Card `OPEN` & `CLOSED` (`public/tracker.html`)**:
  - Pembagi untuk kedua kartu adalah `totalNegative = openCount + closedCount` (total observasi negatif / UA + UC, **tanpa** `Positive Observation`).
  - `closeOutRate = totalNegative > 0 ? Math.round((closedCount / totalNegative) * 100) : 0`
  - `openRate = totalNegative > 0 ? 100 - closeOutRate : 0` (dijamin `openRate + closeOutRate === 100%` bila `totalNegative > 0`, tanpa selisih pembulatan).
  - Sub-label kartu `OPEN` menampilkan `${openRate}% dari negatif` agar jelas berbeda dari kartu `POSITIVE` (`% dari total`).

---

## 3. Skills & Playbook Pengembangan Fitur Baru

### Skill 1: Menambah Kolom / Field Baru pada Observasi
1. Tambahkan nama kolom baru di `expectedHeaders` pada `setupDatabaseStructure()` dan `processSubmission()` di `code.js`.
2. Tambahkan elemen input di `#obsForm` pada `index.html`, serta validasinya di `validateObservationForm()`.
3. Sertakan field tersebut di `normalizeItem()`, `projectSummaryItem()` (jika tampil di kartu feed), `populateDetailDOM()`, `openFormModal(editItem)`, dan `submitNewReport()`.
4. Pastikan `code.js` memanggil `invalidateFeedCache()` pada mutasi terkait.

### Skill 2: Menambah Kemampuan AI Baru (via Groq)
1. Buat handler baru di `netlify/functions/gateway.js` yang membaca `process.env.GROQ_API_KEY`.
2. Gunakan model yang aktif pada akun Groq (saat ini `openai/gpt-oss-120b`; cek daftar model via `/openai/v1/models` bila mengganti model).
3. Gunakan `response_format: { type: 'json_object' }` agar output selalu terstruktur dan aman di-parse di frontend.

### Skill 3: Menambah Node Load Balancer GAS (Read-Replica)
1. Buat project GAS baru di akun Google lain dengan kode `code.js` yang sama.
2. Opsional: isi `READ_REPLICA_SPREADSHEET_ID` dengan ID Sheet `IMPORTRANGE` jika traffic baca sangat tinggi.
3. Deploy sebagai Web App (`Execute as: Me`, `Who has access: Anyone`).
4. Tambahkan URL Web App baru ke variabel `GAS_NODES` di Netlify (pisahkan dengan koma).

---

## 4. Checklist Verifikasi Wajib Sebelum Selesai

Setiap kali mengubah kode, jalankan verifikasi berikut melalui terminal:

```powershell
# 1. Validasi sintaks JS seluruh file & pastikan URL GAS tidak bocor ke index.html
node -e "const fs = require('fs'); const html = fs.readFileSync('index.html', 'utf8'); if (html.includes('script.google.com')) throw new Error('GAS URL exposed!'); const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]); scripts.forEach((s, i) => { if (s.trim()) { new Function(s); console.log('index.html script', i, 'OK'); } }); ['code.js', 'netlify/functions/gateway.js', 'sw.js', 'dev-server.js'].forEach(f => { new Function(fs.readFileSync(f, 'utf8')); console.log(f, 'OK'); });"
```

Untuk pengujian interaktif di browser:
1. Jalankan `node dev-server.js`.
2. Buka `http://localhost:8888`.
3. Uji alur login, filter dropdown `Assign To` berdasarkan `Contractor`, toggle `Date & Time`, tombol `AI HSE Assist`, serta infinite scroll.
