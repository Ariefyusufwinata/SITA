export const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB

export const INLINE_SAFE_MIMES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "text/plain; charset=utf-8",
]);

function startsWithBytes(buf: Uint8Array, sig: number[]): boolean {
  if (buf.length < sig.length) return false;
  for (let i = 0; i < sig.length; i++) {
    if (buf[i] !== sig[i]) return false;
  }
  return true;
}

function bufferContainsAscii(buf: Uint8Array, needle: string): boolean {
  return Buffer.from(buf).includes(Buffer.from(needle, "utf8"));
}

/**
 * Validasi ketat ekstensi berkas + inspeksi tanda tangan biner (magic bytes).
 * Menolak berkas aktif (.html, .svg, .js, executable) maupun ekstensi yang dipalsukan.
 */
export function verifyUploadedFile(
  fileName: string,
  buf: Uint8Array
): { ok: true; mimeType: string } | { ok: false; error: string } {
  const lower = fileName.trim().toLowerCase();
  const dotIdx = lower.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === lower.length - 1) {
    return {
      ok: false,
      error: "Nama berkas wajib memiliki ekstensi yang valid (.pdf, .docx, .pptx, .xlsx, .png, .jpg, .txt, .zip)",
    };
  }
  const ext = lower.slice(dotIdx + 1);

  if (ext === "pdf") {
    if (!startsWithBytes(buf, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
      return {
        ok: false,
        error: "Isi biner berkas tidak sesuai dengan format PDF (magic bytes tidak cocok)",
      };
    }
    return { ok: true, mimeType: "application/pdf" };
  }

  if (ext === "png") {
    if (!startsWithBytes(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
      return { ok: false, error: "Isi biner berkas tidak sesuai dengan format PNG" };
    }
    return { ok: true, mimeType: "image/png" };
  }

  if (ext === "jpg" || ext === "jpeg") {
    if (!startsWithBytes(buf, [0xff, 0xd8, 0xff])) {
      return { ok: false, error: "Isi biner berkas tidak sesuai dengan format JPEG" };
    }
    return { ok: true, mimeType: "image/jpeg" };
  }

  if (ext === "docx" || ext === "pptx" || ext === "xlsx") {
    if (!startsWithBytes(buf, [0x50, 0x4b, 0x03, 0x04]) || !bufferContainsAscii(buf, "[Content_Types].xml")) {
      return { ok: false, error: `Isi biner berkas tidak sesuai dengan dokumen Office (.${ext}) yang valid` };
    }
    if (ext === "docx" && !bufferContainsAscii(buf, "word/")) {
      return { ok: false, error: "Struktur internal berkas bukan dokumen Word (.docx) yang valid" };
    }
    if (ext === "pptx" && !bufferContainsAscii(buf, "ppt/")) {
      return { ok: false, error: "Struktur internal berkas bukan dokumen PowerPoint (.pptx) yang valid" };
    }
    if (ext === "xlsx" && !bufferContainsAscii(buf, "xl/")) {
      return { ok: false, error: "Struktur internal berkas bukan dokumen Excel (.xlsx) yang valid" };
    }
    const mimeMap: Record<string, string> = {
      docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    };
    return { ok: true, mimeType: mimeMap[ext]! };
  }

  if (ext === "zip") {
    const isZip =
      startsWithBytes(buf, [0x50, 0x4b, 0x03, 0x04]) ||
      startsWithBytes(buf, [0x50, 0x4b, 0x05, 0x06]);
    if (!isZip) {
      return { ok: false, error: "Isi biner berkas tidak sesuai dengan arsip ZIP (magic bytes tidak cocok)" };
    }
    return { ok: true, mimeType: "application/zip" };
  }

  if (ext === "txt") {
    for (let i = 0; i < Math.min(buf.length, 8192); i++) {
      if (buf[i] === 0x00) {
        return { ok: false, error: "Berkas teks (.txt) tidak boleh mengandung data biner" };
      }
    }
    const head = Buffer.from(buf.subarray(0, 2048)).toString("utf8").trimStart().toLowerCase();
    if (
      head.startsWith("<!doctype html") ||
      head.startsWith("<html") ||
      head.startsWith("<script") ||
      head.startsWith("<svg")
    ) {
      return { ok: false, error: "Konten HTML/SVG/Script aktif tidak diizinkan pada berkas teks" };
    }
    return { ok: true, mimeType: "text/plain; charset=utf-8" };
  }

  return {
    ok: false,
    error: `Tipe berkas .${ext} tidak diizinkan. Gunakan format: PDF, DOCX, PPTX, XLSX, PNG, JPG, TXT, atau ZIP.`,
  };
}

export function sanitizeFileName(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/_+/g, "_").slice(0, 120) || "file";
}
