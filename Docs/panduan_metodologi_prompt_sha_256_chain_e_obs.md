# Blueprint & Prompt Implementasi: Sistem Observasi e-OBS (UA/UC) Auditable dengan SHA-256 Cryptography Chain

Dokumen ini berisi metodologi teknis dan *master prompt* siap pakai untuk diinstruksikan kepada *AI Coding Assistant* agar aplikasi pelaporan **Unsafe Action (UA)** dan **Unsafe Condition (UC)** Anda memiliki integritas data tingkat audit (*tamper-evident*) menggunakan rantai kriptografi SHA-256.

---

## Bagian 1: Metodologi Implementasi Sistem e-OBS

Untuk memastikan data observasi lapangan tidak dapat dimanipulasi, diubah secara diam-diam (*silent edit*), atau dihapus untuk mempercantik statistik keselamatan (KPI), sistem harus mengubah pendekatan dari **CRUD standar** menjadi **Append-Only Cryptographic Ledger**.

### 1. Prinsip Dasar *Append-Only* (Tanpa Timpa Data)
Dalam pelaporan UA/UC tradisional, saat temuan diperbaiki, status baris lama diubah dari `OPEN` menjadi `CLOSED`. Dalam sistem *auditable*, **baris lama tidak pernah boleh diubah (`UPDATE`) atau dihapus (`DELETE`)**.
* **Pelaporan Awal (`EVENT_CREATED`):** Mencatat temuan UA/UC beserta bukti foto, lokasi, kategori bahaya, dan pelapor.
* **Tindak Lanjut / Perbaikan (`EVENT_UPDATED` / `EVENT_CLOSED`):** Dicatat sebagai **baris baru** di bagian paling bawah tabel dengan merujuk pada `observation_id` yang sama, dan mengikatkan *hash*-nya ke transaksi terakhir di seluruh sistem.
* **Tampilan UI (Current State):** Antarmuka pengguna cukup melakukan agregasi (*grouping* berdasarkan `observation_id`) untuk menampilkan status terakhir kepada user, sementara halaman **Audit Trail** menampilkan seluruh riwayat rantai dari awal hingga akhir.

### 2. Struktur Data & Payload Kanonik (*Canonical Payload*)
Agar perhitungan SHA-256 selalu konsisten dan tidak gagal akibat perbedaan urutan properti JSON atau spasi, data yang di-*hash* harus distandardisasi:

1. **Sequence Number (`seq`):** Nomor urut integer menaik (`1, 2, 3, ...`) tanpa celah untuk mendeteksi penghapusan baris.
2. **Observation ID (`obs_id`):** ID unik kasus temuan (misal: `OBS-2026-0001`).
3. **Event Type (`event_type`):** `CREATED`, `ASSIGNED`, `ACTION_TAKEN`, `VERIFIED_CLOSED`, `REJECTED`.
4. **Timestamp (`timestamp_utc`):** Waktu standar ISO-8601 UTC dari server (bukan jam perangkat client yang bisa dimundurkan).
5. **Evidence Hash (`photo_sha256`):** Hash SHA-256 dari file foto bukti (sebelum/sesudah perbaikan) sehingga foto di storage tidak bisa ditukar dengan foto palsu.
6. **Canonical String:** Gabungan seluruh field penting dengan pemisah tetap (`|`), lalu di-hash bersama `previous_hash`.

$$\text{Current\_Hash}_n = \text{SHA256}(\text{Seq}_n + \text{"|"} + \text{Previous\_Hash}_{n-1} + \text{"|"} + \text{Canonical\_Data}_n)$$

### 3. Mekanisme Pengamanan Berlapis (Defense-in-Depth)
* **Concurrency Lock (Antrean Penulisan):** Karena setiap entri baru membutuhkan `current_hash` dari baris terakhir (`n-1`), proses penyimpanan ke database harus bersifat *sequential* (menggunakan transaksi database atau antrean) agar dua pelapor yang mengirim laporan di detik yang sama tidak mengambil `previous_hash` yang sama (*forking*).
* **Daily Checkpoint Anchor (Jangkar Audit Harian):** Setiap hari pada pukul 23:59 UTC, sistem mengirimkan `seq` terakhir dan `current_hash` terakhir ke kanal terpisah yang *read-only* bagi admin aplikasi (misal: email otomatis ke tim HSE Corporate / Auditor, atau log webhook eksternal). Jika ada upaya manipulasi database dan menghitung ulang seluruh rantai, hash harian ini akan membongkar kecurangan tersebut.

---

## Bagian 2: Master Prompt untuk Implementasi (Copy-Paste ke AI Coding Assistant)

Gunakan prompt di bawah ini pada AI Coding Assistant Anda (sesuaikan bagian dalam tanda kurung `[...]` dengan *tech stack* aplikasi Anda, misalnya React/Next.js + Supabase/PostgreSQL/Cloudflare D1/Google Sheets):

```text
Saya ingin mengimplementasikan sistem integritas data berbasis SHA-256 Cryptography Chain (Append-Only Ledger) ke dalam aplikasi pelaporan e-OBS (Unsafe Action & Unsafe Condition) saya.

Tech Stack aplikasi saya saat ini:
- Frontend: [Isi stack frontend, misal: React / Next.js / HTML PWA]
- Backend/API: [Isi stack backend, misal: Cloudflare Workers / Node.js / Google Apps Script]
- Database & Storage: [Isi database, misal: PostgreSQL / Supabase / Cloudflare D1 / Google Sheets & Cloud Storage]

Tolong buatkan implementasi lengkap dengan aturan arsitektur wajib berikut:

1. SKEMA DATABASE (APPEND-ONLY LEDGER)
Buat skema tabel bernama `observation_ledger` di mana data HANYA boleh di-INSERT (dilarang UPDATE atau DELETE). Kolom wajib meliputi:
- `seq` (Integer Primary Key Auto-Increment tanpa celah)
- `obs_id` (String, ID kasus observasi, misal: "OBS-2026-0001")
- `event_type` (Enum: "CREATED", "IN_PROGRESS", "CLOSED", "REOPENED")
- `timestamp_utc` (ISO-8601 String yang di-generate oleh server)
- `actor_id` (String, ID/Nama user pelapor atau PIC)
- `ua_uc_type` (Enum: "UNSAFE_ACTION", "UNSAFE_CONDITION")
- `location` (String)
- `risk_level` (Enum: "LOW", "MEDIUM", "HIGH", "CRITICAL")
- `description` (Text)
- `photo_url` (String, opsional)
- `photo_sha256` (String, hash SHA-256 dari file gambar bukti yang diunggah)
- `previous_hash` (String 64 char hex; untuk `seq = 1` gunakan nilai tetap "0000000000000000000000000000000000000000000000000000000000000000")
- `current_hash` (String 64 char hex)

2. ALGORITMA CANONICAL HASHING (SERVER-SIDE)
- Buat fungsi `computeObservationHash(previousHash, recordData)` menggunakan SHA-256 standar (Web Crypto API / Node crypto).
- Pastikan pembentukan string payload bersifat deterministik (urutan field dikunci ketat, nilai null/undefined dinormalisasi menjadi string kosong `""`, dan string di-trim) agar hash tidak pernah berubah saat diverifikasi ulang.
- Saat menerima upload foto bukti, hitung `photo_sha256` dari binary file foto tersebut dan ikat ke dalam payload sebelum menghitung `current_hash`.

3. ENDPOINT / SERVICE PENULISAN (WRITE WITH LOCKING)
- Buat endpoint `POST /api/observations` (untuk laporan UA/UC baru) dan `POST /api/observations/:obs_id/events` (untuk update status/closing temuan).
- Gunakan mekanisme database transaction / row-level locking saat membaca baris terakhir (`ORDER BY seq DESC LIMIT 1`) dan melakukan `INSERT` baris baru agar tidak terjadi race condition (dua laporan bersamaan memakai `previous_hash` yang sama).
- Jika ingin menambah keamanan, tambahkan opsional HMAC-SHA256 menggunakan `AUDIT_SECRET_KEY` dari environment variable.

4. ENDPOINT & UI AUDIT VERIFIER (TAMPER DETECTION)
- Buat endpoint `GET /api/audit/verify` yang membaca seluruh record dari `seq = 1` hingga terakhir, lalu memvalidasi:
  a. Kontinuitas nomor urut (`seq` tidak ada yang loncat/terhapus).
  b. Kecocokan `current.previous_hash === previous.current_hash`.
  c. Kecocokan perhitungan ulang SHA-256 dari isi data baris tersebut dengan `current.current_hash`.
- Jika ditemukan ketidaksesuaian, kembalikan status `TAMPERED`, nomor `seq` tempat rantai terputus, dan alasan spesifiknya (misal: "Data dimodifikasi pada seq #42" atau "Baris hilang sebelum seq #15").
- Buat komponen UI sederhana "Audit & Integrity Dashboard" yang menampilkan:
  - Status kesehatan rantai data (Badge hijau "VERIFIED INTACT" atau merah "TAMPER DETECTED").
  - Jumlah total transaksi terverifikasi & Hash terakhir (Latest Merkle/Chain Head).
  - Tombol "Run Full Audit Verification" dan "Export Audit Proof (JSON/CSV)".

5. VIEW AGGREGATION UNTUK OPERASIONAL
- Buat query atau helper function untuk menggabungkan riwayat `observation_ledger` berdasarkan `obs_id` agar dashboard operasional tetap bisa menampilkan daftar kasus UA/UC beserta status terkininya (Open/Closed) secara cepat.

Berikan kode yang bersih, modular, siap dijalankan, dan sertakan komentar penjelasan pada bagian kriptografi serta pencegahan race condition.
```

---

## Bagian 3: Checklist Pengujian (Audit Testing) Setelah Implementasi

Setelah kode diterapkan di sistem e-OBS Anda, lakukan 4 skenario pengujian berikut untuk memastikan sistem benar-benar kebal manipulasi:

1. **Test Input Normal & Closing:**
   * Buat 1 laporan *Unsafe Condition* (`seq: 1`), lalu tutup laporan tersebut (`seq: 2`).
   * Jalankan verifikasi audit $\rightarrow$ Hasil harus `VALID` (2 record terverifikasi).
2. **Test Simulasi Edit Database (*Tampering Test*):**
   * Buka database secara langsung (SQL/Dashboard), ubah 1 huruf pada kolom `description` atau ubah `risk_level` dari `HIGH` menjadi `LOW` pada `seq: 1`.
   * Jalankan verifikasi audit $\rightarrow$ Sistem harus langsung mendeteksi kerusakan pada `seq: 1` dan menyatakan seluruh rantai setelahnya tidak valid.
3. **Test Simulasi Hapus Baris (*Deletion Test*):**
   * Hapus `seq: 2` secara manual dari database.
   * Jalankan verifikasi audit $\rightarrow$ Sistem harus langsung mendeteksi celah pada `seq` dan ketidakcocokan `previous_hash` pada `seq: 3`.
4. **Test Penggantian Foto Bukti (*Evidence Swap Test*):**
   * Ganti file foto di storage dengan foto lain menggunakan nama file yang sama, lalu verifikasi ulang hash file foto terhadap `photo_sha256` yang tersimpan di ledger $\rightarrow$ Hash harus terdeteksi tidak cocok.