# e.Obs SaaS (`app.hsse.tech`) — HSE Observations & Audit Chain

Platform SaaS **Health, Safety & Environment (HSE)** *mobile-first PWA* untuk pelaporan observasi lapangan (UA/UC & Positive), tindak lanjut CAPA, analitik *real-time*, serta integritas data tingkat audit berbasis **HMAC-SHA256 Cryptography Chain**.

> Dokumentasi teknis lengkap & arsitektur SaaS tersedia di [ARCHITECTURE_AND_SAAS_GUIDE.md](./ARCHITECTURE_AND_SAAS_GUIDE.md) dan panduan deploy di [DEPLOY_CLOUDFLARE.md](./DEPLOY_CLOUDFLARE.md).

---

## Dua Mode Workspace

1. **Mode Gratis — BYO Google Apps Script (`< 50 User`):**
   * User men-deploy Web App GAS di akun Gmail sendiri (memakai Library `eObs` / `code.js`), sehingga **100% gratis** dan memakai kuota eksekusi & Drive milik Gmail user masing-masing.
   * Cukup daftar dengan **Nama Project** + **1 URL Web App GAS (`/exec`)** di `https://app.hsse.tech/admin` — langsung mendapat link PWA (`/<project>`) dan Tracker (`/<project>/tracker`).
2. **Mode Pro — Cloudflare Managed (`50+ User` & Audit SHA-256):**
   * Aktivasi dengan **License Key** (`EOBS-XXXX-XXXX-XXXX`) dari `hsse.tech` / Lynk.id.
   * Tanpa setup GAS, penyimpanan terpusat di Google Drive 5 TB Owner, proxy gambar privat `/api/img`, serta **Audit_Ledger HMAC-SHA256** dengan Durable Object anti-*race condition*.

---

## Struktur Proyek

```text
e.Obs - SAAS/
├── public/
│   ├── index.html                    # PWA Aplikasi Lapangan (IndexedDB SWR, Outbox, AI Assist)
│   ├── admin.html                    # Portal Get Started (Mode Gratis / Pro) & Kelola Project + Audit
│   ├── license-gen.html              # Generator License Key massal khusus Owner (Lynk.id)
│   ├── tracker.html                  # Live Analytics Tracker Dashboard (/?client=... / /<slug>/tracker)
│   ├── manifest.webmanifest          # Manifest default (di-override dinamis per project)
│   ├── sw.js                         # Service Worker (App Shell v10)
│   └── icons/                        # Ikon PWA
├── src/
│   ├── index.js                      # Entrypoint Cloudflare Worker, Router & Cron Trigger
│   ├── do/
│   │   └── auditSequencer.js         # Durable Object single-threaded sequencer Audit_Ledger
│   ├── lib/
│   │   ├── auditLedger.js            # HMAC-SHA256 Chain, KV Anchor & Verifier
│   │   ├── auth.js                   # JWT Bearer Middleware & Tenant Active Guard
│   │   ├── driveClient.js            # Upload Multipart Drive + Photo SHA-256
│   │   ├── feed.js                   # Edge Cache terisolasi per client_id & Summary Projection
│   │   ├── googleClient.js           # OAuth2 Refresh Token Manager & Sheets API v4
│   │   ├── http.js                   # JSON & CORS Helpers
│   │   ├── jwt.js                    # Web Crypto HMAC-SHA256 Sign/Verify
│   │   ├── rateLimit.js              # KV IP Rate Limiter (Anti Brute-Force & Anti Spam)
│   │   ├── setupDatabase.js          # Auto-setup 4 tab Google Sheets (termasuk Audit_Ledger)
│   │   └── tenant.js                 # Tenant Registry & Master_Settings Cache
│   └── routes/
│       ├── audit.js                  # /api/audit/verify, verify-photo, checkpoints & Cron
│       ├── gateway.js                # GET /api/gateway (Pro & Mode Gratis GAS)
│       ├── gatewayWrite.js           # POST /api/gateway (Pro & Mode Gratis GAS)
│       ├── img.js                    # GET /api/img (Authenticated Drive Image Proxy)
│       ├── login.js                  # POST /api/login (Pro & Mode Gratis GAS)
│       ├── provision.js              # /api/admin/invites, /api/invites/check, /api/provision(-free)
│       ├── tenantAdmin.js            # /api/tenant-admin/* (Kelola User & Master Settings)
│       ├── tenantPwa.js              # Dynamic /<client_id> & /<client_id>/manifest.webmanifest
│       └── tracker.js                # GET /api/tracker (Pro & Adapter ?action=getFeed)
├── code.js                           # Google Apps Script Library `eObs` (Mode Gratis / Legacy)
├── tracker.js                        # Google Apps Script Library `eObsTracker` (Opsional)
├── wrangler.jsonc                    # Konfigurasi Worker `eobs-saas`, KV, Durable Object & Cron
└── Docs/                             # Dokumentasi Arsitektur, PRD, & Panduan Deploy
```
