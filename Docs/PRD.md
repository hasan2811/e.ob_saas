# e.Obs | HSE Observations Mobile App — PRD & End-to-End System Blueprint (v2.0)

Dokumen ini merupakan **Product Requirements Document (PRD)** sekaligus **Blueprint Arsitektur End-to-End** untuk aplikasi **e.Obs (HSE Observations Mobile App)**. Disusun sebagai pedoman resmi bagi *engineer* maupun **AI Assistant** agar pengembangan fitur lanjutan tetap konsisten, aman, dan berkinerja tinggi.

---

## 1. Struktur Proyek & Fungsi Setiap File

```text
e.Obs/
├── index.html                        # Frontend Mobile Web App (UI/UX, IndexedDB SWR, Infinite Scroll, Form & AI Client)
├── sw.js                             # Service Worker (App Shell Precaching & Offline Resilience)
├── code.js                           # Backend Google Apps Script (REST API, CacheService Chunking, Cursor Pagination, Sheets & Drive)
├── appsscript.json                   # Manifest Apps Script (TimeZone Asia/Makassar & OAuth Scopes)
├── netlify.toml                      # Konfigurasi Netlify (Functions, Redirect /api/*, Cache Headers)
├── netlify/
│   └── functions/
│       └── gateway.js                # API Gateway, Edge Cache, GAS Read/Write Load Balancer & Groq AI Proxy
├── dev-server.js                     # Server HTTP lokal zero-dependency untuk testing .env + /api/gateway di localhost:8888
├── .env                              # Environment variables lokal (GAS_PRIMARY_URL, GAS_NODES, GROQ_API_KEY) — JANGAN di-commit
├── .gitignore                        # Mengecualikan .env, .netlify/, node_modules/
├── PRD.md                            # Dokumen PRD & Arsitektur End-to-End (File ini)
└── AI_RULES_AND_SKILLS.md            # Pedoman Rules, Kontrak API & Playbook Pengembangan untuk AI Assistant
```

---

## 2. Arsitektur End-to-End (Frontend -> Edge -> Backend)

```text
[Browser / Mobile PWA]
  ├── Service Worker (sw.js) ──► App Shell Cache (index.html + CDN assets offline-ready)
  ├── IndexedDB (eobs_swr_db) ─► Render instan < 20ms (Stale-While-Revalidate)
  └── fetch('/api/gateway') ───► [Netlify Function: gateway.js]
                                    ├── POST action="aiAssist" ──► Groq API (llama/gpt-oss-120b + GROQ_API_KEY)
                                    ├── POST (Write) ────────────► GAS Primary Node (LockService + invalidateFeedCache)
                                    └── GET (Read + Edge Cache) ─► Round-Robin & Failover ke GAS_NODES
                                                                    └── Multi-Tier CacheService (Chunk < 100KB)
                                                                    └── PropertiesService (ETag / Delta Sync)
                                                                    └── Google Sheets + Google Drive
```

### Prinsip Keamanan URL & API Key
- **URL GAS (`script.google.com`) dan `GROQ_API_KEY` tidak boleh ada di `index.html`**.
- Seluruh komunikasi client menuju `/api/gateway` (diteruskan oleh `netlify.toml` ke `/.netlify/functions/gateway`).

---

## 3. Strategi Caching 5-Lapis & Pagination

1. **Stale-While-Revalidate (SWR) & Offline Outbox via IndexedDB (`obsDB` v2)**:
   - `bootstrapAppEarly()` berjalan di `DOMContentLoaded` bersamaan dengan animasi `#splashScreen`: merender data dari `eobs_swr_db` (< 20 ms) dan melakukan *pre-warm* GAS/Netlify Edge Cache di latar belakang (`window.__splashDataReady`).
   - Store `outbox` menyimpan transaksi `newReport` dan `updateReport` yang gagal kirim saat offline, lalu otomatis melakukan replay (`flushOfflineOutbox()`) saat sinyal kembali (`online` event).
   - Dilengkapi fitur native mobile: **Bottom Navigation Bar** (`All Obs` | `+` | `Tracker`), **Live Analytics Tracker** (`public/tracker.html` via `/api/tracker` + `tracker.js` dengan header tunggal, KPI `Negative` = `UA + UC`, persentase `OPEN` & `CLOSED` konsisten memakai pembagi `totalNegative` tanpa `Positive` sehingga `openRate + closeOutRate = 100%`, dan *deferred background preload* setelah `index.html` siap), **Install PWA (`#btnInstallPwa`)**, **Pull-to-Refresh**, **Haptic Feedback**, dan **Offline Banner**.
   - Tombol **Support WhatsApp** di kanan atas `#loginScreen` dikontrol terpusat dari `SUPPORT_WHATSAPP_NUMBER` di `code.js` (dikirim via `getSettings`).
   - Perhitungan **Project Week** terpusat dari `PROJECT_START_DATE = '2026-05-04'` di `code.js` (Week 1 dimulai pada tanggal tersebut dan berlanjut kontinu).
   - Seluruh modal aksi (`Take Action`, `Reopen`, `Confirm & Rate`, `Submit`) dilengkapi `env(safe-area-inset-bottom)`, `apple-mobile-web-app-status-bar-style="default"`, dan z-index di atas `.bottom-nav-bar` (`z-40`) agar aman di mode Installed PWA.
   - Pemblokir badge/Shadow DOM Netlify tingkat `<head>` aktif di `public/index.html` dan `public/tracker.html` untuk menjaga tampilan bersih tanpa menutupi navigasi bawah.
2. **Delta Sync (`?etag=...` / `?since=...`)**:
   - `code.js` menyimpan versi data (`FEED_VERSION`, `FEED_LAST_UPDATED`) di `PropertiesService`.
   - Jika `etag` client sama dengan server, GAS membalas `{"status": "not_modified"}` (< 1 KB) tanpa membuka Spreadsheet.
   - Setiap mutasi di `doPost` otomatis memanggil `invalidateFeedCache()`.
3. **Edge Caching (`Cache-Control`) di Netlify Gateway**:
   - Request `GET` (`getFeed`, `getSettings`) menyertakan `Cache-Control: public, max-age=0, s-maxage=30, stale-while-revalidate=300` dan `Vary: Accept-Encoding`.
   - Request `POST` menggunakan `Cache-Control: no-store`.
4. **Multi-Tier Server Cache di GAS (`CacheService` + Chunking)**:
   - Hasil pembacaan `Data_Observations` diserialisasi dan dipecah per `90.000` karakter (`FEED_CHUNK_0..N`) agar tidak melampaui batas 100 KB per kunci `CacheService`.
5. **Service Worker (`sw.js`)**:
   - Precaching `/` dan `/index.html` (Network-First dengan fallback cache saat offline) serta SWR untuk aset CDN.
6. **Cursor-Based Pagination + Field Projection + `IntersectionObserver`**:
   - Backend membaca baris dari bawah ke atas (terbaru lebih dulu), memotong berdasarkan `?cursor=OBS_ID&limit=25`, dan mendukung `?fields=summary`.
   - Frontend merender bertahap per 25 kartu (`RENDER_BATCH_SIZE = 25`) melalui `IntersectionObserver` pada `#feedSentinel`, dan memanggil `loadMoreFromServer()` bila `has_more === true`.
   - Saat kartu diklik, `openDetail(id)` tampil instan dari cache lalu melakukan lazy-fetch `?action=getDetail&id=...` bila item masih berupa proyeksi summary.

---

## 4. Load Balancer Google Apps Script

- `GAS_PRIMARY_URL`: Node utama (Read/Write) yang memiliki `LockService.getScriptLock()`. Seluruh `POST` dikirim ke sini.
- `GAS_NODES`: Daftar URL Web App GAS dipisahkan koma untuk distribusi `GET` secara Round-Robin + automatic failover jika salah satu node timeout, HTTP error, atau terkena limit 30 concurrent execution GAS.
- Node Read-Only dapat diarahkan ke Spreadsheet terpisah (`IMPORTRANGE`) dengan mengisi `READ_REPLICA_SPREADSHEET_ID` di `code.js`.

---

## 5. Spesifikasi Form Observasi & AI HSE Assist

### A. Urutan Field pada Card *Observation Info*
1. **Contractor** (`#contractor`): Wajib dipilih pertama. Mengubah Contractor otomatis memicu `handleContractorChange()`.
2. **Location** (`#location`): Lokasi temuan.
3. **Date & Time** (`#date`):
   - **Default (Toggle OFF — `Auto: Current`)**: Terisi otomatis dengan timestamp saat ini (`readonly`), dan diperbarui tepat ke waktu saat ini ketika disubmit.
   - **Toggle ON (`Custom`)**: Membuka input `datetime-local` agar user dapat memilih tanggal/waktu secara manual (otomatis ON saat mode Edit).
4. **Observation Detail** (`#description`): Deskripsi temuan (maks. 500 karakter). Di samping labelnya terdapat tombol **AI HSE Assist** (`#btnAiAnalyze`).
5. **Type of Finding** (`#findingType`): Terhubung ke `handleFindingTypeChange()` (menentukan `Auto: Open` vs `Auto: Closed` + severity `Positive Observation`).
6. **Type of Hazard** (`#hazardType`): Kategori bahaya.

### B. Filter *Assign To* Berdasarkan Company (`populateAssignees`)
- Dropdown **Assign To** (`#assignedTo`) **hanya menampilkan user dari company yang sesuai dengan `#contractor` yang dipilih** (dicocokkan melalui `isSameCompany(userCompany, selectedContractor)` dari `hse_userList`).
- Jika `#contractor` belum dipilih, `#assignedTo` dinonaktifkan dengan placeholder `"Select Contractor first..."`.
- Pada mode Edit, nilai `Assigned_To` lama tetap dipertahankan agar kompatibel dengan data historis.

### C. AI HSE Assist (`action: 'aiAssist'` via Groq) & Skala Warna Severity
- Mengirim `description`, `contractor`, `location`, serta daftar opsi aktif `findingTypes`, `hazardTypes`, `severities` ke `POST /api/gateway`.
- Backend memanggil Groq (`openai/gpt-oss-120b`, `response_format: { type: 'json_object' }`) dengan persona **Senior HSE Expert & Master Workplace Hazard Observer**.
- Memperbaiki typo/tata bahasa teks observasi (`refinedDescription`) dan mengisi otomatis `#findingType`, `#hazardType`, `#severity`, serta `#correctiveAction` (maks. 400 karakter), lalu memanggil `handleFindingTypeChange()` agar seluruh logika status aplikasi tetap berjalan.
- **Skala Warna Badge Severity** (`getSeverityBadgeClass`): `Minor` (kuning), `Major` (orange), `Serious` (merah), `Positive Observation` (hijau).

---

## 6. State-Machine & Keamanan Data

| Status Saat Ini | Aktor Berwenang | Aksi | Efek Database |
| :--- | :--- | :--- | :--- |
| *(Baru)* | Observer | **Submit Observation** | Jika `Type_of_Finding` mengandung `"Positive"` -> `Closed` (`Rating = 5`). Lainnya -> `Open`. |
| **`Open`** | Assignee (`Assigned_To`) | **TAKE ACTION** | Status -> `In Progress`. Wajib unggah foto bukti (`Close_Out_Evidence_URL`) & catatan tindakan. |
| **`Open` / `In Progress`** | Observer (`Reported_By`) | **Edit Data / Delete** | Hanya pembuat laporan asli yang dapat mengubah atau menghapus. |
| **`In Progress`** | Observer (`Reported_By`) | **REOPEN** | Status -> `Open`. Bukti perbaikan & `Rating` dikosongkan. |
| **`In Progress`** | Observer (`Reported_By`) | **CONFIRM & RATE** | Status -> `Closed` permanen, menyimpan `Rating` (1–5). |

- **Brute-Force Shield**: Lockout progresif per `deviceId` (gagal ke-3: 1 jam, ke-4: 10 hari, ke-5+: 10 tahun) + honeypot `#botTrapField`.
- **Formula Injection Guard**: `sanitizeSheetText()` menambahkan prefiks `'` untuk input yang diawali `=`, `+`, `-`, `@`.

---

## 7. Skema Google Sheets

1. **`user`**: `Access_Code` | `Name` | `Jabatan` | `Company`
2. **`Master_Settings`**: `Contractor` | `Location` | `Type_of_Finding` | `Type_of_Hazard` | `Severity`
3. **`Data_Observations`**: `Timestamp` | `Observation_ID` | `Date` | `Week` | `Location` | `General_Contractor` | `Type_of_Finding` | `Type_of_Hazard` | `Finding_Description` | `Photo_of_Finding_URL` | `Finding_Severity` | `Corrective_Action` | `Due_Date` | `Status` | `Close_Out_Evidence_URL` | `Reported_By` | `Assigned_To` | `Rating`

---

## 8. Panduan Menjalankan Lokal & Deploy Produksi

### Local Development
1. Pastikan [.env](file:///c:/Users/Rully/Documents/Rully%20Beriandi/e.Obs/.env) berisi `GAS_PRIMARY_URL`, `GAS_NODES`, dan `GROQ_API_KEY`.
2. Jalankan `node dev-server.js`, lalu buka `http://localhost:8888`.
*(Jangan membuka `index.html` via `file://`, karena `/api/gateway` membutuhkan HTTP server.)*

### Deploy Produksi (Netlify + GAS)
1. **GAS**: Setiap mengubah `code.js`, lakukan **Deploy > Manage deployments > Edit > New version > Deploy**.
2. **Netlify**: Set Environment Variables (`GAS_PRIMARY_URL`, `GAS_NODES`, `GROQ_API_KEY`) di **Site Settings > Environment Variables**, lalu deploy repository.
