---
name: gas-ponytail
description: Standar pengembangan Google Apps Script (GAS) minimalis, cepat, dan tahan banting bergaya Ponytail. Aktifkan otomatis setiap kali membuat, mengedit, meninjau, atau merefaktor file .gs, .js, .html (HtmlService), atau appsscript.json, serta saat menjalankan sinkronisasi dan deployment menggunakan clasp.
---

# Ponytail + Google Apps Script Engineering Standard

Skill ini menyatukan filosofi **Ponytail** (minimalis, nol abstraksi berlebihan, memaksimalkan kapabilitas bawaan platform) dengan standar produksi **Google Apps Script (V8 Runtime)**.

## 1. Filosofi & Arsitektur Ponytail
- **Platform-First (Bawaan Dulu):** Sebelum menulis logika JavaScript kustom, evaluasi apakah masalah dapat diselesaikan langsung memakai rumus Google Sheets (`QUERY`, `FILTER`, `ARRAYFORMULA`, `XLOOKUP`) atau layanan bawaan GAS (`SpreadsheetApp`, `DriveApp`, `GmailApp`).
- **Prosedural & Datar (Zero Over-Engineering):** Hindari pembuatan `class`, *factory pattern*, atau *wrapper* berlapis jika fungsi murni (*pure functions*) atau prosedural yang dibaca dari atas ke bawah sudah mencukupi.
- **Modularitas Tegas (1 File = 1 Peran):**
  - `Code.gs`: Entry point utama (`onOpen`, `doGet`, `doPost`, menu UI).
  - `Config.gs`: Konstanta non-rahasia, nama sheet, dan pemetaan indeks kolom.
  - `SheetRepo.gs`: Operasi baca/tulis khusus Google Sheets.
  - `ApiService.gs`: Integrasi `UrlFetchApp` (API eksternal / webhook).
  - `Utils.gs`: Fungsi pembantu murni (format tanggal, sanitasi string, validasi).
- **Zero External Dependencies:** Manfaatkan JavaScript ES6+ modern (V8 Runtime) secara native; hindari penggunaan *library* eksternal GAS kecuali benar-benar mendesak.

## 2. Performa, Kuota & Konkurensi GAS
- **Batch I/O Mutlak:** DILARANG KERAS memanggil `getValue()`, `setValue()`, `getBackground()`, atau `appendRow()` di dalam perulangan (`for`, `while`, `forEach`, `map`).
  - *Pola Wajib:* Baca seluruh rentang sekaligus dengan `getValues()` $\rightarrow$ olah data di dalam *array* memori $\rightarrow$ tulis kembali sekali dengan `setValues()`.
- **Caching Data Panas:** Gunakan `CacheService.getScriptCache()` untuk menyimpan hasil kueri yang sering dibaca atau respons API berulang (maksimal 100 KB per *key*, TTL maksimal 6 jam) guna menekan latensi dan kuota.
- **Anti-Timeout (Batas Eksekusi 6 Menit):** Untuk pemrosesan data besar atau panggilan API beruntun:
  - Simpan posisi *checkpoint* terakhir di `PropertiesService.getScriptProperties()`.
  - Hentikan eksekusi dengan aman di sekitar menit ke-4,5 (`Date.now() - startTime > 270000`).
  - Jadwalkan kelanjutan proses memakai trigger satu kali (`ScriptApp.newTrigger().timeBased().after(60 * 1000).create()`).
- **Kunci Konkurensi (`LockService`):** Wajib bungkus proses penulisan data multi-pengguna atau `doPost` menggunakan `LockService.getScriptLock()` (`lock.tryLock(10000)`) dan pastikan `lock.releaseLock()` selalu dipanggil di dalam blok `finally` agar antrean tidak macet saat terjadi galat.

## 3. Keamanan, Web App & Manajemen Rahasia
- **Tanpa Hardcode Rahasia:** Dilarang keras menuliskan API Key, token, password, atau kredensial apa pun di dalam file `.gs` maupun `.html`. Selalu ambil melalui:
  ```javascript
  const apiKey = PropertiesService.getScriptProperties().getProperty('API_KEY');
  ```
- **Arsitektur Web App (`doGet` / `doPost`) & CORS:**
  - Untuk endpoint yang diakses frontend eksternal (Fetch API / Next.js / PWA), deploy dengan akses `"Anyone"` dan lakukan validasi token/payload di dalam `doPost(e)` guna menghindari pemblokiran *redirect* CORS Google.
  - Untuk antarmuka internal (`HtmlService`), gunakan pola asinkron `google.script.run.withSuccessHandler(onSuccess).withFailureHandler(onError)`.
- **Validasi Input & Error Terstruktur:** Selalu parsing dan sanitasi input (`e.parameter` atau `JSON.parse(e.postData.contents)`) di dalam blok `try...catch`, catat detail galat menggunakan `console.error()` (agar terekam di Cloud Logging), serta kembalikan respons JSON yang konsisten.

## 4. Konfigurasi Manifes & Alur Kerja Clasp
- **Struktur `appsscript.json`:** Pastikan `"runtimeVersion": "V8"` selalu aktif, `"timeZone"` sesuai lokasi proyek, dan `"oauthScopes"` didefinisikan secara eksplisit dengan prinsip hak akses minimal (*least privilege*).
- **Urutan Sinkronisasi Lokal:**
  1. Edit kode secara lokal di workspace Antigravity.
  2. Jalankan `clasp push` untuk mengirim perubahan ke server Google Apps Script.
  3. Jika memperbarui Web App produksi, perbarui deployment tetap menggunakan `clasp deploy -i <DEPLOYMENT_ID> -d "<catatan>"` agar URL Web App tidak berubah.
  4. Lakukan `git commit` hanya setelah `clasp push` berhasil tanpa galat.

## 5. Checklist Verifikasi Mandiri (Wajib Sebelum Selesai)
Sebelum menyelesaikan setiap tugas kode GAS, pastikan seluruh poin berikut terpenuhi:
1. [ ] Tidak ada panggilan layanan Google (Sheets/Drive/UrlFetch) di dalam perulangan (*loop*).
2. [ ] Seluruh API Key dan rahasia tersimpan di `PropertiesService`, bukan *hardcode*.
3. [ ] Operasi penulisan konkuren terlindungi oleh `LockService` dengan `try...catch...finally`.
4. [ ] Penanganan galat memakai `console.error()` dan mengembalikan status yang jelas.
5. [ ] File `appsscript.json` selaras dengan layanan yang digunakan dan siap dijalankan via `clasp push`.