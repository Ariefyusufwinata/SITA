import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { and, desc, eq } from "drizzle-orm";
import { seminarAssignSchema, seminarEvaluationSchema, seminarSubmissionSchema } from "@sita/shared";
import { db, schema as s } from "../db";
import { authenticate, requireRole } from "../middleware/auth";
import {
  activeThesisOfStudent,
  audit,
  clientIp,
  isStaffRole,
  lecturerOf,
  notify,
  rolesOf,
  studentOf,
  type Env,
} from "../lib";

const seminarWith = {
  assigner: true,
  examiners: {
    with: { lecturer: { with: { user: true } } },
  },
  thesis: {
    with: {
      student: { with: { user: true } },
      supervisors: { with: { lecturer: { with: { user: true } } } },
    },
  },
  evaluations: {
    with: { lecturer: { with: { user: true } } },
  },
} as const;

type LoadedSeminar = NonNullable<Awaited<ReturnType<typeof loadSeminar>>>;

async function loadSeminar(id: string) {
  return db.query.seminars.findFirst({
    where: eq(s.seminars.id, id),
    with: seminarWith,
  });
}

function buildRequiredEvaluators(sem: LoadedSeminar) {
  const activeSupervisors = sem.thesis.supervisors.filter((sp) => sp.active);
  const sortedExaminers = [...sem.examiners].sort((a, b) => a.examinerRole.localeCompare(b.examinerRole));

  const map = new Map<string, { lecturerId: string; name: string; nip: string; role: string }>();
  for (const ex of sortedExaminers) {
    map.set(ex.lecturerId, {
      lecturerId: ex.lecturerId,
      name: ex.lecturer.user.name,
      nip: ex.lecturer.nip,
      role: ex.examinerRole,
    });
  }
  for (const sp of activeSupervisors) {
    if (!map.has(sp.lecturerId)) {
      map.set(sp.lecturerId, {
        lecturerId: sp.lecturerId,
        name: sp.lecturer.user.name,
        nip: sp.lecturer.nip,
        role: sp.supervisorType,
      });
    }
  }
  return Array.from(map.values());
}

function shapeSeminar(sem: LoadedSeminar, currentLecturerId: string | null, isSuperAdmin: boolean) {
  const activeSupervisors = sem.thesis.supervisors.filter((sp) => sp.active);
  const sortedExaminers = [...sem.examiners].sort((a, b) => a.examinerRole.localeCompare(b.examinerRole));
  const evaluatedIds = new Set(sem.evaluations.map((e) => e.lecturerId));
  const requiredEvaluators = buildRequiredEvaluators(sem);
  const isAssigned = sem.status !== "MENUNGGU_PENUGASAN" && sortedExaminers.length >= 2 && Boolean(sem.scheduledAt);

  const myEvaluatorEntry = currentLecturerId
    ? requiredEvaluators.find((ev) => ev.lecturerId === currentLecturerId)
    : undefined;
  const hasPendingEvaluator = requiredEvaluators.some((ev) => !evaluatedIds.has(ev.lecturerId));
  const canEvaluate =
    isAssigned &&
    sem.status !== "SELESAI" &&
    (isSuperAdmin ? hasPendingEvaluator : Boolean(myEvaluatorEntry && !evaluatedIds.has(myEvaluatorEntry.lecturerId)));

  return {
    id: sem.id,
    thesisId: sem.thesisId,
    thesisTitle: sem.thesis.title,
    studentName: sem.thesis.student.user.name,
    nim: sem.thesis.student.nim,
    proposalDocumentUrl: sem.proposalDocumentUrl,
    presentationNotes: sem.presentationNotes,
    status: sem.status,
    outcome: sem.outcome,
    scheduledAt: sem.scheduledAt ? sem.scheduledAt.toISOString() : null,
    location: sem.location ?? null,
    assignedByName: sem.assigner?.name ?? null,
    assignedAt: sem.assignedAt ? sem.assignedAt.toISOString() : null,
    createdAt: sem.createdAt.toISOString(),
    evaluationsCount: sem.evaluations.length,
    evaluationsRequired: isAssigned ? requiredEvaluators.length : 0,
    canEvaluate,
    examiners: sortedExaminers.map((ex) => ({
      lecturerId: ex.lecturerId,
      name: ex.lecturer.user.name,
      nip: ex.lecturer.nip,
      examinerRole: ex.examinerRole,
      evaluated: evaluatedIds.has(ex.lecturerId),
    })),
    supervisors: activeSupervisors.map((sp) => ({
      lecturerId: sp.lecturerId,
      name: sp.lecturer.user.name,
      nip: sp.lecturer.nip,
      supervisorType: sp.supervisorType,
      evaluated: evaluatedIds.has(sp.lecturerId),
    })),
    evaluations: sem.evaluations.map((ev) => ({
      id: ev.id,
      examinerId: ev.lecturerId,
      examinerName: ev.lecturer.user.name,
      examinerRole: ev.examinerRole,
      theoryMasteryScore: ev.theoryMasteryScore,
      methodologyScore: ev.methodologyScore,
      writingQualityScore: ev.writingQualityScore,
      averageScore: ((ev.theoryMasteryScore + ev.methodologyScore + ev.writingQualityScore) / 3).toFixed(1),
      comments: ev.comments,
      decision: ev.decision,
      submittedAt: ev.submittedAt.toISOString(),
    })),
  };
}

export const seminarRoutes = new Hono<Env>()
  .use(authenticate)

  // 1. Cek Kelayakan Seminar (Syarat: Minimal 4x Logbook Bimbingan Disetujui)
  .get("/eligibility", async (c) => {
    const u = c.get("user");
    const st = await studentOf(u.sub);
    if (!st) {
      return c.json({
        eligible: false,
        message: "Hanya mahasiswa yang dapat mendaftar seminar",
        approvedCount: 0,
        minRequired: 4,
        thesis: null as { id: string; title: string; stage: string } | null,
      });
    }

    const th = await activeThesisOfStudent(st.id);
    if (!th) {
      return c.json({
        eligible: false,
        message: "Tesis aktif tidak ditemukan",
        approvedCount: 0,
        minRequired: 4,
        thesis: null as { id: string; title: string; stage: string } | null,
      });
    }

    const approvedLogbooks = await db.query.logbooks.findMany({
      where: and(eq(s.logbooks.thesisId, th.id), eq(s.logbooks.status, "DISETUJUI")),
    });

    const approvedCount = approvedLogbooks.length;
    const minRequired = 4;
    const eligible = approvedCount >= minRequired;

    return c.json({
      eligible,
      approvedCount,
      minRequired,
      thesis: {
        id: th.id,
        title: th.title,
        stage: th.stage,
      },
    });
  })

  // 2. Daftar dosen penguji yang tersedia untuk ditugaskan pada seminar
  .get("/lecturers", requireRole("KEPALA_PRODI", "KOORDINATOR", "ADMIN_PRODI"), async (c) => {
    const rows = await db.query.lecturers.findMany({
      with: { user: { with: { userRoles: { with: { role: true } } } } },
    });
    return c.json(
      rows
        .filter((l) => l.user.userRoles.some((ur) => ur.role.code === "PENGUJI"))
        .map((l) => ({
          id: l.id,
          userId: l.userId,
          name: l.user.name,
          nip: l.nip,
          expertise: l.expertise,
        }))
    );
  })

  // 3. Ambil Pendaftaran Seminar Mahasiswa yang Sedang Login
  .get("/my", async (c) => {
    const u = c.get("user");
    const st = await studentOf(u.sub);
    if (!st) return c.json({ error: "Data mahasiswa tidak ditemukan" }, 404);

    const th = await activeThesisOfStudent(st.id);
    if (!th) return c.json({ error: "Tesis aktif tidak ditemukan" }, 404);

    const sem = await db.query.seminars.findFirst({
      where: eq(s.seminars.thesisId, th.id),
      orderBy: desc(s.seminars.createdAt),
      with: seminarWith,
    });

    return c.json(sem ? shapeSeminar(sem, null, false) : null);
  })

  // 4. Mahasiswa Mendaftarkan Seminar
  .post("/", requireRole("MAHASISWA"), zValidator("json", seminarSubmissionSchema), async (c) => {
    const ip = clientIp(c);
    const u = c.get("user");
    const st = await studentOf(u.sub);
    if (!st) return c.json({ error: "Data mahasiswa tidak ditemukan" }, 400);

    const th = await activeThesisOfStudent(st.id);
    if (!th) return c.json({ error: "Tesis aktif tidak ditemukan" }, 400);

    const existing = await db.query.seminars.findFirst({
      where: eq(s.seminars.thesisId, th.id),
      orderBy: desc(s.seminars.createdAt),
    });
    if (existing && existing.outcome !== "TIDAK_LULUS") {
      return c.json({ error: "Anda sudah mengajukan pendaftaran seminar untuk tesis ini" }, 409);
    }

    const approvedLogbooks = await db.query.logbooks.findMany({
      where: and(eq(s.logbooks.thesisId, th.id), eq(s.logbooks.status, "DISETUJUI")),
    });

    if (approvedLogbooks.length < 4) {
      return c.json(
        {
          error: `Belum memenuhi syarat pendaftaran seminar! Minimal 4x bimbingan disetujui (saat ini baru ${approvedLogbooks.length}x).`,
        },
        400
      );
    }

    const body = c.req.valid("json");

    const [row] = await db
      .insert(s.seminars)
      .values({
        thesisId: th.id,
        proposalDocumentUrl: body.proposalDocumentUrl,
        presentationNotes: body.presentationNotes,
        status: "MENUNGGU_PENUGASAN",
      })
      .returning();

    await db.update(s.thesisProjects).set({ stage: "SEMINAR" }).where(eq(s.thesisProjects.id, th.id));

    await audit(u.sub, "SEMINAR_SUBMIT", "seminar", row.id, { thesisId: th.id }, ip);
    return c.json(row, 201);
  })

  // 5. Penugasan 2 Dosen Penguji & Penetapan Tanggal Seminar
  .post(
    "/:id/assign",
    requireRole("KEPALA_PRODI", "KOORDINATOR", "ADMIN_PRODI"),
    zValidator("json", seminarAssignSchema),
    async (c) => {
      const ip = clientIp(c);
      const u = c.get("user");
      const seminarId = c.req.param("id");
      const body = c.req.valid("json");

      const sem = await loadSeminar(seminarId);
      if (!sem) return c.json({ error: "Pengajuan seminar tidak ditemukan" }, 404);
      if (sem.evaluations.length > 0) {
        return c.json({ error: "Tidak dapat mengubah penguji setelah penilaian dimulai" }, 409);
      }

      const scheduledDate = new Date(body.scheduledAt);
      if (Number.isNaN(scheduledDate.getTime())) {
        return c.json({ error: "Format tanggal & waktu seminar tidak valid" }, 400);
      }

      const [ex1, ex2] = await Promise.all([
        db.query.lecturers.findFirst({ where: eq(s.lecturers.id, body.examiner1Id), with: { user: true } }),
        db.query.lecturers.findFirst({ where: eq(s.lecturers.id, body.examiner2Id), with: { user: true } }),
      ]);
      if (!ex1 || !ex2) {
        return c.json({ error: "Dosen penguji tidak ditemukan" }, 404);
      }

      const [ex1Roles, ex2Roles] = await Promise.all([rolesOf(ex1.userId), rolesOf(ex2.userId)]);
      if (!ex1Roles.includes("PENGUJI") || !ex2Roles.includes("PENGUJI")) {
        return c.json({ error: "Dosen yang ditugaskan wajib memiliki peran Penguji" }, 400);
      }

      await db.transaction(async (tx) => {
        await tx.delete(s.seminarExaminers).where(eq(s.seminarExaminers.seminarId, sem.id));
        await tx.insert(s.seminarExaminers).values([
          { seminarId: sem.id, lecturerId: ex1.id, examinerRole: "PENGUJI_1" },
          { seminarId: sem.id, lecturerId: ex2.id, examinerRole: "PENGUJI_2" },
        ]);
        await tx
          .update(s.seminars)
          .set({
            scheduledAt: scheduledDate,
            location: body.location.trim() || null,
            assignedBy: u.sub,
            assignedAt: new Date(),
            status: "MENUNGGU_PENILAIAN",
            updatedAt: new Date(),
          })
          .where(eq(s.seminars.id, sem.id));
      });

      const dateLabel = scheduledDate.toLocaleString("id-ID", {
        dateStyle: "long",
        timeStyle: "short",
        timeZone: "Asia/Jakarta",
      });
      const locInfo = body.location.trim() ? ` (${body.location.trim()})` : "";

      await notify(
        sem.thesis.student.userId,
        "SEMINAR_SCHEDULED",
        "Jadwal & Penguji Seminar Ditetapkan",
        `Seminar proposal Anda dijadwalkan pada ${dateLabel}${locInfo} dengan penguji ${ex1.user.name} dan ${ex2.user.name}.`,
        sem.id
      );

      const notifiedUserIds = new Set<string>([sem.thesis.student.userId]);
      for (const ex of [ex1, ex2]) {
        if (!notifiedUserIds.has(ex.userId)) {
          notifiedUserIds.add(ex.userId);
          await notify(
            ex.userId,
            "SEMINAR_ASSIGNED_EXAMINER",
            "Penugasan Penguji Seminar Proposal",
            `Anda ditugaskan sebagai penguji seminar ${sem.thesis.student.user.name} pada ${dateLabel}${locInfo}.`,
            sem.id
          );
        }
      }
      for (const sp of sem.thesis.supervisors.filter((x) => x.active)) {
        if (!notifiedUserIds.has(sp.lecturer.userId)) {
          notifiedUserIds.add(sp.lecturer.userId);
          await notify(
            sp.lecturer.userId,
            "SEMINAR_SCHEDULED_SUPERVISOR",
            "Jadwal Seminar Mahasiswa Bimbingan",
            `Seminar mahasiswa bimbingan ${sem.thesis.student.user.name} dijadwalkan pada ${dateLabel}${locInfo}.`,
            sem.id
          );
        }
      }

      await audit(
        u.sub,
        "SEMINAR_ASSIGN",
        "seminar",
        sem.id,
        {
          scheduledAt: scheduledDate.toISOString(),
          location: body.location.trim() || null,
          examiner1Id: ex1.id,
          examiner2Id: ex2.id,
        },
        ip
      );

      const updated = await loadSeminar(sem.id);
      return c.json(shapeSeminar(updated!, null, u.role === "ADMIN_TI"));
    }
  )

  // 6. Daftar Pengajuan Seminar (dibatasi ketat berdasarkan peran / deny-by-default)
  .get("/", async (c) => {
    const u = c.get("user");
    const isSuperAdmin = u.role === "ADMIN_TI";
    const lc = await lecturerOf(u.sub);

    if (u.role === "MAHASISWA") {
      const st = await studentOf(u.sub);
      const th = st && (await activeThesisOfStudent(st.id));
      if (!th) return c.json([]);
      const mine = await db.query.seminars.findMany({
        where: eq(s.seminars.thesisId, th.id),
        orderBy: desc(s.seminars.createdAt),
        with: seminarWith,
      });
      return c.json(mine.map((sem) => shapeSeminar(sem, null, false)));
    }

    if (u.role === "PEMBIMBING" || u.role === "PENGUJI") {
      if (!lc) return c.json([]);
      const all = await db.query.seminars.findMany({
        orderBy: desc(s.seminars.createdAt),
        with: seminarWith,
      });
      const filtered = all.filter((sem) => {
        const isSup = sem.thesis.supervisors.some((sp) => sp.active && sp.lecturerId === lc.id);
        const isEx = sem.examiners.some((ex) => ex.lecturerId === lc.id);
        return isSup || isEx;
      });
      return c.json(filtered.map((sem) => shapeSeminar(sem, lc.id, false)));
    }

    if (isStaffRole(u.role)) {
      const all = await db.query.seminars.findMany({
        orderBy: desc(s.seminars.createdAt),
        with: seminarWith,
      });
      return c.json(all.map((sem) => shapeSeminar(sem, lc?.id ?? null, isSuperAdmin)));
    }

    return c.json([]);
  })

  // 7. Penilaian Seminar oleh Dosen Penguji & Dosen Pembimbing
  .post(
    "/evaluate",
    requireRole("PENGUJI", "PEMBIMBING", "KOORDINATOR", "KEPALA_PRODI"),
    zValidator("json", seminarEvaluationSchema),
    async (c) => {
      const ip = clientIp(c);
      const u = c.get("user");
      const body = c.req.valid("json");
      const isSuperAdmin = u.role === "ADMIN_TI";

      const sem = await loadSeminar(body.seminarId);
      if (!sem) return c.json({ error: "Seminar tidak ditemukan" }, 404);

      if (sem.status === "MENUNGGU_PENUGASAN" || sem.examiners.length < 2 || !sem.scheduledAt) {
        return c.json(
          { error: "Dosen penguji dan tanggal seminar wajib ditetapkan terlebih dahulu sebelum penilaian." },
          400
        );
      }

      if (sem.status === "SELESAI") {
        return c.json({ error: "Seminar ini sudah selesai dinilai" }, 400);
      }

      const requiredEvaluators = buildRequiredEvaluators(sem);
      const evaluatedIds = new Set(sem.evaluations.map((e) => e.lecturerId));

      let lc = await lecturerOf(u.sub);
      if (!lc && isSuperAdmin) {
        const nextPending = requiredEvaluators.find((ev) => !evaluatedIds.has(ev.lecturerId));
        if (nextPending) {
          lc = await db.query.lecturers.findFirst({ where: eq(s.lecturers.id, nextPending.lecturerId) });
        }
      }
      if (!lc) return c.json({ error: "Hanya dosen pembimbing atau penguji yang dapat melakukan penilaian" }, 403);

      let evaluatorEntry = requiredEvaluators.find((ev) => ev.lecturerId === lc!.id);
      if (!evaluatorEntry && isSuperAdmin) {
        const nextPending = requiredEvaluators.find((ev) => !evaluatedIds.has(ev.lecturerId));
        if (nextPending) {
          lc = await db.query.lecturers.findFirst({ where: eq(s.lecturers.id, nextPending.lecturerId) });
          evaluatorEntry = nextPending;
        }
      }

      if (!evaluatorEntry) {
        return c.json({ error: "Anda bukan dosen pembimbing atau penguji yang ditugaskan untuk seminar ini" }, 403);
      }

      if (evaluatedIds.has(evaluatorEntry.lecturerId)) {
        return c.json({ error: "Anda sudah memberikan penilaian untuk seminar ini" }, 400);
      }

      const [newEval] = await db
        .insert(s.seminarEvaluations)
        .values({
          seminarId: sem.id,
          lecturerId: evaluatorEntry.lecturerId,
          examinerRole: evaluatorEntry.role,
          theoryMasteryScore: body.theoryMasteryScore,
          methodologyScore: body.methodologyScore,
          writingQualityScore: body.writingQualityScore,
          comments: body.comments,
          decision: body.decision,
        })
        .returning();

      const totalEvals = sem.evaluations.length + 1;
      let finalOutcome = sem.outcome;
      let finalStatus = sem.status;

      if (totalEvals >= requiredEvaluators.length) {
        finalStatus = "SELESAI";
        const allDecisions = [...sem.evaluations.map((e) => e.decision), body.decision];
        if (allDecisions.includes("TIDAK_LULUS")) {
          finalOutcome = "TIDAK_LULUS";
        } else if (allDecisions.includes("LULUS_DENGAN_REVISI")) {
          finalOutcome = "LULUS_DENGAN_REVISI";
        } else {
          finalOutcome = "LULUS";
        }

        await db
          .update(s.seminars)
          .set({ status: finalStatus, outcome: finalOutcome, updatedAt: new Date() })
          .where(eq(s.seminars.id, sem.id));

        await notify(
          sem.thesis.student.userId,
          "SEMINAR_EVALUATED",
          "Hasil Seminar Proposal Diumumkan",
          `Seminar proposal thesis Anda telah dinilai lengkap oleh dosen pembimbing & penguji (${totalEvals} penilai) dengan hasil akhir: ${finalOutcome}.`,
          sem.id
        );
      }

      await audit(
        u.sub,
        "SEMINAR_EVALUATE",
        "seminar_evaluation",
        newEval.id,
        {
          seminarId: sem.id,
          examinerRole: evaluatorEntry.role,
          decision: body.decision,
          totalEvals,
          requiredEvals: requiredEvaluators.length,
        },
        ip
      );

      return c.json({
        evaluation: newEval,
        status: finalStatus,
        outcome: finalOutcome,
        totalEvals,
        evaluationsRequired: requiredEvaluators.length,
      });
    }
  )

  // 8. Detail Satu Seminar (dengan validasi kepemilikan / penugasan)
  .get("/:id", async (c) => {
    const u = c.get("user");
    const lc = await lecturerOf(u.sub);
    const sem = await loadSeminar(c.req.param("id"));
    if (!sem) return c.json({ error: "Data seminar tidak ditemukan" }, 404);

    let allowed = isStaffRole(u.role);
    if (!allowed && u.role === "MAHASISWA") {
      allowed = sem.thesis.student.userId === u.sub;
    } else if (!allowed && (u.role === "PEMBIMBING" || u.role === "PENGUJI") && lc) {
      const isSup = sem.thesis.supervisors.some((sp) => sp.active && sp.lecturerId === lc.id);
      const isEx = sem.examiners.some((ex) => ex.lecturerId === lc.id);
      allowed = isSup || isEx;
    }

    if (!allowed) {
      return c.json({ error: "Anda tidak memiliki izin melihat detail seminar ini" }, 403);
    }

    return c.json(shapeSeminar(sem, lc?.id ?? null, u.role === "ADMIN_TI"));
  });
