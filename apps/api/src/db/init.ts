import { spawnSync } from "node:child_process";
import { ROLE_CODES, ROLE_LABELS } from "@sita/shared";
import { sql } from "drizzle-orm";
import { db, pool, schema as s } from "./index";

function runSeed() {
  spawnSync("bun", ["src/db/seed.ts"], { stdio: "inherit" });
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
  try {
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
    console.log("Tabel belum siap atau terjadi kendala, mencoba seed...", e);
    runSeed();
  }
}

main().finally(() => pool.end());
