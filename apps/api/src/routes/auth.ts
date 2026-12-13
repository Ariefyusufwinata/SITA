import { Hono } from "hono";
import { sign, verify } from "hono/jwt";
import { zValidator } from "@hono/zod-validator";
import { eq, or } from "drizzle-orm";
import { devLoginSchema, ROLE_CODES, ROLE_LABELS } from "@sita/shared";
import { db, schema as s } from "../db";
import {
  authenticate,
  clearSessionCookies,
  enforceCsrfHeader,
  issueSessionTokens,
  JWT_SECRET,
  revokeAccessToken,
  rotateRefreshSession,
} from "../middleware/auth";
import {
  checkAccountLockout,
  clearLoginFailures,
  createRateLimiter,
  recordLoginFailure,
} from "../middleware/rateLimit";
import {
  buildOtpAuthUri,
  decryptTotpSecret,
  encryptTotpSecret,
  generateTotpQrDataUrl,
  generateTotpSecret,
  isAuthenticatorEnabled,
  verifyTotpCode,
} from "../services/totp";
import {
  audit,
  clientIp,
  dummyVerifyPassword,
  rolesOf,
  verifyPassword,
  type Env,
  type RoleCode,
} from "../lib";

export function isDevAuthEnabled(): boolean {
  return process.env.NODE_ENV !== "production" && process.env.ENABLE_DEV_AUTH === "true";
}

/** Status efektif Authenticator untuk respons sesi. Saat sakelar mati, TOTP dianggap tidak aktif. */
function authenticatorFlags(userTotpEnabled: boolean) {
  const authenticatorEnabled = isAuthenticatorEnabled();
  return {
    authenticatorEnabled,
    totpEnabled: authenticatorEnabled && userTotpEnabled,
  };
}

const loginRateLimit = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyPrefix: "auth-login",
});

const refreshRateLimit = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 30,
  keyPrefix: "auth-refresh",
});

const totpRateLimit = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  max: 15,
  keyPrefix: "auth-totp",
});

export const authRoutes = new Hono<Env>()
  // Konfigurasi publik non-sensitif untuk UI Login
  .get("/config", (c) => {
    return c.json({
      devAuthEnabled: isDevAuthEnabled(),
      authenticatorEnabled: isAuthenticatorEnabled(),
    });
  })
  // Daftar akun untuk Quick Role Switcher (hanya aktif bila ENABLE_DEV_AUTH=true di non-production)
  .get("/dev-users", async (c) => {
    if (!isDevAuthEnabled()) {
      return c.json({ error: "Fitur Quick Role Switcher dinonaktifkan pada lingkungan ini" }, 403);
    }
    const users = await db.query.users.findMany({
      where: eq(s.users.active, true),
      with: { student: true, lecturer: true, userRoles: { with: { role: true } } },
    });
    return c.json(
      users.map((u) => ({
        id: u.id,
        name: u.name,
        username: u.username,
        email: u.email,
        nim: u.student?.nim ?? null,
        nip: u.lecturer?.nip ?? null,
        roles: u.userRoles.map((r) => ({ code: r.role.code, label: ROLE_LABELS[r.role.code] })),
      }))
    );
  })
  // Endpoint login dev instan (hanya aktif bila ENABLE_DEV_AUTH=true di non-production)
  .post("/dev-login", loginRateLimit, zValidator("json", devLoginSchema), async (c) => {
    if (!isDevAuthEnabled()) {
      return c.json({ error: "Fitur dev-login dinonaktifkan pada lingkungan ini" }, 403);
    }
    const csrfErr = enforceCsrfHeader(c);
    if (csrfErr) return csrfErr;

    const ip = clientIp(c);
    const { identifier, userId, role } = c.req.valid("json");
    let user = userId ? await db.query.users.findFirst({ where: eq(s.users.id, userId) }) : undefined;
    if (!user && identifier) {
      const st = await db.query.students.findFirst({ where: eq(s.students.nim, identifier) });
      const lc = await db.query.lecturers.findFirst({ where: eq(s.lecturers.nip, identifier) });
      user = await db.query.users.findFirst({
        where: or(
          eq(s.users.username, identifier),
          eq(s.users.email, identifier),
          st ? eq(s.users.id, st.userId) : undefined,
          lc ? eq(s.users.id, lc.userId) : undefined
        ),
      });
    }
    if (!user || !user.active) return c.json({ error: "Akun tidak ditemukan atau tidak aktif" }, 404);
    const roles = await rolesOf(user.id);
    if (!roles.includes(role)) {
      return c.json({ error: `Akun ini tidak memiliki peran ${ROLE_LABELS[role]}` }, 403);
    }

    await issueSessionTokens(c, { id: user.id, name: user.name, role });
    await audit(user.id, "DEV_LOGIN", "user", user.id, { role }, ip, "SUCCESS");
    return c.json({
      ok: true,
      user: {
        id: user.id,
        name: user.name,
        username: user.username,
        email: user.email,
        role,
        roles,
        ...authenticatorFlags(Boolean(user.totpEnabled)),
      },
    });
  })
  // Endpoint login utama dengan Username & Password
  .post("/login", loginRateLimit, async (c) => {
    const csrfErr = enforceCsrfHeader(c);
    if (csrfErr) return csrfErr;

    const ip = clientIp(c);
    const body = await c.req.json().catch(() => ({}));
    const username = String(body.username || body.identifier || "")
      .trim()
      .toLowerCase();
    const password = String(body.password || "").trim();

    if (!username || username.length > 120) {
      return c.json({ error: "Username wajib diisi" }, 400);
    }
    if (!password || password.length > 256) {
      return c.json({ error: "Password wajib diisi" }, 400);
    }

    const lockout = checkAccountLockout(username);
    if (lockout.locked) {
      c.header("Retry-After", String(lockout.retryAfterSec));
      await audit(null, "LOGIN_LOCKED", "user", username, { reason: "too_many_failures" }, ip, "FAILURE");
      return c.json(
        {
          error: `Akun dikunci sementara karena terlalu banyak percobaan gagal. Coba lagi dalam ${Math.ceil(lockout.retryAfterSec / 60)} menit.`,
        },
        429
      );
    }

    const st = await db.query.students.findFirst({ where: eq(s.students.nim, username) });
    const lc = await db.query.lecturers.findFirst({ where: eq(s.lecturers.nip, username) });

    const user = await db.query.users.findFirst({
      where: or(
        eq(s.users.username, username),
        eq(s.users.email, username),
        st ? eq(s.users.id, st.userId) : undefined,
        lc ? eq(s.users.id, lc.userId) : undefined
      ),
    });

    let valid = false;
    if (user && user.active && user.password) {
      valid = verifyPassword(password, user.password);
    } else {
      dummyVerifyPassword(password);
      valid = false;
    }

    if (!valid || !user) {
      const failure = recordLoginFailure(username);
      await audit(
        user?.id ?? null,
        "LOGIN_FAILED",
        "user",
        user?.id ?? username,
        { attempts: failure.attempts, locked: failure.locked },
        ip,
        "FAILURE"
      );
      return c.json({ error: "Username atau password salah" }, 401);
    }

    clearLoginFailures(username);

    const roles = await rolesOf(user.id);
    if (roles.length === 0) {
      await audit(user.id, "LOGIN_NO_ROLE", "user", user.id, {}, ip, "FAILURE");
      return c.json({ error: "Akun belum memiliki penugasan peran aktif" }, 403);
    }

    const requestedRole = body.role as RoleCode | undefined;
    const activeRole = requestedRole && roles.includes(requestedRole) ? requestedRole : roles[0]!;

    // Jika Authenticator aktif dan akun sudah mengaktifkan TOTP, wajib verifikasi 6-digit OTP setiap kali login
    if (isAuthenticatorEnabled() && user.totpEnabled && user.totpSecretEnc) {
      const nowSec = Math.floor(Date.now() / 1000);
      const challengeToken = await sign(
        {
          sub: user.id,
          role: activeRole,
          type: "login_totp",
          exp: nowSec + 5 * 60,
        },
        JWT_SECRET,
        "HS256"
      );

      await audit(user.id, "LOGIN_TOTP_CHALLENGE", "user", user.id, { role: activeRole }, ip, "SUCCESS");

      return c.json({
        ok: true,
        requiresTotp: true,
        challengeToken,
        userName: user.name,
      });
    }

    await issueSessionTokens(c, { id: user.id, name: user.name, role: activeRole });
    await audit(user.id, "LOGIN_CREDENTIALS", "user", user.id, { role: activeRole }, ip, "SUCCESS");

    return c.json({
      ok: true,
      user: {
        id: user.id,
        name: user.name,
        username: user.username,
        email: user.email,
        role: activeRole,
        roles,
        ...authenticatorFlags(Boolean(user.totpEnabled)),
      },
    });
  })
  // Verifikasi kode Authenticator 6-digit untuk menyelesaikan login ketika TOTP aktif
  .post("/login/verify-totp", totpRateLimit, async (c) => {
    const ip = clientIp(c);
    const body = await c.req.json().catch(() => ({}));
    const challengeToken = typeof body?.challengeToken === "string" ? body.challengeToken.trim() : "";
    const totpCode = String(body?.totpCode ?? "").replace(/\s+/g, "");

    if (!challengeToken) {
      return c.json({ error: "Sesi verifikasi login tidak ditemukan. Silakan login ulang." }, 400);
    }
    if (!/^\d{6}$/.test(totpCode)) {
      return c.json({ error: "Masukkan 6 digit kode dari aplikasi Authenticator." }, 400);
    }

    let payload: { sub?: string; role?: RoleCode; type?: string } | null = null;
    try {
      payload = (await verify(challengeToken, JWT_SECRET, "HS256")) as {
        sub?: string;
        role?: RoleCode;
        type?: string;
      };
    } catch {
      return c.json({ error: "Sesi verifikasi login sudah kedaluwarsa. Silakan login ulang." }, 401);
    }

    if (!payload?.sub || payload.type !== "login_totp") {
      return c.json({ error: "Token verifikasi tidak valid." }, 401);
    }

    const user = await db.query.users.findFirst({ where: eq(s.users.id, payload.sub) });
    if (!user || !user.active || !user.totpEnabled || !user.totpSecretEnc) {
      return c.json({ error: "Akun atau konfigurasi Authenticator tidak valid." }, 401);
    }

    const lockKey = `totp:${user.id}`;
    const lockout = checkAccountLockout(lockKey);
    if (lockout.locked) {
      c.header("Retry-After", String(lockout.retryAfterSec));
      return c.json(
        {
          error: `Verifikasi Authenticator dikunci sementara. Coba lagi dalam ${Math.ceil(lockout.retryAfterSec / 60)} menit.`,
        },
        429
      );
    }

    const secret = decryptTotpSecret(user.totpSecretEnc);
    const check = verifyTotpCode(secret, totpCode, user.totpLastStep);
    if (!check.valid) {
      const failure = recordLoginFailure(lockKey);
      await audit(
        user.id,
        "LOGIN_TOTP_FAILED",
        "user",
        user.id,
        { attempts: failure.attempts, replay: Boolean(check.replay) },
        ip,
        "FAILURE"
      );
      return c.json(
        {
          error: check.replay
            ? "Kode OTP tersebut baru saja dipakai. Tunggu kode 30 detik berikutnya di Authenticator."
            : "Kode Authenticator salah atau kedaluwarsa.",
        },
        401
      );
    }

    clearLoginFailures(lockKey);
    await db.update(s.users).set({ totpLastStep: check.step }).where(eq(s.users.id, user.id));

    const roles = await rolesOf(user.id);
    if (roles.length === 0) {
      return c.json({ error: "Akun belum memiliki penugasan peran aktif" }, 403);
    }
    const activeRole = payload.role && roles.includes(payload.role) ? payload.role : roles[0]!;

    await issueSessionTokens(c, { id: user.id, name: user.name, role: activeRole });
    await audit(user.id, "LOGIN_TOTP_SUCCESS", "user", user.id, { role: activeRole }, ip, "SUCCESS");

    return c.json({
      ok: true,
      user: {
        id: user.id,
        name: user.name,
        username: user.username,
        email: user.email,
        role: activeRole,
        roles,
        ...authenticatorFlags(true),
      },
    });
  })
  // Rotasi refresh token untuk memperpanjang sesi pendek secara aman
  .post("/refresh", refreshRateLimit, async (c) => {
    const csrfErr = enforceCsrfHeader(c);
    if (csrfErr) return csrfErr;

    const rotated = await rotateRefreshSession(c);
    if (!rotated) {
      await clearSessionCookies(c);
      return c.json({ error: "Sesi telah berakhir, silakan login kembali" }, 401);
    }

    const user = await db.query.users.findFirst({ where: eq(s.users.id, rotated.userId) });
    if (!user || !user.active) {
      await clearSessionCookies(c);
      return c.json({ error: "Akun tidak ditemukan atau tidak aktif" }, 401);
    }

    const roles = await rolesOf(user.id);
    if (roles.length === 0) {
      await clearSessionCookies(c);
      return c.json({ error: "Akun tidak memiliki peran aktif" }, 403);
    }

    const activeRole = roles.includes(rotated.role) ? rotated.role : roles[0]!;
    await issueSessionTokens(c, { id: user.id, name: user.name, role: activeRole });

    return c.json({
      ok: true,
      user: {
        id: user.id,
        name: user.name,
        username: user.username,
        email: user.email,
        role: activeRole,
        roles,
        ...authenticatorFlags(Boolean(user.totpEnabled)),
      },
    });
  })
  // 1. Inisiasi pendaftaran QR Authenticator (TOTP RFC 6238) untuk Role Switcher
  .post("/totp/setup", authenticate, totpRateLimit, async (c) => {
    if (!isAuthenticatorEnabled()) {
      return c.json(
        { error: "Authenticator sedang dinonaktifkan.", code: "AUTHENTICATOR_DISABLED" },
        403
      );
    }
    const ip = clientIp(c);
    const u = c.get("user");
    const body = await c.req.json().catch(() => ({}));
    const currentCode = typeof body?.currentCode === "string" ? body.currentCode.trim() : "";

    const user = await db.query.users.findFirst({ where: eq(s.users.id, u.sub) });
    if (!user || !user.active) return c.json({ error: "Akun tidak ditemukan" }, 404);

    // Jika TOTP sudah aktif, wajib verifikasi kode OTP lama sebelum dapat mereset secret QR
    if (user.totpEnabled && user.totpSecretEnc) {
      if (!currentCode) {
        return c.json(
          {
            error: "Authenticator sudah aktif. Masukkan kode 6 digit saat ini untuk mengatur ulang QR baru.",
            code: "TOTP_ALREADY_ENABLED",
          },
          409
        );
      }

      const lockKey = `totp:${u.sub}`;
      const lockout = checkAccountLockout(lockKey);
      if (lockout.locked) {
        c.header("Retry-After", String(lockout.retryAfterSec));
        return c.json(
          { error: `Verifikasi Authenticator dikunci sementara (${Math.ceil(lockout.retryAfterSec / 60)} menit).` },
          429
        );
      }

      const existingSecret = decryptTotpSecret(user.totpSecretEnc);
      const check = verifyTotpCode(existingSecret, currentCode, user.totpLastStep);
      if (!check.valid) {
        recordLoginFailure(lockKey);
        await audit(u.sub, "TOTP_RESET_DENIED", "user", u.sub, { replay: Boolean(check.replay) }, ip, "FAILURE");
        return c.json(
          {
            error: check.replay
              ? "Kode OTP ini baru saja digunakan. Tunggu kode 30 detik berikutnya."
              : "Kode Authenticator saat ini tidak valid.",
          },
          401
        );
      }
      clearLoginFailures(lockKey);
      await db.update(s.users).set({ totpLastStep: check.step }).where(eq(s.users.id, user.id));
    }

    const secret = generateTotpSecret();
    const encryptedPending = encryptTotpSecret(secret);
    await db
      .update(s.users)
      .set({ totpPendingSecretEnc: encryptedPending })
      .where(eq(s.users.id, user.id));

    const accountLabel = user.username || user.email;
    const otpauthUrl = buildOtpAuthUri({
      accountLabel,
      secretBase32: secret,
      issuer: "SITA",
    });
    const qrDataUrl = await generateTotpQrDataUrl(otpauthUrl);

    await audit(u.sub, "TOTP_SETUP_INIT", "user", u.sub, {}, ip, "SUCCESS");

    return c.json({
      qrDataUrl,
      secret,
      otpauthUrl,
      issuer: "SITA",
      accountLabel,
    });
  })
  // 2. Verifikasi kode 6 digit pertama hasil scan QR untuk mengaktifkan TOTP pada akun
  .post("/totp/verify-setup", authenticate, totpRateLimit, async (c) => {
    if (!isAuthenticatorEnabled()) {
      return c.json(
        { error: "Authenticator sedang dinonaktifkan.", code: "AUTHENTICATOR_DISABLED" },
        403
      );
    }
    const ip = clientIp(c);
    const u = c.get("user");
    const body = await c.req.json().catch(() => ({}));
    const code = String(body?.code ?? "").replace(/\s+/g, "");

    if (!/^\d{6}$/.test(code)) {
      return c.json({ error: "Masukkan kode 6 digit angka dari aplikasi Authenticator" }, 400);
    }

    const lockKey = `totp:${u.sub}`;
    const lockout = checkAccountLockout(lockKey);
    if (lockout.locked) {
      c.header("Retry-After", String(lockout.retryAfterSec));
      return c.json(
        { error: `Terlalu banyak percobaan OTP gagal. Coba lagi dalam ${Math.ceil(lockout.retryAfterSec / 60)} menit.` },
        429
      );
    }

    const user = await db.query.users.findFirst({ where: eq(s.users.id, u.sub) });
    if (!user || !user.active) return c.json({ error: "Akun tidak ditemukan" }, 404);
    if (!user.totpPendingSecretEnc) {
      return c.json({ error: "Belum ada sesi pendaftaran QR Authenticator. Silakan muat ulang QR." }, 400);
    }

    const pendingSecret = decryptTotpSecret(user.totpPendingSecretEnc);
    const check = verifyTotpCode(pendingSecret, code, user.totpLastStep);
    if (!check.valid) {
      const failure = recordLoginFailure(lockKey);
      await audit(
        u.sub,
        "TOTP_SETUP_FAILED",
        "user",
        u.sub,
        { attempts: failure.attempts, replay: Boolean(check.replay) },
        ip,
        "FAILURE"
      );
      return c.json(
        {
          error: check.replay
            ? "Kode OTP ini baru saja digunakan. Tunggu kode 30 detik berikutnya."
            : "Kode 6 digit tidak cocok. Pastikan QR sudah dipindai di ekstensi Authenticator.",
        },
        401
      );
    }

    clearLoginFailures(lockKey);
    await db
      .update(s.users)
      .set({
        totpSecretEnc: user.totpPendingSecretEnc,
        totpPendingSecretEnc: null,
        totpEnabled: true,
        totpLastStep: check.step,
      })
      .where(eq(s.users.id, user.id));

    await audit(u.sub, "TOTP_ENABLED", "user", u.sub, {}, ip, "SUCCESS");

    // Jika pendaftaran dipicu saat pengguna hendak berganti peran, langsung selesaikan switch-role secara atomik
    const switchToRole = body?.switchToRole as RoleCode | undefined;
    if (switchToRole && ROLE_CODES.includes(switchToRole)) {
      const roles = await rolesOf(u.sub);
      if (roles.includes("ADMIN_TI") || roles.includes(switchToRole)) {
        revokeAccessToken(u.jti, u.exp);
        await issueSessionTokens(c, { id: u.sub, name: u.name, role: switchToRole });
        await audit(
          u.sub,
          "SWITCH_ROLE",
          "user",
          u.sub,
          { from: u.role, to: switchToRole, mfa: "TOTP_ENROLL" },
          ip,
          "SUCCESS"
        );
        return c.json({
          ok: true,
          totpEnabled: true,
          switched: true,
          user: { id: u.sub, name: u.name, role: switchToRole, roles, totpEnabled: true },
        });
      }
    }

    return c.json({ ok: true, totpEnabled: true, switched: false });
  })
  // 2b. Menonaktifkan 2FA (Authenticator) dari profil akun dengan verifikasi password
  .post("/totp/disable", authenticate, totpRateLimit, async (c) => {
    const ip = clientIp(c);
    const u = c.get("user");
    const body = await c.req.json().catch(() => ({}));
    const password = typeof body?.password === "string" ? body.password : "";

    const user = await db.query.users.findFirst({ where: eq(s.users.id, u.sub) });
    if (!user || !user.active) return c.json({ error: "Akun tidak ditemukan" }, 404);

    if (!user.totpEnabled) {
      return c.json({ ok: true, totpEnabled: false });
    }

    if (user.password) {
      if (!password) {
        return c.json({ error: "Masukkan password akun Anda untuk mematikan 2FA." }, 400);
      }
      if (!verifyPassword(password, user.password)) {
        await audit(u.sub, "TOTP_DISABLE_FAILED", "user", u.sub, { reason: "BAD_PASSWORD" }, ip, "FAILURE");
        return c.json({ error: "Password akun salah." }, 401);
      }
    }

    await db
      .update(s.users)
      .set({
        totpEnabled: false,
        totpSecretEnc: null,
        totpPendingSecretEnc: null,
        totpLastStep: null,
      })
      .where(eq(s.users.id, user.id));

    await audit(u.sub, "TOTP_DISABLED", "user", u.sub, {}, ip, "SUCCESS");

    return c.json({ ok: true, totpEnabled: false });
  })
  // 3. Pergantian peran aktif: WAJIB terverifikasi tabel user_roles + kode TOTP 6 digit dari Authenticator
  .post("/switch-role", authenticate, totpRateLimit, async (c) => {
    const ip = clientIp(c);
    const body = await c.req.json().catch(() => ({}));
    const role = body.role as RoleCode;
    const totpCode = String(body.totpCode ?? "").replace(/\s+/g, "");
    const u = c.get("user");

    if (!role || !ROLE_CODES.includes(role)) {
      return c.json({ error: "Peran tidak valid" }, 400);
    }

    const roles = await rolesOf(u.sub);
    if (!roles.includes("ADMIN_TI") && !roles.includes(role)) {
      await audit(u.sub, "SWITCH_ROLE_DENIED", "user", u.sub, { requestedRole: role }, ip, "FAILURE");
      return c.json({ error: `Akun Anda tidak memiliki peran ${ROLE_LABELS[role] ?? role}` }, 403);
    }

    const user = await db.query.users.findFirst({ where: eq(s.users.id, u.sub) });
    if (!user || !user.active) return c.json({ error: "Akun tidak ditemukan" }, 404);

    if (isAuthenticatorEnabled()) {
      if (!user.totpEnabled || !user.totpSecretEnc) {
        return c.json(
          {
            error: "Wajib memindai dan mengaktifkan kode QR Authenticator terlebih dahulu sebelum mengganti peran.",
            code: "TOTP_SETUP_REQUIRED",
          },
          403
        );
      }

      if (!/^\d{6}$/.test(totpCode)) {
        return c.json(
          {
            error: "Kode 6 digit dari Authenticator wajib dimasukkan untuk mengganti peran.",
            code: "TOTP_REQUIRED",
          },
          401
        );
      }

      const lockKey = `totp:${u.sub}`;
      const lockout = checkAccountLockout(lockKey);
      if (lockout.locked) {
        c.header("Retry-After", String(lockout.retryAfterSec));
        await audit(u.sub, "SWITCH_ROLE_TOTP_LOCKED", "user", u.sub, { targetRole: role }, ip, "FAILURE");
        return c.json(
          {
            error: `Verifikasi Authenticator dikunci sementara karena percobaan gagal berulang. Coba lagi dalam ${Math.ceil(lockout.retryAfterSec / 60)} menit.`,
          },
          429
        );
      }

      const secret = decryptTotpSecret(user.totpSecretEnc);
      const check = verifyTotpCode(secret, totpCode, user.totpLastStep);
      if (!check.valid) {
        const failure = recordLoginFailure(lockKey);
        await audit(
          u.sub,
          "SWITCH_ROLE_TOTP_FAILED",
          "user",
          u.sub,
          { targetRole: role, attempts: failure.attempts, replay: Boolean(check.replay) },
          ip,
          "FAILURE"
        );
        return c.json(
          {
            error: check.replay
              ? "Kode OTP tersebut baru saja dipakai. Tunggu hingga kode 30 detik berikutnya muncul di Authenticator."
              : "Kode Authenticator salah atau kedaluwarsa.",
            code: "TOTP_INVALID",
          },
          401
        );
      }

      clearLoginFailures(lockKey);
      await db.update(s.users).set({ totpLastStep: check.step }).where(eq(s.users.id, user.id));
    }

    const userTotpEnabled = Boolean(user.totpEnabled);
    revokeAccessToken(u.jti, u.exp);
    await issueSessionTokens(c, { id: u.sub, name: u.name, role });
    await audit(
      u.sub,
      "SWITCH_ROLE",
      "user",
      u.sub,
      { from: u.role, to: role, mfa: isAuthenticatorEnabled() ? "TOTP" : "DISABLED" },
      ip,
      "SUCCESS"
    );

    return c.json({
      ok: true,
      user: { id: u.sub, name: u.name, role, roles, ...authenticatorFlags(userTotpEnabled) },
    });
  })
  // Logout dengan pencabutan token aktif di server dan pembersihan cookie HttpOnly
  .post("/logout", async (c) => {
    const csrfErr = enforceCsrfHeader(c);
    if (csrfErr) return csrfErr;

    const ip = clientIp(c);
    const userId = await clearSessionCookies(c);
    if (userId) {
      await audit(userId, "LOGOUT", "user", userId, {}, ip, "SUCCESS");
    }
    return c.json({ ok: true });
  })
  .get("/me", authenticate, async (c) => {
    const u = c.get("user");
    const user = await db.query.users.findFirst({
      where: eq(s.users.id, u.sub),
      with: { student: true, lecturer: true },
    });
    if (!user || !user.active) return c.json({ error: "Akun tidak ditemukan" }, 404);
    return c.json({
      id: user.id,
      name: user.name,
      email: user.email,
      role: u.role,
      roles: await rolesOf(user.id),
      ...authenticatorFlags(Boolean(user.totpEnabled)),
      nim: user.student?.nim ?? null,
      nip: user.lecturer?.nip ?? null,
    });
  });
