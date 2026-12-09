/**
 * SITA Opaque Binary RPC Tunnel — sisi browser.
 *
 * Saat PAYLOAD_ENCRYPTION aktif, SELURUH request /api/* tidak lagi mengirim
 * endpoint asli, query, maupun JSON di jaringan. Semuanya dibungkus menjadi satu
 * paket biner terenkripsi dan dikirim ke endpoint tunggal POST /api/_rpc.
 *
 * Format (harus identik dengan middleware API):
 *   Request  : [65 byte epk P-256][12 byte IV][AES-256-GCM ciphertext + tag]
 *   Response : [12 byte IV][AES-256-GCM ciphertext + tag]
 *
 * Isi permintaan (plaintext JSON): { v, ts, m, p, h, b }
 *   v = versi protokol, ts = timestamp, m = method, p = path + query,
 *   h = header klien terpilih, b = body mentah (base64 standar) / null
 *
 * Isi respons (plaintext JSON): { v, s, h, b }
 *   s = status HTTP asli, h = header terpilih, b = body (base64 standar) / null
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const RPC_ENDPOINT = "/api/_rpc";
const RPC_VERSION = 3;
const EPK_LEN = 65;
const IV_LEN = 12;

export interface InnerRpcResponse {
  v: number;
  s: number;
  h: Record<string, string>;
  b: string | null;
}

/** Toggle build-time dari Vite (`__SITA_PAYLOAD_ENCRYPTION__`), fallback ke env Vite. */
export function isPayloadEncryptionEnabled(): boolean {
  if (typeof __SITA_PAYLOAD_ENCRYPTION__ !== "undefined") {
    return Boolean(__SITA_PAYLOAD_ENCRYPTION__);
  }
  const raw = import.meta.env?.VITE_PAYLOAD_ENCRYPTION ?? "true";
  return String(raw).trim().toLowerCase() !== "false";
}

export function isCryptoExemptPath(pathname: string): boolean {
  return (
    pathname === "/api/health" ||
    pathname === "/api/openapi.json" ||
    pathname.startsWith("/api/docs") ||
    pathname.startsWith("/docs")
  );
}

function pinnedServerPublicKeyB64(): string {
  if (typeof __SITA_PAYLOAD_PUBLIC_KEY__ !== "undefined" && __SITA_PAYLOAD_PUBLIC_KEY__) {
    return __SITA_PAYLOAD_PUBLIC_KEY__.trim();
  }
  return (import.meta.env?.VITE_PAYLOAD_PUBLIC_KEY ?? "").trim();
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunk) {
    const slice = bytes.subarray(i, i + chunk);
    binary += String.fromCharCode.apply(null, slice as unknown as number[]);
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toBase64Url(bytes: Uint8Array): string {
  return toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(b64u: string): Uint8Array {
  const padded = b64u.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64u.length + 3) % 4);
  return fromBase64(padded);
}

function resolveInnerPath(input: RequestInfo | URL): string {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  try {
    const base = typeof window !== "undefined" ? window.location.origin : "http://localhost:3000";
    const url = new URL(raw, base);
    return `${url.pathname}${url.search}`;
  } catch {
    return raw.startsWith("/") ? raw : "/";
  }
}

interface SerializedInnerRequest {
  body: Uint8Array | null;
  contentType: string | null;
  accept: string | null;
}

/** Normalisasi body (string, FormData/multipart, Blob, URLSearchParams, dsb) menjadi byte mentah. */
async function serializeInnerRequest(
  input: RequestInfo | URL,
  init: RequestInit,
  method: string
): Promise<SerializedInnerRequest> {
  const baseRequest = typeof Request !== "undefined" && input instanceof Request ? input : null;
  const headers = new Headers(baseRequest ? baseRequest.headers : undefined);
  if (init.headers) {
    new Headers(init.headers).forEach((value, key) => headers.set(key, value));
  }

  if (method === "GET" || method === "HEAD") {
    return {
      body: null,
      contentType: headers.get("content-type"),
      accept: headers.get("accept"),
    };
  }

  let normalized: Request;
  if (init.body !== undefined && init.body !== null) {
    normalized = new Request("http://sita.local", { method, headers, body: init.body });
  } else if (baseRequest) {
    normalized = new Request("http://sita.local", {
      method,
      headers,
      body: await baseRequest.clone().arrayBuffer(),
    });
  } else {
    normalized = new Request("http://sita.local", { method, headers });
  }

  // Baca header hasil normalisasi SEBELUM body dikonsumsi (Bun dapat membuang
  // content-type otomatis seperti boundary multipart setelah arrayBuffer()).
  const contentType = normalized.headers.get("content-type");
  const accept = normalized.headers.get("accept");
  const buffer = await normalized.arrayBuffer();
  return {
    body: buffer.byteLength > 0 ? new Uint8Array(buffer) : null,
    contentType,
    accept,
  };
}

function deriveDirectionKey(
  hkdfBase: CryptoKey,
  salt: Uint8Array,
  direction: "req" | "res",
  epkB64: string
): Promise<CryptoKey> {
  return globalThis.crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: salt as BufferSource,
      info: encoder.encode(`sita-rpc-${direction}-v${RPC_VERSION}|${epkB64}`),
    },
    hkdfBase,
    { name: "AES-GCM", length: 256 },
    false,
    direction === "req" ? ["encrypt"] : ["decrypt"]
  );
}

/**
 * Mengirim satu request melalui tunnel biner terenkripsi.
 * Kunci ephemeral ECDH hanya hidup di dalam pemanggilan fungsi ini (per request).
 */
export async function tunnelFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const subtle = globalThis.crypto.subtle;
  const method = (init.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  const innerPath = resolveInnerPath(input);

  const serverPubB64 = pinnedServerPublicKeyB64();
  if (!serverPubB64) {
    throw new Error(
      "VITE_PAYLOAD_PUBLIC_KEY belum dikonfigurasi. Jalankan `bun run crypto:keygen -- --ensure-env` lalu restart dev server."
    );
  }

  const serverPubKey = await subtle.importKey(
    "raw",
    fromBase64Url(serverPubB64) as BufferSource,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );

  // Pasangan kunci ephemeral sekali-pakai (non-extractable, langsung dibuang setelah request).
  const ephemeralKp = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, [
    "deriveBits",
  ]);
  const rawEphPub = new Uint8Array(await subtle.exportKey("raw", ephemeralKp.publicKey));
  const epkB64 = toBase64Url(rawEphPub);

  const sharedBits = await subtle.deriveBits(
    { name: "ECDH", public: serverPubKey },
    ephemeralKp.privateKey,
    256
  );
  const hkdfBase = await subtle.importKey("raw", sharedBits, "HKDF", false, ["deriveKey"]);

  // Susun payload internal { v, ts, m, p, h, b }
  const serialized = await serializeInnerRequest(input, init, method);
  const headers: Record<string, string> = {};
  if (serialized.contentType) headers["content-type"] = serialized.contentType;
  if (serialized.accept) headers["accept"] = serialized.accept;

  const inner = {
    v: RPC_VERSION,
    ts: Date.now(),
    m: method,
    p: innerPath,
    h: headers,
    b: serialized.body ? toBase64(serialized.body) : null,
  };

  // Enkripsi request: [epk 65][iv 12][AES-GCM ciphertext + tag]
  const reqIv = globalThis.crypto.getRandomValues(new Uint8Array(IV_LEN));
  const reqKey = await deriveDirectionKey(hkdfBase, reqIv, "req", epkB64);
  const reqCt = new Uint8Array(
    await subtle.encrypt(
      {
        name: "AES-GCM",
        iv: reqIv as BufferSource,
        additionalData: encoder.encode(`SITA-RPC-REQ|v${RPC_VERSION}`),
        tagLength: 128,
      },
      reqKey,
      encoder.encode(JSON.stringify(inner))
    )
  );

  const packet = new Uint8Array(EPK_LEN + IV_LEN + reqCt.byteLength);
  packet.set(rawEphPub, 0);
  packet.set(reqIv, EPK_LEN);
  packet.set(reqCt, EPK_LEN + IV_LEN);

  const outerHeaders = new Headers({
    "Content-Type": "application/octet-stream",
    "X-Requested-With": "SITA-Client",
  });

  const rawRes = await fetch(RPC_ENDPOINT, {
    method: "POST",
    credentials: "include",
    headers: outerHeaders,
    body: packet,
    signal: init.signal,
    keepalive: init.keepalive,
  });

  // Error di lapisan gateway (bukan respons route asli) tetap berbentuk JSON biasa.
  if (!rawRes.ok) {
    return rawRes;
  }

  const resPacket = new Uint8Array(await rawRes.arrayBuffer());
  if (resPacket.byteLength < IV_LEN + 16) {
    throw new Error("Paket respons terenkripsi tidak valid atau terpotong");
  }

  const resIv = resPacket.subarray(0, IV_LEN);
  const resCt = resPacket.subarray(IV_LEN);
  const resKey = await deriveDirectionKey(hkdfBase, resIv, "res", epkB64);

  let innerRes: InnerRpcResponse;
  try {
    const plainBuf = await subtle.decrypt(
      {
        name: "AES-GCM",
        iv: resIv as BufferSource,
        additionalData: encoder.encode(`SITA-RPC-RES|v${RPC_VERSION}`),
        tagLength: 128,
      },
      resKey,
      resCt as BufferSource
    );
    innerRes = JSON.parse(decoder.decode(plainBuf)) as InnerRpcResponse;
  } catch {
    throw new Error("Gagal membuka paket respons terenkripsi");
  }

  if (!innerRes || innerRes.v !== RPC_VERSION || typeof innerRes.s !== "number") {
    throw new Error("Struktur paket respons RPC tidak valid");
  }

  const responseHeaders = new Headers();
  for (const [name, value] of Object.entries(innerRes.h ?? {})) {
    if (typeof value === "string") responseHeaders.set(name, value);
  }

  const responseBody = innerRes.b ? fromBase64(innerRes.b) : null;
  const canHaveBody = innerRes.s !== 204 && innerRes.s !== 205 && innerRes.s !== 304;

  return new Response(canHaveBody ? (responseBody as BodyInit | null) : null, {
    status: innerRes.s,
    headers: responseHeaders,
  });
}
