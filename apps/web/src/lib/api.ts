import { hc } from "hono/client";
import type { ROLE_CODES } from "@sita/shared";
import type { AppType } from "@sita/api/app";
import { isCryptoExemptPath, isPayloadEncryptionEnabled, tunnelFetch } from "./payloadCrypto";

export type RoleCode = (typeof ROLE_CODES)[number];

export interface SessionProfile {
  id: string;
  name: string;
  email?: string;
  username?: string | null;
  role: RoleCode;
  roles: RoleCode[];
  totpEnabled?: boolean;
  authenticatorEnabled?: boolean;
  nim?: string | null;
  nip?: string | null;
}

export interface TotpSetupPayload {
  qrDataUrl: string;
  secret: string;
  otpauthUrl: string;
  issuer: string;
  accountLabel: string;
}

function clearLegacyLocalStorage() {
  try {
    localStorage.removeItem("sita_token");
    localStorage.removeItem("sita_role");
    localStorage.removeItem("sita_role_active");
  } catch {
    // Abaikan jika akses storage dibatasi browser
  }
}
clearLegacyLocalStorage();

let memoryUser: SessionProfile | null = null;
let sessionCheckPromise: Promise<SessionProfile | null> | null = null;
let refreshInFlight: Promise<boolean> | null = null;

function resolvePathname(input: RequestInfo | URL): string {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  try {
    const base = typeof window !== "undefined" ? window.location.origin : "http://localhost:3000";
    return new URL(raw, base).pathname;
  } catch {
    return raw.split("?")[0] || "/";
  }
}

/**
 * Fetch internal yang sadar mode enkripsi:
 * - PAYLOAD_ENCRYPTION=true  → seluruh /api/* dikirim lewat tunnel biner POST /api/_rpc
 * - PAYLOAD_ENCRYPTION=false → request JSON biasa ke endpoint asli (mode debug)
 */
async function performSecureFetch(input: RequestInfo | URL, init: RequestInit): Promise<Response> {
  const pathname = resolvePathname(input);
  const useTunnel =
    isPayloadEncryptionEnabled() && pathname.startsWith("/api/") && !isCryptoExemptPath(pathname);

  if (useTunnel) {
    return tunnelFetch(input, init);
  }

  const headers = new Headers(input instanceof Request ? input.headers : undefined);
  if (init.headers) {
    new Headers(init.headers).forEach((value, key) => headers.set(key, value));
  }
  // Header anti-CSRF tetap wajib pada mode plain JSON maupun tunnel.
  headers.set("X-Requested-With", "SITA-Client");

  return fetch(input, { ...init, credentials: "include", headers });
}

async function tryRefreshSession(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    try {
      const res = await performSecureFetch("/api/auth/refresh", { method: "POST" });
      if (!res.ok) return false;
      const data = (await res.json().catch(() => null)) as { user?: SessionProfile } | null;
      if (data?.user) {
        memoryUser = data.user;
      }
      return true;
    } catch {
      return false;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

/**
 * Wrapper fetch standar SITA (Security Level 2 + Opaque Binary RPC Tunnel):
 * - Mode ON : seluruh /api/* dibungkus ECIES + AES-256-GCM ke POST /api/_rpc
 * - Mode OFF: request JSON biasa ke endpoint asli (debug)
 * - Mengirimkan HttpOnly cookie otomatis + header anti-CSRF
 * - Otomatis merotasi refresh token ketika access token 15 menit kedaluwarsa
 */
export async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const pathname = resolvePathname(input);
  const isAuthBypass =
    pathname === "/api/auth/login" ||
    pathname === "/api/auth/dev-login" ||
    pathname === "/api/auth/refresh" ||
    pathname === "/api/auth/logout" ||
    pathname === "/api/auth/config";

  let res = await performSecureFetch(input, init);
  if (res.status === 401 && !isAuthBypass) {
    const refreshed = await tryRefreshSession();
    if (refreshed) {
      res = await performSecureFetch(input, init);
    }
  }
  return res;
}

export const auth = {
  get user(): SessionProfile | null {
    return memoryUser;
  },

  get role(): RoleCode | null {
    return memoryUser?.role ?? null;
  },

  get roles(): RoleCode[] {
    return memoryUser?.roles ?? [];
  },

  get totpEnabled(): boolean {
    return Boolean(memoryUser?.totpEnabled);
  },

  get authenticatorEnabled(): boolean {
    return memoryUser?.authenticatorEnabled ?? true;
  },

  setUser(u: SessionProfile | null) {
    memoryUser = u;
    clearLegacyLocalStorage();
  },

  clear() {
    memoryUser = null;
    sessionCheckPromise = null;
    clearLegacyLocalStorage();
  },

  async ensureSession(force = false): Promise<SessionProfile | null> {
    if (!force && memoryUser) return memoryUser;
    if (!force && sessionCheckPromise) return sessionCheckPromise;

    sessionCheckPromise = (async () => {
      try {
        const res = await apiFetch("/api/auth/me");
        if (!res.ok) {
          memoryUser = null;
          return null;
        }
        const profile = (await res.json()) as SessionProfile;
        memoryUser = profile;
        return profile;
      } catch {
        memoryUser = null;
        return null;
      } finally {
        sessionCheckPromise = null;
      }
    })();

    return sessionCheckPromise;
  },

  async setupTotp(currentCode?: string): Promise<TotpSetupPayload> {
    const res = await apiFetch("/api/auth/totp/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(currentCode ? { currentCode } : {}),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError(body?.error ?? "Gagal membuat kode QR Authenticator", res.status, body?.code);
    }
    return body as TotpSetupPayload;
  },

  async verifyTotpSetup(
    code: string,
    switchToRole?: RoleCode
  ): Promise<{ ok: boolean; totpEnabled: boolean; switched?: boolean }> {
    const res = await apiFetch("/api/auth/totp/verify-setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, ...(switchToRole ? { switchToRole } : {}) }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError(body?.error ?? "Verifikasi kode Authenticator gagal", res.status, body?.code);
    }
    await auth.ensureSession(true);
    return body;
  },

  async switchRole(targetRole: RoleCode, totpCode: string): Promise<SessionProfile> {
    const res = await apiFetch("/api/auth/switch-role", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: targetRole, totpCode }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError(body?.error ?? "Gagal mengganti peran", res.status, body?.code);
    }
    const refreshed = await auth.ensureSession(true);
    if (!refreshed) {
      throw new ApiError("Gagal memuat sesi peran baru", 401);
    }
    return refreshed;
  },

  async logout(): Promise<void> {
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
    } finally {
      auth.clear();
    }
  },
};

export const client = hc<AppType>("/", {
  fetch: apiFetch,
});

type NoErr<T> = T extends { error: string } ? never : T;
export class ApiError extends Error {
  constructor(
    msg: string,
    public status: number,
    public code?: string
  ) {
    super(msg);
  }
}

export async function unwrap<R extends { ok: boolean; status: number; json(): Promise<any> }>(
  p: Promise<R>
): Promise<NoErr<Awaited<ReturnType<R["json"]>>>> {
  const res = await p;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) {
      auth.clear();
      if (!location.pathname.startsWith("/login")) location.href = "/login";
    }
    throw new ApiError(body?.error ?? body?.message ?? "Terjadi kesalahan", res.status, body?.code);
  }
  return body;
}
