import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { sign, verify } from "hono/jwt";
import { eq } from "drizzle-orm";
import { db, schema as s } from "../db";
import { rolesOf, type Env, type RoleCode, type SessionUser } from "../lib";
import { isTrustedOrigin } from "./rateLimit";

const WEAK_SECRETS = new Set(["", "dev-secret-change-me", "secret", "changeme"]);

function resolveJwtSecret(): string {
  const configured = (process.env.JWT_SECRET ?? "").trim();
  const isWeak = WEAK_SECRETS.has(configured) || configured.length < 32;

  if (isWeak) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        "FATAL: JWT_SECRET wajib dikonfigurasi minimal 32 karakter acak pada mode production."
      );
    }
    const ephemeral = randomBytes(32).toString("hex");
    console.warn(
      "⚠️ [Security] JWT_SECRET kosong atau kurang dari 32 karakter. Menggunakan kunci acak sementara untuk sesi proses ini."
    );
    return ephemeral;
  }
  return configured;
}

export const JWT_SECRET = resolveJwtSecret();
const REFRESH_SECRET = createHmac("sha256", JWT_SECRET).update("sita-refresh-token-v2").digest("hex");

export const ACCESS_COOKIE_NAME = "sita_access";
export const REFRESH_COOKIE_NAME = "sita_refresh";
export const ACCESS_TTL_SECONDS = 15 * 60; // 15 menit
export const REFRESH_TTL_SECONDS = 8 * 60 * 60; // 8 jam

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// Penyimpanan pencabutan JTI & sesi refresh aktif untuk rotasi token
const revokedAccessJtis = new Map<string, number>();
const activeRefreshSessions = new Map<
  string,
  { userId: string; role: RoleCode; expiresAt: number }
>();

setInterval(() => {
  const nowSec = Math.floor(Date.now() / 1000);
  for (const [jti, exp] of revokedAccessJtis) {
    if (exp <= nowSec) revokedAccessJtis.delete(jti);
  }
  for (const [jti, sess] of activeRefreshSessions) {
    if (sess.expiresAt <= nowSec) activeRefreshSessions.delete(jti);
  }
}, 5 * 60 * 1000).unref?.();

function isSecureRequest(c: Context): boolean {
  const forwardedProto = c.req.header("x-forwarded-proto");
  if (forwardedProto) {
    return forwardedProto.split(",")[0]?.trim().toLowerCase() === "https";
  }
  try {
    return new URL(c.req.url).protocol === "https:";
  } catch {
    return process.env.NODE_ENV === "production";
  }
}

export function revokeAccessToken(jti?: string, exp?: number): void {
  if (!jti) return;
  const expiry = exp ?? Math.floor(Date.now() / 1000) + ACCESS_TTL_SECONDS;
  revokedAccessJtis.set(jti, expiry);
}

export async function issueSessionTokens(
  c: Context,
  user: { id: string; name: string; role: RoleCode }
): Promise<{ expiresAt: number }> {
  const nowSec = Math.floor(Date.now() / 1000);
  const accessExp = nowSec + ACCESS_TTL_SECONDS;
  const refreshExp = nowSec + REFRESH_TTL_SECONDS;
  const accessJti = randomUUID();
  const refreshJti = randomUUID();

  const accessToken = await sign(
    {
      sub: user.id,
      name: user.name,
      role: user.role,
      jti: accessJti,
      exp: accessExp,
    },
    JWT_SECRET,
    "HS256"
  );

  const refreshToken = await sign(
    {
      sub: user.id,
      role: user.role,
      jti: refreshJti,
      type: "refresh",
      exp: refreshExp,
    },
    REFRESH_SECRET,
    "HS256"
  );

  activeRefreshSessions.set(refreshJti, {
    userId: user.id,
    role: user.role,
    expiresAt: refreshExp,
  });

  const secure = isSecureRequest(c);

  setCookie(c, ACCESS_COOKIE_NAME, accessToken, {
    httpOnly: true,
    secure,
    sameSite: "Lax",
    path: "/",
    maxAge: ACCESS_TTL_SECONDS,
  });

  setCookie(c, REFRESH_COOKIE_NAME, refreshToken, {
    httpOnly: true,
    secure,
    sameSite: "Lax",
    // Harus mencakup /api/_rpc agar refresh token tetap terkirim pada mode tunnel biner.
    path: "/api",
    maxAge: REFRESH_TTL_SECONDS,
  });

  return { expiresAt: accessExp * 1000 };
}

export async function rotateRefreshSession(
  c: Context
): Promise<{ userId: string; role: RoleCode } | null> {
  const rawRefresh = getCookie(c, REFRESH_COOKIE_NAME);
  if (!rawRefresh) return null;

  try {
    const payload = (await verify(rawRefresh, REFRESH_SECRET, "HS256")) as unknown as {
      sub: string;
      role: RoleCode;
      jti: string;
      type?: string;
    };
    if (payload.type !== "refresh" || !payload.jti) return null;

    const session = activeRefreshSessions.get(payload.jti);
    if (!session || session.userId !== payload.sub) {
      return null;
    }

    // Hapus token refresh lama (single-use rotation)
    activeRefreshSessions.delete(payload.jti);
    return { userId: session.userId, role: session.role };
  } catch {
    return null;
  }
}

export async function clearSessionCookies(c: Context): Promise<string | null> {
  let userId: string | null = null;
  const rawAccess = getCookie(c, ACCESS_COOKIE_NAME);
  if (rawAccess) {
    try {
      const payload = (await verify(rawAccess, JWT_SECRET, "HS256")) as unknown as SessionUser;
      userId = payload.sub ?? null;
      revokeAccessToken(payload.jti, payload.exp);
    } catch {
      // Abaikan jika access token sudah kadaluarsa
    }
  }

  const rawRefresh = getCookie(c, REFRESH_COOKIE_NAME);
  if (rawRefresh) {
    try {
      const payload = (await verify(rawRefresh, REFRESH_SECRET, "HS256")) as unknown as {
        sub?: string;
        jti?: string;
      };
      if (!userId && payload.sub) userId = payload.sub;
      if (payload.jti) activeRefreshSessions.delete(payload.jti);
    } catch {
      // Abaikan jika token sudah kadaluarsa
    }
  }

  const secure = isSecureRequest(c);
  deleteCookie(c, ACCESS_COOKIE_NAME, { path: "/", secure });
  deleteCookie(c, REFRESH_COOKIE_NAME, { path: "/api", secure });
  // Bersihkan cookie refresh lama yang masih memakai path sempit /api/auth.
  deleteCookie(c, REFRESH_COOKIE_NAME, { path: "/api/auth", secure });
  return userId;
}

export function enforceCsrfHeader(c: Context): Response | null {
  if (SAFE_METHODS.has(c.req.method.toUpperCase())) return null;

  const xrw = c.req.header("X-Requested-With");
  if (xrw !== "SITA-Client") {
    return c.json({ error: "Permintaan ditolak: header keamanan CSRF tidak valid" }, 403);
  }

  const origin = c.req.header("Origin");
  if (origin && !isTrustedOrigin(c, origin)) {
    return c.json({ error: "Permintaan ditolak: origin tidak diizinkan" }, 403);
  }
  return null;
}

/**
 * Middleware Autentikasi Terproteksi (Security Level 2):
 * - Membaca sesi dari HttpOnly Cookie (atau Authorization: Bearer)
 * - Mengabaikan sepenuhnya header X-User-Role dari klien
 * - Memeriksa pencabutan JTI, status aktif akun, dan kepemilikan peran otoritatif di database
 * - Memvalidasi header anti-CSRF pada mutasi berbasis cookie
 */
export const authenticate = createMiddleware<Env>(async (c, next) => {
  const cookieToken = getCookie(c, ACCESS_COOKIE_NAME);
  const bearerHeader = c.req.header("Authorization");
  const bearerToken = bearerHeader?.startsWith("Bearer ") ? bearerHeader.slice(7).trim() : null;

  const rawToken = cookieToken || bearerToken;
  const authSource: "cookie" | "bearer" = cookieToken ? "cookie" : "bearer";

  if (!rawToken) {
    return c.json({ error: "Belum login" }, 401);
  }

  if (authSource === "cookie") {
    const csrfErr = enforceCsrfHeader(c);
    if (csrfErr) return csrfErr;
  }

  try {
    const payload = (await verify(rawToken, JWT_SECRET, "HS256")) as unknown as SessionUser;

    if (payload.jti && revokedAccessJtis.has(payload.jti)) {
      return c.json({ error: "Sesi telah berakhir, silakan login kembali" }, 401);
    }

    const dbUser = await db.query.users.findFirst({
      where: eq(s.users.id, payload.sub),
    });
    if (!dbUser || !dbUser.active) {
      return c.json({ error: "Akun tidak aktif atau tidak ditemukan" }, 401);
    }

    const assignedRoles = await rolesOf(dbUser.id);
    if (!assignedRoles.includes(payload.role) && !assignedRoles.includes("ADMIN_TI")) {
      return c.json({ error: "Peran sesi tidak lagi valid untuk akun ini" }, 403);
    }

    c.set("user", {
      sub: dbUser.id,
      name: dbUser.name,
      role: payload.role,
      jti: payload.jti,
      exp: payload.exp,
      authSource,
    });
  } catch {
    return c.json({ error: "Token sesi tidak valid atau telah kedaluwarsa" }, 401);
  }

  await next();
});

/** RBAC otoritatif berdasarkan peran yang telah terverifikasi di database. */
export const requireRole = (...roles: RoleCode[]) =>
  createMiddleware<Env>(async (c, next) => {
    const role = c.get("user").role;
    if (role !== "ADMIN_TI" && !roles.includes(role)) {
      return c.json({ error: "Akses ditolak untuk peran ini" }, 403);
    }
    await next();
  });
