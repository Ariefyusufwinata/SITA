/**
 * Verifikasi end-to-end mode PAYLOAD_ENCRYPTION (ON/OFF) serta round-trip
 * body JSON, multipart, cookie, dan status HTTP melalui tunnel /api/_rpc.
 *
 * Jalankan dari root proyek: `bun run crypto:verify`
 * (butuh PAYLOAD_PRIVATE_KEY & VITE_PAYLOAD_PUBLIC_KEY di .env; lihat crypto:keygen)
 */
import { equal, ok } from "node:assert/strict";

const realFetch = globalThis.fetch;
const calls: string[] = [];
let rawSetCookies: string[] = [];
let testCookie = "";

type AppFetch = (req: Request) => Promise<Response> | Response;

function patchFetchFor(appFetch: AppFetch) {
  globalThis.fetch = (async (input: any, init?: any) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    if (url !== "/api/_rpc") return realFetch(input, init);
    const req = new Request("http://localhost/api/_rpc", init);
    if (testCookie) req.headers.set("Cookie", testCookie);
    const raw = await appFetch(req);
    rawSetCookies = raw.headers.getSetCookie();
    return raw;
  }) as typeof fetch;
}

process.env.PAYLOAD_ENCRYPTION = "true";
process.env.VITE_PAYLOAD_ENCRYPTION = "true";

// Impor relatif agar instance modul middleware sama dengan yang dipakai app.
const { default: app } = await import("../../../api/src/app");
const { setRpcDispatcher, payloadEncryptionMiddleware, rpcGatewayHandler } = await import(
  "../../../api/src/middleware/payloadCrypto"
);
const { tunnelFetch, isPayloadEncryptionEnabled } = await import("../lib/payloadCrypto");

const direct = (path: string, init?: RequestInit) =>
  app.fetch(new Request(`http://localhost${path}`, init));

// ---------- MODE ON ----------
setRpcDispatcher(async (req) => app.fetch(req));
patchFetchFor((req) => app.fetch(req));

ok(isPayloadEncryptionEnabled(), "toggle client harus ON");
const health = await tunnelFetch("/api/health");
equal(health.status, 200);
equal(JSON.stringify(await health.json()), JSON.stringify({ ok: true }));

const missing = await tunnelFetch("/api/tidak-ada");
equal(missing.status, 404, "status HTTP asli harus tetap terbawa");

const blocked = await direct("/api/auth/me");
equal(blocked.status, 403, "akses langsung /api/* harus diblokir saat ON");
equal((await blocked.json()).code, "RPC_TUNNEL_REQUIRED");

equal((await direct("/api/health")).status, 200, "health tetap boleh diakses langsung");
ok(calls.includes("/api/_rpc"), "lalu lintas klien harus lewat /api/_rpc");

// ---------- MODE OFF ----------
process.env.PAYLOAD_ENCRYPTION = "false";
process.env.VITE_PAYLOAD_ENCRYPTION = "false";
equal(isPayloadEncryptionEnabled(), false, "toggle client harus OFF");
equal((await direct("/api/health")).status, 200, "mode OFF: health langsung");
equal((await direct("/api/auth/me")).status, 401, "mode OFF: route asli dapat diakses");
const offRpc = await direct("/api/_rpc", {
  method: "POST",
  headers: { "Content-Type": "application/octet-stream", "X-Requested-With": "SITA-Client" },
  body: new Uint8Array(4),
});
equal(offRpc.status, 404, "mode OFF: gateway harus nonaktif");

// ---------- BODY & COOKIE (mini app) ----------
process.env.PAYLOAD_ENCRYPTION = "true";
process.env.VITE_PAYLOAD_ENCRYPTION = "true";
const { Hono } = await import("hono");
const { setCookie } = await import("hono/cookie");

const mini = new Hono()
  .use("/api/*", payloadEncryptionMiddleware)
  .post("/api/_rpc", rpcGatewayHandler)
  .post("/api/login", (c) => {
    setCookie(c, "sita_refresh", "token-abc", { httpOnly: true, sameSite: "Lax", path: "/api" });
    return c.json({ ok: true });
  })
  .get("/api/whoami", (c) => c.json({ cookie: c.req.header("cookie") ?? null }))
  .post("/api/echo", async (c) => {
    const raw = await c.req.arrayBuffer();
    return c.json({
      method: c.req.method,
      query: c.req.query(),
      contentType: c.req.header("content-type") ?? null,
      bodyBase64: Buffer.from(raw).toString("base64"),
    });
  });

setRpcDispatcher(async (req) => mini.fetch(req));
patchFetchFor((req) => mini.fetch(req));

const jsonRes = await tunnelFetch("/api/echo?nim=123", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ hello: "world" }),
});
const jsonBody = (await jsonRes.json()) as any;
equal(jsonBody.method, "POST");
equal(jsonBody.query.nim, "123");
ok(jsonBody.contentType.includes("application/json"));
equal(Buffer.from(jsonBody.bodyBase64, "base64").toString("utf8"), JSON.stringify({ hello: "world" }));

const form = new FormData();
form.append("title", "Berkas Uji");
form.append("file", new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46])], { type: "application/pdf" }), "uji.pdf");
const formRes = await tunnelFetch("/api/echo", { method: "POST", body: form });
const formBody = (await formRes.json()) as any;
ok(formBody.contentType.startsWith("multipart/form-data; boundary="));
const multipart = Buffer.from(formBody.bodyBase64, "base64").toString("latin1");
ok(multipart.includes('name="title"') && multipart.includes("Berkas Uji"));
ok(multipart.includes('filename="uji.pdf"'));

const login = await tunnelFetch("/api/login", { method: "POST" });
equal(login.status, 200);
equal(rawSetCookies.length, 1);
ok(rawSetCookies[0]!.includes("sita_refresh=token-abc"));
ok(/Path=\/api(;|$)/i.test(rawSetCookies[0]!), "cookie refresh harus mencakup /api/_rpc");

testCookie = "sita_refresh=token-abc";
const whoami = await tunnelFetch("/api/whoami");
equal(((await whoami.json()) as any).cookie, "sita_refresh=token-abc");

console.log("✅ Semua verifikasi PAYLOAD_ENCRYPTION (ON/OFF, body, cookie, status) lulus");
