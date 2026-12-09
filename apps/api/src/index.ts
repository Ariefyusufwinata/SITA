import "./env";
import { serve } from "@hono/node-server";
import app from "./app";

import { pool } from "./db";

const port = Number(process.env.PORT ?? 3001);
serve({ fetch: app.fetch, port });

// Cek koneksi database & pastikan kolom keamanan terbaru tersedia saat startup
pool
  .query(`
    ALTER TABLE IF EXISTS users
      ADD COLUMN IF NOT EXISTS totp_secret_enc text,
      ADD COLUMN IF NOT EXISTS totp_pending_secret_enc text,
      ADD COLUMN IF NOT EXISTS totp_enabled boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS totp_last_step integer;
  `)
  .then(() => console.log("✅ [Database] Terhubung ke PostgreSQL & skema keamanan terverifikasi"))
  .catch((e: any) => {
    const target = (process.env.DATABASE_URL ?? "(DATABASE_URL kosong)").replace(/:[^:@/]+@/, ":***@");
    console.error(
      `\n❌ [Database] GAGAL terhubung ke PostgreSQL: ${e?.code ?? ""} ${e?.message ?? e}\n` +
        `   DATABASE_URL saat ini : ${target}\n` +
        `   Perbaiki DATABASE_URL di file .env lalu restart server (semua endpoint akan 500 selama DB belum terhubung).\n`
    );
  });

console.log(`
🚀 [Backend API] Berjalan di port internal ${port} (diakses via proxy http://localhost:3000/api):
   ➜ Internal Base URL : http://localhost:${port}
   ➜ Public API Path   : http://localhost:3000/api
   ➜ Swagger API Docs  : http://localhost:3000/api/docs (atau http://localhost:3000/docs)
   ➜ OpenAPI JSON Spec : http://localhost:3000/api/openapi.json
   ➜ Paths / Endpoints:
      • Auth          : /api/auth
      • Dashboard     : /api/dashboard
      • Thesis        : /api/thesis
      • Logbooks      : /api/logbooks
      • Topics        : /api/topics
      • Evaluations   : /api/evaluations
      • Notifications : /api/notifications
      • Health Check  : /api/health
`);
