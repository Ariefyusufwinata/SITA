# Arsitektur Keamanan SITA — Fokus Penerapan Security

Dokumen ini **hanya membahas kontrol keamanan yang benar-benar diterapkan** pada aplikasi SITA. Fokusnya bukan fitur bisnis, melainkan:

1. **Apa layanan keamanannya.**
2. **Bagaimana cara kerjanya.**
3. **Apa data yang dipertukarkan.**
4. **Bagaimana data itu ditransmisikan.**

Diagram visual tersedia di [`SITA_SECURITY_ARCHITECTURE.drawio`](SITA_SECURITY_ARCHITECTURE.drawio) dengan 7 halaman:

| Halaman | Fokus |
|---|---|
| 1 | Peta Layanan Keamanan |
| 2 | Login & Sesi |
| 3 | Payload Encryption |
| 4 | Authenticator 2FA |
| 5 | Otorisasi RBAC / ABAC |
| 6 | Keamanan Dokumen |
| 7 | Infrastruktur & Transport |

> Buka file `.drawio` dengan **draw.io Desktop** atau [app.diagrams.net](https://app.diagrams.net).

---

## 0. Peta Layanan Keamanan

SITA memakai pertahanan berlapis. Setiap lapisan punya tanggung jawab berbeda:

| Lapisan | Layanan | Tujuan utama |
|---|---|---|
| Transport | HTTPS/TLS, security headers, CORS | Melindungi jalur komunikasi dan membatasi asal request |
| Identitas | Login, sesi cookie, refresh rotation | Memastikan pemanggil adalah pengguna sah |
| Faktor kedua | Authenticator TOTP | Memastikan perubahan peran disetujui pemilik akun |
| Otorisasi | RBAC + ABAC, deny-by-default | Memastikan pengguna hanya mengakses objek yang berhak |
| Data in transit | Payload Encryption (`/api/_rpc`) | Menyembunyikan endpoint, query, body, dan status asli |
| Data & berkas | Validasi upload, magic bytes, otorisasi unduhan | Mencegah unggahan berbahaya dan IDOR dokumen |
| Infrastruktur | Container non-root, secret, audit, rate limit | Mengurangi dampak kesalahan konfigurasi dan penyalahgunaan |

Prinsip penting:

- **Tidak ada data otorisasi yang dipercaya dari klien.** Peran selalu berasal dari JWT + database.
- **Cookie sesi tidak dapat dibaca JavaScript.** Token disimpan di `HttpOnly`.
- **Payload encryption bukan pengganti HTTPS.** Ia lapisan tambahan di atas TLS.
- **Semua keputusan akhir ada di server.** UI hanya mengarahkan, bukan menentukan izin.

---

## 1. Layanan Login & Sesi

### 1.1 Komponen

| Komponen | Lokasi | Fungsi |
|---|---|---|
| Route login | `apps/api/src/routes/auth.ts` | Validasi kredensial, rate limit, lockout, audit |
| Middleware auth | `apps/api/src/middleware/auth.ts` | Verifikasi JWT, status akun, peran DB, CSRF |
| Rate limiter | `apps/api/src/middleware/rateLimit.ts` | Sliding window per IP dan lockout per akun |
| Cookie | `hono/cookie` | `sita_access` dan `sita_refresh` sebagai `HttpOnly` |
| Client fetch | `apps/web/src/lib/api.ts` | Kirim cookie otomatis, header CSRF, refresh 401 |

### 1.2 Alur login

```
Browser
  │  1. POST /api/auth/login
  │     { username, password }
  │     X-Requested-With: SITA-Client
  ▼
API /api/auth/login
  ├─ 2. Rate limit per IP (10 percobaan / 15 menit)
  ├─ 3. Cek lockout akun (5 kegagalan / 15 menit)
  ├─ 4. Cari user berdasarkan username / email / NIM / NIP
  ├─ 5. Verifikasi password dengan scrypt (timing-safe)
  ├─ 6. Jika user tidak ada: jalankan dummy scrypt (samakan waktu)
  ├─ 7. Tolak akun nonaktif
  ├─ 8. Ambil peran dari tabel user_roles
  └─ 9. Terbitkan access token + refresh token
  ▼
Response 200
  Set-Cookie: sita_access=...; HttpOnly; SameSite=Lax; Path=/
  Set-Cookie: sita_refresh=...; HttpOnly; SameSite=Lax; Path=/api
  Body: { user: { id, name, role, roles, totpEnabled } }
```

### 1.3 Data yang dipertukarkan

| Data | Arah | Bentuk | Terlihat oleh JavaScript? |
|---|---|---|---|
| `username` + `password` | Browser → API | JSON body | Ya, saat diketik |
| `access token` (JWT) | API → Browser | Cookie `sita_access` | **Tidak** (`HttpOnly`) |
| `refresh token` (JWT) | API → Browser | Cookie `sita_refresh` | **Tidak** (`HttpOnly`) |
| Profil sesi | API → Browser | JSON body | Ya (bukan rahasia) |
| `X-Requested-With` | Browser → API | Header | Ya (bukan rahasia) |
| `Origin` | Browser → API | Header | Ya |

Token **tidak pernah** dikirim ke `localStorage`, `sessionStorage`, atau variabel yang bisa dibaca skrip pihak ketiga.

### 1.4 Bagaimana data ditransmisikan

1. **Transport:** seluruh lalu lintas memakai HTTPS/TLS di reverse proxy (Nginx/Vite/Dokploy). Kredensial dan cookie berada di dalam kanal TLS.
2. **Cookie:** browser otomatis melampirkan `sita_access` (path `/`) dan `sita_refresh` (path `/api`) pada request berikutnya.
3. **CSRF:** request mutasi wajib menyertakan `X-Requested-With: SITA-Client`; server juga memvalidasi `Origin` terhadap allowlist.
4. **Refresh:** saat access token kedaluwarsa (401), client memanggil `/api/auth/refresh`. Refresh token lama dihapus dan diganti yang baru (**single-use rotation**).
5. **Logout:** access token dicabut melalui daftar JTI, cookie dihapus, refresh session dihapus.

### 1.5 Kontrol keamanan

| Ancaman | Kontrol |
|---|---|
| Brute force | Rate limit 10/15 menit + lockout 5 kegagalan/15 menit |
| User enumeration | Respons generik `Username atau password salah` + dummy scrypt |
| Password bypass | Password wajib ada; tidak ada fallback plaintext |
| Akun nonaktif | Dicek saat login dan setiap request |
| Token theft via XSS | `HttpOnly` cookie; tidak ada token di storage |
| CSRF | `X-Requested-With` + validasi `Origin` |
| Replay refresh token | Rotasi single-use + pencabutan JTI |
| Sesi panjang | Access 15 menit; refresh 8 jam |
| Secret lemah | `JWT_SECRET` minimal 32 karakter di production |

---

## 2. Layanan Payload Encryption

### 2.1 Komponen dan konfigurasi

| Komponen | Lokasi | Fungsi |
|---|---|---|
| Gateway API | `apps/api/src/middleware/payloadCrypto.ts` | Terima, dekripsi, dispatch, enkripsi respons |
| Client crypto | `apps/web/src/lib/payloadCrypto.ts` | Enkripsi request, dekripsi respons |
| Toggle | `PAYLOAD_ENCRYPTION` | `true` = tunnel biner; `false` = JSON biasa |
| Private key | `PAYLOAD_PRIVATE_KEY` | Hanya di server, PKCS8 base64url |
| Public key | `VITE_PAYLOAD_PUBLIC_KEY` | Di browser, raw P-256 base64url |
| Keygen | `apps/api/src/scripts/keygen.ts` | Generate pasangan kunci |

### 2.2 Alur request/response

```
Browser
  │  1. apiFetch melihat PAYLOAD_ENCRYPTION=true
  │  2. Susun inner JSON { v, ts, m, p, h, b }
  │  3. Buat pasangan kunci ephemeral P-256
  │  4. ECDH(client_ephemeral_priv, server_public)
  │  5. HKDF-SHA256 + AES-256-GCM
  │  6. Paket: [epk 65][IV 12][ciphertext + tag]
  ▼
POST /api/_rpc
Content-Type: application/octet-stream
X-Requested-With: SITA-Client
Cookie: sita_access=...; sita_refresh=...
  ▼
API Gateway
  ├─ 7. Validasi CSRF, content-type, ukuran maks 40 MB
  ├─ 8. Dekripsi dengan PAYLOAD_PRIVATE_KEY
  ├─ 9. Validasi timestamp ±5 menit dan anti-replay epk
  ├─ 10. Dispatch in-process ke route Hono asli
  ├─ 11. Route asli membaca cookie / user context
  └─ 12. Enkripsi respons { v, s, h, b }
  ▼
Response
  [IV 12][ciphertext + tag]
  HTTP 200 (status asli ada di dalam paket)
  Set-Cookie dari route asli ikut diteruskan
  ▼
Browser
  13. Dekripsi respons
  14. Bentuk Response(status asli, headers, body)
```

### 2.3 Isi paket

**Request plaintext (sebelum dienkripsi):**

```json
{
  "v": 3,
  "ts": 1700000000000,
  "m": "POST",
  "p": "/api/documents/upload?inline=0",
  "h": {
    "content-type": "multipart/form-data; boundary=...",
    "accept": "*/*"
  },
  "b": "base64-body"
}
```

**Response plaintext:**

```json
{
  "v": 3,
  "s": 200,
  "h": {
    "content-type": "application/json",
    "content-disposition": "attachment; filename=\"...""
  },
  "b": "base64-body"
}
```

**Format biner di jaringan:**

```
Request  : [65 byte epk][12 byte IV][AES-256-GCM ciphertext + 16 byte tag]
Response : [12 byte IV][AES-256-GCM ciphertext + 16 byte tag]
```

### 2.4 Apa yang terlihat dan tidak terlihat

| Informasi | Terlihat di DevTools? | Keterangan |
|---|---|---|
| Endpoint asli (`/api/thesis`, dll.) | **Tidak** | Hanya `POST /api/_rpc` |
| Query string | **Tidak** | Berada di dalam `p` terenkripsi |
| Method asli | **Tidak** | Berada di dalam `m` terenkripsi |
| Body JSON / multipart | **Tidak** | Terenkripsi AES-256-GCM |
| Status HTTP asli (401/403/404) | **Tidak** | Status luar selalu 200 |
| Header respons terpilih | **Tidak** | Hanya ada di paket |
| Cookie sesi | Ya (header Cookie) | Dilindungi HTTPS, bukan payload tunnel |
| Ukuran/timing request | Ya | Tidak dirahasiakan |

### 2.5 Bagaimana data ditransmisikan

- **Lapisan 1 — TLS:** seluruh paket tetap melewati HTTPS.
- **Lapisan 2 — ECIES:** client memakai **server public key** yang sudah di-*pin* di bundle. Client membuat kunci ephemeral per request; server memakai **private key** untuk menurunkan shared secret yang sama.
- **Lapisan 3 — HKDF + AES-GCM:** shared secret diubah menjadi kunci AES-256-GCM. AAD mengikat konteks:
  - Request: `SITA-RPC-REQ|v3`
  - Response: `SITA-RPC-RES|v3`
- **Integritas:** tag GCM mendeteksi perubahan ciphertext.
- **Anti-replay:** `epk` yang pernah dipakai disimpan sementara; timestamp di luar ±5 menit ditolak.
- **Cookie:** `sita_refresh` memakai path `/api` agar tetap terkirim ke `/api/_rpc`.

### 2.6 Mode OFF dan rotasi kunci

- `PAYLOAD_ENCRYPTION=false` → `apiFetch` mengirim JSON biasa ke endpoint asli; `POST /api/_rpc` mengembalikan 404.
- Rotasi kunci: generate pasangan baru, update kedua env, **rebuild web**, restart API.
- Rotasi hanya melindungi trafik baru; paket lama dengan private key lama tetap bisa dibuka karena `epk` ada di paket.

---

## 3. Layanan Authenticator 2FA (TOTP)

### 3.1 Komponen

| Komponen | Lokasi | Fungsi |
|---|---|---|
| Service TOTP | `apps/api/src/services/totp.ts` | Generate secret, QR, verifikasi, enkripsi at-rest |
| Route TOTP | `apps/api/src/routes/auth.ts` | `/totp/setup`, `/totp/verify-setup`, `/switch-role` |
| Gate UI | `apps/web/src/pages/TotpSetup.tsx` | Halaman wajib `/2fa` |
| Router guard | `apps/web/src/router.tsx` | Redirect semua halaman jika belum aktif |
| Modal | `apps/web/src/components/RoleSwitchAuthModal.tsx` | QR, verifikasi, reset, mode wajib |

### 3.2 Alur enrollment

```
Login berhasil
  │
  ├─ totpEnabled = true  ──► Aplikasi
  │
  └─ totpEnabled = false ──► /2fa
                                │
                                ├─ POST /api/auth/totp/setup
                                │    → server buat pending secret + QR
                                │    → respons: qrDataUrl, secret, otpauthUrl
                                │
                                ├─ Scan QR / salin secret
                                │
                                ├─ POST /api/auth/totp/verify-setup { code }
                                │    → server verifikasi 6 digit
                                │    → pending secret dipindah ke secret aktif
                                │    → totpEnabled = true
                                │
                                └─ Aplikasi
```

### 3.3 Data yang dipertukarkan

| Data | Arah | Bentuk | Keterangan |
|---|---|---|---|
| QR code | API → Browser | Data URL PNG | Berisi `otpauth://totp/...` |
| Secret Base32 | API → Browser | JSON | Ditampilkan untuk input manual |
| Kode OTP 6 digit | Browser → API | JSON body | Sekali pakai, 30 detik |
| Pending secret | API → DB | AES-256-GCM | `v1:iv:tag:ciphertext` |
| Secret aktif | API → DB | AES-256-GCM | `v1:iv:tag:ciphertext` |
| `totpEnabled` | API → Browser | JSON | Status enrollment |

### 3.4 Bagaimana data ditransmisikan

- QR dan secret dikirim lewat HTTPS (atau tunnel payload jika aktif).
- Secret **tidak pernah** dikirim lagi setelah enrollment; verifikasi berikutnya hanya mengirim kode 6 digit.
- Di database, secret disimpan terenkripsi AES-256-GCM dengan kunci turunan `TOTP_ENCRYPTION_KEY` atau `JWT_SECRET`.
- Kode OTP diverifikasi dengan HMAC-SHA1, 6 digit, periode 30 detik, toleransi ±1 window.
- `totp_last_step` mencegah kode yang sama dipakai dua kali.
- Rate limit 15/10 menit dan lockout 5 kegagalan/15 menit.

### 3.5 Ganti peran

```
Pilih peran
  │
  ▼
POST /api/auth/switch-role { role, totpCode }
  ├─ cek peran target ada di user_roles (atau ADMIN_TI)
  ├─ cek totpEnabled dan secret aktif
  ├─ verifikasi kode OTP (anti-replay + lockout)
  ├─ cabut access token lama (JTI)
  └─ terbitkan access token baru untuk peran target
```

Data yang dipertukarkan: `role` dan `totpCode` (JSON), cookie sesi lama, lalu `Set-Cookie` sesi baru. Semua lewat HTTPS/tunnel.

### 3.6 Reset QR

1. Pengguna meminta QR baru.
2. Server meminta **kode OTP saat ini**.
3. Setelah valid, server membuat pending secret baru dan menampilkan QR.
4. Verifikasi kode dari QR baru mengaktifkan secret tersebut.

---

## 4. Layanan Otorisasi (RBAC / ABAC)

### 4.1 Alur

```
Request dengan cookie
  │
  ▼
authenticate
  ├─ verifikasi JWT (HS256, JWT_SECRET)
  ├─ cek JTI belum dicabut
  ├─ cek user aktif di database
  ├─ ambil peran dari user_roles
  └─ set c.set("user", { sub, role, jti })
  │
  ▼
requireRole(...roles)         ← RBAC tingkat route
  │
  ▼
canAccessThesis(user, id)     ← ABAC tingkat objek
  ├─ MAHASISWA: hanya tesis miliknya
  ├─ PEMBIMBING / PENGUJI: hanya yang ditugaskan aktif
  └─ KOORDINATOR / KEPALA_PRODI / ADMIN_PRODI / ADMIN_TI: pengelola
  │
  ▼
Query database dengan filter deny-by-default
  │
  ▼
200 OK atau 403 Forbidden
```

### 4.2 Data yang dipertukarkan

| Data | Arah | Keterangan |
|---|---|---|
| Cookie `sita_access` | Browser → API | Berisi JWT, tidak bisa dibaca JS |
| `sub`, `role`, `jti`, `exp` | JWT → API | Klaim internal setelah verifikasi |
| Peran otoritatif | DB → API | `user_roles`, bukan dari klien |
| `user` context | Middleware → Route | Objek internal `c.get("user")` |
| Filter SQL | API → DB | Berdasarkan peran dan relasi objek |
| Hasil / 403 | API → Browser | Data yang sudah difilter |

### 4.3 Mengapa tidak bisa dimanipulasi klien

- Header `X-User-Role` **tidak lagi dibaca**.
- `localStorage` tidak menyimpan peran.
- UI hanya menampilkan menu berdasarkan `/api/auth/me`.
- Setiap request dicek ulang ke database: akun aktif + peran + relasi objek.
- Route staf memakai `requireRole`; daftar memakai filter **deny-by-default**.

### 4.4 Objek yang diperiksa

| Entitas | Aturan |
|---|---|
| Tesis | Mahasiswa pemilik, pembimbing/penguji aktif, atau pengelola prodi |
| Logbook | Milik tesis mahasiswa; pembimbing hanya bimbingannya |
| Dokumen | Akses mengikuti tesis induk |
| Seminar | Peserta, pembimbing, penguji, atau pengelola |
| Topik | Dosen pemilik topik; mahasiswa sesuai kuota dan persetujuan |

---

## 5. Layanan Keamanan Dokumen

### 5.1 Upload

```
Browser
  │  multipart/form-data { file, category, title, thesisId? }
  ▼
apiFetch (tunnel biner jika PAYLOAD_ENCRYPTION=true)
  ▼
POST /api/documents/upload
  ├─ autentikasi + CSRF
  ├─ batas ukuran 25 MB
  ├─ allowlist ekstensi (.pdf, .png, .jpg, .docx, .pptx, .xlsx, .txt)
  ├─ validasi magic bytes:
  │    PDF   : 25 50 44 46 2D
  │    PNG   : 89 50 4E 47 0D 0A 1A 0A
  │    JPEG  : FF D8 FF
  │    OOXML : 50 4B 03 04 + [Content_Types].xml + word/ | ppt/ | xl/
  ├─ canAccessThesis(user, thesisId)
  ├─ normalisasi path SFTPGo (tolak ..)
  ├─ simpan metadata + hash SHA-256
  └─ simpan file ke SFTPGo
```

### 5.2 Download

```
GET /api/documents/:id/download
  ├─ autentikasi + CSRF (untuk mutasi)
  ├─ canAccessThesis(user, doc.thesisId)
  ├─ baca file dari SFTPGo
  ├─ Content-Type diverifikasi server (bukan input klien)
  ├─ Content-Disposition:
  │    attachment (default)
  │    inline hanya untuk PDF/gambar raster aman
  ├─ X-Content-Type-Options: nosniff
  └─ Content-Security-Policy: default-src 'none'; sandbox
```

### 5.3 Data yang dipertukarkan

| Data | Arah | Bentuk | Proteksi |
|---|---|---|---|
| File | Browser → API | Multipart | HTTPS + tunnel biner (jika ON) |
| Metadata | Browser → API | Form fields | HTTPS/tunnel |
| Hasil validasi | API internal | Boolean/error | Tidak dikirim mentah |
| File unduhan | API → Browser | Biner | HTTPS/tunnel + header sandbox |
| Nama file | API → Browser | `Content-Disposition` | Disanitasi |

### 5.4 Ancaman yang dicegah

- **Unrestricted upload** → allowlist ekstensi + magic bytes.
- **IDOR dokumen** → otorisasi berbasis tesis induk.
- **Path traversal SFTPGo** → `path.posix.normalize` + tolak `..`.
- **XSS via konten** → `attachment` untuk tipe tidak aman, `nosniff`, CSP `sandbox`.
- **MIME spoofing** → `Content-Type` ditentukan server dari hasil verifikasi.

---

## 6. Infrastruktur & Transport

### 6.1 Transport

| Kontrol | Implementasi |
|---|---|
| TLS/HTTPS | Terminasi di Nginx / Vite / Dokploy |
| HSTS | Direkomendasikan di reverse proxy produksi |
| Security headers | `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy` |
| CSP | `default-src 'self'`, `object-src 'none'`, `connect-src 'self'`, dll. |
| CORS | Allowlist `CORS_ORIGINS` atau host yang sama |

### 6.2 Aplikasi dan data

| Kontrol | Implementasi |
|---|---|
| Container API | Berjalan sebagai user non-root `bun` |
| Database | Password wajib; `DATABASE_URL` tidak diekspos ke klien |
| Seed | Hanya saat DB kosong dan `AUTO_SEED` diizinkan; tidak ada `TRUNCATE` di blok catch |
| SFTPGo | Path dinormalisasi; kredensial hanya di server |
| Audit | `audit_events` mencatat login, TOTP, ganti peran, dokumen, logout |
| Rate limit | Login 10/15 menit; TOTP 15/10 menit; lockout 5/15 menit |
| Secret | `JWT_SECRET`, `PAYLOAD_PRIVATE_KEY`, `TOTP_ENCRYPTION_KEY` hanya di server |

### 6.3 Alur data infrastruktur

```
Browser
  │  HTTPS/TLS
  ▼
Reverse Proxy (Nginx / Vite / Dokploy)
  │  proxy /api
  ▼
API Container (non-root)
  ├─ PostgreSQL (private network)
  └─ SFTPGo (private network)
```

Tidak ada koneksi langsung dari browser ke database atau SFTPGo. Browser hanya berbicara dengan reverse proxy melalui HTTPS.

---

## 7. Ringkasan Data yang Dipertukarkan

| Skenario | Data | Media | Perlindungan |
|---|---|---|---|
| Login | username + password | HTTPS body | TLS |
| Login | access + refresh token | `Set-Cookie` HttpOnly | TLS + HttpOnly + SameSite |
| Request biasa | cookie sesi | Header Cookie | TLS + HttpOnly |
| Mutasi | `X-Requested-With` + `Origin` | Header | TLS + validasi server |
| Payload ON | method, path, query, body | Paket biner `/api/_rpc` | ECIES + AES-256-GCM |
| Payload OFF | JSON | Endpoint asli | TLS |
| 2FA enrollment | QR, secret Base32 | HTTPS/tunnel | TLS + modal wajib |
| 2FA verifikasi | kode OTP 6 digit | HTTPS/tunnel | TLS + anti-replay |
| Ganti peran | role + OTP | HTTPS/tunnel | TLS + verifikasi server |
| Upload dokumen | file + metadata | Multipart HTTPS/tunnel | TLS + magic bytes + otorisasi |
| Download dokumen | biner | HTTPS/tunnel | TLS + otorisasi + CSP sandbox |
| Database | data aplikasi | Koneksi internal | Private network + kredensial |

---

## 8. Verifikasi

| Perintah | Cakupan |
|---|---|
| `bun run typecheck` | Tipe shared, API, web |
| `bun run --filter @sita/web build` | Build produksi |
| `bun run crypto:verify` | Mode ON/OFF, status, JSON, multipart, cookie |

Checklist manual:

1. Login tanpa Authenticator → diarahkan ke `/2fa`.
2. Modal 2FA tidak bisa ditutup; harus scan QR atau keluar.
3. Setelah aktivasi, halaman `/2fa` tidak bisa diakses lagi.
4. Ganti peran menolak tanpa kode OTP yang valid.
5. Mode payload ON: DevTools hanya menunjukkan `POST /api/_rpc`.
6. Akses langsung `/api/thesis` saat ON → 403 `RPC_TUNNEL_REQUIRED`.
7. Upload dokumen non-PDF yang menyamar sebagai PDF → ditolak magic bytes.
8. Mahasiswa mengakses dokumen mahasiswa lain → 403.
