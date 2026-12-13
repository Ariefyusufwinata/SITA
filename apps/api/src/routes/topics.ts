import { z } from "zod";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import {
  proposeTopicSchema,
  topicDraftAnalyzeSchema,
  topicInputSchema,
  topicProposalDecisionSchema,
} from "@sita/shared";
import { db, schema as s } from "../db";
import { analyzeTopic } from "../services/topicAnalyzer";
import { authenticate, requireRole } from "../middleware/auth";
import {
  activeTerm,
  audit,
  clientIp,
  isStaffRole,
  lecturerOf,
  notify,
  studentOf,
  type Env,
} from "../lib";

class HttpError extends Error {
  constructor(
    public status: 400 | 403 | 404 | 409,
    message: string
  ) {
    super(message);
  }
}

export const topicRoutes = new Hono<Env>()
  .use(authenticate)

  // 0. Daftar Dosen Pembimbing beserta Batas Kuota Anak Bimbingan Dinamis dari Database
  .get("/supervisors", async (c) => {
    const list = await db.query.lecturers.findMany({
      with: {
        user: true,
        assignments: {
          where: eq(s.supervisorAssignments.active, true),
        },
      },
    });

    return c.json(
      list.map((lc) => {
        const activeSupervisees = lc.assignments.length;
        const quota = lc.quota ?? 5;
        return {
          id: lc.id,
          name: lc.user.name,
          nip: lc.nip,
          expertise: lc.expertise,
          activeSupervisees,
          quota,
          isAvailable: activeSupervisees < quota,
        };
      })
    );
  })

  // 0b. Daftar Pengajuan Topik Mandiri yang Menunggu Persetujuan Dosen / Koordinator
  .get("/proposals", async (c) => {
    const u = c.get("user");
    const pendingTheses = await db.query.thesisProjects.findMany({
      where: eq(s.thesisProjects.status, "NONAKTIF"),
      with: {
        student: { with: { user: true } },
        term: true,
        program: true,
        supervisors: {
          where: and(eq(s.supervisorAssignments.active, false), isNull(s.supervisorAssignments.effectiveTo)),
          with: { lecturer: { with: { user: true } } },
        },
      },
    });

    const validProposals = pendingTheses.filter((th) => th.supervisors.length > 0);

    let scoped = validProposals;
    if (u.role === "MAHASISWA") {
      scoped = validProposals.filter((th) => th.student.userId === u.sub);
    } else if (u.role === "PEMBIMBING") {
      const lc = await lecturerOf(u.sub);
      scoped = lc
        ? validProposals.filter((th) => th.supervisors.some((sp) => sp.lecturerId === lc.id))
        : [];
    } else if (!isStaffRole(u.role)) {
      scoped = [];
    }

    return c.json(
      scoped.map((th) => {
        const sp = th.supervisors[0]!;
        return {
          thesisId: th.id,
          title: th.title,
          studentName: th.student.user.name,
          nim: th.student.nim,
          lecturerId: sp.lecturerId,
          lecturerName: sp.lecturer.user.name,
          lecturerNip: sp.lecturer.nip,
          term: `${th.term.year} ${th.term.semester === "GANJIL" ? "Ganjil" : "Genap"}`,
          proposedAt: sp.effectiveFrom.toISOString(),
        };
      })
    );
  })

  // 0c. Persetujuan atau Penolakan Pengajuan Topik Mandiri oleh Dosen Pembimbing Tujuan / Pengelola Prodi
  .post(
    "/proposals/:thesisId/decide",
    requireRole("PEMBIMBING", "KOORDINATOR", "KEPALA_PRODI", "ADMIN_PRODI"),
    zValidator("json", topicProposalDecisionSchema),
    async (c) => {
      const ip = clientIp(c);
      const u = c.get("user");
      const thesisId = c.req.param("thesisId");
      const { decision } = c.req.valid("json");
      const myLc = await lecturerOf(u.sub);

      try {
        const result = await db.transaction(async (tx) => {
          const lockedThesis = await tx.execute(
            sql`SELECT id, student_id, title, status FROM thesis_projects WHERE id = ${thesisId} FOR UPDATE`
          );
          const thRow = lockedThesis.rows[0] as
            | { id: string; student_id: string; title: string; status: string }
            | undefined;
          if (!thRow || thRow.status !== "NONAKTIF") {
            throw new HttpError(404, "Pengajuan topik mandiri tidak ditemukan atau sudah diproses");
          }

          const pendingAssign = await tx.query.supervisorAssignments.findFirst({
            where: and(
              eq(s.supervisorAssignments.thesisId, thesisId),
              eq(s.supervisorAssignments.active, false),
              isNull(s.supervisorAssignments.effectiveTo)
            ),
          });
          if (!pendingAssign) {
            throw new HttpError(404, "Penugasan pembimbing untuk pengajuan ini tidak ditemukan");
          }

          if (!isStaffRole(u.role) && (!myLc || pendingAssign.lecturerId !== myLc.id)) {
            throw new HttpError(403, "Anda hanya dapat memproses pengajuan topik yang ditujukan kepada Anda");
          }

          const lockedLc = await tx.execute(
            sql`SELECT id, user_id, quota FROM lecturers WHERE id = ${pendingAssign.lecturerId} FOR UPDATE`
          );
          const lcRow = lockedLc.rows[0] as { id: string; user_id: string; quota: number | null } | undefined;
          if (!lcRow) {
            throw new HttpError(404, "Data dosen pembimbing tidak ditemukan");
          }

          const student = await tx.query.students.findFirst({
            where: eq(s.students.id, thRow.student_id),
            with: { user: true },
          });

          if (decision === "DITOLAK") {
            await tx.delete(s.thesisProjects).where(eq(s.thesisProjects.id, thesisId));
            return {
              approved: false,
              studentUserId: student?.userId ?? null,
              title: thRow.title,
              lecturerId: lcRow.id,
            };
          }

          // Cek ulang kuota dosen di dalam transaksi terkunci sebelum menyetujui
          const activeCountRes = await tx.execute(
            sql`SELECT count(*)::int AS cnt FROM supervisor_assignments WHERE lecturer_id = ${lcRow.id} AND active = true`
          );
          const activeCount = Number(activeCountRes.rows[0]?.cnt ?? 0);
          const quota = lcRow.quota ?? 5;
          if (activeCount >= quota) {
            throw new HttpError(
              409,
              `Kuota bimbingan dosen telah penuh (${activeCount}/${quota} mahasiswa). Pengajuan tidak dapat disetujui.`
            );
          }

          await tx
            .update(s.thesisProjects)
            .set({ status: "AKTIF" })
            .where(eq(s.thesisProjects.id, thesisId));
          await tx
            .update(s.supervisorAssignments)
            .set({ active: true, effectiveFrom: new Date() })
            .where(eq(s.supervisorAssignments.id, pendingAssign.id));

          return {
            approved: true,
            studentUserId: student?.userId ?? null,
            title: thRow.title,
            lecturerId: lcRow.id,
          };
        });

        if (result.studentUserId) {
          if (result.approved) {
            await notify(
              result.studentUserId,
              "TOPIC_PROPOSAL_APPROVED",
              "Pengajuan Topik Mandiri Disetujui",
              `Pengajuan topik mandiri "${result.title}" telah disetujui oleh ${u.name}. Anda kini dapat mengisi logbook bimbingan.`,
              `thesis:${thesisId}`
            );
          } else {
            await notify(
              result.studentUserId,
              "TOPIC_PROPOSAL_REJECTED",
              "Pengajuan Topik Mandiri Ditolak",
              `Pengajuan topik mandiri "${result.title}" belum dapat disetujui oleh ${u.name}. Silakan pilih topik katalog atau ajukan topik baru.`,
              undefined
            );
          }
        }

        await audit(
          u.sub,
          result.approved ? "TOPIC_PROPOSAL_APPROVE" : "TOPIC_PROPOSAL_REJECT",
          "thesis",
          thesisId,
          { title: result.title, lecturerId: result.lecturerId },
          ip
        );

        return c.json({
          ok: true,
          decision,
          message: result.approved
            ? `Topik mandiri "${result.title}" berhasil disetujui dan diaktifkan.`
            : `Pengajuan topik "${result.title}" telah ditolak.`,
        });
      } catch (err) {
        if (err instanceof HttpError) {
          return c.json({ error: err.message }, err.status);
        }
        throw err;
      }
    }
  )

  // 1. Ambil daftar katalog topik riset
  .get("/", async (c) => {
    const rows = await db.query.researchTopics.findMany({
      orderBy: desc(s.researchTopics.createdAt),
      with: {
        lecturer: { with: { user: true } },
        term: true,
        program: true,
      },
    });

    return c.json(
      rows.map((r) => ({
        id: r.id,
        title: r.title,
        description: r.description,
        focusArea: r.focusArea,
        quota: r.quota,
        taken: r.taken,
        status: r.status,
        lecturer: {
          id: r.lecturer.id,
          name: r.lecturer.user.name,
          nip: r.lecturer.nip,
          expertise: r.lecturer.expertise,
        },
        term: `${r.term.year} ${r.term.semester === "GANJIL" ? "Ganjil" : "Genap"}`,
        program: r.program.name,
      }))
    );
  })

  // 1b. Analisa 1-klik draft topik mandiri (sebelum disimpan/diajukan)
  .post("/analyze-draft", zValidator("json", topicDraftAnalyzeSchema), async (c) => {
    const ip = clientIp(c);
    const u = c.get("user");
    const body = c.req.valid("json");

    const result = await analyzeTopic({
      topicId: null,
      title: body.title,
      description: body.description ?? "",
      focusArea: body.focusArea ?? "",
      lecturerId: body.lecturerId || null,
      topicQuotaRemaining: null,
      useAi: body.useAi ?? false,
    });

    await audit(u.sub, "ANALYZE_TOPIC_DRAFT", "research_topics", undefined, {
      title: body.title,
      score: result.readinessScore,
      crawlerStatus: result.crawler.status,
      referencesCount: result.crawler.references.length,
    }, ip);

    return c.json(result);
  })

  // 2. Ambil detail satu topik
  .get("/:id", async (c) => {
    const topic = await db.query.researchTopics.findFirst({
      where: eq(s.researchTopics.id, c.req.param("id")),
      with: { lecturer: { with: { user: true } }, term: true, program: true },
    });
    if (!topic) return c.json({ error: "Topik riset tidak ditemukan" }, 404);
    return c.json({
      id: topic.id,
      title: topic.title,
      description: topic.description,
      focusArea: topic.focusArea,
      quota: topic.quota,
      taken: topic.taken,
      status: topic.status,
      lecturer: {
        id: topic.lecturer.id,
        name: topic.lecturer.user.name,
        nip: topic.lecturer.nip,
        expertise: topic.lecturer.expertise,
      },
    });
  })

  // 2b. Analisa 1-klik topik riset katalog + crawl referensi akademik (+ opsional pendalaman AI)
  .post(
    "/:id/analyze",
    zValidator("json", z.object({ useAi: z.boolean().optional().default(false) }).optional().default({})),
    async (c) => {
      const ip = clientIp(c);
      const u = c.get("user");
      const id = c.req.param("id");
      const body = c.req.valid("json");

      const topic = await db.query.researchTopics.findFirst({
        where: eq(s.researchTopics.id, id),
        with: { lecturer: { with: { user: true } } },
      });
      if (!topic) return c.json({ error: "Topik riset tidak ditemukan" }, 404);

      const remaining = topic.status === "TERSEDIA" ? Math.max(0, topic.quota - topic.taken) : 0;
      const result = await analyzeTopic({
        topicId: topic.id,
        title: topic.title,
        description: topic.description,
        focusArea: topic.focusArea,
        lecturerId: topic.lecturerId,
        topicQuotaRemaining: remaining,
        useAi: body?.useAi ?? false,
      });

      await audit(u.sub, "ANALYZE_TOPIC", "research_topics", topic.id, {
        title: topic.title,
        score: result.readinessScore,
        crawlerStatus: result.crawler.status,
        referencesCount: result.crawler.references.length,
        useAi: body?.useAi ?? false,
      }, ip);

      return c.json(result);
    }
  )

  // 3. Tambah Topik Baru (PEMBIMBING dibatasi hanya untuk dirinya sendiri)
  .post(
    "/",
    requireRole("ADMIN_PRODI", "KOORDINATOR", "PEMBIMBING", "KEPALA_PRODI"),
    zValidator("json", topicInputSchema),
    async (c) => {
      const ip = clientIp(c);
      const u = c.get("user");
      const body = c.req.valid("json");
      const term = await activeTerm();
      const program = await db.query.programs.findFirst();
      if (!term || !program) {
        return c.json({ error: "Semester atau program studi aktif tidak ditemukan" }, 400);
      }

      let targetLecturerId = body.lecturerId;
      if (u.role === "PEMBIMBING") {
        const myLc = await lecturerOf(u.sub);
        if (!myLc) return c.json({ error: "Profil dosen pembimbing tidak ditemukan" }, 403);
        if (body.lecturerId !== myLc.id) {
          await audit(u.sub, "TOPIC_CREATE_DENIED", "topic", body.lecturerId, {}, ip, "FAILURE");
          return c.json({ error: "Dosen pembimbing hanya dapat menambahkan topik untuk dirinya sendiri" }, 403);
        }
        targetLecturerId = myLc.id;
      }

      const lcExists = await db.query.lecturers.findFirst({ where: eq(s.lecturers.id, targetLecturerId) });
      if (!lcExists) return c.json({ error: "Dosen pembimbing tidak ditemukan" }, 404);

      const [row] = await db
        .insert(s.researchTopics)
        .values({
          programId: program.id,
          termId: term.id,
          lecturerId: targetLecturerId,
          title: body.title,
          description: body.description,
          focusArea: body.focusArea,
          quota: body.quota,
          taken: 0,
          status: body.status,
        })
        .returning();

      await audit(u.sub, "TOPIC_CREATE", "topic", row.id, { title: row.title }, ip);
      return c.json(row, 201);
    }
  )

  // 4. Update Topik (PEMBIMBING hanya dapat mengedit topiknya sendiri)
  .put(
    "/:id",
    requireRole("ADMIN_PRODI", "KOORDINATOR", "PEMBIMBING", "KEPALA_PRODI"),
    zValidator("json", topicInputSchema),
    async (c) => {
      const ip = clientIp(c);
      const u = c.get("user");
      const topicId = c.req.param("id");
      const body = c.req.valid("json");

      const existing = await db.query.researchTopics.findFirst({
        where: eq(s.researchTopics.id, topicId),
      });
      if (!existing) return c.json({ error: "Topik tidak ditemukan" }, 404);

      let targetLecturerId = body.lecturerId;
      if (u.role === "PEMBIMBING") {
        const myLc = await lecturerOf(u.sub);
        if (!myLc || existing.lecturerId !== myLc.id || body.lecturerId !== myLc.id) {
          await audit(u.sub, "TOPIC_UPDATE_DENIED", "topic", topicId, {}, ip, "FAILURE");
          return c.json({ error: "Dosen pembimbing hanya dapat mengubah topik riset miliknya sendiri" }, 403);
        }
        targetLecturerId = myLc.id;
      }

      if (body.quota < existing.taken) {
        return c.json(
          { error: `Kuota tidak boleh lebih kecil dari jumlah mahasiswa yang sudah mengambil (${existing.taken})` },
          400
        );
      }

      const lcExists = await db.query.lecturers.findFirst({ where: eq(s.lecturers.id, targetLecturerId) });
      if (!lcExists) return c.json({ error: "Dosen pembimbing tidak ditemukan" }, 404);

      const nextStatus =
        body.status === "DITUTUP"
          ? "DITUTUP"
          : existing.taken >= body.quota
            ? "PENUH"
            : "TERSEDIA";

      const [row] = await db
        .update(s.researchTopics)
        .set({
          lecturerId: targetLecturerId,
          title: body.title,
          description: body.description,
          focusArea: body.focusArea,
          quota: body.quota,
          status: nextStatus,
        })
        .where(eq(s.researchTopics.id, topicId))
        .returning();

      await audit(u.sub, "TOPIC_UPDATE", "topic", row.id, undefined, ip);
      return c.json(row);
    }
  )

  // 5. Hapus Topik (tolak jika sudah ada mahasiswa yang mengambil)
  .delete("/:id", requireRole("ADMIN_PRODI", "KOORDINATOR", "KEPALA_PRODI"), async (c) => {
    const ip = clientIp(c);
    const u = c.get("user");
    const topicId = c.req.param("id");

    const existing = await db.query.researchTopics.findFirst({
      where: eq(s.researchTopics.id, topicId),
    });
    if (!existing) return c.json({ error: "Topik tidak ditemukan" }, 404);
    if (existing.taken > 0) {
      return c.json({ error: "Topik yang sudah diambil mahasiswa tidak dapat dihapus" }, 409);
    }

    await db.delete(s.researchTopics).where(eq(s.researchTopics.id, topicId));
    await audit(u.sub, "TOPIC_DELETE", "topic", topicId, { title: existing.title }, ip);
    return c.json({ ok: true });
  })

  // 6. Topic Shopping: Mahasiswa Memilih Topik dengan Transaksi & Row Locking (Anti-TOCTOU)
  .post("/:id/select", requireRole("MAHASISWA"), async (c) => {
    const ip = clientIp(c);
    const u = c.get("user");
    const topicId = c.req.param("id");

    const st = await studentOf(u.sub);
    if (!st) return c.json({ error: "Data mahasiswa tidak ditemukan" }, 400);

    const term = await activeTerm();
    const program = await db.query.programs.findFirst();
    if (!term || !program) return c.json({ error: "Data akademik tidak lengkap" }, 400);

    try {
      const result = await db.transaction(async (tx) => {
        // Kunci baris mahasiswa agar satu mahasiswa tidak dapat mengirim 2 request pilih topik secara paralel
        await tx.execute(sql`SELECT id FROM students WHERE id = ${st.id} FOR UPDATE`);

        const existingTheses = await tx.query.thesisProjects.findMany({
          where: eq(s.thesisProjects.studentId, st.id),
        });
        if (existingTheses.some((th) => th.status === "AKTIF" && th.title)) {
          throw new HttpError(
            403,
            "Anda sudah memiliki topik tesis aktif. Mahasiswa yang sudah memiliki topik tidak dapat memilih topik lagi."
          );
        }
        if (existingTheses.some((th) => th.status === "NONAKTIF")) {
          throw new HttpError(
            409,
            "Anda memiliki pengajuan topik mandiri yang sedang menunggu persetujuan dosen pembimbing."
          );
        }

        // Kunci baris topik riset untuk mencegah race condition kuota topik
        const lockedTopic = await tx.execute(
          sql`SELECT id, lecturer_id, title, quota, taken, status FROM research_topics WHERE id = ${topicId} FOR UPDATE`
        );
        const topicRow = lockedTopic.rows[0] as
          | {
              id: string;
              lecturer_id: string;
              title: string;
              quota: number;
              taken: number;
              status: string;
            }
          | undefined;
        if (!topicRow) {
          throw new HttpError(404, "Topik tidak ditemukan");
        }
        if (topicRow.status !== "TERSEDIA" || topicRow.taken >= topicRow.quota) {
          throw new HttpError(409, "Kuota topik ini sudah penuh atau telah ditutup");
        }

        // Kunci baris dosen untuk mencegah race condition kuota bimbingan dosen
        const lockedLc = await tx.execute(
          sql`SELECT id, user_id, quota FROM lecturers WHERE id = ${topicRow.lecturer_id} FOR UPDATE`
        );
        const lcRow = lockedLc.rows[0] as { id: string; user_id: string; quota: number | null } | undefined;
        if (!lcRow) {
          throw new HttpError(404, "Dosen pembimbing tidak ditemukan");
        }

        const lecturerUser = await tx.query.users.findFirst({ where: eq(s.users.id, lcRow.user_id) });
        const lecturerName = lecturerUser?.name ?? "Dosen Pembimbing";

        const supCountRes = await tx.execute(
          sql`SELECT count(*)::int AS cnt FROM supervisor_assignments WHERE lecturer_id = ${lcRow.id} AND active = true`
        );
        const activeSupervisees = Number(supCountRes.rows[0]?.cnt ?? 0);
        const supervisorQuota = lcRow.quota ?? 5;
        if (activeSupervisees >= supervisorQuota) {
          throw new HttpError(
            409,
            `Dosen ${lecturerName} telah mencapai batas maksimal kuota bimbingan (${activeSupervisees}/${supervisorQuota} mahasiswa). Silakan pilih topik dari dosen lain.`
          );
        }

        const [newThesis] = await tx
          .insert(s.thesisProjects)
          .values({
            studentId: st.id,
            programId: program.id,
            termId: term.id,
            title: topicRow.title,
            stage: "PROPOSAL",
            status: "AKTIF",
          })
          .returning();

        await tx.insert(s.supervisorAssignments).values({
          thesisId: newThesis.id,
          lecturerId: lcRow.id,
          supervisorType: "PEMBIMBING_1",
          effectiveFrom: new Date(),
          active: true,
        });

        const newTaken = topicRow.taken + 1;
        await tx
          .update(s.researchTopics)
          .set({
            taken: newTaken,
            status: newTaken >= topicRow.quota ? "PENUH" : "TERSEDIA",
          })
          .where(eq(s.researchTopics.id, topicRow.id));

        return {
          thesisId: newThesis.id,
          title: topicRow.title,
          lecturerId: lcRow.id,
          lecturerUserId: lcRow.user_id,
          lecturerName,
        };
      });

      await notify(
        result.lecturerUserId,
        "TOPIC_SELECTED",
        "Mahasiswa Memilih Topik Riset Anda",
        `Mahasiswa ${u.name} (${st.nim}) telah memilih topik riset "${result.title}". Anda kini terdaftar sebagai Pembimbing 1.`,
        `thesis:${result.thesisId}`
      );

      await audit(
        u.sub,
        "TOPIC_SHOPPING_SELECT",
        "topic",
        topicId,
        {
          thesisId: result.thesisId,
          lecturerId: result.lecturerId,
        },
        ip
      );

      return c.json({
        ok: true,
        message: `Topik "${result.title}" berhasil dipilih. Dosen pembimbing Anda: ${result.lecturerName}.`,
        title: result.title,
        lecturerName: result.lecturerName,
      });
    } catch (err) {
      if (err instanceof HttpError) {
        return c.json({ error: err.message }, err.status);
      }
      throw err;
    }
  })

  // 7. Pengajuan Topik Mandiri Mahasiswa (Menunggu Persetujuan Dosen Pembimbing / Koordinator)
  .post("/propose", requireRole("MAHASISWA"), zValidator("json", proposeTopicSchema), async (c) => {
    const ip = clientIp(c);
    const u = c.get("user");
    const body = c.req.valid("json");

    const st = await studentOf(u.sub);
    if (!st) return c.json({ error: "Data mahasiswa tidak ditemukan" }, 400);

    const term = await activeTerm();
    const program = await db.query.programs.findFirst();
    if (!term || !program) return c.json({ error: "Data akademik tidak lengkap" }, 400);

    try {
      const result = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT id FROM students WHERE id = ${st.id} FOR UPDATE`);

        const existingTheses = await tx.query.thesisProjects.findMany({
          where: eq(s.thesisProjects.studentId, st.id),
        });
        if (existingTheses.some((th) => th.status === "AKTIF" && th.title)) {
          throw new HttpError(
            403,
            "Anda sudah memiliki topik tesis aktif. Mahasiswa yang sudah memiliki topik tidak dapat mengajukan topik baru lagi."
          );
        }
        if (existingTheses.some((th) => th.status === "NONAKTIF")) {
          throw new HttpError(
            409,
            "Anda sudah memiliki pengajuan topik mandiri yang sedang menunggu persetujuan dosen pembimbing."
          );
        }

        const lockedLc = await tx.execute(
          sql`SELECT id, user_id, quota FROM lecturers WHERE id = ${body.lecturerId} FOR UPDATE`
        );
        const lcRow = lockedLc.rows[0] as { id: string; user_id: string; quota: number | null } | undefined;
        if (!lcRow) {
          throw new HttpError(404, "Dosen pembimbing tidak ditemukan");
        }

        const lecturerUser = await tx.query.users.findFirst({ where: eq(s.users.id, lcRow.user_id) });
        const lecturerName = lecturerUser?.name ?? "Dosen Pembimbing";

        const supCountRes = await tx.execute(
          sql`SELECT count(*)::int AS cnt FROM supervisor_assignments WHERE lecturer_id = ${lcRow.id} AND active = true`
        );
        const activeSupervisees = Number(supCountRes.rows[0]?.cnt ?? 0);
        const supervisorQuota = lcRow.quota ?? 5;
        if (activeSupervisees >= supervisorQuota) {
          throw new HttpError(
            409,
            `Dosen ${lecturerName} telah mencapai batas maksimal kuota bimbingan (${activeSupervisees}/${supervisorQuota} mahasiswa). Silakan pilih dosen pembimbing lain.`
          );
        }

        // Status tesis NONAKTIF & penugasan pembimbing active=false sampai disetujui oleh dosen/koordinator
        const [newThesis] = await tx
          .insert(s.thesisProjects)
          .values({
            studentId: st.id,
            programId: program.id,
            termId: term.id,
            title: body.title,
            stage: "PROPOSAL",
            status: "NONAKTIF",
          })
          .returning();

        await tx.insert(s.supervisorAssignments).values({
          thesisId: newThesis.id,
          lecturerId: lcRow.id,
          supervisorType: "PEMBIMBING_1",
          effectiveFrom: new Date(),
          active: false,
        });

        return {
          thesisId: newThesis.id,
          lecturerId: lcRow.id,
          lecturerUserId: lcRow.user_id,
          lecturerName,
        };
      });

      await notify(
        result.lecturerUserId,
        "TOPIC_PROPOSED",
        "Pengajuan Judul Topik Mandiri Menunggu Persetujuan",
        `Mahasiswa ${u.name} (${st.nim}) mengajukan topik mandiri: "${body.title}". Silakan tinjau dan setujui/tolak di halaman Katalog Topik Riset.`,
        `thesis:${result.thesisId}`
      );

      await audit(
        u.sub,
        "TOPIC_PROPOSED_INDEPENDENT",
        "thesis",
        result.thesisId,
        {
          title: body.title,
          lecturerId: result.lecturerId,
          status: "PENDING_APPROVAL",
        },
        ip
      );

      return c.json(
        {
          ok: true,
          pendingApproval: true,
          message: `Topik mandiri "${body.title}" berhasil diajukan dan sedang menunggu persetujuan ${result.lecturerName}.`,
          thesisId: result.thesisId,
          title: body.title,
          lecturerName: result.lecturerName,
        },
        201
      );
    } catch (err) {
      if (err instanceof HttpError) {
        return c.json({ error: err.message }, err.status);
      }
      throw err;
    }
  });
