# Rencana & Panduan Deploy Produksi — e-Obs SaaS (`app.hsse.tech`)

Panduan resmi untuk men-deploy dan memverifikasi aplikasi **e-Obs SaaS** (`Worker: eobs-saas`, domain **`app.hsse.tech`**) di akun Cloudflare `hsse.tech` (`2aa58bf9...`).

> **Peringatan Penting:** Jangan pernah mengubah `"name"` di `wrangler.jsonc` menjadi `"e-obs"` (milik klien pertama `cgk5.site`) atau `"hsse-tech"` (milik storefront Astro `hsse.tech`). Worker ini harus tetap bernama **`eobs-saas`**.

---

## 1. Prasyarat Infrastruktur
1. **Cloudflare KV (`KV_IAPPS`)**: Sudah dibuat di akun `2aa58bf9...` dengan ID `fc9a4969b00f42f9a55dd169a86f4f4c` (terpasang di `wrangler.jsonc`).
2. **Durable Object & Cron**: `TenantAuditSequencer` (`new_sqlite_classes`) & Cron `59 23 * * *` sudah terkonfigurasi di `wrangler.jsonc`.
3. **Google Cloud OAuth2**: Sheets API & Drive API aktif, OAuth Consent berstatus **In Production**, dengan `GOOGLE_REFRESH_TOKEN` permanen.
4. **7 Production Secrets**:
   * `GOOGLE_CLIENT_ID`
   * `GOOGLE_CLIENT_SECRET`
   * `GOOGLE_REFRESH_TOKEN`
   * `JWT_SECRET` (min. 32 karakter acak)
   * `ADMIN_SECRET` (kunci khusus Owner untuk `/license-gen` & `/api/admin/invites`, terpisah dari `JWT_SECRET`)
   * `AUDIT_SECRET_KEY` (kunci HMAC-SHA256 untuk `Audit_Ledger`)
   * `GROQ_API_KEY` (untuk AI HSE Assist)

---

## 2. Langkah Deploy (CLI Wrangler)

### A. Pastikan Login ke Akun Cloudflare yang Benar
```powershell
npx wrangler whoami
```
Pastikan akun aktif adalah pemilik domain `hsse.tech` (`2aa58bf9...`). Jika belum:
```powershell
npx wrangler logout
npx wrangler login
```

### B. Upload / Update Secrets (Jika Ada Secret Baru)
```powershell
npx wrangler secret put ADMIN_SECRET
# atau upload sekaligus dari file JSON sementara:
npx wrangler secret bulk secrets.json
```

### C. Deploy Worker & Static Assets
```powershell
npx wrangler deploy
```

### D. Custom Domain
* Pastikan `app.hsse.tech` terpasang pada **Workers & Pages → `eobs-saas` → Settings → Domains & Routes**.

---

## 3. Checklist Verifikasi Kesiapan Produksi (Post-Deploy)

Jalankan perintah berikut setelah deploy untuk memastikan aplikasi siap digunakan publik:

1. **Halaman Portal & Generator (`200 OK`):**
   * `GET https://app.hsse.tech/admin` → `200`
   * `GET https://app.hsse.tech/license-gen` → `200`
2. **Keamanan Endpoint (`401 Unauthorized` tanpa JWT):**
   * `POST https://app.hsse.tech/api/gateway` (`{"action":"aiAssist","data":{"description":"test"}}`) → `401`
   * `GET https://app.hsse.tech/api/img?id=1234567890abcdef` → `401`
3. **Alur End-to-End Tenant:**
   * **Mode Gratis (`< 50 User`):** Daftar via `/admin` → tempel URL `/exec` GAS → cek `/<client_id>` & `/<client_id>/tracker`.
   * **Mode Pro (`50+ User`):** Generate lisensi di `/license-gen` (pakai `ADMIN_SECRET`) → aktivasi di `/admin` → login & buat observasi + foto → cek **Run Full Audit Verification** (`VERIFIED_INTACT`).
4. **Layanan Tetangga Tetap Aman:**
   * `https://hsse.tech/` → `200` (Astro Storefront)
   * `https://cgk5.site/` → tetap berjalan normal di Worker `e-obs`.

---

## 4. Rencana Rollback Cepat
Jika suatu rilis bermasalah, buka **Cloudflare Dashboard → Workers & Pages → `eobs-saas` → Deployments**, lalu klik **Rollback** ke *Version ID* sebelumnya (aktif dalam < 5 detik tanpa memengaruhi KV maupun Google Sheets/Drive).
