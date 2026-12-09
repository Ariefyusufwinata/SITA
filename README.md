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
Satu file `docker-compose.yml` mendukung dua mode.

### A. Database eksternal (Dokploy / managed DB)
Isi Environment:
```env
DATABASE_URL=postgresql://user:password@host:5432/sita
JWT_SECRET=<minimal 32 karakter>
```
Lalu jalankan:
```bash
docker compose up -d --build
```
Service `db` lokal **tidak dijalankan** (profile `local-db` nonaktif), jadi `POSTGRES_*` tidak diperlukan.

### B. PostgreSQL lokal (khusus dev)
```bash
docker compose --profile local-db up -d --build
```
Set `POSTGRES_PASSWORD` (opsional `POSTGRES_DB` / `POSTGRES_USER`) dan **kosongkan `DATABASE_URL`** agar API memakai service `db` lokal.

Catatan:
- `JWT_SECRET` wajib minimal 32 karakter.
- `AUTHENTICATOR_ENABLED=false` untuk mematikan sementara Authenticator/TOTP (gerbang `/2fa` dan syarat OTP saat ganti peran).
- `AUTO_SEED=true` pada deploy pertama agar seed berjalan saat tabel `users` kosong.
- Jika `PAYLOAD_ENCRYPTION=true`, isi `PAYLOAD_PRIVATE_KEY` dan `VITE_PAYLOAD_PUBLIC_KEY` sebagai pasangan. Jika belum siap, set `PAYLOAD_ENCRYPTION=false`.
- Untuk membuat skema/seed manual: `docker compose exec api bunx drizzle-kit push --force` lalu `docker compose exec api bun src/db/seed.ts`.
- Buka http://localhost:3000 (Nginx menyajikan web dengan CSP & security headers serta memproxy `/api` ke container `api`).

## Kredensial Akun Seed (Pengujian Lokal)
Daftar lengkap seluruh 13 akun pengujian (Mahasiswa, Dosen Pembimbing/Penguji/Kaprodi/Koordinator, dan Admin) beserta NIM/NIP, email, kuota, dan kondisi data awalnya tersimpan di **[docs/LOGIN_ACCOUNTS.md](docs/LOGIN_ACCOUNTS.md)**.
