import fs from "node:fs";
import path from "node:path";
import { webcrypto } from "node:crypto";
import { fileURLToPath } from "node:url";

const subtle = webcrypto.subtle;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootEnvPath = path.resolve(__dirname, "../../../../.env");

export async function generateEciesKeyPairStrings(): Promise<{
  privateKeyPkcs8B64Url: string;
  publicKeyRawB64Url: string;
}> {
  const kp = await subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"]
  );
  const pkcs8 = new Uint8Array(await subtle.exportKey("pkcs8", kp.privateKey));
  const rawPub = new Uint8Array(await subtle.exportKey("raw", kp.publicKey));

  return {
    privateKeyPkcs8B64Url: Buffer.from(pkcs8).toString("base64url"),
    publicKeyRawB64Url: Buffer.from(rawPub).toString("base64url"),
  };
}

function upsertEnvVar(content: string, key: string, value: string): string {
  const regex = new RegExp(`^${key}=.*$`, "m");
  if (regex.test(content)) {
    return content.replace(regex, `${key}=${value}`);
  }
  const suffix = content.endsWith("\n") || content.length === 0 ? "" : "\n";
  return `${content}${suffix}${key}=${value}\n`;
}

if (import.meta.main) {
  const writeEnv = process.argv.includes("--write-env");
  const ensureEnv = process.argv.includes("--ensure-env");
  const { privateKeyPkcs8B64Url, publicKeyRawB64Url } = await generateEciesKeyPairStrings();

  if (writeEnv || ensureEnv) {
    let content = fs.existsSync(rootEnvPath) ? fs.readFileSync(rootEnvPath, "utf8") : "";
    const hasPriv = /^PAYLOAD_PRIVATE_KEY=\S+/m.test(content);
    const hasPub = /^VITE_PAYLOAD_PUBLIC_KEY=\S+/m.test(content);

    if (ensureEnv && hasPriv && hasPub) {
      console.log("✅ PAYLOAD_PRIVATE_KEY dan VITE_PAYLOAD_PUBLIC_KEY sudah terisi di .env");
      process.exit(0);
    }

    content = upsertEnvVar(content, "PAYLOAD_PRIVATE_KEY", privateKeyPkcs8B64Url);
    content = upsertEnvVar(content, "VITE_PAYLOAD_PUBLIC_KEY", publicKeyRawB64Url);
    fs.writeFileSync(rootEnvPath, content, "utf8");
    console.log("✅ Pasangan kunci ECIES P-256 berhasil dibuat dan disimpan ke .env");
    console.log(`   VITE_PAYLOAD_PUBLIC_KEY=${publicKeyRawB64Url}`);
  } else {
    console.log("# Tambahkan ke file .env di root proyek:");
    console.log(`PAYLOAD_PRIVATE_KEY=${privateKeyPkcs8B64Url}`);
    console.log(`VITE_PAYLOAD_PUBLIC_KEY=${publicKeyRawB64Url}`);
  }
}
