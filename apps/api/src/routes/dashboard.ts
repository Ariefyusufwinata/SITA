import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { db, schema as s } from "../db";
import { authenticate, requireRole } from "../middleware/auth";
import {
  activeThesisOfStudent,
  audit,
  clientIp,
  isStaffRole,
  lecturerOf,
  semesterTarget,
  studentOf,
  type Env,
} from "../lib";

const quotaUpdateSchema = z.object({
  quota: z.number().int("Batas maksimal harus bilangan bulat").min(1, "Minimal 1 mahasiswa").max(50, "Maksimal 50 mahasiswa"),
});

export const dashboardRoutes = new Hono<Env>().use(authenticate).get("/", async (c) => {
  const u = c.get("user");
  // Deny-by-default: hanya buka cakupan kueri secara eksplisit sesuai peran
  let where: SQL | undefined = sql`false`;
  let scopeLabel = "Ringkasan peran";
  let thesisData: any = null;
  let lecturerData: any = null;
  let supervisorAnalytics: {
    totalLecturers: number;
    overloadCount: number;
    fullCount: number;
    availableCount: number;
    totalActiveSupervisees: number;
    averageLoad: number;
    lecturers: Array<{
      id: string;
      name: string;
      nip: string;
      expertise: string | null;
      activeSupervisees: number;
      maxQuota: number;
      utilizationPercent: number;
      overloadBy: number;
      status: "OVERLOAD" | "PENUH" | "TERSEDIA";
      students: Array<{ name: string; nim: string; stage: string }>;
    }>;
  } | null = null;
  const stageDistribution: Record<string, number> = {
    PROPOSAL: 0,
    PEMANTAUAN: 0,
    SEMINAR: 0,
    SIDANG_AKHIR: 0,
    LULUS: 0,
  };

  if (u.role === "MAHASISWA") {
    const st = await studentOf(u.sub);
    const th = st && (await activeThesisOfStudent(st.id));
    where = th ? eq(s.logbooks.thesisId, th.id) : sql`false`;
    scopeLabel = "Bimbingan saya";

    if (th) {
      const fullTh = await db.query.thesisProjects.findFirst({
        where: eq(s.thesisProjects.id, th.id),
        with: {
          program: true,
          term: true,
          student: { with: { user: true } },
          supervisors: {
            where: eq(s.supervisorAssignments.active, true),
            with: { lecturer: { with: { user: true } } },
          },
        },
      });

      if (fullTh) {
        thesisData = {
          id: fullTh.id,
          title: fullTh.title,
          stage: fullTh.stage,
          status: fullTh.status,
          program: fullTh.program.name,
          term: `${fullTh.term.year} ${fullTh.term.semester === "GANJIL" ? "Ganjil" : "Genap"}`,
          student: {
            name: fullTh.student.user.name,
            nim: fullTh.student.nim,
            email: fullTh.student.user.email,
            cohortYear: fullTh.student.cohortYear,
            phone: fullTh.student.phone,
          },
          supervisors: fullTh.supervisors.map((sp) => ({
            name: sp.lecturer.user.name,
            nip: sp.lecturer.nip,
            type: sp.supervisorType,
            expertise: sp.lecturer.expertise,
          })),
        };
      }
    }
  } else if (u.role === "PEMBIMBING") {
    const lc = await lecturerOf(u.sub);
    scopeLabel = "Mahasiswa bimbingan saya";
    if (lc) {
      const assignments = await db.query.supervisorAssignments.findMany({
        where: and(eq(s.supervisorAssignments.lecturerId, lc.id), eq(s.supervisorAssignments.active, true)),
        with: { thesis: true },
      });

      assignments.forEach((a) => {
        if (a.thesis?.stage && stageDistribution[a.thesis.stage] !== undefined) {
          stageDistribution[a.thesis.stage]++;
        }
      });

      lecturerData = {
        name: u.name,
        nip: lc.nip,
        expertise: lc.expertise,
        quota: lc.quota ?? 5,
        activeSupervisees: assignments.length,
      };

      const tIds = assignments.map((a) => a.thesisId);
      where = tIds.length > 0 ? inArray(s.logbooks.thesisId, tIds) : sql`false`;
    }
  } else if (u.role === "PENGUJI") {
    const lc = await lecturerOf(u.sub);
    scopeLabel = "Penugasan pengujian seminar";
    where = sql`false`;
    if (lc) {
      const assignments = await db.query.supervisorAssignments.findMany({
        where: and(eq(s.supervisorAssignments.lecturerId, lc.id), eq(s.supervisorAssignments.active, true)),
      });
      lecturerData = {
        name: u.name,
        nip: lc.nip,
        expertise: lc.expertise,
        quota: lc.quota ?? 5,
        activeSupervisees: assignments.length,
      };
    }
  } else if (isStaffRole(u.role)) {
    where = undefined;
    scopeLabel = "Seluruh program studi";

    const lc = await lecturerOf(u.sub);
    if (lc) {
      const assignments = await db.query.supervisorAssignments.findMany({
        where: and(eq(s.supervisorAssignments.lecturerId, lc.id), eq(s.supervisorAssignments.active, true)),
      });
      lecturerData = {
        name: u.name,
        nip: lc.nip,
        expertise: lc.expertise,
        quota: lc.quota ?? 5,
        activeSupervisees: assignments.length,
      };
    }

    const allTheses = await db.query.thesisProjects.findMany({
      where: eq(s.thesisProjects.status, "AKTIF"),
    });
    allTheses.forEach((th) => {
      if (th.stage && stageDistribution[th.stage] !== undefined) {
        stageDistribution[th.stage]++;
      }
    });

    if (u.role === "KEPALA_PRODI" || u.role === "ADMIN_PRODI" || u.role === "ADMIN_TI") {
      const [allLecturers, allActiveAssignments] = await Promise.all([
        db.query.lecturers.findMany({
          with: { user: true },
        }),
        db.query.supervisorAssignments.findMany({
          where: eq(s.supervisorAssignments.active, true),
          with: {
            thesis: {
              with: {
                student: { with: { user: true } },
              },
            },
          },
        }),
      ]);

      const lecturerRows = allLecturers
        .map((lec) => {
          const mine = allActiveAssignments.filter((a) => a.lecturerId === lec.id);
          const activeSupervisees = mine.length;
          const maxQuota = lec.quota ?? 5;
          const overloadBy = Math.max(0, activeSupervisees - maxQuota);
          const status: "OVERLOAD" | "PENUH" | "TERSEDIA" =
            activeSupervisees > maxQuota ? "OVERLOAD" : activeSupervisees === maxQuota ? "PENUH" : "TERSEDIA";
          const utilizationPercent = maxQuota > 0 ? Math.round((activeSupervisees / maxQuota) * 100) : 0;

          return {
            id: lec.id,
            name: lec.user.name,
            nip: lec.nip,
            expertise: lec.expertise,
            activeSupervisees,
            maxQuota,
            utilizationPercent,
            overloadBy,
            status,
            students: mine.map((m) => ({
              name: m.thesis?.student?.user?.name ?? "-",
              nim: m.thesis?.student?.nim ?? "-",
              stage: m.thesis?.stage ?? "-",
            })),
          };
        })
        .sort((a, b) => {
          if (b.overloadBy !== a.overloadBy) return b.overloadBy - a.overloadBy;
          if (b.utilizationPercent !== a.utilizationPercent) return b.utilizationPercent - a.utilizationPercent;
          return b.activeSupervisees - a.activeSupervisees;
        });

      const totalActiveSupervisees = lecturerRows.reduce((acc, r) => acc + r.activeSupervisees, 0);
      supervisorAnalytics = {
        totalLecturers: lecturerRows.length,
        overloadCount: lecturerRows.filter((r) => r.status === "OVERLOAD").length,
        fullCount: lecturerRows.filter((r) => r.status === "PENUH").length,
        availableCount: lecturerRows.filter((r) => r.status === "TERSEDIA").length,
        totalActiveSupervisees,
        averageLoad:
          lecturerRows.length > 0 ? Math.round((totalActiveSupervisees / lecturerRows.length) * 10) / 10 : 0,
        lecturers: lecturerRows,
      };
    }
  }

  const rows = await db
    .select({ status: s.logbooks.status, n: sql<number>`count(*)::int` })
    .from(s.logbooks)
    .where(where)
    .groupBy(s.logbooks.status);

  const n = (st: string) => rows.find((r) => r.status === st)?.n ?? 0;
  const counts = {
    disetujui: n("DISETUJUI"),
    menunggu: n("MENUNGGU_VALIDASI"),
    perluRevisi: n("PERLU_REVISI"),
    draft: n("DRAFT"),
  };
  const target = await semesterTarget();

  const taskStatuses =
    u.role === "MAHASISWA" ? (["PERLU_REVISI", "DRAFT"] as const) : (["MENUNGGU_VALIDASI"] as const);

  const tasks = await db.query.logbooks.findMany({
    where: and(where, inArray(s.logbooks.status, [...taskStatuses])),
    orderBy: desc(s.logbooks.sessionDate),
    limit: 6,
    with: { thesis: { with: { student: { with: { user: true } } } } },
  });

  return c.json({
    role: u.role,
    scopeLabel,
    counts,
    target,
    percent: Math.min(100, Math.round((counts.disetujui / target) * 100)),
    thesis: thesisData,
    lecturer: lecturerData,
    supervisorAnalytics,
    stageDistribution,
    tasks: tasks.map((t) => ({
      id: t.id,
      topic: t.topic,
      status: t.status,
      sessionDate: t.sessionDate.toISOString(),
      studentName: t.thesis.student.user.name,
      nim: t.thesis.student.nim,
    })),
  });
})
  .put(
    "/supervisors/:lecturerId/quota",
    requireRole("KEPALA_PRODI", "ADMIN_PRODI", "ADMIN_TI"),
    zValidator("json", quotaUpdateSchema),
    async (c) => {
      const ip = clientIp(c);
      const u = c.get("user");
      const lecturerId = c.req.param("lecturerId");
      const { quota } = c.req.valid("json");

      const existing = await db.query.lecturers.findFirst({
        where: eq(s.lecturers.id, lecturerId),
        with: { user: true },
      });
      if (!existing) return c.json({ error: "Data dosen tidak ditemukan" }, 404);

      await db.update(s.lecturers).set({ quota }).where(eq(s.lecturers.id, lecturerId));

      await audit(u.sub, "UPDATE_SUPERVISOR_QUOTA", "lecturer", lecturerId, {
        lecturerName: existing.user.name,
        oldQuota: existing.quota,
        newQuota: quota,
      }, ip);

      return c.json({ ok: true, lecturerId, quota });
    }
  )
  .put(
    "/supervisors/bulk-quota",
    requireRole("KEPALA_PRODI", "ADMIN_PRODI", "ADMIN_TI"),
    zValidator("json", quotaUpdateSchema),
    async (c) => {
      const ip = clientIp(c);
      const u = c.get("user");
      const { quota } = c.req.valid("json");

      await db.update(s.lecturers).set({ quota });

      await audit(u.sub, "BULK_UPDATE_SUPERVISOR_QUOTA", "lecturer", undefined, {
        newQuota: quota,
      }, ip);

      return c.json({ ok: true, quota });
    }
  );
