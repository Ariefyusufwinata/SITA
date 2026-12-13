import crypto from "node:crypto";
import { Hono } from "hono";
import { and, desc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { db, schema as s } from "../db";
import { authenticate, requireRole } from "../middleware/auth";
import {
  activeThesisOfStudent,
  audit,
  canAccessThesis,
  clientIp,
  isStaffRole,
  lecturerOf,
  studentOf,
  type Env,
  type SessionUser,
} from "../lib";
import {
  buildSftpGoFileUrl,
  deleteFromSftpGo,
  downloadFromSftpGo,
  InvalidRemotePathError,
  isSftpGoConfigured,
  listSftpGoDir,
  uploadToSftpGo,
} from "../services/sftpgo";
import {
  INLINE_SAFE_MIMES,
  MAX_FILE_SIZE_BYTES,
  sanitizeFileName,
  verifyUploadedFile,
} from "../services/fileValidation";

function sanitizeCategory(cat: string): string {
  const clean = cat.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "_").slice(0, 60);
  return clean || "UMUM";
}

async function canViewDocument(
  user: SessionUser,
  doc: { ownerUserId: string; thesisId: string | null; isPublic?: boolean }
): Promise<boolean> {
  if (doc.isPublic) return true;
  if (doc.ownerUserId === user.sub) return true;
  if (isStaffRole(user.role)) return true;
  if (doc.thesisId) {
    return canAccessThesis(user, doc.thesisId);
  }
  return false;
}

export const documentRoutes = new Hono<Env>()
  // 0. Daftar dokumen publik (Template & Panduan resmi, bisa difilter ?category=...)
  .get("/public", async (c) => {
    const category = c.req.query("category");
    const rows = await db.query.documents.findMany({
      where: and(
        eq(s.documents.isPublic, true),
        category ? eq(s.documents.category, sanitizeCategory(category)) : undefined
      ),
      orderBy: desc(s.documents.createdAt),
      with: {
        versions: {
          orderBy: desc(s.documentVersions.uploadedAt),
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
          isPublic: true,
          publicUrl: `/api/documents/public/${doc.id}`,
          createdAt: doc.createdAt.toISOString(),
          file: latest
            ? {
                id: latest.id,
                fileName: latest.fileName,
                mimeType: latest.mimeType,
                sizeBytes: latest.sizeBytes,
                uploadedAt: latest.uploadedAt.toISOString(),
              }
            : null,
        };
      })
    );
  })

  // 0b. Akses berkas publik langsung tanpa login (khusus berkas yang ditandai isPublic = true)
  .get("/public/:id", async (c) => {
    if (!isSftpGoConfigured()) {
      return c.json({ error: "Storage SFTPGo belum dikonfigurasi di environment server" }, 503);
    }

    const docId = c.req.param("id");
    const forceDownload = c.req.query("download") === "1";

    const doc = await db.query.documents.findFirst({
      where: and(eq(s.documents.id, docId), eq(s.documents.isPublic, true)),
      with: { versions: { orderBy: desc(s.documentVersions.versionNo) } },
    });
    if (!doc || doc.versions.length === 0) {
      return c.json({ error: "Dokumen publik tidak ditemukan" }, 404);
    }

    const targetVer = doc.versions[0]!;
    try {
      const file = await downloadFromSftpGo(targetVer.objectKey);
      const verifiedMime = INLINE_SAFE_MIMES.has(targetVer.mimeType)
        ? targetVer.mimeType
        : targetVer.mimeType || "application/octet-stream";
      const disposition = !forceDownload && INLINE_SAFE_MIMES.has(verifiedMime) ? "inline" : "attachment";

      return new Response(file.body, {
        status: 200,
        headers: {
          "Content-Type": verifiedMime,
          "Content-Disposition": `${disposition}; filename="${sanitizeFileName(targetVer.fileName)}"`,
          "Cache-Control": "public, max-age=300",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch (err: any) {
      if (err instanceof InvalidRemotePathError) {
        return c.json({ error: err.message }, 400);
      }
      return c.json({ error: err?.message ?? "Gagal mengunduh berkas publik dari SFTPGo" }, 502);
    }
  })

  .use("*", authenticate)

  // 1. Daftar dokumen (staf melihat semua; pengguna lain melihat miliknya/bimbingannya + dokumen publik)
  .get("/", async (c) => {
    const u = c.get("user");
    const category = c.req.query("category");
    const thesisId = c.req.query("thesisId");

    let scopeWhere: SQL | undefined = sql`false`;
    if (isStaffRole(u.role)) {
      scopeWhere = undefined;
    } else if (u.role === "MAHASISWA") {
      // Mahasiswa hanya melihat dokumen miliknya sendiri (template publik disajikan terpisah di /api/documents/public)
      scopeWhere = eq(s.documents.ownerUserId, u.sub);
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
          ? or(eq(s.documents.isPublic, true), eq(s.documents.ownerUserId, u.sub), inArray(s.documents.thesisId, tIds))
          : or(eq(s.documents.isPublic, true), eq(s.documents.ownerUserId, u.sub));
    } else if (u.role === "PENGUJI") {
      const lc = await lecturerOf(u.sub);
      const exRows = lc
        ? await db.query.seminarExaminers.findMany({
            where: eq(s.seminarExaminers.lecturerId, lc.id),
            with: { seminar: true },
          })
        : [];
      const tIds = Array.from(new Set(exRows.map((e) => e.seminar.thesisId)));
      scopeWhere =
        tIds.length > 0
          ? or(eq(s.documents.isPublic, true), eq(s.documents.ownerUserId, u.sub), inArray(s.documents.thesisId, tIds))
          : or(eq(s.documents.isPublic, true), eq(s.documents.ownerUserId, u.sub));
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
          orderBy: desc(s.documentVersions.uploadedAt),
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
          isPublic: doc.isPublic,
          publicUrl: doc.isPublic ? `/api/documents/public/${doc.id}` : null,
          createdAt: doc.createdAt.toISOString(),
          file: latest
            ? {
                id: latest.id,
                fileName: latest.fileName,
                mimeType: latest.mimeType,
                sizeBytes: latest.sizeBytes,
                objectKey: latest.objectKey,
                uploadedBy: latest.uploader?.name ?? "-",
                uploadedAt: latest.uploadedAt.toISOString(),
              }
            : null,
        };
      })
    );
  })

  // 2. Inspeksi isi folder SFTPGo secara langsung (khusus ADMIN_TI, aman dari path traversal)
  .get("/storage", requireRole("ADMIN_TI"), async (c) => {
    if (!isSftpGoConfigured()) {
      return c.json({ error: "Storage SFTPGo belum dikonfigurasi di environment server" }, 503);
    }
    const dirPath = c.req.query("path") || "/";
    try {
      const entries = await listSftpGoDir(dirPath);
      return c.json({ path: dirPath, entries });
    } catch (err: any) {
      if (err instanceof InvalidRemotePathError) {
        return c.json({ error: err.message }, 400);
      }
      return c.json({ error: err?.message ?? "Gagal membaca storage SFTPGo" }, 502);
    }
  })

  // 3. Upload file baru ke SFTPGo (dengan inspeksi magic bytes & validasi kepemilikan tesis)
  .post("/upload", async (c) => {
    if (!isSftpGoConfigured()) {
      return c.json({ error: "Storage SFTPGo belum dikonfigurasi di environment server" }, 503);
    }

    const ip = clientIp(c);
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

    const buf = new Uint8Array(await rawFile.arrayBuffer());
    const check = verifyUploadedFile(rawFile.name, buf);
    if (!check.ok) {
      await audit(u.sub, "DOCUMENT_UPLOAD_REJECTED", "document", rawFile.name, { reason: check.error }, ip, "FAILURE");
      return c.json({ error: check.error }, 400);
    }

    const category = sanitizeCategory(typeof form["category"] === "string" ? form["category"] : "UMUM");
    if (category === "TEMPLATE" && !isStaffRole(u.role)) {
      await audit(u.sub, "DOCUMENT_TEMPLATE_DENIED", "document", rawFile.name, {}, ip, "FAILURE");
      return c.json({ error: "Hanya Admin Prodi, Koordinator, Kepala Prodi, atau Admin TI yang dapat mengunggah kategori Template & Panduan" }, 403);
    }
    const rawTitle = typeof form["title"] === "string" ? form["title"].trim().slice(0, 200) : "";
    const requestedPublic = form["isPublic"] === "true" || form["isPublic"] === "1";
    if (requestedPublic && !isStaffRole(u.role)) {
      await audit(u.sub, "DOCUMENT_PUBLIC_DENIED", "document", rawFile.name, {}, ip, "FAILURE");
      return c.json({ error: "Hanya Admin Prodi, Koordinator, Kepala Prodi, atau Admin TI yang dapat mempublikasikan dokumen" }, 403);
    }
    const isPublic = requestedPublic && isStaffRole(u.role);
    let thesisId: string | null =
      typeof form["thesisId"] === "string" && form["thesisId"].trim() ? form["thesisId"].trim() : null;

    if (u.role === "MAHASISWA") {
      const st = await studentOf(u.sub);
      const th = st && (await activeThesisOfStudent(st.id));
      if (thesisId && thesisId !== th?.id) {
        await audit(u.sub, "DOCUMENT_UPLOAD_DENIED", "thesis", thesisId, {}, ip, "FAILURE");
        return c.json({ error: "Anda tidak dapat mengunggah dokumen ke tesis milik mahasiswa lain" }, 403);
      }
      thesisId = th?.id ?? null;
    } else if (thesisId) {
      if (!(await canAccessThesis(u, thesisId))) {
        await audit(u.sub, "DOCUMENT_UPLOAD_DENIED", "thesis", thesisId, {}, ip, "FAILURE");
        return c.json({ error: "Anda tidak memiliki izin mengunggah dokumen ke tesis ini" }, 403);
      }
    }

    const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
    const safeName = sanitizeFileName(rawFile.name);
    const uniqueId = crypto.randomUUID().slice(0, 8);
    const remotePath = `/documents/${category.toLowerCase()}/${Date.now()}-${uniqueId}-${safeName}`;
    const objectKey = buildSftpGoFileUrl(remotePath);

    try {
      await uploadToSftpGo(remotePath, buf);
    } catch (err: any) {
      return c.json({ error: err?.message ?? "Gagal mengunggah file ke SFTPGo" }, 502);
    }

    const [created] = await db
      .insert(s.documents)
      .values({
        ownerUserId: u.sub,
        thesisId,
        category,
        title: rawTitle || safeName,
        isPublic,
      })
      .returning();

    const [savedFile] = await db
      .insert(s.documentVersions)
      .values({
        documentId: created.id,
        versionNo: 1,
        fileName: safeName,
        mimeType: check.mimeType,
        sizeBytes: rawFile.size,
        sha256Checksum: sha256,
        objectKey,
        scanStatus: "CLEAN",
        uploadedBy: u.sub,
      })
      .returning();

    await audit(
      u.sub,
      "DOCUMENT_UPLOAD",
      "document",
      created.id,
      {
        fileName: safeName,
        mimeType: check.mimeType,
        sha256,
        category,
      },
      ip
    );

    return c.json(
      {
        id: created.id,
        title: created.title,
        category,
        isPublic: created.isPublic,
        publicUrl: created.isPublic ? `/api/documents/public/${created.id}` : null,
        file: {
          id: savedFile.id,
          fileName: savedFile.fileName,
          mimeType: savedFile.mimeType,
          sizeBytes: savedFile.sizeBytes,
          objectKey: savedFile.objectKey,
          uploadedAt: savedFile.uploadedAt.toISOString(),
        },
        downloadUrl: `/api/documents/${created.id}/download`,
      },
      201
    );
  })

  // 4. Download / preview file dokumen dari SFTPGo (dengan otorisasi objek & header keamanan sandbox)
  .get("/:id/download", async (c) => {
    if (!isSftpGoConfigured()) {
      return c.json({ error: "Storage SFTPGo belum dikonfigurasi di environment server" }, 503);
    }

    const u = c.get("user");
    const ip = clientIp(c);
    const docId = c.req.param("id");
    const versionId = c.req.query("versionId");
    const requestedInline = c.req.query("inline") === "1";

    const doc = await db.query.documents.findFirst({
      where: eq(s.documents.id, docId),
      with: { versions: { orderBy: desc(s.documentVersions.versionNo) } },
    });
    if (!doc || doc.versions.length === 0) {
      return c.json({ error: "Dokumen tidak ditemukan" }, 404);
    }

    if (!(await canViewDocument(u, doc))) {
      await audit(u.sub, "DOCUMENT_DOWNLOAD_DENIED", "document", docId, {}, ip, "FAILURE");
      return c.json({ error: "Anda tidak memiliki izin mengunduh dokumen ini" }, 403);
    }

    const targetVer = versionId ? doc.versions.find((v) => v.id === versionId) : doc.versions[0];
    if (!targetVer) {
      return c.json({ error: "Versi dokumen tidak ditemukan" }, 404);
    }

    try {
      const file = await downloadFromSftpGo(targetVer.objectKey);
      const verifiedMime = INLINE_SAFE_MIMES.has(targetVer.mimeType)
        ? targetVer.mimeType
        : targetVer.mimeType || "application/octet-stream";
      const allowInline = requestedInline && INLINE_SAFE_MIMES.has(verifiedMime);
      const disposition = allowInline ? "inline" : "attachment";

      return new Response(file.body, {
        status: 200,
        headers: {
          "Content-Type": verifiedMime,
          "Content-Disposition": `${disposition}; filename="${sanitizeFileName(targetVer.fileName)}"`,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
          "X-Frame-Options": "SAMEORIGIN",
          "Content-Security-Policy": "default-src 'none'; img-src 'self' data: blob:; style-src 'unsafe-inline'; sandbox",
        },
      });
    } catch (err: any) {
      if (err instanceof InvalidRemotePathError) {
        return c.json({ error: err.message }, 400);
      }
      return c.json({ error: err?.message ?? "Gagal mengunduh file dari SFTPGo" }, 502);
    }
  })

  // 5. Ubah visibilitas dokumen (Publik / Privat) — khusus staf pengelola prodi & Admin TI
  .patch(
    "/:id/visibility",
    requireRole("ADMIN_PRODI", "KEPALA_PRODI", "KOORDINATOR", "ADMIN_TI"),
    async (c) => {
      const ip = clientIp(c);
      const u = c.get("user");
      const docId = c.req.param("id");
      const body = await c.req.json().catch(() => ({}));
      const isPublic = Boolean(body?.isPublic);

      const doc = await db.query.documents.findFirst({ where: eq(s.documents.id, docId) });
      if (!doc) return c.json({ error: "Dokumen tidak ditemukan" }, 404);

      const [updated] = await db
        .update(s.documents)
        .set({ isPublic })
        .where(eq(s.documents.id, docId))
        .returning();

      await audit(u.sub, "DOCUMENT_VISIBILITY_CHANGE", "document", docId, { isPublic }, ip);
      return c.json({
        ok: true,
        id: updated!.id,
        isPublic: updated!.isPublic,
        publicUrl: updated!.isPublic ? `/api/documents/public/${updated!.id}` : null,
      });
    }
  )

  // 6. Hapus dokumen beserta seluruh versinya di SFTPGo (pemilik atau ADMIN_TI)
  .delete("/:id", async (c) => {
    const ip = clientIp(c);
    const u = c.get("user");
    const docId = c.req.param("id");

    const doc = await db.query.documents.findFirst({
      where: eq(s.documents.id, docId),
      with: { versions: true },
    });
    if (!doc) return c.json({ error: "Dokumen tidak ditemukan" }, 404);
    if (doc.ownerUserId !== u.sub && u.role !== "ADMIN_TI") {
      await audit(u.sub, "DOCUMENT_DELETE_DENIED", "document", docId, {}, ip, "FAILURE");
      return c.json({ error: "Tidak memiliki izin menghapus dokumen ini" }, 403);
    }

    if (isSftpGoConfigured()) {
      for (const v of doc.versions) {
        await deleteFromSftpGo(v.objectKey).catch(() => {});
      }
    }

    await db.delete(s.documents).where(eq(s.documents.id, docId));
    await audit(u.sub, "DOCUMENT_DELETE", "document", docId, { title: doc.title }, ip);
    return c.json({ ok: true });
  });
