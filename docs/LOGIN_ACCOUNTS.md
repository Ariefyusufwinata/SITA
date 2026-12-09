# Daftar Akun Login SITA (Seed Data Pengujian)

Dokumen ini memuat seluruh daftar akun pengguna bawaan (*seed data*) yang dibuat oleh skrip [`apps/api/src/db/seed.ts`](../apps/api/src/db/seed.ts) untuk pengujian aplikasi **SITA**.

## Catatan Penggunaan Login
- **Kolom Identifier di `/login`:** Anda dapat masuk menggunakan **Username**, **NIM/NIP**, maupun **Email** pada kolom *Username / NIM / NIP*.
- **Pola Password Default:** `<username>@<NIM/NIP>` untuk mahasiswa & dosen, atau `<username>@adminprodi` / `<username>@adminti` untuk staf.
- **Reset Data Awal:** Jalankan `bun run db:seed` di direktori root proyek (atau `docker compose exec api bun src/db/seed.ts` pada Docker) untuk mengembalikan seluruh akun dan data transaksi ke kondisi awal.
- **Quick Role Switcher (Opsional Dev):** Secara default dimatikan demi keamanan. Untuk menampilkan pemilih akun cepat di halaman `/login` pada lingkungan lokal, atur `ENABLE_DEV_AUTH=true` di `.env` (hanya berlaku saat `NODE_ENV` bukan `production`).

---

## 1. Akun Mahasiswa (`MAHASISWA`)

| Nama Lengkap | Username | NIM | Email | Password | Kondisi Awal Data Seed |
|---|---|---|---|---|---|
| **Andi Pratama** | `andipratama` | `2231001` | `andi.pratama@student.telkomuniversity.ac.id` | `andipratama@2231001` | Tesis aktif (Tahap *Pemantauan*), 2 pembimbing (Dr. Budi & Prof. Dewi), **5x Logbook Disetujui** (siap daftar Seminar Proposal). |
| **Siti Nurhaliza** | `sitinurhaliza` | `2231002` | `siti.nurhaliza@student.telkomuniversity.ac.id` | `sitinurhaliza@2231002` | Tesis aktif (Tahap *Proposal*), 1 pembimbing (Dr. Budi), **0x Logbook Disetujui**. |
| **Rizky Pratama** | `rizkypratama` | `2231003` | `rizky.pratama@student.telkomuniversity.ac.id` | `rizkypratama@2231003` | Akun baru (**belum memiliki topik/tesis**) — cocok untuk menguji *Topic Shopping* atau pengajuan topik mandiri. |

---

## 2. Akun Dosen (`PEMBIMBING`, `PENGUJI`, `KOORDINATOR`, `KEPALA_PRODI`)

| Nama Lengkap | Username | NIP | Email | Password | Peran (*Roles*) | Kuota (Terisi/Maks) | Bidang Keahlian |
|---|---|---|---|---|---|---|---|
| **Dr. Budi Santoso, M.T.** | `budisantoso` | `19800101` | `budi.santoso@telkomuniversity.ac.id` | `budisantoso@19800101` | `PEMBIMBING`, `KOORDINATOR`, `KEPALA_PRODI`, `PENGUJI`, `ADMIN_PRODI` | `2 / 4` | Digital Forensics, Malware Analysis |
| **Prof. Dewi Anggraini, Ph.D.** | `dewianggraini` | `19750505` | `dewi.anggraini@telkomuniversity.ac.id` | `dewianggraini@19750505` | `PEMBIMBING`, `PENGUJI` | `1 / 3` | Network Security, Cryptography |
| **Dr. Hendra Gunawan, M.Kom.** | `hendragunawan` | `19850601` | `hendra.gunawan@telkomuniversity.ac.id` | `hendragunawan@19850601` | `PEMBIMBING` | `0 / 3` | Cloud Security, AI Safety |
| **Dr. Agus Setiawan, S.T., M.T.** | `agussetiawan` | `19820312` | `agus.setiawan@telkomuniversity.ac.id` | `agussetiawan@19820312` | `PEMBIMBING`, `PENGUJI` | `0 / 4` | Intrusion Detection, Network Forensics |
| **Dr. Ratna Sari, M.Kom.** | `ratnasari` | `19840718` | `ratna.sari@telkomuniversity.ac.id` | `ratnasari@19840718` | `PEMBIMBING`, `PENGUJI` | `0 / 4` | Applied Cryptography, Blockchain Security |
| **Ir. Fajar Nugroho, Ph.D.** | `fajarnugroho` | `19791125` | `fajar.nugroho@telkomuniversity.ac.id` | `fajarnugroho@19791125` | `PEMBIMBING`, `PENGUJI` | `0 / 4` | IoT Security, Hardware Forensics |
| **Dr. Maya Kusuma, M.T.** | `mayakusuma` | `19860409` | `maya.kusuma@telkomuniversity.ac.id` | `mayakusuma@19860409` | `PEMBIMBING`, `PENGUJI` | `0 / 4` | Threat Intelligence, Malware Reverse Engineering |
| **Dr. Rizki Ramadhan, M.Sc.** | `rizkiramadhan` | `19880915` | `rizki.ramadhan@telkomuniversity.ac.id` | `rizkiramadhan@19880915` | `PEMBIMBING`, `PENGUJI` | `0 / 4` | Web & API Security, Penetration Testing |

> **Catatan Authenticator (2FA OTP):** Setelah login, akun yang belum memiliki Authenticator akan **diarahkan otomatis ke halaman `/2fa`** dan wajib memindai kode QR TOTP menggunakan ekstensi Chrome **[Authenticator](https://chromewebstore.google.com/detail/autentikator/bhghoamapcdpbohphigoooaddinpkbai)** (tombol *Scan QR Code* pada layar modal) sebelum dapat mengakses aplikasi. Akun multi-peran (seperti `budisantoso` atau `dewianggraini`) juga memerlukan kode OTP 6 digit aktif setiap kali berpindah peran melalui menu profil / pemilih peran di kanan atas.

---

## 3. Akun Staf & Administrator (`ADMIN_PRODI`, `ADMIN_TI`)

| Nama Lengkap | Username | Email | Password | Peran (*Role*) | Kewenangan Utama |
|---|---|---|---|---|---|
| **Rina Wulandari** | `rinawulandari` | `admin.prodi@telkomuniversity.ac.id` | `rinawulandari@adminprodi` | `ADMIN_PRODI` | Pengelolaan katalog topik prodi, pemantauan tesis, penugasan penguji & jadwal seminar. |
| **Teguh Wibowo** | `teguhwibowo` | `admin.ti@telkomuniversity.ac.id` | `teguhwibowo@adminti` | `ADMIN_TI` | *Super Admin* sistem, inspeksi penuh dokumen & storage SFTPGo, serta akses dokumentasi OpenAPI/Swagger di mode produksi. |
