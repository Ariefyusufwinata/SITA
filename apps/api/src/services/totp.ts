import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import QRCode from "qrcode";
import { JWT_SECRET } from "../middleware/auth";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const TOTP_PERIOD_SEC = 30;
const TOTP_DIGITS = 6;

/** Sakelar global Authenticator/TOTP. Default aktif; set AUTHENTICATOR_ENABLED=false untuk mematikan sementara. */
export function isAuthenticatorEnabled(): boolean {
  return (process.env.AUTHENTICATOR_ENABLED ?? "true").trim().toLowerCase() !== "false";
}

function getAtRestKey(): Buffer {
  const master = (process.env.TOTP_ENCRYPTION_KEY ?? "").trim() || JWT_SECRET;
  return createHmac("sha256", master).update("sita-totp-secret-encryption-v1").digest();
}

export function encodeBase32(data: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = "";

  for (const byte of data) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function decodeBase32(base32: string): Buffer {
  const cleaned = base32.toUpperCase().replace(/[\s=-]+/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];

  for (let i = 0; i < cleaned.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(cleaned[i]!);
    if (idx === -1) {
      throw new Error("Format Base32 TOTP secret tidak valid");
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Menghasilkan Base32 secret acak 160-bit (32 karakter Base32) sesuai rekomendasi RFC 6238 */
export function generateTotpSecret(): string {
  return encodeBase32(randomBytes(20));
}

/** Enkripsi TOTP secret menggunakan AES-256-GCM sebelum disimpan ke database */
export function encryptTotpSecret(plainBase32: string): string {
  const key = getAtRestKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plainBase32, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64url")}:${tag.toString("base64url")}:${encrypted.toString("base64url")}`;
}

/** Dekripsi TOTP secret dari database */
export function decryptTotpSecret(stored: string): string {
  const parts = stored.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("Format penyimpanan TOTP secret tidak dikenali");
  }
  const [, ivB64, tagB64, ctB64] = parts;
  const key = getAtRestKey();
  const iv = Buffer.from(ivB64!, "base64url");
  const tag = Buffer.from(tagB64!, "base64url");
  const ct = Buffer.from(ctB64!, "base64url");

  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ct), decipher.final()]);
  return decrypted.toString("utf8");
}

/** Hitung kode TOTP 6 digit (HMAC-SHA1) untuk time-step tertentu sesuai RFC 6238 */
export function computeTotpAtStep(secretBase32: string, step: number): string {
  const key = decodeBase32(secretBase32);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step), 0);

  const hmac = createHmac("sha1", key).update(counter).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);

  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, "0");
}

export function verifyTotpCode(
  secretBase32: string,
  rawCode: string,
  lastUsedStep?: number | null,
  nowMs = Date.now()
): { valid: true; step: number } | { valid: false; replay?: boolean } {
  const cleaned = rawCode.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(cleaned)) {
    return { valid: false };
  }

  const currentStep = Math.floor(nowMs / (TOTP_PERIOD_SEC * 1000));
  const inputBuf = Buffer.from(cleaned, "utf8");

  // Toleransi pergeseran jam ±2 window (60 detik) dengan perbandingan waktu-konstan
  for (const offset of [0, -1, 1, -2, 2]) {
    const candidateStep = currentStep + offset;
    const expected = computeTotpAtStep(secretBase32, candidateStep);
    const expectedBuf = Buffer.from(expected, "utf8");

    if (inputBuf.length === expectedBuf.length && timingSafeEqual(inputBuf, expectedBuf)) {
      if (typeof lastUsedStep === "number" && candidateStep <= lastUsedStep) {
        return { valid: false, replay: true };
      }
      return { valid: true, step: candidateStep };
    }
  }

  return { valid: false };
}

export function buildOtpAuthUri(opts: { accountLabel: string; secretBase32: string; issuer?: string }): string {
  const issuer = opts.issuer ?? "SITA";
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(opts.accountLabel)}`;
  const params = new URLSearchParams({
    secret: opts.secretBase32,
    issuer,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SEC),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/**
 * Menghasilkan gambar QR PNG Data URL resolusi tinggi dengan margin zona putih (quiet zone)
 * agar mudah dipindai langsung di layar menggunakan fitur Scan QR ekstensi Chrome Authenticator.
 */
export async function generateTotpQrDataUrl(otpauthUrl: string): Promise<string> {
  return QRCode.toDataURL(otpauthUrl, {
    errorCorrectionLevel: "M",
    margin: 4,
    width: 260,
    color: {
      dark: "#0f172a",
      light: "#ffffff",
    },
  });
}
