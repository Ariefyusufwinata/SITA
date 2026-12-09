import { Hono } from "hono";
import { and, eq, inArray } from "drizzle-orm";
import { db, schema as s } from "../db";
import { authenticate } from "../middleware/auth";
import {
  activeThesisOfStudent,
  canAccessThesis,
  isStaffRole,
  lecturerOf,
  studentOf,
  type Env,
} from "../lib";

const withAll = {
  student: { with: { user: true } },
  term: true,
  program: true,
  supervisors: { with: { lecturer: { with: { user: true } } } },
} as const;

function shape(t: NonNullable<Awaited<ReturnType<typeof load>>>) {
  return {
    id: t.id,
    title: t.title,
    stage: t.stage,
    status: t.status,
    student: {
      name: t.student.user.name,
      nim: t.student.nim,
      email: t.student.user.email,
      cohortYear: t.student.cohortYear,
      phone: t.student.phone,
    },
    program: t.program.name,
    term: `${t.term.year} ${t.term.semester === "GANJIL" ? "Ganjil" : "Genap"}`,
    supervisors: t.supervisors
      .filter((a) => a.active)
      .map((a) => ({
        lecturerId: a.lecturerId,
        name: a.lecturer.user.name,
        nip: a.lecturer.nip,
        type: a.supervisorType,
        expertise: a.lecturer.expertise,
      })),
  };
}

const load = (id: string) =>
  db.query.thesisProjects.findFirst({ where: eq(s.thesisProjects.id, id), with: withAll });

export const thesisRoutes = new Hono<Env>()
  .use(authenticate)
  // Profil tesis milik mahasiswa yang sedang login
  .get("/me", async (c) => {
    const st = await studentOf(c.get("user").sub);
    const th = st && (await activeThesisOfStudent(st.id));
    if (!th) return c.json({ error: "Profil tesis tidak ditemukan" }, 404);
    return c.json(shape((await load(th.id))!));
  })
  // Ambil profil tesis berdasarkan NIM (dengan validasi kepemilikan / relasi pembimbing / staf)
  .get("/student/:nim", async (c) => {
    const u = c.get("user");
    const nim = c.req.param("nim");
    const st = await db.query.students.findFirst({ where: eq(s.students.nim, nim) });
    if (!st) return c.json({ error: "Mahasiswa tidak ditemukan" }, 404);
    const th = await activeThesisOfStudent(st.id);
    if (!th) return c.json({ error: "Tesis aktif tidak ditemukan" }, 404);

    if (!(await canAccessThesis(u, th.id))) {
      return c.json({ error: "Anda tidak memiliki izin mengakses data tesis mahasiswa ini" }, 403);
    }
    return c.json(shape((await load(th.id))!));
  })
  // Ambil profil tesis berdasarkan Thesis ID (dengan validasi kepemilikan / relasi pembimbing / staf)
  .get("/:id", async (c) => {
    const u = c.get("user");
    const id = c.req.param("id");
    const t = await load(id);
    if (!t) return c.json({ error: "Tesis tidak ditemukan" }, 404);

    if (!(await canAccessThesis(u, t.id))) {
      return c.json({ error: "Anda tidak memiliki izin mengakses data tesis ini" }, 403);
    }
    return c.json(shape(t));
  })
  // Daftar tesis dengan pembatasan cakupan ketat per peran (deny-by-default)
  .get("/", async (c) => {
    const u = c.get("user");

    if (isStaffRole(u.role)) {
      const all = await db.query.thesisProjects.findMany({ with: withAll });
      return c.json(all.map((t) => shape(t as any)));
    }

    if (u.role === "MAHASISWA") {
      const st = await studentOf(u.sub);
      const th = st && (await activeThesisOfStudent(st.id));
      if (!th) return c.json([]);
      const loaded = await load(th.id);
      return c.json(loaded ? [shape(loaded)] : []);
    }

    if (u.role === "PEMBIMBING") {
      const lc = await lecturerOf(u.sub);
      if (!lc) return c.json([]);
      const as = await db.query.supervisorAssignments.findMany({
        where: and(eq(s.supervisorAssignments.lecturerId, lc.id), eq(s.supervisorAssignments.active, true)),
      });
      const ids = as.map((a) => a.thesisId);
      if (ids.length === 0) return c.json([]);
      const rows = await db.query.thesisProjects.findMany({
        where: inArray(s.thesisProjects.id, ids),
        with: withAll,
      });
      return c.json(rows.map((t) => shape(t as any)));
    }

    if (u.role === "PENGUJI") {
      const lc = await lecturerOf(u.sub);
      if (!lc) return c.json([]);
      const exRows = await db.query.seminarExaminers.findMany({
        where: eq(s.seminarExaminers.lecturerId, lc.id),
        with: { seminar: true },
      });
      const ids = Array.from(new Set(exRows.map((e) => e.seminar.thesisId)));
      if (ids.length === 0) return c.json([]);
      const rows = await db.query.thesisProjects.findMany({
        where: inArray(s.thesisProjects.id, ids),
        with: withAll,
      });
      return c.json(rows.map((t) => shape(t as any)));
    }

    return c.json([]);
  });
