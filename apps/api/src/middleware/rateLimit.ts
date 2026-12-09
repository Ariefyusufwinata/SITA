import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { clientIp } from "../lib";

interface WindowEntry {
  timestamps: number[];
}

interface LockoutEntry {
  failures: number;
  lockedUntil: number;
  lastFailureAt: number;
}

const ipWindows = new Map<string, WindowEntry>();
const accountFailures = new Map<string, LockoutEntry>();

const LOCKOUT_THRESHOLD = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000; // 15 menit
const FAILURE_TTL_MS = 15 * 60 * 1000;

// Pembersihan berkala agar memori tidak membengkak
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of ipWindows) {
    if (entry.timestamps.length === 0 || entry.timestamps[entry.timestamps.length - 1]! < now - 30 * 60 * 1000) {
      ipWindows.delete(key);
    }
  }
  for (const [key, entry] of accountFailures) {
    if (entry.lockedUntil < now && now - entry.lastFailureAt > FAILURE_TTL_MS) {
      accountFailures.delete(key);
    }
  }
}, 5 * 60 * 1000).unref?.();

export function createRateLimiter(opts: { windowMs: number; max: number; keyPrefix: string }) {
  return createMiddleware(async (c, next) => {
    const now = Date.now();
    const ip = clientIp(c);
    const key = `${opts.keyPrefix}:${ip}`;
    const cutoff = now - opts.windowMs;

    const entry = ipWindows.get(key) ?? { timestamps: [] };
    entry.timestamps = entry.timestamps.filter((t) => t > cutoff);

    if (entry.timestamps.length >= opts.max) {
      const oldest = entry.timestamps[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + opts.windowMs - now) / 1000));
      c.header("Retry-After", String(retryAfterSec));
      return c.json(
        {
          error: `Terlalu banyak permintaan. Silakan coba lagi dalam ${retryAfterSec} detik.`,
        },
        429
      );
    }

    entry.timestamps.push(now);
    ipWindows.set(key, entry);
    await next();
  });
}

export function checkAccountLockout(identifier: string): { locked: boolean; retryAfterSec: number } {
  const key = identifier.trim().toLowerCase();
  const entry = accountFailures.get(key);
  if (!entry) return { locked: false, retryAfterSec: 0 };

  const now = Date.now();
  if (entry.lockedUntil > now) {
    return {
      locked: true,
      retryAfterSec: Math.max(1, Math.ceil((entry.lockedUntil - now) / 1000)),
    };
  }

  if (now - entry.lastFailureAt > FAILURE_TTL_MS) {
    accountFailures.delete(key);
  }
  return { locked: false, retryAfterSec: 0 };
}

export function recordLoginFailure(identifier: string): { locked: boolean; attempts: number } {
  const key = identifier.trim().toLowerCase();
  const now = Date.now();
  const prev = accountFailures.get(key);
  const failures = prev && now - prev.lastFailureAt <= FAILURE_TTL_MS ? prev.failures + 1 : 1;
  const locked = failures >= LOCKOUT_THRESHOLD;

  accountFailures.set(key, {
    failures,
    lastFailureAt: now,
    lockedUntil: locked ? now + LOCKOUT_DURATION_MS : 0,
  });

  return { locked, attempts: failures };
}

export function clearLoginFailures(identifier: string): void {
  accountFailures.delete(identifier.trim().toLowerCase());
}

export function getTrustedOriginList(): string[] {
  const raw = process.env.CORS_ORIGINS ?? "";
  const parsed = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (parsed.length > 0) return parsed;
  if (process.env.NODE_ENV === "production") return [];
  return ["http://localhost:3000", "http://127.0.0.1:3000", "http://localhost:5173"];
}

export function isTrustedOrigin(c: Context, origin: string): boolean {
  const allowed = getTrustedOriginList();
  if (allowed.includes(origin)) return true;

  const host = c.req.header("x-forwarded-host") ?? c.req.header("host");
  if (!host) return false;
  try {
    const parsed = new URL(origin);
    return parsed.host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}
