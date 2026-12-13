import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { and, asc, desc, eq } from "drizzle-orm";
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
  type SessionUser,
} from "../lib";
import {
  INLINE_SAFE_MIMES,
  MAX_FILE_SIZE_BYTES,
  sanitizeFileName,
  verifyUploadedFile,
} from "../services/fileValidation";
import {
  buildSftpGoFileUrl,
  deleteFromSftpGo,
  downloadFromSftpGo,
  isSftpGoConfigured,
  uploadToSftpGo,
} from "../services/sftpgo";

const MAX_SEMINAR_FILES = 10;
const LOCAL_SEMINAR_UPLOAD_ROOT = path.resolve(process.cwd(), "uploads", "seminars");

const seminarWith = {
  assigner: true,
  documents: {
    orderBy: asc(s.seminarDocuments.uploadedAt),
  },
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

function resolveLocalSeminarFile(relativeKey: string): string {
  const full = path.resolve(LOCAL_SEMINAR_UPLOAD_ROOT, relativeKey);
  if (!full.startsWith(LOCAL_SEMINAR_UPLOAD_ROOT + path.sep)) {
    throw new Error("Path berkas seminar tidak valid");
  }
  return full;
}

interface VerifiedUploadItem {
  safeName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  buf: Uint8Array;
}

async function parseAndVerifySeminarFiles(files: File[]): Promise<
  { ok: true; items: VerifiedUploadItem[] } | { ok: false; error: string }
> {
  if (files.length > MAX_SEMINAR_FILES) {
    return { ok: false, error: `Maksimal ${MAX_SEMINAR_FILES} berkas per unggahan seminar` };
  }

  const items: VerifiedUploadItem[] = [];
  for (const rawFile of files) {
    if (rawFile.size === 0) {
      return { ok: false, error: `Berkas "${rawFile.name}" kosong dan tidak dapat diunggah` };
    }
    if (rawFile.size > MAX_FILE_SIZE_BYTES) {
      return { ok: false, error: `Berkas "${rawFile.name}" melebihi batas maksimal 25 MB` };
    }
    const buf = new Uint8Array(await rawFile.arrayBuffer());
    const check = verifyUploadedFile(rawFile.name, buf);
    if (!check.ok) {
      return { ok: false, error: `${rawFile.name}: ${check.error}` };
    }
    items.push({
      safeName: sanitizeFileName(rawFile.name),
      mimeType: check.mimeType,
      sizeBytes: rawFile.size,
      sha256: crypto.createHash("sha256").update(buf).digest("hex"),
      buf,
    });
  }
  return { ok: true, items };
}

async function persistSeminarFiles(seminarId: string, uploaderId: string, items: VerifiedUploadItem[]) {
  const saved: (typeof s.seminarDocuments.$inferSelect)[] = [];
  const useSftp = isSftpGoConfigured();

  for (const item of items) {
    const uniqueName = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${item.safeName}`;
    let storageType: "SFTPGO" | "LOCAL" = "LOCAL";
    let objectKey: string;

    if (useSftp) {
      const remotePath = `/seminars/${seminarId}/${uniqueName}`;
      await uploadToSftpGo(remotePath, item.buf);
      storageType = "SFTPGO";
      objectKey = buildSftpGoFileUrl(remotePath);
    } else {
      const relPath = path.join(seminarId, uniqueName);
      const absPath = resolveLocalSeminarFile(relPath);
      await fs.mkdir(path.dirname(absPath), { recursive: true });
      await fs.writeFile(absPath, item.buf);
      objectKey = relPath;
    }

    const [row] = await db
      .insert(s.seminarDocuments)
      .values({
        seminarId,
        fileName: item.safeName,
        mimeType: item.mimeType,
        sizeBytes: item.sizeBytes,
        sha256Checksum: item.sha256,
        storageType,
        objectKey,
        uploadedBy: uploaderId,
      })
      .returning();
    saved.push(row!);
  }
  return saved;
}

async function canViewSeminar(u: SessionUser, sem: LoadedSeminar): Promise<boolean> {
  if (isStaffRole(u.role)) return true;
  if (u.role === "MAHASISWA") {
    return sem.thesis.student.userId === u.sub;
  }
  if (u.role === "PEMBIMBING" || u.role === "PENGUJI") {
    const lc = await lecturerOf(u.sub);
    if (!lc) return false;
    const isSup = sem.thesis.supervisors.some((sp) => sp.active && sp.lecturerId === lc.id);
    const isEx = sem.examiners.some((ex) => ex.lecturerId === lc.id);
    return isSup || isEx;
  }
  return false;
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
    documents: (sem.documents ?? []).map((d) => ({
      id: d.id,
      fileName: d.fileName,
      mimeType: d.mimeType,
      sizeBytes: d.sizeBytes,
      uploadedAt: d.uploadedAt.toISOString(),
    })),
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

  // 4. Mahasiswa Mendaftarkan Seminar (mendukung multi-file multipart/form-data maupun JSON URL)
  .post("/", requireRole("MAHASISWA"), async (c) => {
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

    const ct = (c.req.header("Content-Type") ?? "").toLowerCase();
    let rawUrl = "";
    let rawNotes = "";
    let rawFiles: File[] = [];

    if (ct.includes("multipart/form-data")) {
      const form = await c.req.parseBody({ all: true });
      rawUrl = typeof form["proposalDocumentUrl"] === "string" ? form["proposalDocumentUrl"] : "";
      rawNotes = typeof form["presentationNotes"] === "string" ? form["presentationNotes"] : "";
      const collected = form["files"] ?? form["files[]"] ?? form["file"];
      rawFiles = (Array.isArray(collected) ? collected : collected ? [collected] : []).filter(
        (f): f is File => f instanceof File && f.size >= 0
      );
    } else {
      const jsonBody = await c.req.json().catch(() => ({}));
      rawUrl = typeof jsonBody?.proposalDocumentUrl === "string" ? jsonBody.proposalDocumentUrl : "";
      rawNotes = typeof jsonBody?.presentationNotes === "string" ? jsonBody.presentationNotes : "";
    }

    const parsed = seminarSubmissionSchema.safeParse({
      proposalDocumentUrl: rawUrl,
      presentationNotes: rawNotes,
    });
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "Data pendaftaran seminar tidak valid" }, 400);
    }

    if (!parsed.data.proposalDocumentUrl && rawFiles.length === 0) {
      return c.json(
        { error: "Wajib mengunggah minimal 1 berkas dokumen atau menyertakan tautan dokumen proposal." },
        400
      );
    }

    const verified = await parseAndVerifySeminarFiles(rawFiles);
    if (!verified.ok) {
      await audit(u.sub, "SEMINAR_UPLOAD_REJECTED", "seminar", th.id, { reason: verified.error }, ip, "FAILURE");
      return c.json({ error: verified.error }, 400);
    }

    const [row] = await db
      .insert(s.seminars)
      .values({
        thesisId: th.id,
        proposalDocumentUrl: parsed.data.proposalDocumentUrl,
        presentationNotes: parsed.data.presentationNotes,
        status: "MENUNGGU_PENUGASAN",
      })
      .returning();

    if (verified.items.length > 0) {
      try {
        await persistSeminarFiles(row!.id, u.sub, verified.items);
      } catch (err: any) {
        await db.delete(s.seminars).where(eq(s.seminars.id, row!.id));
        return c.json({ error: err?.message ?? "Gagal menyimpan berkas lampiran seminar" }, 502);
      }
    }

    await db.update(s.thesisProjects).set({ stage: "SEMINAR" }).where(eq(s.thesisProjects.id, th.id));

    await audit(
      u.sub,
      "SEMINAR_SUBMIT",
      "seminar",
      row!.id,
      { thesisId: th.id, fileCount: verified.items.length },
      ip
    );
    const created = await loadSeminar(row!.id);
    return c.json(created ? shapeSeminar(created, null, false) : row, 201);
  })

  // 4b. Unggah berkas tambahan pada seminar yang sudah terdaftar (multi-file)
  .post("/:id/files", requireRole("MAHASISWA"), async (c) => {
    const ip = clientIp(c);
    const u = c.get("user");
    const seminarId = c.req.param("id");

    const sem = await loadSeminar(seminarId);
    if (!sem) return c.json({ error: "Data seminar tidak ditemukan" }, 404);

    if (u.role !== "ADMIN_TI" && sem.thesis.student.userId !== u.sub) {
      return c.json({ error: "Anda tidak memiliki izin mengunggah berkas ke seminar ini" }, 403);
    }
    if (sem.status === "SELESAI") {
      return c.json({ error: "Seminar telah selesai dinilai; berkas terkunci" }, 409);
    }

    const form = await c.req.parseBody({ all: true });
    const collected = form["files"] ?? form["files[]"] ?? form["file"];
    const rawFiles = (Array.isArray(collected) ? collected : collected ? [collected] : []).filter(
      (f): f is File => f instanceof File
    );

    if (rawFiles.length === 0) {
      return c.json({ error: "Pilih minimal 1 berkas untuk diunggah" }, 400);
    }

    const currentCount = sem.documents?.length ?? 0;
    if (currentCount + rawFiles.length > MAX_SEMINAR_FILES) {
      return c.json({ error: `Total berkas seminar maksimal ${MAX_SEMINAR_FILES} berkas` }, 400);
    }

    const verified = await parseAndVerifySeminarFiles(rawFiles);
    if (!verified.ok) {
      await audit(u.sub, "SEMINAR_UPLOAD_REJECTED", "seminar", seminarId, { reason: verified.error }, ip, "FAILURE");
      return c.json({ error: verified.error }, 400);
    }

    const saved = await persistSeminarFiles(sem.id, u.sub, verified.items);
    await audit(u.sub, "SEMINAR_FILES_UPLOAD", "seminar", sem.id, { count: saved.length }, ip);

    return c.json(
      saved.map((d) => ({
        id: d.id,
        fileName: d.fileName,
        mimeType: d.mimeType,
        sizeBytes: d.sizeBytes,
        uploadedAt: d.uploadedAt.toISOString(),
      })),
      201
    );
  })

  // 4c. Unduh atau preview satu berkas lampiran seminar (dengan otorisasi ABAC)
  .get("/:id/files/:fileId/download", async (c) => {
    const u = c.get("user");
    const seminarId = c.req.param("id");
    const fileId = c.req.param("fileId");
    const requestedInline = c.req.query("inline") === "1";

    const sem = await loadSeminar(seminarId);
    if (!sem) return c.json({ error: "Data seminar tidak ditemukan" }, 404);
    if (!(await canViewSeminar(u, sem))) {
      return c.json({ error: "Anda tidak memiliki izin mengunduh berkas seminar ini" }, 403);
    }

    const doc = (sem.documents ?? []).find((d) => d.id === fileId);
    if (!doc) return c.json({ error: "Berkas seminar tidak ditemukan" }, 404);

    let fileBody: BodyInit;
    if (doc.storageType === "SFTPGO") {
      if (!isSftpGoConfigured()) {
        return c.json({ error: "Storage SFTPGo belum dikonfigurasi" }, 503);
      }
      const res = await downloadFromSftpGo(doc.objectKey);
      fileBody = res.body;
    } else {
      const absPath = resolveLocalSeminarFile(doc.objectKey);
      const buf = await fs.readFile(absPath).catch(() => null);
      if (!buf) return c.json({ error: "Berkas fisik tidak ditemukan di server" }, 404);
      fileBody = new Uint8Array(buf);
    }

    const allowInline = requestedInline && INLINE_SAFE_MIMES.has(doc.mimeType);
    const disposition = allowInline ? "inline" : "attachment";

    return new Response(fileBody, {
      status: 200,
      headers: {
        "Content-Type": doc.mimeType || "application/octet-stream",
        "Content-Disposition": `${disposition}; filename="${sanitizeFileName(doc.fileName)}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  })

  // 4d. Hapus satu berkas lampiran seminar (pemilik saat belum selesai, atau ADMIN_TI)
  .delete("/:id/files/:fileId", requireRole("MAHASISWA"), async (c) => {
    const ip = clientIp(c);
    const u = c.get("user");
    const seminarId = c.req.param("id");
    const fileId = c.req.param("fileId");

    const sem = await loadSeminar(seminarId);
    if (!sem) return c.json({ error: "Data seminar tidak ditemukan" }, 404);
    if (u.role !== "ADMIN_TI" && sem.thesis.student.userId !== u.sub) {
      return c.json({ error: "Anda tidak memiliki izin menghapus berkas ini" }, 403);
    }
    if (sem.status === "SELESAI" && u.role !== "ADMIN_TI") {
      return c.json({ error: "Seminar telah selesai dinilai; berkas tidak dapat dihapus" }, 409);
    }

    const doc = (sem.documents ?? []).find((d) => d.id === fileId);
    if (!doc) return c.json({ error: "Berkas tidak ditemukan" }, 404);

    if (doc.storageType === "SFTPGO" && isSftpGoConfigured()) {
      await deleteFromSftpGo(doc.objectKey).catch(() => {});
    } else if (doc.storageType === "LOCAL") {
      await fs.unlink(resolveLocalSeminarFile(doc.objectKey)).catch(() => {});
    }

    await db.delete(s.seminarDocuments).where(eq(s.seminarDocuments.id, doc.id));
    await audit(u.sub, "SEMINAR_FILE_DELETE", "seminar_document", doc.id, { seminarId, fileName: doc.fileName }, ip);
    return c.json({ ok: true });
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

    if (!(await canViewSeminar(u, sem))) {
      return c.json({ error: "Anda tidak memiliki izin melihat detail seminar ini" }, 403);
    }

    return c.json(shapeSeminar(sem, lc?.id ?? null, u.role === "ADMIN_TI"));
  });
