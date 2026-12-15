# Google Apps Script & Google Services — Official Quotas & Hard Limits Reference (Consumer `@gmail.com` + Google One / Gemini Pro 5 TB)

> **Tujuan Dokumen:** Referensi lengkap batas kuota (*daily quotas*) dan limitasi teknis (*hard limitations*) resmi Google untuk **Akun Consumer (`@gmail.com`, bukan Google Workspace) dengan paket langganan Google One / Gemini Pro (5 TB Storage)**.
> **Catatan Kritis untuk AI:** Langganan **Google One / Gemini Pro (5 TB)** memperbesar kapasitas penyimpanan Google Drive menjadi **5 TB**, **TIDAK** menaikkan kuota harian Google Apps Script ke level Google Workspace. Seluruh limit eksekusi, trigger, `UrlFetchApp`, `PropertiesService`, dan `MailApp` **tetap mengikuti kuota Consumer (`@gmail.com`)**.
> **Cara Pakai untuk AI Vibe Coding:** Lampirkan file ini sebagai *system context* atau *rules* agar AI Coding Assistant selalu merancang arsitektur, query, cache, penyimpanan, dan alur *error handling* yang 100% patuh pada batasan akun `@gmail.com` + 5 TB Drive.

---

## 1. Kuota Harian Resmi Google Apps Script (Akun `@gmail.com` / Google One)

Kuota harian dihitung **per akun Google** (bukan per proyek) dan umumnya di-reset setiap 24 jam.

| Layanan / Fitur | Batas Akun Consumer (`@gmail.com`) | Catatan Penting untuk Pengembangan Aplikasi |
| :--- | :--- | :--- |
| **Triggers total runtime** | **90 menit / hari** | Total waktu eksekusi semua *time-driven* / *installable triggers* dalam sehari. |
| **URL Fetch calls (`UrlFetchApp`)** | **20.000 / hari** | Panggilan HTTP keluar dari Apps Script ke API/webhook eksternal. |
| **Properties read/write (`PropertiesService`)** | **50.000 / hari** | Pembacaan/penulisan `ScriptProperties`, `UserProperties`, atau `DocumentProperties`. **Hati-hati:** `getProperty()` di setiap `doGet` ikut menghitung kuota ini! |
| **Email recipients (`MailApp` / `GmailApp`)** | **100 penerima / hari** | Total penerima email (To + CC + BCC). Sangat ketat di akun `@gmail.com`. |
| **Email read/write (non-send)** | **20.000 / hari** | Operasi baca/label/arsip Gmail via `GmailApp`. |
| **Spreadsheets created** | **250 / hari** | Jumlah file Google Sheets baru yang bisa dibuat script per hari. |
| **Documents created** | **250 / hari** | Jumlah file Google Docs baru yang bisa dibuat script per hari. |
| **Presentations / Slides created** | **250 / hari** | Jumlah file Google Slides baru per hari. |
| **Files converted** | **2.000 / hari** | Konversi file (mis. export PDF/Docx via Drive). |
| **Calendar events created** | **5.000 / hari** | Pembuatan event Google Calendar per hari. |
| **Contacts created** | **1.000 / hari** | Pembuatan kontak Google Contacts per hari. |
| **Groups read** | **2.000 / hari** | Pembacaan data Google Groups per hari. |
| **JDBC connections** | **10.000 / hari** | Koneksi ke database eksternal via JDBC (`100 / hari` untuk koneksi gagal). |
| **Translate calls (`LanguageApp`)** | **5.000 / hari** | Panggilan terjemahan bawaan Apps Script. |
| **Google Maps (Static / Direction / Geocode / Elevation)** | **1.000 / hari** | Masing-masing layanan Maps di Apps Script dibatasi 1.000/hari. |
| **Apps Script projects created** | **50 / hari** | Jumlah proyek Apps Script baru yang bisa dibuat per hari. |

---

## 2. Limitasi Keras (*Hard Limitations*) per Eksekusi & Objek

Batasan ini berlaku ketat di setiap eksekusi dan **tidak bisa dinegosiasikan**:

### A. Eksekusi & Konkurensi (*Runtime & Concurrency*)
| Parameter | Batas Maksimal (`@gmail.com`) | Dampak Arsitektur |
| :--- | :--- | :--- |
| **Script runtime (`doGet`, `doPost`, trigger)** | **6 menit / eksekusi** | Script akan langsung mati (*Exceeded maximum execution time*) jika lewat 6 menit. |
| **Custom function runtime (rumus di Sheet)** | **30 detik / eksekusi** | Fungsi kustom `=MYFUNC()` di sel Google Sheet tidak boleh lebih dari 30 detik. |
| **Google Workspace Add-on runtime** | **30 detik / eksekusi** | Batas respons UI Add-on. |
| **Simultaneous executions per user** | **30 eksekusi bersamaan** | Maksimal 30 request berjalan paralel untuk 1 akun pemilik script (jika Web App di-deploy `Execute as: Me`). |
| **Simultaneous executions per script** | **1.000 eksekusi bersamaan** | Batas global untuk satu script. |
| **Triggers per user per script** | **20 trigger** | Maksimal 20 trigger aktif dalam 1 proyek Apps Script. |
| **Versions per script** | **200 versi** | Maksimal 200 versi deployment dalam 1 proyek. Hapus/arsipkan versi lama jika mendekati batas. |

### B. Penyimpanan Internal (`PropertiesService` & `CacheService`)
| Parameter | Batas Maksimal (`@gmail.com`) | Dampak Arsitektur |
| :--- | :--- | :--- |
| **Properties value size** | **9 KB / value** | Satu key di `PropertiesService` tidak boleh menyimpan string > 9 KB. |
| **Properties total storage** | **500 KB / store** | Total seluruh data di `ScriptProperties` maks 500 KB. **Jangan simpan data transaksi di sini!** |
| **`CacheService` value size** | **100 KB / key** | **Wajib chunking** (mis. potong per `90.000` karakter) jika menyimpan JSON feed besar. |
| **`CacheService` TTL (masa hidup)** | **Maks 6 jam (21.600 detik)** | Cache bisa terhapus lebih cepat oleh Google kapan saja (*eviction*). Wajib selalu punya *fallback* baca Sheet. |
| **`LockService.waitLock()`** | **Maks ~30 detik** | Jangan taruh operasi lambat (seperti upload Drive / `UrlFetchApp`) di dalam *lock*. |

### C. Jaringan (`UrlFetchApp`) & Email
| Parameter | Batas Maksimal (`@gmail.com`) |
| :--- | :--- |
| **URL Fetch POST payload size** | **50 MB / call** |
| **URL Fetch response size** | **50 MB / call** |
| **URL Fetch URL length** | **2 KB / call** |
| **URL Fetch headers** | **100 headers / call** (maks ukuran header **8 KB / call**) |
| **Email body size** | **200 KB / pesan** |
| **Email recipients per message** | **50 penerima / pesan** |
| **Email attachments** | **250 file / pesan** (total ukuran lampiran maks **25 MB / pesan**) |

---

## 3. Batasan Layanan Terkait (Google Sheets & Google Drive)

Karena Apps Script memakai Google Sheets sebagai database dan Google Drive sebagai storage media, AI wajib memperhatikan batas berikut:

### A. Google Sheets
- **Batas Maksimal Sel per Spreadsheet:** **10.000.000 sel** (gabungan seluruh tab dalam 1 file Spreadsheet).
  - *Contoh:* Jika 1 sheet memiliki 20 kolom, secara teori muat 500.000 baris—namun secara praktik performa Apps Script (`getDataRange().getValues()`) mulai melambat signifikan di atas **5.000–10.000 baris**.
- **Batas Karakter per Sel:** **50.000 karakter** per sel.
- **Google Sheets API Rate Limit (jika memakai Advanced Sheets Service / API langsung):**
  - **Read requests:** 300/menit per proyek, **60/menit per user**.
  - **Write requests:** 300/menit per proyek, **60/menit per user**.
- **Aturan Emas:** Selalu gunakan **Auto-Archive** (pisahkan data lama/closed ke tab atau file arsip) agar sheet aktif tetap di bawah **1.000–3.000 baris**.

### B. Google Drive (Akun Google One / Gemini Pro — 5 TB)
- **Kapasitas Storage Total:** **5 TB (5.000 GB)** (dibagi bersama Gmail, Google Drive, dan Google Photos).
  - *Kelebihan:* Ruang penyimpanan sangat lega—mampu menampung **jutaan foto observasi & dokumen arsip** tanpa khawatir kehabisan storage.
  - *Catatan Performa:* Meskipun storage 5 TB sangat besar, **kompresi gambar di sisi klien (Canvas JPEG/WebP, ideal ~150–400 KB) tetap wajib dipertahankan** bukan karena kekurangan storage, melainkan untuk **mempercepat upload di jaringan lapangan**, **menjaga durasi `doPost` tetap singkat (< 4 detik)**, dan **menghindari batas payload/timeout Base64**.
- **Batas Upload & Rate Limit Drive:** Batas upload harian sangat besar (~750 GB/hari), namun pembuatan file bertubi-tubi dalam waktu singkat tetap bisa memicu *rate limit* sementara (`Service invoked too many times in a short time`).

---

## 4. Daftar Pesan Error Resmi Saat Limit Tembus (Untuk Error Handling AI)

Jika AI membuat logika `try/catch` atau *failover* ke akun Gmail cadangan, kenali pesan *exception* resmi dari Google berikut:

1. **`Service invoked too many times for one day: <service>`**
   - *Arti:* Kuota harian untuk layanan tersebut habis.
   - *Aksi AI:* Jangan retry terus-menerus; langsung alihkan (*failover*) ke endpoint GAS akun Gmail cadangan.
2. **`Service invoked too many times in a short time: <service>`**
   - *Arti:* *Rate limit* per detik/menit terlampaui (terlalu banyak panggilan beruntun).
   - *Aksi AI:* Terapkan *exponential backoff* (`Utilities.sleep(1000 * Math.pow(2, attempt))`) atau kurangi panggilan di dalam loop.
3. **`Service using too much computer time for one day`**
   - *Arti:* Total runtime harian (90 menit untuk trigger akun `@gmail.com`) habis.
   - *Aksi AI:* Kurangi frekuensi trigger dan optimalkan kecepatan eksekusi.
4. **`Exceeded maximum execution time`**
   - *Arti:* Satu kali eksekusi melewati batas **6 menit**.
   - *Aksi AI:* Pecah proses menjadi *batch* kecil atau ganti pencarian loop dengan `TextFinder`.
5. **`There are too many scripts running simultaneously for this Google user account`**
   - *Arti:* Lebih dari **30 eksekusi paralel** berjalan bersamaan pada akun pemilik Web App (`Execute as: Me`).
   - *Aksi AI:* Kurangi polling dari frontend, aktifkan caching di Cloudflare Worker / `localStorage`, dan perpendek durasi eksekusi tiap request.
6. **`Limit exceeded: ...`**
   - *Arti:* Batas ukuran objek terlampaui (mis. `Properties` > 9 KB, `Cache` > 100 KB, atau lampiran email > 25 MB).

---

## 5. Aturan Wajib untuk AI Coding Assistant (`CONSUMER_GAS_GUARDRAILS`)

Setiap kali AI menulis atau memodifikasi kode untuk akun Google Consumer (`@gmail.com` + Google One / Gemini Pro 5 TB):

1. **Jangan Salah Kaprah Soal Paket 5 TB:** Ingat bahwa Google One / Gemini Pro 5 TB hanya memperluas kapasitas Drive (5 TB), **bukan** kuota Apps Script. Tetap patuhi batas Consumer (90 mnt/hari trigger, 20.000 `UrlFetchApp`/hari, 50.000 `Properties`/hari, 100 email/hari, 30 eksekusi paralel).
2. **Hemat `PropertiesService` (Limit 50.000/hari):** Jangan memanggil `PropertiesService.getScriptProperties().getProperty()` berkali-kali dalam satu eksekusi; gunakan `getProperties()` sekali atau simpan nilai yang sering dibaca di `CacheService`.
3. **Hemat Konkurensi (Limit 30 Paralel):** Web App dengan `Execute as: Me` berbagi batas 30 eksekusi bersamaan untuk *semua* pengguna aplikasi. Pastikan `doGet` selesai dalam **< 1 detik** (lewat `CacheService` / `ETag`) agar slot konkurensi langsung kosong kembali.
4. **Wajib Chunking di `CacheService` (Limit 100 KB/key):** Setiap data JSON yang berpotensi tumbuh di atas 80 KB wajib dipecah menjadi beberapa key (`CHUNK_0`, `CHUNK_1`, dst.).
5. **Jangan Pernah Pakai `MailApp` untuk Notifikasi Massal (Limit 100/hari):** Untuk notifikasi operasional di akun `@gmail.com`, gunakan WhatsApp link, Telegram Bot, atau webhook eksternal (kuota `UrlFetchApp` 20.000/hari jauh lebih besar daripada kuota email 100/hari).
6. **Tetap Kompres Media Sebelum `doPost` (Demi Kecepatan, Bukan Storage):** Meski Drive memiliki ruang **5 TB**, tetap kompres foto di sisi klien sebelum dikirim sebagai Base64 agar upload lapangan cepat dan `doPost` tidak lambat/timeout.
7. **Siapkan Multi-Account Failover:** Karena kuota Apps Script dihitung per akun `@gmail.com`, selalu desain frontend/worker agar siap beralih ke URL Web App akun Gmail cadangan jika menerima error limit/timeout.
