import { createPrivateKey, createPublicKey } from "node:crypto";
import path from "node:path";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

function resolvePublicKeyFromEnv(env: Record<string, string>): string {
  const explicitPub = (env.VITE_PAYLOAD_PUBLIC_KEY || env.PAYLOAD_PUBLIC_KEY || "").trim();
  if (explicitPub) return explicitPub;

  const privB64 = (env.PAYLOAD_PRIVATE_KEY || "").trim();
  if (privB64) {
    try {
      const privKey = createPrivateKey({
        key: Buffer.from(privB64, "base64url"),
        format: "der",
        type: "pkcs8",
      });
      const spkiDer = createPublicKey(privKey).export({ format: "der", type: "spki" });
      // 65 byte terakhir dari SPKI P-256 adalah titik kurva uncompressed raw (0x04 || X || Y)
      const rawPoint = spkiDer.subarray(spkiDer.length - 65);
      if (rawPoint.length === 65 && rawPoint[0] === 0x04) {
        return Buffer.from(rawPoint).toString("base64url");
      }
    } catch {
      // Abaikan jika format kunci tidak valid
    }
  }
  return "";
}

export default defineConfig(({ mode }) => {
  const rootDir = path.resolve(import.meta.dirname, "../..");
  const env = loadEnv(mode, rootDir, "");
  const apiPort = env.PORT || "3001";
  const payloadEncryption = (env.PAYLOAD_ENCRYPTION ?? "true").trim().toLowerCase() !== "false";
  const payloadPublicKey = resolvePublicKeyFromEnv(env);

  return {
    plugins: [
      react(),
      tailwindcss(),
      {
        name: "server-info",
        configureServer(server) {
          server.httpServer?.once("listening", () => {
            setTimeout(() => {
              console.log(`
🌐 [SITA Fullstack] Frontend & Backend bersatu di Port 3000:
   ➜ Aplikasi Web (Frontend) : http://localhost:3000
   ➜ Payload Encryption Mode : ${payloadEncryption ? "ON (Opaque Binary RPC /api/_rpc)" : "OFF (Plain JSON Debug Mode)"}
   ➜ Rute Halaman Web:
      • Login         : http://localhost:3000/login
      • Dashboard     : http://localhost:3000/
      • Topik Riset   : http://localhost:3000/topik
      • Tesis         : http://localhost:3000/tesis
      • Logbook       : http://localhost:3000/logbook
      • Validasi      : http://localhost:3000/validasi
   ➜ Backend API (Proxy)     : http://localhost:3000/api
`);
            }, 100);
          });
        },
      },
    ],
    define: {
      __SITA_PAYLOAD_ENCRYPTION__: JSON.stringify(payloadEncryption),
      __SITA_PAYLOAD_PUBLIC_KEY__: JSON.stringify(payloadPublicKey),
    },
    resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
    envDir: rootDir,
    server: {
      port: 3000,
      proxy: {
        "/api": `http://localhost:${apiPort}`,
        "/docs": `http://localhost:${apiPort}`,
      },
    },
  };
});
