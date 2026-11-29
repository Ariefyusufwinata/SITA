import crypto from "node:crypto";
import { Hono } from "hono";
import { and, desc, eq, inArray, or } from "drizzle-orm";
import { db, schema as s } from "../db";
import { authenticate, requireRole } from "../middleware/auth";
import { activeThesisOfStudent, audit, lecturerOf, studentOf, type Env } from "../lib";
import {
  buildSftpGoFileUrl,
  deleteFromSftpGo,
  downloadFromSftpGo,
  isSftpGoConfigured,
  listSftpGoDir,
  uploadToSftpGo,
} from "../services/sftpgo";

const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB

function sanitizeFileName(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/_+/g, "_").slice(0, 120) || "file";
}

function sanitizeCategory(cat: string): string {
  const clean = cat.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "_").slice(0, 60);
  return clean || "UMUM";
}

export const documentRoutes = new Hono<Env>()
  .use(authenticate)

  // 1. Daftar dokumen (ADMIN_TI & staf melihat semua; mahasiswa melihat miliknya; pembimbing melihat bimbingannya)
  .get("/", async (c) => {
    const u = c.get("user");
    const category = c.req.query("category");
    const thesisId = c.req.query("thesisId");

    let scopeWhere;
    if (u.role === "MAHASISWA") {
      const st = await studentOf(u.sub);
      const th = st && (await activeThesisOfStudent(st.id));
      scopeWhere = th
        ? or(eq(s.documents.ownerUserId, u.sub), eq(s.documents.thesisId, th.id))
        : eq(s.documents.ownerUserId, u.sub);
    } else if (u.role === "PEMBIMBING") {
      const lc = await lecturerOf(u.sub);
      const as = lc
        ? await db.query.supervisorAssignments.findMany({
            where: and(eq(s.supervisorAssignments.lecturerId, lc.id), eq(s.supervisorAssignments.active, true)),
          })
        : [];
      const tIds = as.map((a) => a.thesisId);
      scopeWhere =
        tIds.length > 0
          ? or(eq(s.documents.ownerUserId, u.sub), inArray(s.documents.thesisId, tIds))
          : eq(s.documents.ownerUserId, u.sub);
    }

    const rows = await db.query.documents.findMany({
      where: and(
        scopeWhere,
        category ? eq(s.documents.category, sanitizeCategory(category)) : undefined,
        thesisId ? eq(s.documents.thesisId, thesisId) : undefined
      ),
      orderBy: desc(s.documents.createdAt),
      with: {
        owner: true,
        thesis: { with: { student: { with: { user: true } } } },
        versions: {
          orderBy: desc(s.documentVersions.versionNo),
          with: { uploader: true },
        },
      },
    });

    return c.json(
      rows.map((doc) => {
        const latest = doc.versions[0] ?? null;
        return {
          id: doc.id,
          title: doc.title,
          category: doc.category,
          thesisId: doc.thesisId,
          thesisTitle: doc.thesis?.title ?? null,
          ownerUserId: doc.ownerUserId,
          ownerName: doc.owner?.name ?? "-",
          createdAt: doc.createdAt.toISOString(),
          latestVersion: latest
            ? {
                id: latest.id,
                versionNo: latest.versionNo,
                fileName: latest.fileName,
                mimeType: latest.mimeType,
                sizeBytes: latest.sizeBytes,
                objectKey: latest.objectKey,
                uploadedBy: latest.uploader?.name ?? "-",
                uploadedAt: latest.uploadedAt.toISOString(),
              }
            : null,
          versionsCount: doc.versions.length,
        };
      })
    );
  })

  // 2. Inspeksi isi folder SFTPGo secara langsung (khusus ADMIN_TI)
  .get("/storage", requireRole("ADMIN_TI"), async (c) => {
    if (!isSftpGoConfigured()) {
      return c.json({ error: "Storage SFTPGo belum dikonfigurasi di environment server" }, 503);
    }
    const dirPath = c.req.query("path") || "/";
    try {
      const entries = await listSftpGoDir(dirPath);
      return c.json({ path: dirPath, entries });
    } catch (err: any) {
      return c.json({ error: err?.message ?? "Gagal membaca storage SFTPGo" }, 502);
    }
  })

  // 3. Upload file baru atau versi baru ke SFTPGo
  .post("/upload", async (c) => {
    if (!isSftpGoConfigured()) {
      return c.json({ error: "Storage SFTPGo belum dikonfigurasi di environment server" }, 503);
    }

    const u = c.get("user");
    const form = await c.req.parseBody();
    const rawFile = form["file"];

    if (!(rawFile instanceof File)) {
      return c.json({ error: "File wajib diunggah (field: file)" }, 400);
    }
    if (rawFile.size === 0) {
      return c.json({ error: "File tidak boleh kosong" }, 400);
    }
    if (rawFile.size > MAX_FILE_SIZE_BYTES) {
      return c.json({ error: "Ukuran file melebihi batas maksimal 25 MB" }, 400);
    }

    const category = sanitizeCategory(typeof form["category"] === "string" ? form["category"] : "UMUM");
    const rawTitle = typeof form["title"] === "string" ? form["title"].trim() : "";
    const documentIdParam = typeof form["documentId"] === "string" ? form["documentId"].trim() : "";
    let thesisId: string | null = typeof form["thesisId"] === "string" && form["thesisId"].trim() ? form["thesisId"].trim() : null;

    if (!thesisId && u.role === "MAHASISWA") {
      const st = await studentOf(u.sub);
      const th = st && (await activeThesisOfStudent(st.id));
      thesisId = th?.id ?? null;
    }

    const buf = new Uint8Array(await rawFile.arrayBuffer());
    const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
    const safeName = sanitizeFileName(rawFile.name);
    const timestamp = Date.now();
    const remotePath = `/documents/${category.toLowerCase()}/${timestamp}-${safeName}`;
    const objectKey = buildSftpGoFileUrl(remotePath);

    try {
      await uploadToSftpGo(remotePath, buf);
    } catch (err: any) {
      return c.json({ error: err?.message ?? "Gagal mengunggah file ke SFTPGo" }, 502);
    }

    let docId = documentIdParam;
    let nextVersionNo = 1;

    if (docId) {
      const existing = await db.query.documents.findFirst({
        where: eq(s.documents.id, docId),
        with: { versions: { orderBy: desc(s.documentVersions.versionNo) } },
      });
      if (!existing) {
        return c.json({ error: "Dokumen tujuan tidak ditemukan" }, 404);
      }
      if (existing.ownerUserId !== u.sub && u.role !== "ADMIN_TI") {
        return c.json({ error: "Tidak memiliki izin memperbarui dokumen ini" }, 403);
      }
      nextVersionNo = (existing.versions[0]?.versionNo ?? 0) + 1;
    } else {
      const [created] = await db
        .insert(s.documents)
        .values({
          ownerUserId: u.sub,
          thesisId,
          category,
          title: rawTitle || rawFile.name,
        })
        .returning();
      docId = created.id;
    }

    const [version] = await db
      .insert(s.documentVersions)
      .values({
        documentId: docId,
        versionNo: nextVersionNo,
        fileName: rawFile.name,
        mimeType: rawFile.type || "application/octet-stream",
        sizeBytes: rawFile.size,
        sha256Checksum: sha256,
        objectKey,
        scanStatus: "CLEAN",
        uploadedBy: u.sub,
      })
      .returning();

    await audit(u.sub, "DOCUMENT_UPLOAD", "document", docId, {
      versionNo: nextVersionNo,
      fileName: rawFile.name,
      category,
      objectKey,
    });

    return c.json(
      {
        id: docId,
        title: rawTitle || rawFile.name,
        category,
        version: {
          id: version.id,
          versionNo: version.versionNo,
          fileName: version.fileName,
          mimeType: version.mimeType,
          sizeBytes: version.sizeBytes,
          objectKey: version.objectKey,
          uploadedAt: version.uploadedAt.toISOString(),
        },
        downloadUrl: `/api/documents/${docId}/download`,
      },
      201
    );
  })

  // 4. Download / preview file dokumen dari SFTPGo
  .get("/:id/download", async (c) => {
    if (!isSftpGoConfigured()) {
      return c.json({ error: "Storage SFTPGo belum dikonfigurasi di environment server" }, 503);
    }

    const docId = c.req.param("id");
    const versionId = c.req.query("versionId");
    const inline = c.req.query("inline") === "1";

    const doc = await db.query.documents.findFirst({
      where: eq(s.documents.id, docId),
      with: { versions: { orderBy: desc(s.documentVersions.versionNo) } },
    });
    if (!doc || doc.versions.length === 0) {
      return c.json({ error: "Dokumen tidak ditemukan" }, 404);
    }

    const targetVer = versionId
      ? doc.versions.find((v) => v.id === versionId)
      : doc.versions[0];
    if (!targetVer) {
      return c.json({ error: "Versi dokumen tidak ditemukan" }, 404);
    }

    try {
      const file = await downloadFromSftpGo(targetVer.objectKey);
      const disposition = inline ? "inline" : "attachment";
      return new Response(file.body, {
        status: 200,
        headers: {
          "Content-Type": targetVer.mimeType || file.contentType || "application/octet-stream",
          "Content-Disposition": `${disposition}; filename="${sanitizeFileName(targetVer.fileName)}"`,
          "Cache-Control": "private, no-store",
        },
      });
    } catch (err: any) {
      return c.json({ error: err?.message ?? "Gagal mengunduh file dari SFTPGo" }, 502);
    }
  })

  // 5. Hapus dokumen beserta seluruh versinya di SFTPGo (pemilik atau ADMIN_TI)
  .delete("/:id", async (c) => {
    const u = c.get("user");
    const docId = c.req.param("id");

    const doc = await db.query.documents.findFirst({
      where: eq(s.documents.id, docId),
      with: { versions: true },
    });
    if (!doc) return c.json({ error: "Dokumen tidak ditemukan" }, 404);
    if (doc.ownerUserId !== u.sub && u.role !== "ADMIN_TI") {
      return c.json({ error: "Tidak memiliki izin menghapus dokumen ini" }, 403);
    }

    if (isSftpGoConfigured()) {
      for (const v of doc.versions) {
        await deleteFromSftpGo(v.objectKey).catch(() => {});
      }
    }

    await db.delete(s.documents).where(eq(s.documents.id, docId));
    await audit(u.sub, "DOCUMENT_DELETE", "document", docId, { title: doc.title });
    return c.json({ ok: true });
  });
