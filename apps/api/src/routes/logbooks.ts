import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { and, desc, eq, inArray } from "drizzle-orm";
import { LOGBOOK_STATUSES, logbookSaveSchema } from "@sita/shared";
import { db, schema as s } from "../db";
import { analyzeLogbooksHybrid } from "../services/logbookAnalyzer";
import { authenticate, requireRole } from "../middleware/auth";
import {
  activeTerm,
  activeThesisOfStudent,
  audit,
  clientIp,
  isStaffRole,
  lecturerOf,
  notify,
  studentOf,
  type Env,
  type SessionUser,
} from "../lib";

const shape = (l: typeof s.logbooks.$inferSelect & { lecturer?: any; thesis?: any }) => ({
  id: l.id,
  thesisId: l.thesisId,
  lecturerId: l.lecturerId,
  lecturerName: l.lecturer?.user?.name ?? null,
  studentName: l.thesis?.student?.user?.name ?? null,
  nim: l.thesis?.student?.nim ?? null,
  sessionDate: l.sessionDate.toISOString(),
  topic: l.topic,
  progress: l.progress,
  challenges: l.challenges ?? "",
  nextSteps: l.nextSteps ?? "",
  status: l.status,
  currentVersion: l.currentVersion,
});

const withRel = {
  lecturer: { with: { user: true } },
  thesis: {
    with: {
      student: { with: { user: true } },
      supervisors: { with: { lecturer: { with: { user: true } } } },
    },
  },
} as const;

async function isAssignedSupervisor(thesisId: string, lecturerId: string): Promise<boolean> {
  const row = await db.query.supervisorAssignments.findFirst({
    where: and(
      eq(s.supervisorAssignments.thesisId, thesisId),
      eq(s.supervisorAssignments.lecturerId, lecturerId),
      eq(s.supervisorAssignments.active, true)
    ),
  });
  return Boolean(row);
}

async function canReadLogbook(user: SessionUser, thesisId: string): Promise<boolean> {
  if (isStaffRole(user.role)) return true;
  if (user.role === "MAHASISWA") {
    const st = await studentOf(user.sub);
    if (!st) return false;
    const th = await db.query.thesisProjects.findFirst({
      where: and(eq(s.thesisProjects.id, thesisId), eq(s.thesisProjects.studentId, st.id)),
    });
    return Boolean(th);
  }
  if (user.role === "PEMBIMBING") {
    const lc = await lecturerOf(user.sub);
    if (!lc) return false;
    return isAssignedSupervisor(thesisId, lc.id);
  }
  return false;
}

async function submitVersion(l: typeof s.logbooks.$inferSelect, actorId: string, ip?: string) {
  const version = l.currentVersion + 1;
  await db.insert(s.logbookVersions).values({
    logbookId: l.id,
    versionNo: version,
    payloadJson: {
      topic: l.topic,
      progress: l.progress,
      challenges: l.challenges,
      nextSteps: l.nextSteps,
      sessionDate: l.sessionDate,
      lecturerId: l.lecturerId,
    },
  });
  await db
    .update(s.logbooks)
    .set({ status: "MENUNGGU_VALIDASI", currentVersion: version })
    .where(eq(s.logbooks.id, l.id));

  const supervisors = await db.query.supervisorAssignments.findMany({
    where: and(eq(s.supervisorAssignments.thesisId, l.thesisId), eq(s.supervisorAssignments.active, true)),
    with: { lecturer: true },
  });
  for (const sup of supervisors) {
    if (sup.lecturer) {
      await notify(
        sup.lecturer.userId,
        "LOGBOOK_SUBMITTED",
        "Logbook baru menunggu validasi",
        `Logbook "${l.topic}" (versi ${version}) diajukan dan membutuhkan validasi Anda.`,
        `logbook:${l.id}`
      );
    }
  }
  await audit(actorId, "LOGBOOK_SUBMIT", "logbook", l.id, { version }, ip);
}

function mapLogbookRows(rows: any[]) {
  return rows.map((r) => {
    const curVer = r.versions.find((v: any) => v.versionNo === r.currentVersion);
    const activeSups = r.thesis?.supervisors?.filter((sup: any) => sup.active) ?? [];
    const evals = curVer?.evaluations ?? [];
    const approvedCount = evals.filter((e: any) => e.decision === "DISETUJUI").length;
    return {
      ...shape(r),
      totalSupervisors: activeSups.length,
      approvedCount,
      evaluationsSummary: activeSups.map((sup: any) => ({
        name: sup.lecturer?.user?.name,
        type: sup.supervisorType,
        decision: evals.find((e: any) => e.lecturerId === sup.lecturerId)?.decision ?? "MENUNGGU",
      })),
    };
  });
}

async function fetchScopedLogbooks(u: SessionUser, status?: (typeof LOGBOOK_STATUSES)[number]) {
  const versionRel = {
    with: { evaluations: { with: { lecturer: { with: { user: true } } } } },
    orderBy: desc(s.logbookVersions.versionNo),
  } as const;

  if (u.role === "MAHASISWA") {
    const st = await studentOf(u.sub);
    const th = st && (await activeThesisOfStudent(st.id));
    if (!th) return [];
    return db.query.logbooks.findMany({
      where: and(eq(s.logbooks.thesisId, th.id), status ? eq(s.logbooks.status, status) : undefined),
      orderBy: desc(s.logbooks.sessionDate),
      with: { ...withRel, versions: versionRel },
    });
  }

  if (u.role === "PEMBIMBING") {
    const lc = await lecturerOf(u.sub);
    if (!lc) return [];
    const as = await db.query.supervisorAssignments.findMany({
      where: and(eq(s.supervisorAssignments.lecturerId, lc.id), eq(s.supervisorAssignments.active, true)),
    });
    const tIds = as.map((a) => a.thesisId);
    if (tIds.length === 0) return [];
    return db.query.logbooks.findMany({
      where: and(inArray(s.logbooks.thesisId, tIds), status ? eq(s.logbooks.status, status) : undefined),
      orderBy: desc(s.logbooks.sessionDate),
      with: { ...withRel, versions: versionRel },
    });
  }

  if (isStaffRole(u.role)) {
    return db.query.logbooks.findMany({
      where: status ? eq(s.logbooks.status, status) : undefined,
      orderBy: desc(s.logbooks.sessionDate),
      with: { ...withRel, versions: versionRel },
    });
  }

  return [];
}

export const logbookRoutes = new Hono<Env>()
  .use(authenticate)
  // Daftar logbook dengan filter otorisasi ketat (deny-by-default)
  .get("/", zValidator("query", z.object({ status: z.enum(LOGBOOK_STATUSES).optional() })), async (c) => {
    const u = c.get("user");
    const { status } = c.req.valid("query");
    const rows = await fetchScopedLogbooks(u, status);
    return c.json(mapLogbookRows(rows));
  })
  // Analisa rule-based seluruh logbook (+ opsional pendalaman AI)
  .post(
    "/analyze",
    zValidator(
      "json",
      z
        .object({
          status: z.enum(LOGBOOK_STATUSES).optional(),
          useAi: z.boolean().optional().default(false),
        })
        .optional()
        .default({})
    ),
    async (c) => {
      const ip = clientIp(c);
      const u = c.get("user");
      const body = c.req.valid("json");
      const rows = await fetchScopedLogbooks(u, body?.status);
      const shaped = rows.map(shape);
      const result = await analyzeLogbooksHybrid(shaped, body?.useAi ?? false);

      await audit(u.sub, "ANALYZE_LOGBOOKS", "logbook", undefined, {
        totalEntries: result.totalEntries,
        overallScore: result.overallScore,
        statusFilter: body?.status ?? "ALL",
        useAi: body?.useAi ?? false,
      }, ip);

      return c.json(result);
    }
  )
  // Pembimbing aktif untuk dropdown form logbook mahasiswa
  .get("/supervisors", requireRole("MAHASISWA"), async (c) => {
    const st = await studentOf(c.get("user").sub);
    const th = st && (await activeThesisOfStudent(st.id));
    if (!th) return c.json([]);
    const as = await db.query.supervisorAssignments.findMany({
      where: and(eq(s.supervisorAssignments.thesisId, th.id), eq(s.supervisorAssignments.active, true)),
      with: { lecturer: { with: { user: true } } },
    });
    return c.json(
      as.map((a) => ({
        lecturerId: a.lecturerId,
        name: a.lecturer.user.name,
        type: a.supervisorType,
      }))
    );
  })
  // Detail logbook dengan verifikasi kepemilikan / relasi pembimbing
  .get("/:id", async (c) => {
    const u = c.get("user");
    const l = await db.query.logbooks.findFirst({
      where: eq(s.logbooks.id, c.req.param("id")),
      with: {
        ...withRel,
        versions: {
          with: { evaluations: { with: { lecturer: { with: { user: true } } } } },
          orderBy: desc(s.logbookVersions.versionNo),
        },
      },
    });
    if (!l) return c.json({ error: "Logbook tidak ditemukan" }, 404);

    if (!(await canReadLogbook(u, l.thesisId))) {
      return c.json({ error: "Anda tidak memiliki izin mengakses catatan logbook ini" }, 403);
    }

    const activeSupervisors = l.thesis?.supervisors?.filter((sup: any) => sup.active) ?? [];
    const curVer = l.versions.find((v) => v.versionNo === l.currentVersion);
    const curEvals = curVer?.evaluations ?? [];

    return c.json({
      ...shape(l),
      totalSupervisors: activeSupervisors.length,
      approvedCount: curEvals.filter((e) => e.decision === "DISETUJUI").length,
      supervisors: activeSupervisors.map((sup: any) => ({
        lecturerId: sup.lecturerId,
        name: sup.lecturer?.user?.name,
        type: sup.supervisorType,
        approved: curEvals.some((e) => e.lecturerId === sup.lecturerId && e.decision === "DISETUJUI"),
      })),
      versions: l.versions.map((v) => {
        const evals = v.evaluations.map((e) => ({
          id: e.id,
          lecturerId: e.lecturerId,
          lecturerName: e.lecturer?.user?.name ?? "Dosen Pembimbing",
          researchProgressScore: e.researchProgressScore,
          scheduleComplianceScore: e.scheduleComplianceScore,
          onTimeCompletionScore: e.onTimeCompletionScore,
          comments: e.comments,
          decision: e.decision,
          decidedAt: e.decidedAt.toISOString(),
        }));
        return {
          id: v.id,
          versionNo: v.versionNo,
          submittedAt: v.submittedAt.toISOString(),
          payload: v.payloadJson as Record<string, unknown>,
          evaluations: evals,
          evaluation: evals[0] ?? null,
        };
      }),
    });
  })
  // Buat logbook baru (wajib validasi lecturerId adalah pembimbing aktif tesis mahasiswa)
  .post("/", requireRole("MAHASISWA"), zValidator("json", logbookSaveSchema), async (c) => {
    const ip = clientIp(c);
    const u = c.get("user");
    const b = c.req.valid("json");
    const st = await studentOf(u.sub);
    const th = st && (await activeThesisOfStudent(st.id));
    const term = await activeTerm();
    if (!th || !term) return c.json({ error: "Tesis aktif / semester aktif tidak ditemukan" }, 400);

    if (!(await isAssignedSupervisor(th.id, b.lecturerId))) {
      return c.json({ error: "Dosen yang dipilih bukan pembimbing aktif untuk tesis Anda" }, 400);
    }

    const sessionDate = new Date(b.sessionDate);
    if (Number.isNaN(sessionDate.getTime())) {
      return c.json({ error: "Format tanggal bimbingan tidak valid" }, 400);
    }

    const [row] = await db
      .insert(s.logbooks)
      .values({
        thesisId: th.id,
        lecturerId: b.lecturerId,
        termId: term.id,
        sessionDate,
        topic: b.topic,
        progress: b.progress,
        challenges: b.challenges,
        nextSteps: b.nextSteps,
        status: "DRAFT",
      })
      .returning();

    await audit(u.sub, "LOGBOOK_CREATE", "logbook", row.id, undefined, ip);
    if (b.submit) await submitVersion(row, u.sub, ip);
    return c.json(shape(row), 201);
  })
  // Edit logbook (wajib pemilik tesis, status DRAFT atau PERLU_REVISI, serta pembimbing valid)
  .put("/:id", requireRole("MAHASISWA"), zValidator("json", logbookSaveSchema), async (c) => {
    const ip = clientIp(c);
    const u = c.get("user");
    const b = c.req.valid("json");
    const cur = await db.query.logbooks.findFirst({ where: eq(s.logbooks.id, c.req.param("id")) });
    if (!cur) return c.json({ error: "Logbook tidak ditemukan" }, 404);

    if (u.role !== "ADMIN_TI") {
      const st = await studentOf(u.sub);
      const th = st && (await activeThesisOfStudent(st.id));
      if (!th || cur.thesisId !== th.id) {
        await audit(u.sub, "LOGBOOK_UPDATE_DENIED", "logbook", cur.id, {}, ip, "FAILURE");
        return c.json({ error: "Anda tidak memiliki izin mengubah logbook mahasiswa lain" }, 403);
      }
    }

    if (cur.status !== "DRAFT" && cur.status !== "PERLU_REVISI") {
      return c.json({ error: "Logbook terkunci" }, 409);
    }

    if (!(await isAssignedSupervisor(cur.thesisId, b.lecturerId))) {
      return c.json({ error: "Dosen yang dipilih bukan pembimbing aktif untuk tesis ini" }, 400);
    }

    const sessionDate = new Date(b.sessionDate);
    if (Number.isNaN(sessionDate.getTime())) {
      return c.json({ error: "Format tanggal bimbingan tidak valid" }, 400);
    }

    const [row] = await db
      .update(s.logbooks)
      .set({
        lecturerId: b.lecturerId,
        sessionDate,
        topic: b.topic,
        progress: b.progress,
        challenges: b.challenges,
        nextSteps: b.nextSteps,
      })
      .where(eq(s.logbooks.id, cur.id))
      .returning();

    await audit(u.sub, "LOGBOOK_UPDATE", "logbook", row.id, undefined, ip);
    if (b.submit) await submitVersion(row, u.sub, ip);
    return c.json(shape(row));
  })
  // Batalkan logbook draf (wajib pemilik tesis)
  .delete("/:id", requireRole("MAHASISWA"), async (c) => {
    const ip = clientIp(c);
    const u = c.get("user");
    const cur = await db.query.logbooks.findFirst({ where: eq(s.logbooks.id, c.req.param("id")) });
    if (!cur) return c.json({ error: "Logbook tidak ditemukan" }, 404);

    if (u.role !== "ADMIN_TI") {
      const st = await studentOf(u.sub);
      const th = st && (await activeThesisOfStudent(st.id));
      if (!th || cur.thesisId !== th.id) {
        await audit(u.sub, "LOGBOOK_CANCEL_DENIED", "logbook", cur.id, {}, ip, "FAILURE");
        return c.json({ error: "Anda tidak memiliki izin membatalkan logbook mahasiswa lain" }, 403);
      }
    }

    if (cur.status !== "DRAFT") return c.json({ error: "Hanya draf yang dapat dibatalkan" }, 409);
    await db.update(s.logbooks).set({ status: "DIBATALKAN" }).where(eq(s.logbooks.id, cur.id));
    await audit(u.sub, "LOGBOOK_CANCEL", "logbook", cur.id, undefined, ip);
    return c.json({ ok: true });
  });
