import "../env";
import { randomBytes, webcrypto } from "node:crypto";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { enforceCsrfHeader } from "./auth";

/**
 * SITA Opaque RPC Tunnel (terinspirasi pola SSR / Server Actions):
 *
 * Saat PAYLOAD_ENCRYPTION=true, browser TIDAK lagi memanggil /api/thesis, /api/logbooks, dst. secara langsung.
 * Seluruh request (method, path, query, header penting, body JSON / multipart) dibungkus menjadi
 * SATU paket biner terenkripsi dan dikirim ke satu endpoint: POST /api/_rpc (application/octet-stream).
 *
 * Akibatnya, di tab DevTools Network hanya terlihat deretan "POST /api/_rpc 200" berisi biner acak:
 * - Tidak terlihat endpoint asli, query string, status HTTP asli, maupun isi JSON.
 * - Server men-dispatch request ke route Hono asli secara internal (in-process), mirip SSR.
 *
 * Format biner:
 *   Request  : [65 byte epk P-256][12 byte IV][AES-256-GCM ciphertext + tag]
 *   Response : [12 byte IV][AES-256-GCM ciphertext + tag]
 *
 * Saat PAYLOAD_ENCRYPTION=false, semua route /api/* kembali bisa diakses sebagai JSON biasa (mode debug).
 */

const subtle = webcrypto.subtle;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const RPC_PATH = "/api/_rpc";
const RPC_VERSION = 3;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const MAX_RPC_BODY_BYTES = 40 * 1024 * 1024; // 25 MB file + overhead base64
const EPK_LEN = 65;
const IV_LEN = 12;
const GCM_TAG_LEN = 16;

const ALLOWED_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const INNER_CLIENT_HEADERS = ["content-type", "accept"];
const OUTER_TRANSPORT_HEADERS = [
  "cookie",
  "origin",
  "host",
  "referer",
  "user-agent",
  "x-forwarded-for",
  "x-forwarded-proto",
  "x-forwarded-host",
  "x-real-ip",
];
const RESPONSE_HEADERS_TO_TUNNEL = ["content-type", "content-disposition", "retry-after", "cache-control"];

// Token acak per-proses untuk menandai request internal hasil dispatch gateway (tidak pernah dikirim ke klien)
const INTERNAL_DISPATCH_HEADER = "x-sita-internal-dispatch";
const INTERNAL_DISPATCH_TOKEN = randomBytes(32).toString("hex");

// Cache anti-replay ringan: kunci ephemeral yang sudah pernah dipakai ditolak (bukan penyimpanan kunci sesi)
const seenEphemeralKeys = new Map<string, number>();
setInterval(() => {
  const now = Date.now();
  for (const [epk, exp] of seenEphemeralKeys) {
    if (exp <= now) seenEphemeralKeys.delete(epk);
  }
}, 2 * 60 * 1000).unref?.();

export function isPayloadEncryptionEnabled(): boolean {
  return (process.env.PAYLOAD_ENCRYPTION ?? "true").trim().toLowerCase() !== "false";
}

function isExemptPath(pathname: string): boolean {
  return (
    pathname === "/api/health" ||
    pathname === "/api/openapi.json" ||
    pathname.startsWith("/api/docs") ||
    pathname.startsWith("/docs") ||
    pathname === "/api/documents/public" ||
    pathname.startsWith("/api/documents/public/")
  );
}

let serverPrivateKeyPromise: Promise<webcrypto.CryptoKey> | null = null;

async function getServerPrivateKey(): Promise<webcrypto.CryptoKey> {
  if (serverPrivateKeyPromise) return serverPrivateKeyPromise;

  serverPrivateKeyPromise = (async () => {
    const rawPriv = (process.env.PAYLOAD_PRIVATE_KEY ?? "").trim();
    if (!rawPriv) {
      throw new Error(
        "PAYLOAD_PRIVATE_KEY belum dikonfigurasi. Jalankan `bun run crypto:keygen -- --ensure-env` atau set PAYLOAD_ENCRYPTION=false."
      );
    }
    return subtle.importKey(
      "pkcs8",
      new Uint8Array(Buffer.from(rawPriv, "base64url")),
      { name: "ECDH", namedCurve: "P-256" },
      false,
      ["deriveBits"]
    );
  })();

  serverPrivateKeyPromise.catch(() => {
    serverPrivateKeyPromise = null;
  });
  return serverPrivateKeyPromise;
}

async function deriveDirectionKey(
  hkdfBase: webcrypto.CryptoKey,
  salt: Uint8Array,
  direction: "req" | "res",
  epkB64: string
): Promise<webcrypto.CryptoKey> {
  return subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt,
      info: encoder.encode(`sita-rpc-${direction}-v${RPC_VERSION}|${epkB64}`),
    },
    hkdfBase,
    { name: "AES-GCM", length: 256 },
    false,
    direction === "req" ? ["decrypt"] : ["encrypt"]
  );
}

type Dispatcher = (req: Request) => Promise<Response>;
let dispatcher: Dispatcher | null = null;

/** Didaftarkan dari app.ts agar gateway bisa men-dispatch request ke route Hono asli secara in-process */
export function setRpcDispatcher(fn: Dispatcher): void {
  dispatcher = fn;
}

/**
 * Middleware penjaga: saat mode enkripsi aktif, seluruh akses langsung ke /api/* (selain gateway & health/docs)
 * ditolak agar tidak ada pertukaran data yang terbaca di jaringan.
 */
export const payloadEncryptionMiddleware = createMiddleware(async (c, next) => {
  if (!isPayloadEncryptionEnabled()) {
    await next();
    return;
  }

  const pathname = new URL(c.req.url).pathname;
  if (c.req.method.toUpperCase() === "OPTIONS" || isExemptPath(pathname) || pathname === RPC_PATH) {
    await next();
    return;
  }

  if (c.req.header(INTERNAL_DISPATCH_HEADER) === INTERNAL_DISPATCH_TOKEN) {
    await next();
    return;
  }

  return c.json(
    {
      error: "Akses API langsung dinonaktifkan. Seluruh request wajib melalui tunnel terenkripsi POST /api/_rpc.",
      code: "RPC_TUNNEL_REQUIRED",
    },
    403
  );
});

interface InnerRpcRequest {
  v: number;
  ts: number;
  m: string;
  p: string;
  h?: Record<string, string>;
  b?: string | null; // base64 standar dari body mentah
}

/** Handler gateway POST /api/_rpc */
export async function rpcGatewayHandler(c: Context): Promise<Response> {
  if (!isPayloadEncryptionEnabled()) {
    return c.json({ error: "Mode enkripsi payload sedang nonaktif (PAYLOAD_ENCRYPTION=false)" }, 404);
  }
  if (!dispatcher) {
    return c.json({ error: "RPC dispatcher belum terdaftar" }, 500);
  }

  const csrfErr = enforceCsrfHeader(c);
  if (csrfErr) return csrfErr;

  const contentType = (c.req.header("Content-Type") ?? "").toLowerCase();
  if (!contentType.startsWith("application/octet-stream")) {
    return c.json({ error: "Gateway hanya menerima paket biner terenkripsi" }, 415);
  }

  const declaredLen = Number(c.req.header("Content-Length") ?? "0");
  if (declaredLen > MAX_RPC_BODY_BYTES) {
    return c.json({ error: "Ukuran paket terlalu besar" }, 413);
  }

  const packet = new Uint8Array(await c.req.arrayBuffer());
  if (packet.byteLength > MAX_RPC_BODY_BYTES) {
    return c.json({ error: "Ukuran paket terlalu besar" }, 413);
  }
  if (packet.byteLength < EPK_LEN + IV_LEN + GCM_TAG_LEN) {
    return c.json({ error: "Paket terenkripsi tidak valid" }, 400);
  }

  const epk = packet.subarray(0, EPK_LEN);
  const reqIv = packet.subarray(EPK_LEN, EPK_LEN + IV_LEN);
  const reqCt = packet.subarray(EPK_LEN + IV_LEN);
  if (epk[0] !== 0x04) {
    return c.json({ error: "Paket terenkripsi tidak valid" }, 400);
  }
  const epkB64 = Buffer.from(epk).toString("base64url");

  if (seenEphemeralKeys.has(epkB64)) {
    return c.json({ error: "Terdeteksi percobaan replay paket terenkripsi" }, 400);
  }

  let hkdfBase: webcrypto.CryptoKey;
  let inner: InnerRpcRequest;
  try {
    const clientEphPub = await subtle.importKey("raw", epk, { name: "ECDH", namedCurve: "P-256" }, false, []);
    const serverPriv = await getServerPrivateKey();
    const sharedBits = await subtle.deriveBits({ name: "ECDH", public: clientEphPub }, serverPriv, 256);
    hkdfBase = await subtle.importKey("raw", sharedBits, "HKDF", false, ["deriveKey"]);

    const reqKey = await deriveDirectionKey(hkdfBase, reqIv, "req", epkB64);
    const plainBuf = await subtle.decrypt(
      {
        name: "AES-GCM",
        iv: reqIv,
        additionalData: encoder.encode(`SITA-RPC-REQ|v${RPC_VERSION}`),
        tagLength: 128,
      },
      reqKey,
      reqCt
    );
    inner = JSON.parse(decoder.decode(plainBuf)) as InnerRpcRequest;
  } catch (err: any) {
    if (String(err?.message ?? "").includes("PAYLOAD_PRIVATE_KEY")) {
      console.error(`❌ [RPC] ${err.message}`);
      return c.json({ error: "Konfigurasi kunci enkripsi server belum lengkap" }, 500);
    }
    return c.json({ error: "Gagal membuka paket terenkripsi" }, 400);
  }

  // Validasi isi paket internal
  const now = Date.now();
  if (
    !inner ||
    inner.v !== RPC_VERSION ||
    typeof inner.ts !== "number" ||
    typeof inner.m !== "string" ||
    typeof inner.p !== "string"
  ) {
    return c.json({ error: "Struktur paket RPC tidak valid" }, 400);
  }
  if (Math.abs(now - inner.ts) > MAX_CLOCK_SKEW_MS) {
    return c.json({ error: "Timestamp paket di luar batas waktu wajar (cek jam perangkat)" }, 400);
  }
  seenEphemeralKeys.set(epkB64, now + MAX_CLOCK_SKEW_MS * 2);

  const method = inner.m.toUpperCase();
  if (!ALLOWED_METHODS.has(method)) {
    return c.json({ error: "Method tidak diizinkan" }, 400);
  }
  if (inner.p.length > 2048 || !inner.p.startsWith("/api/")) {
    return c.json({ error: "Path tujuan tidak valid" }, 400);
  }

  const targetUrl = new URL(inner.p, c.req.url);
  if (
    !targetUrl.pathname.startsWith("/api/") ||
    targetUrl.pathname === RPC_PATH ||
    targetUrl.pathname.startsWith(`${RPC_PATH}/`)
  ) {
    return c.json({ error: "Path tujuan tidak valid" }, 400);
  }

  // Susun request internal: header klien terbatas (whitelist) + header transport asli dari koneksi luar
  const innerHeaders = new Headers();
  for (const name of INNER_CLIENT_HEADERS) {
    const v = inner.h?.[name];
    if (typeof v === "string" && v.length < 512) innerHeaders.set(name, v);
  }
  for (const name of OUTER_TRANSPORT_HEADERS) {
    const v = c.req.header(name);
    if (v) innerHeaders.set(name, v);
  }
  innerHeaders.set("X-Requested-With", "SITA-Client");
  innerHeaders.set(INTERNAL_DISPATCH_HEADER, INTERNAL_DISPATCH_TOKEN);

  const hasBody = method !== "GET" && typeof inner.b === "string" && inner.b.length > 0;
  const innerReq = new Request(targetUrl, {
    method,
    headers: innerHeaders,
    body: hasBody ? Buffer.from(inner.b!, "base64") : undefined,
  });

  const innerRes = await dispatcher(innerReq);
  const resBytes = new Uint8Array(await innerRes.arrayBuffer());

  const tunneledHeaders: Record<string, string> = {};
  for (const name of RESPONSE_HEADERS_TO_TUNNEL) {
    const v = innerRes.headers.get(name);
    if (v) tunneledHeaders[name] = v;
  }

  const resPlain = JSON.stringify({
    v: RPC_VERSION,
    s: innerRes.status,
    h: tunneledHeaders,
    b: resBytes.byteLength > 0 ? Buffer.from(resBytes).toString("base64") : null,
  });

  const resIv = randomBytes(IV_LEN);
  const resKey = await deriveDirectionKey(hkdfBase, resIv, "res", epkB64);
  const resCt = new Uint8Array(
    await subtle.encrypt(
      {
        name: "AES-GCM",
        iv: resIv,
        additionalData: encoder.encode(`SITA-RPC-RES|v${RPC_VERSION}`),
        tagLength: 128,
      },
      resKey,
      encoder.encode(resPlain)
    )
  );

  const outBody = new Uint8Array(IV_LEN + resCt.byteLength);
  outBody.set(resIv, 0);
  outBody.set(resCt, IV_LEN);

  const outHeaders = new Headers({
    "Content-Type": "application/octet-stream",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });

  // Cookie sesi HttpOnly tetap harus dipasang browser, jadi Set-Cookie diteruskan di lapisan luar
  const setCookies: string[] = (innerRes.headers as any).getSetCookie?.() ?? [];
  for (const sc of setCookies) outHeaders.append("Set-Cookie", sc);

  // Status luar selalu 200 agar status HTTP asli (401/403/404) tidak terbaca dari luar
  return new Response(outBody, { status: 200, headers: outHeaders });
}
