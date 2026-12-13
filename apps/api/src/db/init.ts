import { spawnSync } from "node:child_process";
import { ROLE_CODES, ROLE_LABELS } from "@sita/shared";
import { sql } from "drizzle-orm";
import { db, pool, schema as s } from "./index";

function runSeed() {
  const res = spawnSync("bun", ["src/db/seed.ts"], { stdio: "inherit" });
  if (res.status !== 0) {
    throw new Error(`Seeding gagal dengan kode keluar ${res.status}`);
  }
}

async function preMigrateUsers() {
  const tableCheck = await db.execute(sql`SELECT to_regclass('public.users') AS tbl`);
  if (!tableCheck.rows[0]?.tbl) return;

  const cols = await db.execute(sql`
    SELECT column_name
    FROM information_schema.columns
    WHERE table_name = 'users' AND column_name IN ('password_hash', 'password')
  `);
  const colNames = new Set(cols.rows.map((r: any) => String(r.column_name)));
  if (colNames.has("password_hash") && !colNames.has("password")) {
    await db.execute(sql`ALTER TABLE users RENAME COLUMN password_hash TO password`);
    console.log("Migrasi kolom users.password_hash -> users.password selesai.");
  }

  const cons = await db.execute(sql`
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'users'::regclass AND conname IN ('users_username_key', 'users_username_unique')
  `);
  const conNames = new Set(cons.rows.map((r: any) => String(r.conname)));
  if (conNames.has("users_username_key") && !conNames.has("users_username_unique")) {
    await db.execute(sql`ALTER TABLE users RENAME CONSTRAINT users_username_key TO users_username_unique`);
    console.log("Migrasi constraint users_username_key -> users_username_unique selesai.");
  }
}

async function ensureRoles() {
  for (const code of ROLE_CODES) {
    if (!/^[A-Z_]+$/.test(code)) continue;
    await db.execute(sql.raw(`ALTER TYPE role_code ADD VALUE IF NOT EXISTS '${code}'`)).catch(() => {});
  }
  await db
    .insert(s.roles)
    .values(ROLE_CODES.map((code) => ({ code, name: ROLE_LABELS[code] })))
    .onConflictDoNothing({ target: s.roles.code });
}

async function ensureSeminarSchema() {
  await db.execute(sql`
    ALTER TABLE seminars
      ADD COLUMN IF NOT EXISTS scheduled_at timestamptz,
      ADD COLUMN IF NOT EXISTS location text,
      ADD COLUMN IF NOT EXISTS assigned_by uuid REFERENCES users(id),
      ADD COLUMN IF NOT EXISTS assigned_at timestamptz;
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS seminar_examiners (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      seminar_id uuid NOT NULL REFERENCES seminars(id) ON DELETE CASCADE,
      lecturer_id uuid NOT NULL REFERENCES lecturers(id),
      examiner_role varchar(50) NOT NULL,
      assigned_at timestamptz NOT NULL DEFAULT now()
    );
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS seminar_documents (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      seminar_id uuid NOT NULL REFERENCES seminars(id) ON DELETE CASCADE,
      file_name text NOT NULL,
      mime_type varchar(150) NOT NULL,
      size_bytes integer NOT NULL,
      sha256_checksum varchar(64) NOT NULL,
      storage_type varchar(20) NOT NULL DEFAULT 'LOCAL',
      object_key text NOT NULL,
      uploaded_by uuid NOT NULL REFERENCES users(id),
      uploaded_at timestamptz NOT NULL DEFAULT now()
    );
  `);
  await db.execute(sql`
    ALTER TABLE IF EXISTS documents
      ADD COLUMN IF NOT EXISTS is_public boolean NOT NULL DEFAULT false;
  `);
  await db.execute(sql`
    UPDATE seminars
    SET status = 'MENUNGGU_PENUGASAN'
    WHERE scheduled_at IS NULL AND status = 'MENUNGGU_PENILAIAN';
  `);
}

async function ensureTotpSchema() {
  await db.execute(sql`
    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS totp_secret_enc text,
      ADD COLUMN IF NOT EXISTS totp_pending_secret_enc text,
      ADD COLUMN IF NOT EXISTS totp_enabled boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS totp_last_step integer;
  `);
}

async function main() {
  const isPre = process.argv.includes("--pre");
  try {
    await preMigrateUsers();
    if (isPre) return;

    await ensureRoles();
    await ensureSeminarSchema();
    await ensureTotpSchema();
    const res = await db.execute(sql`SELECT count(*) as cnt FROM users`);
    const count = Number(res.rows[0]?.cnt ?? 0);

    const allowAutoSeed =
      process.env.AUTO_SEED === "true" ||
      (process.env.NODE_ENV !== "production" && process.env.AUTO_SEED !== "false");

    if (count === 0 && allowAutoSeed) {
      console.log("Database kosong dan AUTO_SEED diizinkan. Menjalankan seed data awal...");
      runSeed();
    } else if (count === 0) {
      console.log("Database kosong (AUTO_SEED dinonaktifkan pada mode production).");
    } else {
      console.log(`Database sudah memiliki ${count} pengguna. Skema & role terverifikasi.`);
    }
  } catch (e) {
    if (isPre) {
      console.log("Pre-migrasi dilewati (database belum siap atau tabel belum ada).");
      return;
    }
    // JANGAN memanggil runSeed() di blok catch karena seed.ts melakukan TRUNCATE CASCADE!
    console.error("Gagal memverifikasi skema basis data saat inisialisasi:", e);
    process.exitCode = 1;
  }
}

main().finally(() => pool.end());
