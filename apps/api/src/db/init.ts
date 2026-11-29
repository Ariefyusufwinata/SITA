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

async function main() {
  try {
    await ensureRoles();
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
