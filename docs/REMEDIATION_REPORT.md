# Laporan Hasil Perbaikan (Remediasi) Keamanan SITA

Dokumen ini merangkum **hasil remediasi aplikasi SITA** dari kondisi *Security Level 1* (katalog laboratorium) menjadi **Security Level 2 (hardened)**, termasuk dua kontrol baru yang menjadi fokus:

1. **Payload Encryption** — tunnel biner terenkripsi `POST /api/_rpc`.
2. **Authenticator 2FA (TOTP)** — kewajiban enrollment setelah login dan verifikasi OTP saat ganti peran.

Dokumen terkait:

- [AUDIT_SECURITY.md](AUDIT_SECURITY.md) — temuan audit dan rencana kontrol.
- [VULNERABILITY_CATALOG.md](VULNERABILITY_CATALOG.md) — katalog titik uji laboratorium.
- [LOGIN_ACCOUNTS.md](LOGIN_ACCOUNTS.md) — akun uji dan catatan Authenticator.
- `SITA_SECURITY_ARCHITECTURE.drawio` — diagram arsitektur, alur payload encryption, dan alur 2FA.

> [!NOTE]
> Status pada dokumen ini merepresentasikan implementasi kode saat ini. Seluruh pemeriksaan tipe (`bun run typecheck`), build web (`bun run --filter @sita/web build`), dan verifikasi tunnel (`bun run crypto:verify`) lulus.

---

## 1. Ringkasan Eksekutif

| Aspek | Sebelum | Sesudah |
|---|---|---|
| Otorisasi peran | Header `X-User-Role` dan `localStorage` dipercaya klien | Peran otoritatif dari JWT + tabel `user_roles` di database |
| Sesi | JWT 24 jam di `localStorage` | Cookie `HttpOnly; SameSite=Lax`, access 15 menit + refresh 8 jam dengan rotasi single-use |
| Payload API | JSON terbuka di jaringan | Tunnel biner ECIES + AES-256-GCM ke `POST /api/_rpc` (opsional dimatikan untuk debug) |
| Autentikasi 2FA | Hanya saat ganti peran | Enrollment wajib setelah login + verifikasi OTP saat ganti peran |
| Proteksi login | Tanpa rate limit | Rate limit per IP + lockout akun + audit kegagalan |
| Unggahan berkas | Ekstensi saja | Allowlist ekstensi + validasi *magic bytes* + otorisasi objek |
| Akses objek (BOLA) | *Default-allow* | *Deny-by-default* per peran dan kepemilikan objek |
| Integritas data | Seed otomatis saat error DB | Tidak ada `TRUNCATE` otomatis; gagal startup dengan aman |

---

## 2. Matriks Status Remediasi

| ID | Temuan | Kontrol yang diterapkan | Lokasi utama | Status |
|---|---|---|---|---|
| **A1** | Privilege escalation via `X-User-Role` / `localStorage` | Header override dihapus; peran dari JWT + `user_roles`; UI memakai `GET /api/auth/me` | `apps/api/src/middleware/auth.ts`, `apps/web/src/router.tsx`, `apps/web/src/components/Layout.tsx` | ✅ Selesai |
| **A2** | IDOR profil & detail tesis | Helper `canViewThesis` / `canAccessThesis` berbasis kepemilikan, penugasan, dan peran pengelola | `apps/api/src/lib.ts`, `apps/api/src/routes/thesis.ts` | ✅ Selesai |
| **A3** | IDOR baca/ubah/batal logbook | Cek kepemilikan tesis mahasiswa dan penugasan pembimbing | `apps/api/src/routes/logbooks.ts` | ✅ Selesai |
| **A4** | Login tanpa rate limit & audit gagal | Sliding-window 10 req/15 menit per IP; lockout 5 kegagalan/15 menit; audit `FAILURE` | `apps/api/src/middleware/rateLimit.ts`, `apps/api/src/routes/auth.ts` | ✅ Selesai |
| **A5** | JWT 24 jam di `localStorage` & secret lemah | Cookie HttpOnly; access 15 menit; refresh 8 jam rotasi single-use; revokasi JTI; `JWT_SECRET` minimal 32 karakter | `apps/api/src/middleware/auth.ts`, `apps/web/src/lib/api.ts` | ✅ Selesai |
| **A6** | Tidak ada TLS & security headers | TLS di reverse proxy; `secureHeaders()`; CSP, `nosniff`, `SAMEORIGIN`, `Referrer-Policy` | `apps/api/src/app.ts`, `apps/web/nginx.conf` | ✅ Selesai |
| **B1** | `/dev-login` & `/dev-users` terbuka | Hanya aktif jika `NODE_ENV !== production` **dan** `ENABLE_DEV_AUTH=true`; UI Quick Role Switcher disembunyikan saat nonaktif | `apps/api/src/routes/auth.ts`, `apps/web/src/pages/Login.tsx` | ✅ Selesai |
| **B2** | Bypass password `null`, akun nonaktif, enumerasi | Password wajib ada; akun nonaktif ditolak; `scrypt` timing-safe + dummy verify; respons generik `401` | `apps/api/src/lib.ts`, `apps/api/src/routes/auth.ts` | ✅ Selesai |
| **B3** | BOLA massal pada list (`thesis`, `seminars`, `logbooks`, `dashboard`) | Filter *deny-by-default* per peran dan relasi objek | `apps/api/src/routes/*.ts` | ✅ Selesai |
| **B4** | Upload bebas, IDOR unduhan, inline tanpa sandbox | Allowlist ekstensi + *magic bytes*; otorisasi `thesisId` dan unduhan; `attachment` + `nosniff` + CSP `sandbox` | `apps/api/src/routes/documents.ts` | ✅ Selesai |
| **B5** | Stored XSS via `proposalDocumentUrl` | Validasi protokol `http/https` di skema; helper `safeExternalUrl` di UI | `apps/shared/src/schemas.ts`, `apps/web/src/pages/Seminar.tsx` | ✅ Selesai |
| **B6** | Logika bisnis & race condition topik/logbook/evaluasi | Transaksi + `SELECT ... FOR UPDATE`; validasi `lecturerId`; evaluasi hanya pembimbing aktif | `apps/api/src/routes/topics.ts`, `logbooks.ts`, `evaluations.ts` | ✅ Selesai |
| **B7** | CORS memantulkan origin & Swagger publik | Allowlist `CORS_ORIGINS`; Swagger hanya dev atau admin | `apps/api/src/app.ts` | ✅ Selesai |
| **B8** | `TRUNCATE` otomatis, path traversal, container root | Seed hanya saat DB kosong dan `AUTO_SEED` diizinkan; tidak ada seed di blok catch; `path.posix.normalize`; `USER bun`; password DB wajib | `apps/api/src/db/init.ts`, `services/sftpgo.ts`, `apps/api/Dockerfile`, `docker-compose.yml` | ✅ Selesai |
| **E1** | Payload API terbaca di jaringan | Opaque Binary RPC Tunnel `POST /api/_rpc` (ECIES + AES-256-GCM) | `apps/api/src/middleware/payloadCrypto.ts`, `apps/web/src/lib/payloadCrypto.ts` | ✅ Selesai |
| **E2** | Authenticator hanya diminta saat ganti peran | Enrollment wajib setelah login (`/2fa`); TOTP tetap wajib saat ganti peran | `apps/web/src/pages/TotpSetup.tsx`, `apps/web/src/router.tsx`, `apps/api/src/routes/auth.ts` | ✅ Selesai |

---

## 3. Arsitektur Keamanan

Alur ringkas:

```
Browser (React SPA)
   │  HTTPS + HttpOnly cookie
   │  POST /api/_rpc  (paket biner terenkripsi)
   ▼
Nginx / Vite Proxy  ── CSP, security headers, TLS termination
   │  proxy /api
   ▼
API Hono
   ├─ secureHeaders + CORS allowlist
   ├─ payloadEncryptionMiddleware
   ├─ rpcGatewayHandler  ── dispatch in-process ke route asli
   ├─ authenticate + requireRole
   └─ routes (auth, thesis, logbooks, documents, ...)
   │
   ├──────────────► PostgreSQL (users, roles, audit, TOTP secret terenkripsi)
   └──────────────► SFTPGo (dokumen; magic bytes + path normalize)
```

Detail visual tersedia pada:

- **Page 1** `Arsitektur Keamanan`
- **Page 2** `Payload Encryption`
- **Page 3** `Authenticator 2FA`

di file [`SITA_SECURITY_ARCHITECTURE.drawio`](SITA_SECURITY_ARCHITECTURE.drawio).

> Buka file `.drawio` dengan **draw.io Desktop** atau [app.diagrams.net](https://app.diagrams.net). File berisi 4 halaman: arsitektur keamanan, payload encryption, authenticator 2FA, dan peta remediasi.

---

## 4. Payload Encryption — Opaque Binary RPC Tunnel

### 4.1 Tujuan

Saat `PAYLOAD_ENCRYPTION=true`, browser tidak lagi memanggil endpoint asli seperti `/api/thesis` atau `/api/logbooks` secara langsung. Seluruh request `/api/*` dibungkus menjadi **satu paket biner** dan dikirim ke:

```
POST /api/_rpc
Content-Type: application/octet-stream
```

DevTools Network hanya menampilkan deretan `POST /api/_rpc` berisi biner acak. Endpoint asli, query string, status HTTP asli, dan isi JSON tidak terlihat di jaringan.

### 4.2 Sakelar

| Variabel | Fungsi | Catatan |
|---|---|---|
| `PAYLOAD_ENCRYPTION` | `true` = tunnel biner; `false` = JSON biasa (debug) | Default `true` |
| `PAYLOAD_PRIVATE_KEY` | Private key P-256 (PKCS8, base64url) untuk server | **Rahasia**, jangan diberi prefix `VITE_` |
| `VITE_PAYLOAD_PUBLIC_KEY` | Public key P-256 (raw 65 byte, base64url) untuk browser | Publik, di-*pin* ke bundle saat build |

Generate pasangan kunci:

```bash
bun run crypto:keygen -- --ensure-env
# rotasi / timpa:
bun run crypto:keygen -- --write-env
```

Vite mengekspos nilai build-time:

- `__SITA_PAYLOAD_ENCRYPTION__`
- `__SITA_PAYLOAD_PUBLIC_KEY__`

### 4.3 Format paket

```
Request  : [65 byte epk P-256][12 byte IV][AES-256-GCM ciphertext + tag 16 byte]
Response : [12 byte IV][AES-256-GCM ciphertext + tag 16 byte]
```

Isi plaintext request:

```json
{
  "v": 3,
  "ts": 1700000000000,
  "m": "POST",
  "p": "/api/documents/upload?x=1",
  "h": { "content-type": "multipart/form-data; boundary=...", "accept": "*/*" },
  "b": "base64-body-atau-null"
}
```

Isi plaintext response:

```json
{
  "v": 3,
  "s": 200,
  "h": { "content-type": "application/json", "content-disposition": "..." },
  "b": "base64-body-atau-null"
}
```

### 4.4 Alur kriptografi

1. Client membuat pasangan kunci **ephemeral ECDH P-256** per request (non-extractable, langsung dibuang).
2. Client menurunkan shared secret dengan **server public key**.
3. HKDF-SHA256 dengan `salt = IV` dan `info = sita-rpc-{req|res}-v3|<epk>`.
4. AES-256-GCM dengan AAD:
   - Request: `SITA-RPC-REQ|v3`
   - Response: `SITA-RPC-RES|v3`
5. Server membuka paket dengan `PAYLOAD_PRIVATE_KEY`, memvalidasi timestamp (±5 menit) dan anti-replay `epk`.
6. Server men-*dispatch* request ke route Hono asli secara **in-process** (mirip SSR / Server Actions).
7. Response route asli dienkripsi kembali, lalu dikirim sebagai biner.

### 4.5 Perilaku jaringan dan HTTP

- Status HTTP luar **selalu 200**; status asli (200/401/403/404/429) berada di dalam paket terenkripsi.
- `Set-Cookie` dari route asli **diteruskan** pada respons luar agar browser menyimpan sesi.
- Header respons yang ikut di-tunnel: `content-type`, `content-disposition`, `retry-after`, `cache-control`.
- Cookie refresh `sita_refresh` memakai path `/api` agar tetap terkirim ke `/api/_rpc` (bukan hanya `/api/auth`).
- Batas ukuran paket: **40 MB** di API dan `client_max_body_size 40m` di Nginx (mengakomodasi base64 ~1.33× dari unggahan 25 MB).

### 4.6 Mode OFF (debug)

Set `PAYLOAD_ENCRYPTION=false`, restart dev server, lalu:

- `apiFetch` kembali mengirim JSON biasa ke endpoint asli.
- `POST /api/_rpc` mengembalikan `404`.
- Middleware tidak memblokir akses langsung `/api/*`.

### 4.7 Rotasi kunci

Karena public key di-*pin* ke bundle:

1. Generate pasangan baru.
2. Update `PAYLOAD_PRIVATE_KEY` (API) dan `VITE_PAYLOAD_PUBLIC_KEY` (web).
3. **Rebuild web** dan restart API.
4. Client lama harus memuat bundle baru; jika tidak, dekripsi akan gagal.

> [!IMPORTANT]
> Rotasi melindungi trafik **berikutnya**. Paket lama yang sudah direkam dan private key lama yang bocor tetap dapat didekripsi karena `epk` klien ikut berada di paket.

### 4.8 Verifikasi

```bash
bun run crypto:verify
```

Script ini memeriksa:

- Mode ON: request lewat `/api/_rpc`, status asli terbawa, akses langsung diblokir.
- Mode OFF: JSON biasa berfungsi, gateway nonaktif.
- Body JSON dan multipart (unggahan dokumen).
- Forwarding cookie dan path refresh token.

---

## 5. Authenticator 2FA (TOTP)

### 5.1 Tujuan

Authenticator digunakan untuk:

1. **Enrollment wajib setelah login** — akun tanpa Authenticator diarahkan ke `/2fa`.
2. **Otorisasi pergantian peran** — setiap `POST /api/auth/switch-role` memerlukan kode OTP 6 digit.

### 5.2 Alur login dan enrollment

```
Login (username/password)
   │
   ├─ totpEnabled = true  ──► Aplikasi (/)
   │
   └─ totpEnabled = false ──► /2fa
                                │
                                ├─ POST /api/auth/totp/setup  (pending secret + QR)
                                ├─ Scan QR di ekstensi Authenticator
                                ├─ POST /api/auth/totp/verify-setup (kode 6 digit)
                                └─ totpEnabled = true ──► Aplikasi (/)
```

Detail implementasi:

- Route guard `needTotpEnrollment` pada shell aplikasi; seluruh halaman (`/`, `/topik`, `/tesis`, dst.) diarahkan ke `/2fa` jika belum aktif.
- Halaman `/2fa` memakai modal `RoleSwitchAuthModal` dengan mode `required`:
  - Tombol tutup, klik backdrop, Escape, dan tombol Batal dinonaktifkan.
  - Tersedia tombol **Keluar** agar pengguna tidak terjebak.
- Setelah verifikasi sukses, sesi di-refresh (`GET /api/auth/me`) dan pengguna diarahkan ke `/`.

### 5.3 Penyimpanan secret

- Secret TOTP: **160-bit acak** (20 byte) dalam format Base32 (32 karakter).
- Disimpan terenkripsi **AES-256-GCM** di database:
  - Format: `v1:<iv base64url>:<tag base64url>:<ciphertext base64url>`
  - Kunci at-rest: `TOTP_ENCRYPTION_KEY` (jika ada) atau turunan `JWT_SECRET` via HMAC-SHA256 dengan konteks `sita-totp-secret-encryption-v1`.
- Secret sementara untuk enrollment disimpan di `totp_pending_secret_enc` dan baru dipindahkan ke `totp_secret_enc` setelah verifikasi berhasil.

### 5.4 Algoritma dan proteksi OTP

| Aspek | Implementasi |
|---|---|
| Standar | RFC 6238 (TOTP), HMAC-SHA1 |
| Digit / periode | 6 digit / 30 detik |
| Toleransi clock | ±1 window (30 detik) |
| Perbandingan | Timing-safe (`crypto.timingSafeEqual`) |
| Anti-replay | `totp_last_step`; kode dengan step ≤ step terakhir ditolak |
| Rate limit | 15 percobaan / 10 menit per IP |
| Lockout | 5 kegagalan / 15 menit per akun |
| Audit | `TOTP_SETUP_INIT`, `TOTP_ENABLED`, `TOTP_SETUP_FAILED`, `SWITCH_ROLE`, `SWITCH_ROLE_TOTP_FAILED`, dll. |

### 5.5 Alur ganti peran

```
Pilih peran
   │
   ▼
POST /api/auth/switch-role  (role + totpCode)
   │
   ├─ peran tidak dimiliki        ──► 403
   ├─ TOTP belum aktif            ──► 403 TOTP_SETUP_REQUIRED
   ├─ kode tidak valid / replay   ──► 401 TOTP_INVALID
   └─ valid                       ──► JWT baru + audit SUCCESS
```

Server memverifikasi:

1. Peran target memang dimiliki akun (`user_roles`), atau akun `ADMIN_TI`.
2. `totpEnabled` dan `totpSecretEnc` tersedia.
3. Kode OTP valid, belum pernah dipakai, dan tidak terkunci.
4. Mencabut access token lama (`jti`) dan menerbitkan sesi baru.

### 5.6 Reset QR Authenticator

Jika Authenticator sudah aktif dan pengguna ingin memindai QR baru:

1. Pengguna membuka menu profil → Authenticator.
2. Modal meminta **kode OTP saat ini**.
3. Setelah valid, server membuat pending secret baru dan menampilkan QR baru.
4. Verifikasi kode 6 digit dari QR baru mengaktifkan secret tersebut.

### 5.7 Catatan operasional

- **Sinkronisasi jam** perangkat pengguna harus wajar; toleransi hanya ±30 detik.
- Saat ini enrollment berlaku untuk **semua akun**, termasuk mode `ENABLE_DEV_AUTH=true`. Jika ingin mengecualikan mode dev, perlu flag tambahan.
- Gate 2FA saat ini berada di **sisi klien (UX)**. Untuk *hard enforcement* di API, middleware dapat menolak seluruh endpoint selain `/api/auth/me`, `/api/auth/totp/*`, dan `/api/auth/logout` ketika `totpEnabled=false`.
- 2FA ini adalah **enrollment + otorisasi ganti peran**, bukan challenge OTP tambahan saat login. Jika ingin OTP wajib saat login, perlu alur login dua tahap.

---

## 6. Kontrol Pendukung

### 6.1 Sesi dan cookie

- `sita_access`: access token 15 menit, `HttpOnly`, `SameSite=Lax`, path `/`.
- `sita_refresh`: refresh token 8 jam, `HttpOnly`, `SameSite=Lax`, path `/api`, rotasi single-use.
- Pencabutan JTI saat logout; refresh token lama dihapus setelah dipakai.
- Tidak ada token atau peran di `localStorage`.

### 6.2 CSRF dan CORS

- Mutasi berbasis cookie wajib `X-Requested-With: SITA-Client`.
- Validasi `Origin` terhadap allowlist `CORS_ORIGINS` (atau host yang sama).
- CORS hanya mengizinkan origin tepercaya; header yang diekspos dibatasi.

### 6.3 Security headers

- API: `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`.
- Nginx: CSP `default-src 'self'`, `object-src 'none'`, `frame-src 'self' blob:`, `connect-src 'self'`, dll.
- Disarankan menambahkan HSTS di reverse proxy/TLS termination.

### 6.4 Audit

Peristiwa penting dicatat ke `audit_events` dengan `outcome` `SUCCESS`/`FAILURE`, termasuk login, lockout, TOTP, ganti peran, logout, dan operasi dokumen.

---

## 7. Bukti dan Prosedur Verifikasi

### 7.1 Pemeriksaan otomatis

| Perintah | Hasil |
|---|---|
| `bun run typecheck` | ✅ shared, api, web lulus |
| `bun run --filter @sita/web build` | ✅ build produksi berhasil |
| `bun run crypto:verify` | ✅ mode ON/OFF, status, JSON, multipart, cookie, path refresh lulus |

### 7.2 Checklist manual

**Payload encryption ON**

1. Login dan buka DevTools → Network.
2. Pastikan hanya terlihat `POST /api/_rpc` dengan `Content-Type: application/octet-stream`.
3. Pastikan tidak ada request langsung ke `/api/thesis`, `/api/logbooks`, dll.
4. Pastikan status HTTP asli (mis. 401/404) tetap diterima aplikasi.
5. Unggah dokumen `.pdf`; pastikan berhasil dan dapat diunduh.

**Payload encryption OFF**

1. Set `PAYLOAD_ENCRYPTION=false`, restart.
2. Pastikan request kembali berupa JSON ke endpoint asli.
3. Pastikan `POST /api/_rpc` mengembalikan `404`.

**Authenticator**

1. Login dengan akun yang `totp_enabled=false`.
2. Pastikan diarahkan ke `/2fa` dan tidak bisa menutup modal.
3. Scan QR, masukkan kode 6 digit, pastikan masuk ke `/`.
4. Refresh `/2fa` saat sudah aktif → harus diarahkan ke `/`.
5. Ganti peran → wajib kode OTP.
6. Klik **Keluar** dari `/2fa` → sesi berakhir dan kembali ke `/login`.

---

## 8. Rekomendasi Lanjutan

1. **Hard enforcement enrollment 2FA di API** (bukan hanya redirect klien).
2. **OTP challenge saat login** jika 2FA ingin menjadi faktor autentikasi penuh.
3. **HSTS + TLS strictly enforced** di reverse proxy produksi.
4. **Manajemen kunci** payload encryption melalui secret manager/KMS, bukan `.env`.
5. **Monitoring** audit `FAILURE` dan lonjakan `429` untuk deteksi brute force.
6. **Backup terenkripsi** untuk database dan dokumen SFTPGo.
