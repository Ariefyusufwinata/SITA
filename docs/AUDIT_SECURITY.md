# Laporan Audit Keamanan & Kontrol Perbaikan Kode SITA

Hasil peninjauan menyeluruh terhadap kode sumber monorepo **SITA** (`apps/api`, `apps/web`, `apps/shared`, dan konfigurasi Docker/Nginx) mengidentifikasi **dua kelompok besar kerentanan**:
1. **Kerentanan Lab (*Security Level 1*)** yang memang sengaja dibuka dan tercatat pada [VULNERABILITY_CATALOG.md](VULNERABILITY_CATALOG.md).
2. **Kerentanan Tambahan (*Undocumented Vulnerabilities*)** yang belum tercatat di katalog namun aktif di kode saat ini dan dapat memengaruhi integritas data, kontrol akses, maupun ketersediaan sistem.

> [!IMPORTANT]
> Beberapa kerentanan tambahan pada Bagian B (seperti bypass password `null`, kebocoran data lintas peran pada endpoint daftar tesis/seminar, unggahan berkas tanpa filter di modul dokumen, serta potensi `TRUNCATE` otomatis saat startup) sebaiknya segera diperbaiki meskipun aplikasi dijalankan sebagai lingkungan laboratorium.

> **Status remediasi:** seluruh temuan A1–A6 dan B1–B8 telah dimitigasi pada kode saat ini. Ringkasan implementasi tersedia di [REMEDIATION_REPORT.md](REMEDIATION_REPORT.md); detail arsitektur keamanan per layanan (login, payload, 2FA, otorisasi, dokumen, infrastruktur) ada di [SECURITY_ARCHITECTURE.md](SECURITY_ARCHITECTURE.md) beserta diagram [`SITA_SECURITY_ARCHITECTURE.drawio`](SITA_SECURITY_ARCHITECTURE.drawio).

---

## Ringkasan Prioritas Kerentanan

| ID | Kerentanan | Kategori OWASP | Keparahan | Status Katalog | Komponen Utama |
|---|---|---|---|---|---|
| **A1** | Override Peran via Header `X-User-Role` & `localStorage` | Broken Function Level Auth (BFLA) | **Critical** | Terdokumentasi | [apps/api/src/middleware/auth.ts](apps/api/src/middleware/auth.ts#L16-L20), [apps/web/src/lib/api.ts](apps/web/src/lib/api.ts#L115-L117) |
| **A2** | IDOR pada Detail Profil & Tesis (`:nim`, `:id`) | Broken Object Level Auth (BOLA) | **High** | Terdokumentasi | [apps/api/src/routes/thesis.ts](apps/api/src/routes/thesis.ts#L29-L42) |
| **A3** | IDOR Baca/Ubah/Batal Logbook Mahasiswa Lain | Broken Object Level Auth (BOLA) | **High** | Terdokumentasi | [apps/api/src/routes/logbooks.ts](apps/api/src/routes/logbooks.ts#L162-L272) |
| **A4** | Login Tanpa Rate Limiting & Audit Kegagalan | Identification & Auth Failures | **High** | Terdokumentasi | [apps/api/src/routes/auth.ts](apps/api/src/routes/auth.ts#L56-L94) |
| **A5** | JWT 24 Jam di `localStorage` & Default `JWT_SECRET` | Cryptographic & Session Failures | **High** | Terdokumentasi | [apps/api/src/middleware/auth.ts](apps/api/src/middleware/auth.ts#L5), [docker-compose.yml](docker-compose.yml#L24) |
| **A6** | Tidak Ada Enkripsi Transpor (TLS) & Security Headers | Security Misconfiguration | **Medium** | Terdokumentasi | [apps/web/nginx.conf](apps/web/nginx.conf#L1-L31), [apps/api/src/app.ts](apps/api/src/app.ts#L16-L18) |
| **B1** | Endpoint `/dev-login` & `/dev-users` Aktif Tanpa Guard | Broken Authentication | **Critical** | **Belum Tercatat** | [apps/api/src/routes/auth.ts](apps/api/src/routes/auth.ts#L17-L54) |
| **B2** | Bypass Login jika Password `null` & Akun Nonaktif | Identification & Auth Failures | **Critical** | **Belum Tercatat** | [apps/api/src/routes/auth.ts](apps/api/src/routes/auth.ts#L76-L80), [apps/api/src/lib.ts](apps/api/src/lib.ts#L21) |
| **B3** | BOLA Massal pada List Tesis, Seminar, Logbook, & Dashboard | Broken Object Level Auth (BOLA) | **High** | **Belum Tercatat** | [apps/api/src/routes/thesis.ts](apps/api/src/routes/thesis.ts#L44-L54), [apps/api/src/routes/seminars.ts](apps/api/src/routes/seminars.ts#L358-L378) |
| **B4** | Unrestricted File Upload, IDOR Download, & Inline Content | Insecure Design / BOLA / XSS | **High** | **Belum Tercatat** | [apps/api/src/routes/documents.ts](apps/api/src/routes/documents.ts#L117-L248) |
| **B5** | Stored XSS via Skema URL `proposalDocumentUrl` | Injection / Cross-Site Scripting | **High** | **Belum Tercatat** | [apps/shared/src/schemas.ts](apps/shared/src/schemas.ts#L66-L69), [apps/web/src/pages/Seminar.tsx](apps/web/src/pages/Seminar.tsx#L342-L349) |
| **B6** | BOLA Edit Topik Dosen Lain, Race Condition Kuota, & Bypass Relasi | Business Logic / Concurrency | **Medium–High** | **Belum Tercatat** | [apps/api/src/routes/topics.ts](apps/api/src/routes/topics.ts#L95-L338), [apps/api/src/routes/logbooks.ts](apps/api/src/routes/logbooks.ts#L225) |
| **B7** | Refleksi Origin CORS Arbitrer & Eksposur Swagger Publik | Security Misconfiguration | **Medium** | **Belum Tercatat** | [apps/api/src/app.ts](apps/api/src/app.ts#L18-L23) |
| **B8** | Risiko `TRUNCATE` Otomatis pada `init.ts` & Path SFTPGo | Data Integrity / Path Traversal | **Medium–High** | **Belum Tercatat** | [apps/api/src/db/init.ts](apps/api/src/db/init.ts#L87-L94), [apps/api/src/services/sftpgo.ts](apps/api/src/services/sftpgo.ts#L58-L71) |

---

## Bagian A — Kontrol & Perbaikan Kerentanan *Security Level 1* (Katalog Lab)

### A1. Privilege Escalation melalui Header `X-User-Role` & `localStorage`
* **Lokasi Kode:** [apps/api/src/middleware/auth.ts](apps/api/src/middleware/auth.ts#L16-L33), [apps/web/src/lib/api.ts](apps/web/src/lib/api.ts#L33-L43), [apps/web/src/lib/api.ts](apps/web/src/lib/api.ts#L115-L117), [apps/web/src/router.tsx](apps/web/src/router.tsx#L16-L27), [apps/web/src/components/RoleSwitcher.tsx](apps/web/src/components/RoleSwitcher.tsx#L33-L38).
* **Akar Masalah:** Middleware `authenticate` menerima header `X-User-Role` dari klien dan langsung menimpa `payload.role` tanpa mengecek apakah pengguna benar-benar memiliki peran tersebut di tabel `user_roles`. Selain itu, `requireRole` memiliki *superuser bypass* (`role !== "ADMIN_TI"`), sehingga perubahan nilai peran di sisi klien membuka akses administratif penuh.
* **Kontrol & Perbaikan:**
  1. Hapus override `X-User-Role` di [apps/api/src/middleware/auth.ts](apps/api/src/middleware/auth.ts#L16-L19) dan hapus pengiriman header `X-User-Role` di [apps/web/src/lib/api.ts](apps/web/src/lib/api.ts#L116).
  2. Gunakan endpoint yang sudah tersedia yaitu `POST /api/auth/switch-role` ([apps/api/src/routes/auth.ts](apps/api/src/routes/auth.ts#L95-L113)) pada komponen [apps/web/src/components/RoleSwitcher.tsx](apps/web/src/components/RoleSwitcher.tsx#L33-L38) dan [apps/web/src/components/UserProfile.tsx](apps/web/src/components/UserProfile.tsx#L38-L43) agar pergantian peran selalu diverifikasi terhadap database dan menghasilkan JWT baru yang ditandatangani server.
  3. Di frontend ([apps/web/src/router.tsx](apps/web/src/router.tsx#L16-L21) & [apps/web/src/components/Layout.tsx](apps/web/src/components/Layout.tsx#L29-L31)), gunakan respons otoritatif dari `GET /api/auth/me` sebagai sumber kebenaran peran UI, bukan `localStorage`.

### A2. IDOR (BOLA) pada Profil & Tesis (`GET /api/thesis/student/:nim` dan `GET /api/thesis/:id`)
* **Lokasi Kode:** [apps/api/src/routes/thesis.ts](apps/api/src/routes/thesis.ts#L28-L42).
* **Akar Masalah:** Kedua endpoint mengambil data tesis beserta PII mahasiswa (`email`, `phone`, `nim`, `cohortYear`) tanpa memeriksa hubungan antara pemohon (`c.get("user")`) dan objek tesis.
* **Kontrol & Perbaikan:**
  * Buat helper kebijakan akses `canViewThesis(user, thesis)` yang hanya mengizinkan akses apabila:
    * `user.role === "MAHASISWA"` dan `thesis.student.userId === user.sub`; atau
    * `user.role === "PEMBIMBING"` / `"PENGUJI"` yang ditugaskan aktif pada tesis/seminar tersebut; atau
    * `user.role` termasuk pengelola prodi (`KOORDINATOR`, `KEPALA_PRODI`, `ADMIN_PRODI`, `ADMIN_TI`).
  * Kembalikan `403 Forbidden` jika syarat tidak terpenuhi.

### A3. IDOR (BOLA) pada Pembacaan, Perubahan, dan Pembatalan Logbook
* **Lokasi Kode:** [apps/api/src/routes/logbooks.ts](apps/api/src/routes/logbooks.ts#L162-L211), [apps/api/src/routes/logbooks.ts](apps/api/src/routes/logbooks.ts#L241-L272).
* **Akar Masalah:**
  * `GET /api/logbooks/:id` tidak memeriksa kepemilikan maupun penugasan pembimbing.
  * `PUT /api/logbooks/:id` dan `DELETE /api/logbooks/:id` hanya memeriksa `requireRole("MAHASISWA")` serta status `DRAFT`/`PERLU_REVISI`, tanpa memvalidasi bahwa `cur.thesisId` adalah tesis milik mahasiswa pemohon.
* **Kontrol & Perbaikan:**
  * Pada `PUT /:id` dan `DELETE /:id`, ambil tesis aktif mahasiswa (`studentOf(u.sub)` -> `activeThesisOfStudent(st.id)`) dan pastikan `cur.thesisId === th.id` sebelum mengizinkan pembaruan/pembatalan.
  * Pada `GET /:id`, pastikan mahasiswa hanya bisa melihat logbook tesisnya sendiri dan pembimbing hanya bisa melihat logbook mahasiswa bimbingannya.

### A4. Ketiadaan Proteksi Brute Force & Audit Gagal Login
* **Lokasi Kode:** [apps/api/src/routes/auth.ts](apps/api/src/routes/auth.ts#L56-L94), [apps/api/src/lib.ts](apps/api/src/lib.ts#L29-L31).
* **Akar Masalah:** Endpoint `POST /api/auth/login` tidak membatasi laju percobaan per IP atau per akun, dan fungsi `audit()` selalu mencatat `outcome: "SUCCESS"` tanpa pencatatan percobaan gagal.
* **Kontrol & Perbaikan:**
  * Terapkan middleware *rate limiting* (misalnya berbasis sliding window per IP seperti maks. 10 percobaan / 15 menit, ditambah *cooldown* per akun setelah 5 kegagalan beruntun).
  * Catat percobaan login gagal ke tabel `audit_events` dengan `outcome: "FAILURE"` beserta alamat IP klien (`X-Forwarded-For` / socket IP dari reverse proxy tepercaya).

### A5. Sesi JWT 24 Jam di `localStorage` & Fallback `JWT_SECRET` Lemah
* **Lokasi Kode:** [apps/api/src/middleware/auth.ts](apps/api/src/middleware/auth.ts#L5), [apps/api/src/routes/auth.ts](apps/api/src/routes/auth.ts#L50-L51), [docker-compose.yml](docker-compose.yml#L24), [apps/web/src/lib/api.ts](apps/web/src/lib/api.ts#L4-L10).
* **Akar Masalah:**
  * `JWT_SECRET` memiliki nilai fallback `"dev-secret-change-me"` di kode dan `docker-compose.yml`, memungkinkan pemalsuan token secara offline jika environment variable lupa diatur.
  * Token disimpan di `localStorage` selama 24 jam penuh tanpa mekanisme pencabutan (*revocation*) saat logout dan tanpa memeriksa status `user.active` di middleware.
* **Kontrol & Perbaikan:**
  * Wajibkan `JWT_SECRET` minimal 32 karakter acak saat startup aplikasi (gagal startup jika kosong atau masih bernilai default di non-test).
  * Simpan sesi dalam cookie `HttpOnly; Secure; SameSite=Lax` dengan masa berlaku singkat (15–30 menit) disertai *refresh token rotation* di database dan validasi header CSRF / Origin pada request mutasi (`POST`/`PUT`/`DELETE`).

### A6. Hardening Transpor & HTTP Security Headers
* **Lokasi Kode:** [apps/web/nginx.conf](apps/web/nginx.conf#L1-L31), [apps/api/src/app.ts](apps/api/src/app.ts#L16-L18).
* **Kontrol & Perbaikan:**
  * Aktifkan terminasi TLS/HTTPS di reverse proxy (Nginx / Traefik / Dokploy) dengan pengalihan HTTP -> HTTPS dan header `Strict-Transport-Security`.
  * Pasang middleware `secureHeaders()` bawaan Hono (`hono/secure-headers`) untuk menambahkan `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, dan `Content-Security-Policy`.

---

## Bagian B — Kerentanan Tambahan di Kode (Belum Tercatat di Katalog)

### B1. Bypass Autentikasi Penuh & Enumerasi Pengguna pada `/dev-users` & `/dev-login`
* **Lokasi Kode:** [apps/api/src/routes/auth.ts](apps/api/src/routes/auth.ts#L17-L54).
* **Akar Masalah:**
  * `GET /api/auth/dev-users` dapat diakses publik tanpa autentikasi dan mengembalikan seluruh pengguna di database lengkap dengan UUID, username, email, NIM/NIP, serta daftar peran mereka.
  * `POST /api/auth/dev-login` menerbitkan JWT valid untuk akun dan peran mana pun (termasuk `ADMIN_TI`) hanya bermodalkan UUID/identifier tanpa password dan tanpa pengecekan `NODE_ENV`.
* **Kontrol & Perbaikan:**
  * Bungkus kedua rute dengan flag eksplisit `if (process.env.NODE_ENV === "development" && process.env.ENABLE_DEV_AUTH === "true")`, serta sembunyikan bagian *Quick Role Switcher* di [apps/web/src/pages/Login.tsx](apps/web/src/pages/Login.tsx#L164-L202) ketika fitur tersebut dimatikan.

### B2. Bypass Password `null`, Bypass Akun Nonaktif, & User Enumeration di `/api/auth/login`
* **Lokasi Kode:** [apps/api/src/routes/auth.ts](apps/api/src/routes/auth.ts#L76-L81), [apps/api/src/lib.ts](apps/api/src/lib.ts#L11-L22).
* **Akar Masalah:**
  1. Baris `const valid = user.password ? verifyPassword(password, user.password) : true;` menyebabkan akun mana pun yang kolom `password`-nya `null` atau string kosong dapat dimasuki dengan **password sembarang**.
  2. Berbeda dari `/dev-login`, endpoint `/login` **tidak memeriksa `if (!user.active)`**, sehingga akun yang sudah dinonaktifkan tetap dapat login.
  3. `verifyPassword` di [apps/api/src/lib.ts](apps/api/src/lib.ts#L21) memiliki fallback perbandingan plaintext `return stored === plain;` yang tidak *timing-safe*.
  4. Respons `404 Username tidak ditemukan` vs `401 Password salah` memungkinkan enumerasi akun valid.
* **Kontrol & Perbaikan:**
  * Ubah evaluasi password menjadi `const valid = Boolean(user.password) && verifyPassword(password, user.password);`.
  * Tolak akun dengan `!user.active`, hapus fallback `stored === plain` di `verifyPassword`, dan kembalikan respons generik `401 Username atau password salah` (jalankan dummy `scryptSync` saat user tidak ditemukan untuk menyamakan waktu respons).

### B3. BOLA / Kebocoran Data Massal pada Endpoint List (`thesis`, `seminars`, `logbooks`, `dashboard`)
* **Lokasi Kode:**
  * [apps/api/src/routes/thesis.ts](apps/api/src/routes/thesis.ts#L44-L54) (`GET /api/thesis`)
  * [apps/api/src/routes/seminars.ts](apps/api/src/routes/seminars.ts#L358-L378) (`GET /api/seminars`) & [apps/api/src/routes/seminars.ts](apps/api/src/routes/seminars.ts#L495-L501) (`GET /api/seminars/:id`)
  * [apps/api/src/routes/logbooks.ts](apps/api/src/routes/logbooks.ts#L69-L144) (`GET /api/logbooks`)
  * [apps/api/src/routes/dashboard.ts](apps/api/src/routes/dashboard.ts#L9-L125) (`GET /api/dashboard`)
* **Akar Masalah:** Keempat endpoint menggunakan pola *default-allow* ketika peran pemohon tidak masuk cabang `if`:
  * Pada `GET /api/thesis`, filter hanya dijalankan jika `u.role === "PEMBIMBING"`. Akibatnya, `MAHASISWA` atau `PENGUJI` yang memanggil `GET /api/thesis` menerima **seluruh daftar tesis dan nomor telepon/email seluruh mahasiswa**.
  * Pada `GET /api/seminars`, filter hanya dijalankan untuk `PEMBIMBING` dan `PENGUJI`. Akibatnya, `MAHASISWA` yang memanggil `GET /api/seminars` memperoleh **seluruh pengajuan seminar, tautan dokumen proposal, nilai angka, dan catatan penguji milik semua mahasiswa lain**. `GET /api/seminars/:id` juga tidak memiliki cek otorisasi objek.
  * Pada `GET /api/logbooks` dan `GET /api/dashboard`, peran `PENGUJI` tidak masuk filter sehingga kueri dijalankan tanpa klausa `WHERE` (melihat seluruh logbook program studi).
* **Kontrol & Perbaikan:**
  * Gunakan pola *deny-by-default* (inisialisasi filter ke `sql\`false\`` atau tambahkan `requireRole(...)` eksplisit pada rute staf), lalu tambahkan cabang otorisasi eksplisit untuk setiap peran yang diizinkan.

### B4. Unrestricted File Upload, IDOR Unduhan Dokumen, & Penyajian Inline Tanpa Sandbox
* **Lokasi Kode:** [apps/api/src/routes/documents.ts](apps/api/src/routes/documents.ts#L117-L248), [apps/web/src/pages/Documents.tsx](apps/web/src/pages/Documents.tsx#L45-L61), [apps/web/src/pages/Documents.tsx](apps/web/src/pages/Documents.tsx#L199-L234).
* **Akar Masalah:**
  1. **Tanpa Validasi Jenis Berkas:** `POST /api/documents/upload` menerima berkas apa pun hingga 25 MB tanpa pemeriksaan ekstensi, *MIME type*, maupun *magic bytes* (termasuk `.html`, `.svg`, `.js`, maupun biner eksekusi), serta langsung menyimpan `scanStatus: "CLEAN"` ([apps/api/src/routes/documents.ts](apps/api/src/routes/documents.ts#L179)). *(Catatan: Katalog menyebut unggahan berkas ada di `logbooks.ts`, padahal implementasi unggahan sesungguhnya berada di `documents.ts`).*
  2. **Injeksi Dokumen ke Tesis Orang Lain:** Field `form["thesisId"]` ([apps/api/src/routes/documents.ts](apps/api/src/routes/documents.ts#L138)) diterima mentah tanpa memeriksa apakah pengunggah memiliki hak atas `thesisId` tersebut.
  3. **IDOR Unduhan Penuh:** Berbeda dengan `GET /api/documents` yang memfilter kepemilikan, `GET /api/documents/:id/download` ([apps/api/src/routes/documents.ts](apps/api/src/routes/documents.ts#L210-L248)) **sama sekali tidak memeriksa pemilik atau peran**, sehingga pengguna mana pun dapat mengunduh dokumen rahasia milik siapa saja jika mengetahui UUID dokumen.
  4. **Risiko Konten Aktif Inline:** Parameter `?inline=1` mengembalikan `Content-Disposition: inline` dengan `Content-Type` yang berasal dari input klien saat upload tanpa `X-Content-Type-Options: nosniff` atau `Content-Security-Policy: sandbox`.
* **Kontrol & Perbaikan:**
  * Terapkan *allowlist* ekstensi dokumen akademik (mis. `.pdf`, `.docx`, `.pptx`, `.png`, `.jpg`) **dan** verifikasi *magic bytes* biner berkas di server sebelum dikirim ke SFTPGo; tetapkan `Content-Type` berdasarkan hasil deteksi server, bukan `rawFile.type` dari klien.
  * Validasi kepemilikan `thesisId` saat upload, dan terapkan aturan otorisasi objek yang identik pada `GET /api/documents/:id/download`.
  * Paksa `Content-Disposition: attachment` untuk semua tipe selain PDF/gambar raster aman, serta sertakan `X-Content-Type-Options: nosniff` dan `Content-Security-Policy: default-src 'none'; sandbox`.

### B5. Stored XSS melalui Skema URI pada `proposalDocumentUrl`
* **Lokasi Kode:** [apps/shared/src/schemas.ts](apps/shared/src/schemas.ts#L66-L69), [apps/web/src/pages/Seminar.tsx](apps/web/src/pages/Seminar.tsx#L342-L349), [apps/web/src/pages/Seminar.tsx](apps/web/src/pages/Seminar.tsx#L571-L578).
* **Akar Masalah:** `seminarSubmissionSchema` hanya memvalidasi `proposalDocumentUrl` dengan `z.string().min(5)` tanpa memvalidasi format URL maupun protokolnya. Nilai tersebut kemudian langsung dirender ke dalam `<a href={selectedSeminar.proposalDocumentUrl}>` di halaman penilaian dosen/koordinator/admin. Skema URI non-HTTP(S) berpotensi mengeksekusi skrip di konteks origin aplikasi ketika tautan diklik.
* **Kontrol & Perbaikan:**
  * Perketat `seminarSubmissionSchema` di [apps/shared/src/schemas.ts](apps/shared/src/schemas.ts#L66-L69) agar memvalidasi URL dengan `new URL(...)` dan hanya mengizinkan protokol `https:` (atau `http:`).
  * Tambahkan helper `safeExternalUrl(url)` di frontend sebelum memasang nilai ke atribut `href`.

### B6. Kelemahan Logika Bisnis & *Race Condition* pada Modul Topik, Logbook, dan Evaluasi
* **Lokasi Kode:** [apps/api/src/routes/topics.ts](apps/api/src/routes/topics.ts#L95-L338), [apps/api/src/routes/logbooks.ts](apps/api/src/routes/logbooks.ts#L213-L264), [apps/api/src/routes/evaluations.ts](apps/api/src/routes/evaluations.ts#L122-L190).
* **Akar Masalah:**
  1. **Horizontal BOLA Antar-Dosen pada Topik:** `POST /api/topics` dan `PUT /api/topics/:id` mengizinkan `PEMBIMBING` mengisi `body.lecturerId` milik dosen lain atau mengedit topik milik dosen lain tanpa cek `topic.lecturerId === myLecturer.id`.
  2. **Race Condition (TOCTOU) Kuota:** Pada `POST /api/topics/:id/select` dan `POST /api/topics/propose`, pengecekan `topic.taken >= topic.quota` dan `currentSupervisees.length >= supervisorQuota` dilakukan di luar transaksi database tanpa penguncian baris, sehingga request konkuren dapat menembus batas kuota.
  3. **Klaim Sepihak Dosen Pembimbing:** `POST /api/topics/propose` langsung mengaktifkan proyek tesis dan menetapkan dosen target sebagai `PEMBIMBING_1` aktif tanpa persetujuan dosen maupun koordinator.
  4. **Relasi `lecturerId` Logbook Tidak Divalidasi:** `POST /api/logbooks` dan `PUT /api/logbooks/:id` tidak memeriksa apakah `b.lecturerId` benar-benar terdaftar sebagai pembimbing aktif tesis mahasiswa.
  5. **Perhitungan Persetujuan Evaluasi oleh Non-Pembimbing:** Pada [apps/api/src/routes/evaluations.ts](apps/api/src/routes/evaluations.ts#L123-L188), `KOORDINATOR` / `KEPALA_PRODI` yang bukan pembimbing mahasiswa diizinkan mengirim evaluasi, sehingga perhitungan `remainingCount = activeSupervisors.length - approvedLecturerIds.size` dapat menjadi nol atau negatif meskipun pembimbing asli belum menyetujui.
* **Kontrol & Perbaikan:**
  * Paksa `lecturerId` otomatis ke ID dosen pemohon saat `u.role === "PEMBIMBING"` pada pembuatan/edit topik.
  * Bungkus pemilihan topik dalam `db.transaction()` menggunakan penguncian baris (`FOR UPDATE`) atau update bersyarat atomik (`WHERE taken < quota`).
  * Tambahkan status persetujuan pada pengajuan topik mandiri, validasi `b.lecturerId` terhadap `supervisorAssignments` aktif di `logbooks.ts`, dan hitung `approvedLecturerIds` hanya dari himpunan `activeSupervisors`.

### B7. Konfigurasi CORS Memantulkan Semua Origin & Swagger Terbuka
* **Lokasi Kode:** [apps/api/src/app.ts](apps/api/src/app.ts#L18-L23).
* **Akar Masalah:** `cors({ origin: (o) => o })` menyetujui setiap `Origin` eksternal, dan spesifikasi lengkap API (`/api/openapi.json`, `/api/docs`, `/docs`) terbuka untuk publik.
* **Kontrol & Perbaikan:**
  * Batasi `origin` pada daftar *allowlist* dari `process.env.CORS_ORIGINS` (dan wajib dilakukan sebelum memindahkan autentikasi dari Bearer header ke cookie).
  * Batasi akses `/api/docs`, `/docs`, dan `/api/openapi.json` hanya saat `NODE_ENV !== "production"` atau lindungi dengan autentikasi admin.

### B8. Risiko Kehilangan Data (`TRUNCATE`) pada `init.ts`, Path Traversal SFTPGo, & Hardening Container
* **Lokasi Kode:** [apps/api/src/db/init.ts](apps/api/src/db/init.ts#L87-L94), [apps/api/src/db/seed.ts](apps/api/src/db/seed.ts#L11-L12), [apps/api/src/services/sftpgo.ts](apps/api/src/services/sftpgo.ts#L58-L71), [apps/api/Dockerfile](apps/api/Dockerfile#L1-L16).
* **Akar Masalah:**
  1. Blok `catch` di `init.ts` memanggil `runSeed()` setiap kali terjadi error SQL saat startup container; padahal `seed.ts` menjalankan `TRUNCATE ... RESTART IDENTITY CASCADE` yang **menghapus seluruh data pengguna, tesis, seminar, dokumen, dan logbook**.
  2. `normalizeRemotePath()` di `sftpgo.ts` tidak menormalisasi segmen `..`, sehingga parameter `GET /api/documents/storage?path=...` meneruskan path mentah ke API SFTPGo.
  3. Container `api` berjalan sebagai `root` tanpa deklarasi `USER bun`, dan `docker-compose.yml` memiliki default password PostgreSQL `sita`.
* **Kontrol & Perbaikan:**
  * Hapus pemanggilan `runSeed()` dari blok `catch` di `init.ts` (gagal dengan `process.exit(1)` saat DB bermasalah, dan hanya jalankan seed jika tabel `users` benar-benar kosong **serta** `AUTO_SEED=true`).
  * Gunakan `path.posix.normalize()` di `sftpgo.ts` dan tolak input yang mengandung segmen traversal `..`.
  * Jalankan proses container sebagai user non-root (`USER bun`) dengan direktori `uploads` yang dimiliki user tersebut.

---

## Opsi Strategi Implementasi Perbaikan

Karena SITA saat ini digunakan dalam konteks riset akademik (*Magister Cybersecurity & Digital Forensics*), perbaikan dapat diterapkan dengan dua pendekatan:

1. **Mode Hardening Penuh (*Direct Patch ke Security Level 2*):** Langsung menutup seluruh celah Bagian A dan Bagian B di seluruh kode sehingga aplikasi siap produksi/aman sepenuhnya.
2. **Mode Sakelar Laboratorium Terkontrol (`SECURITY_LEVEL=1|2`):**
   * **Seluruh celah Bagian B (*Undocumented Bugs*) diperbaiki permanen** agar aplikasi stabil dan tidak ada kebocoran/kehilangan data tak disengaja.
   * **Celah Bagian A (*Katalog Lab OWASP WSTG*) dikontrol melalui environment variable `SECURITY_LEVEL`** (`1` = mode uji lab rentan sesuai katalog, `2` = mode aman/termitigasi), sehingga sangat memudahkan demonstrasi perbandingan *before vs. after remediation* pada pengujian tesis/praktikum.
