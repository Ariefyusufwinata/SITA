import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { Context } from "hono";
import { and, eq, inArray } from "drizzle-orm";
import { db, schema as s } from "./db";

const DUMMY_SALT = randomBytes(16).toString("hex");

export function hashPassword(plain: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(plain, salt, 64).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

export function dummyVerifyPassword(plain: string): void {
  scryptSync(plain || "dummy", DUMMY_SALT, 64);
}

export function verifyPassword(plain: string, stored: string): boolean {
  if (!stored.startsWith("scrypt:")) {
    dummyVerifyPassword(plain);
    return false;
  }
  const parts = stored.split(":");
  if (parts.length !== 3) {
    dummyVerifyPassword(plain);
    return false;
  }
  const [, salt, hashHex] = parts;
  if (!salt || !hashHex || hashHex.length !== 128) {
    dummyVerifyPassword(plain);
    return false;
  }
  const derived = scryptSync(plain, salt, 64);
  const expected = Buffer.from(hashHex, "hex");
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

export type RoleCode = (typeof s.roleCodeEnum.enumValues)[number];
export type SessionUser = {
  sub: string;
  name: string;
  role: RoleCode;
  jti?: string;
  exp?: number;
  authSource?: "cookie" | "bearer";
};
export type Env = { Variables: { user: SessionUser } };

export const STAFF_ROLES: readonly RoleCode[] = ["KOORDINATOR", "KEPALA_PRODI", "ADMIN_PRODI", "ADMIN_TI"];

export function isStaffRole(role: RoleCode): boolean {
  return STAFF_ROLES.includes(role);
}

export function clientIp(c: Context): string {
  const xff = c.req.header("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first.slice(0, 64);
  }
  const realIp = c.req.header("x-real-ip")?.trim();
  if (realIp) return realIp.slice(0, 64);
  return "127.0.0.1";
}

export async function audit(
  actor: string | null,
  action: string,
  entityType: string,
  entityId?: string,
  diff?: unknown,
  ip?: string,
  outcome: "SUCCESS" | "FAILURE" = "SUCCESS"
) {
  await db.insert(s.auditEvents).values({
    actorUserId: actor,
    action,
    entityType,
    entityId,
    diffSummary: diff as any,
    ipAddress: ip,
    outcome,
  });
}

export async function notify(recipientUserId: string, eventType: string, title: string, message: string, objectRef?: string) {
  await db.insert(s.notifications).values({ recipientUserId, eventType, title, message, objectRef });
}

export async function rolesOf(userId: string): Promise<RoleCode[]> {
  const rows = await db.query.userRoles.findMany({ where: eq(s.userRoles.userId, userId), with: { role: true } });
  return rows.map((r) => r.role.code);
}

export async function studentOf(userId: string) {
  return db.query.students.findFirst({ where: eq(s.students.userId, userId) });
}
export async function lecturerOf(userId: string) {
  return db.query.lecturers.findFirst({ where: eq(s.lecturers.userId, userId) });
}
export async function activeThesisOfStudent(studentId: string) {
  return db.query.thesisProjects.findFirst({ where: and(eq(s.thesisProjects.studentId, studentId), eq(s.thesisProjects.status, "AKTIF")) });
}
export async function activeTerm() {
  return db.query.academicTerms.findFirst({ where: eq(s.academicTerms.active, true) });
}
export async function semesterTarget(): Promise<number> {
  const term = await activeTerm();
  if (!term) return 4;
  const p = await db.query.academicPolicies.findFirst({ where: eq(s.academicPolicies.termId, term.id), orderBy: (t, { desc }) => desc(t.version) });
  return p?.rulesJson.min_bimbingan ?? 4;
}

/**
 * Kebijakan otorisasi tingkat objek (ABAC) untuk memeriksa apakah pengguna
 * berhak mengakses data tesis tertentu (beserta dokumen, logbook, atau seminarnya).
 */
export async function canAccessThesis(user: SessionUser, thesisId: string): Promise<boolean> {
  if (isStaffRole(user.role)) return true;

  if (user.role === "MAHASISWA") {
    const st = await studentOf(user.sub);
    if (!st) return false;
    const th = await db.query.thesisProjects.findFirst({
      where: and(eq(s.thesisProjects.id, thesisId), eq(s.thesisProjects.studentId, st.id)),
    });
    return Boolean(th);
  }

  if (user.role === "PEMBIMBING" || user.role === "PENGUJI") {
    const lc = await lecturerOf(user.sub);
    if (!lc) return false;

    const sup = await db.query.supervisorAssignments.findFirst({
      where: and(
        eq(s.supervisorAssignments.thesisId, thesisId),
        eq(s.supervisorAssignments.lecturerId, lc.id),
        eq(s.supervisorAssignments.active, true)
      ),
    });
    if (sup) return true;

    if (user.role === "PENGUJI") {
      const sems = await db.query.seminars.findMany({
        where: eq(s.seminars.thesisId, thesisId),
      });
      if (sems.length === 0) return false;
      const semIds = sems.map((x) => x.id);
      const ex = await db.query.seminarExaminers.findFirst({
        where: and(inArray(s.seminarExaminers.seminarId, semIds), eq(s.seminarExaminers.lecturerId, lc.id)),
      });
      return Boolean(ex);
    }
  }

  return false;
}
