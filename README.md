# SITA — Sistem Integrasi Tracking Akademik (Security Level 2 / Hardened)

Monorepo Bun: `apps/api` (Hono + Drizzle), `apps/web` (React + TanStack), `apps/shared` (Zod & enum).

## Menjalankan Secara Lokal
```bash
bun install
createdb sita_msf                 # PostgreSQL lokal
# Salin .env.example -> .env, jalankan `bun run crypto:keygen -- --ensure-env`, serta isi DATABASE_URL & JWT_SECRET (>= 32 karakter)
bun run db:push && bun run db:seed
bun run dev                       # Buka http://localhost:3000 (FE & BE)
```
- Web Application: http://localhost:3000
- Swagger API Docs (mode dev / `ADMIN_TI` di production): http://localhost:3000/api/docs
- OpenAPI Specification: http://localhost:3000/api/openapi.json
- Login: halaman `/login` menggunakan Username / NIM / NIP & Password. *(Untuk mengaktifkan Quick Role Switcher khusus pengujian lokal, set `ENABLE_DEV_AUTH=true` di `.env` saat mode non-production).*

## Kontrol Keamanan Aktif (Security Level 2)

Seluruh temuan pada [docs/AUDIT_SECURITY.md](docs/AUDIT_SECURITY.md) dan katalog lama [docs/VULNERABILITY_CATALOG.md](docs/VULNERABILITY_CATALOG.md) telah dimitigasi:

| Area Kontrol | Implementasi Mitigasi |
|---|---|
| **Sesi & Token (`HttpOnly` + Rotasi)** | Sesi disimpan dalam cookie `HttpOnly; SameSite=Lax` berumur 15 menit (`sita_access`) disertai rotasi *single-use refresh token* (`sita_refresh`), pencabutan JTI saat *logout*, serta tanpa penyimpanan token/role di `localStorage`. |
| **Tunnel Biner Terenkripsi (`POST /api/_rpc`)** | Saat `PAYLOAD_ENCRYPTION=true`, seluruh request `/api/*` dibungkus ECIES (`ECDH P-256` + `HKDF-SHA256` + `AES-256-GCM` + `AAD` + anti-*replay* `epk`) menjadi satu paket biner ke `POST /api/_rpc`, lalu di-*dispatch* in-process ke route Hono asli. DevTools Network hanya menampilkan biner acak tanpa endpoint, query, status HTTP, maupun JSON asli. Set `PAYLOAD_ENCRYPTION=false` untuk mode debug JSON biasa. |
| **Otorisasi Peran + Authenticator 2FA (`TOTP`)** | Header `X-User-Role` dihapus sepenuhnya. Akun yang belum memiliki Authenticator diarahkan otomatis ke `/2fa` setelah login dan wajib memindai QR **TOTP RFC 6238** (kompatibel dengan ekstensi Chrome **Authenticator**) sebelum mengakses aplikasi. Pergantian peran (`POST /api/auth/switch-role`) juga mewajibkan verifikasi kode OTP 6 digit anti-*replay* yang disimpan terenkripsi AES-256-GCM di database. |
| **Otorisasi Objek (Anti-IDOR / BOLA)** | Pola *deny-by-default* ABAC diterapkan pada seluruh endpoint tesis, logbook, seminar, dokumen, evaluasi, dan *dashboard*. |
| **Proteksi Login & Anti-Brute Force** | *Sliding-window rate limiting* per IP, penguncian sementara akun setelah 5 percobaan gagal, verifikasi `scrypt` waktu-konstan (tanpa *bypass* password `null` atau *plaintext*), serta pencatatan kegagalan ke `audit_events`. |
| **Proteksi CSRF & CORS Ketat** | Mutasi berbasis cookie mewajibkan header `X-Requested-With: SITA-Client` dan validasi `Origin` terhadap *allowlist* `CORS_ORIGINS`. |
| **Validasi Berkas & Anti-XSS** | Unggahan dokumen memverifikasi ekstensi sekaligus tanda tangan biner (*magic bytes* PDF, PNG, JPEG, OOXML, TXT bersih), menolak SVG/HTML/skrip aktif, menyertakan `Content-Security-Policy: sandbox` & `nosniff`, serta memvalidasi protokol URL proposal (`http`/`https`). |
| **Integritas Transaksi & Infrastruktur** | Pemilihan topik menggunakan transaksi PostgreSQL dengan `SELECT ... FOR UPDATE` untuk mencegah *race condition* kuota, pengajuan topik mandiri memerlukan persetujuan dosen, SFTPGo dilindungi dari *path traversal*, `init.ts` tidak lagi memicu `TRUNCATE` saat gagal konek, dan container API berjalan sebagai user non-root (`bun`). |

> **Dokumentasi remediasi & arsitektur keamanan:** lihat [docs/REMEDIATION_REPORT.md](docs/REMEDIATION_REPORT.md), [docs/SECURITY_ARCHITECTURE.md](docs/SECURITY_ARCHITECTURE.md), dan diagram [docs/SITA_SECURITY_ARCHITECTURE.drawio](docs/SITA_SECURITY_ARCHITECTURE.drawio).

## Docker
Pastikan `.env` memiliki `POSTGRES_PASSWORD` dan `JWT_SECRET` (minimal 32 karakter):
```bash
docker compose up -d --build
docker compose exec api bunx drizzle-kit push --force   # buat skema (sekali)
docker compose exec api bun src/db/seed.ts              # data awal (opsional untuk lab)
```
Buka http://localhost:3000 (Nginx menyajikan web dengan *Content-Security-Policy* & *security headers* serta memproxy `/api` ke container `api`).

### Dokploy — Database Eksternal
Gunakan `docker-compose.dokploy.yml` jika database berada di luar stack (managed DB / server lain). Compose ini **tidak menjalankan PostgreSQL lokal** dan **tidak memerlukan `POSTGRES_*`**.

1. Di Dokploy, set **Compose Path** ke `./docker-compose.dokploy.yml`.
2. Isi tab **Environment** dari [`.env.dokploy.example`](.env.dokploy.example).
3. Wajib: `DATABASE_URL` dan `JWT_SECRET` (minimal 32 karakter).
4. Jika `PAYLOAD_ENCRYPTION=true`, isi `PAYLOAD_PRIVATE_KEY` dan `VITE_PAYLOAD_PUBLIC_KEY` sebagai pasangan. Jika belum siap, set `PAYLOAD_ENCRYPTION=false`.
5. Set `AUTO_SEED=true` pada deploy pertama (seed hanya jalan saat tabel `users` kosong), lalu boleh `false`.
6. Pastikan database eksternal dapat dijangkau dari container dan lakukan backup sebelum deploy.

## Kredensial Akun Seed (Pengujian Lokal)
Daftar lengkap seluruh 13 akun pengujian (Mahasiswa, Dosen Pembimbing/Penguji/Kaprodi/Koordinator, dan Admin) beserta NIM/NIP, email, kuota, dan kondisi data awalnya tersimpan di **[docs/LOGIN_ACCOUNTS.md](docs/LOGIN_ACCOUNTS.md)**.
