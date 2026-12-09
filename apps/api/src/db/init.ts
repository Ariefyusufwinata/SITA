import { spawnSync } from "node:child_process";
import { ROLE_CODES, ROLE_LABELS } from "@sita/shared";
import { sql } from "drizzle-orm";
import { db, pool, schema as s } from "./index";

function runSeed() {
  spawnSync("bun", ["src/db/seed.ts"], { stdio: "inherit" });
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
    UPDATE seminars
    SET status = 'MENUNGGU_PENUGASAN'
    WHERE scheduled_at IS NULL AND status = 'MENUNGGU_PENILAIAN';
  `);
}

async function main() {
  const isPre = process.argv.includes("--pre");
  try {
    await preMigrateUsers();
    if (isPre) return;

    await ensureRoles();
    await ensureSeminarSchema();
    const res = await db.execute(sql`SELECT count(*) as cnt FROM users`);
    const count = Number(res.rows[0]?.cnt ?? 0);
    if (count === 0) {
      console.log("Database masih kosong. Menjalankan seed data awal...");
      runSeed();
    } else {
      console.log(`Database sudah memiliki ${count} pengguna. Skema & role terverifikasi.`);
    }
  } catch (e) {
    if (isPre) {
      console.log("Pre-migrasi dilewati (database belum siap atau tabel belum ada).");
      return;
    }
    console.log("Tabel belum siap atau terjadi kendala, mencoba seed...", e);
    runSeed();
  }
}

main().finally(() => pool.end());
