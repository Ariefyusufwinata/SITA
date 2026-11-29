import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, FileText, FolderOpen, Trash2, Upload } from "lucide-react";
import { auth } from "@/lib/api";
import { fmtDateTime } from "@/lib/utils";
import { useMe } from "@/components/Layout";
import { Button, Card, CardContent, CardHeader, CardTitle, Input, Label, Select } from "@/components/ui";

interface DocumentItem {
  id: string;
  title: string;
  category: string;
  thesisId: string | null;
  thesisTitle: string | null;
  ownerUserId: string;
  ownerName: string;
  createdAt: string;
  versionsCount: number;
  latestVersion: {
    id: string;
    versionNo: number;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    objectKey: string;
    uploadedBy: string;
    uploadedAt: string;
  } | null;
}

const CATEGORIES = [
  { value: "PROPOSAL", label: "Proposal" },
  { value: "LOGBOOK", label: "Lampiran Logbook" },
  { value: "SEMINAR", label: "Dokumen Seminar" },
  { value: "SIDANG_AKHIR", label: "Sidang Akhir" },
  { value: "UMUM", label: "Umum" },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function authHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  if (auth.token) headers["Authorization"] = `Bearer ${auth.token}`;
  if (auth.role) headers["X-User-Role"] = auth.role;
  return headers;
}

export function DocumentsPage() {
  const qc = useQueryClient();
  const { data: me } = useMe();
  const isSuperAdmin = (auth.role ?? me?.role) === "ADMIN_TI";

  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("PROPOSAL");
  const [file, setFile] = useState<File | null>(null);
  const [filterCategory, setFilterCategory] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const { data: docs = [], isLoading } = useQuery<DocumentItem[]>({
    queryKey: ["documents", filterCategory, auth.role],
    queryFn: async () => {
      const qs = filterCategory ? `?category=${encodeURIComponent(filterCategory)}` : "";
      const res = await fetch(`/api/documents${qs}`, { headers: authHeaders() });
      const body = await res.json().catch(() => []);
      if (!res.ok) throw new Error(body?.error ?? "Gagal memuat daftar dokumen");
      return body;
    },
  });

  const uploadMutation = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error("Pilih file terlebih dahulu");
      const formData = new FormData();
      formData.append("file", file);
      formData.append("category", category);
      if (title.trim()) formData.append("title", title.trim());

      const res = await fetch("/api/documents/upload", {
        method: "POST",
        headers: authHeaders(),
        body: formData,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error ?? "Gagal mengunggah dokumen");
      return body;
    },
    onSuccess: () => {
      setErrorMsg(null);
      setTitle("");
      setFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      qc.invalidateQueries({ queryKey: ["documents"] });
    },
    onError: (err: any) => {
      setErrorMsg(err?.message ?? "Gagal mengunggah dokumen");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (docId: string) => {
      const res = await fetch(`/api/documents/${docId}`, {
        method: "DELETE",
        headers: authHeaders(),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error ?? "Gagal menghapus dokumen");
      return body;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["documents"] });
    },
    onError: (err: any) => {
      setErrorMsg(err?.message ?? "Gagal menghapus dokumen");
    },
  });

  const handleDownload = async (doc: DocumentItem) => {
    setDownloadingId(doc.id);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/documents/${doc.id}/download`, {
        headers: authHeaders(),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error ?? "Gagal mengunduh file");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = doc.latestVersion?.fileName ?? `${doc.title}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setErrorMsg(err?.message ?? "Gagal mengunduh file");
    } finally {
      setDownloadingId(null);
    }
  };

  return (
    <div className="flex flex-col gap-6 max-w-6xl">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight">Dokumen Tugas Akhir</h1>
        <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
          {isSuperAdmin
            ? "Akses penuh seluruh dokumen tersimpan di storage SFTPGo."
            : "Unggah dan kelola dokumen tugas akhir, proposal, maupun lampiran bimbingan."}
        </p>
      </div>

      {errorMsg && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-xs sm:text-sm text-red-700">
          {errorMsg}
        </div>
      )}

      {/* Form Upload */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Upload size={18} /> Unggah Dokumen Baru
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form
            className="grid grid-cols-1 md:grid-cols-4 gap-4 items-end"
            onSubmit={(e) => {
              e.preventDefault();
              uploadMutation.mutate();
            }}
          >
            <div className="space-y-1.5">
              <Label className="text-xs sm:text-sm">Judul Dokumen</Label>
              <Input
                placeholder="Misal: Proposal Bab 1-3"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs sm:text-sm">Kategori</Label>
              <Select value={category} onChange={(e) => setCategory(e.target.value)}>
                {CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs sm:text-sm">File (maks. 25 MB)</Label>
              <Input
                ref={fileInputRef}
                type="file"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </div>

            <div>
              <Button
                type="submit"
                className="w-full"
                disabled={!file || uploadMutation.isPending}
              >
                <Upload size={16} className="mr-2" />
                {uploadMutation.isPending ? "Mengunggah..." : "Upload ke SFTPGo"}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {/* Daftar Dokumen */}
      <Card>
        <CardHeader className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <CardTitle className="text-base flex items-center gap-2">
            <FolderOpen size={18} /> Daftar Dokumen ({docs.length})
          </CardTitle>
          <div className="w-full sm:w-52">
            <Select value={filterCategory} onChange={(e) => setFilterCategory(e.target.value)}>
              <option value="">Semua Kategori</option>
              {CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </Select>
          </div>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <p className="text-sm text-muted-foreground py-6 text-center">Memuat daftar dokumen...</p>
          ) : docs.length === 0 ? (
            <p className="text-sm text-muted-foreground py-8 text-center">
              Belum ada dokumen yang diunggah.
            </p>
          ) : (
            <div className="divide-y divide-border">
              {docs.map((doc) => {
                const canDelete = isSuperAdmin || doc.ownerUserId === me?.id;
                return (
                  <div
                    key={doc.id}
                    className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <FileText size={20} className="text-primary shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-medium text-sm truncate">{doc.title}</span>
                          <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
                            {doc.category}
                          </span>
                          {doc.latestVersion && (
                            <span className="text-[11px] px-2 py-0.5 rounded-full bg-primary/10 text-primary font-medium">
                              v{doc.latestVersion.versionNo}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-muted-foreground mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5">
                          <span>File: {doc.latestVersion?.fileName ?? "-"}</span>
                          {doc.latestVersion && <span>Ukuran: {formatBytes(doc.latestVersion.sizeBytes)}</span>}
                          <span>Pemilik: {doc.ownerName}</span>
                          <span>Diunggah: {fmtDateTime(doc.latestVersion?.uploadedAt ?? doc.createdAt)}</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={downloadingId === doc.id}
                        onClick={() => handleDownload(doc)}
                      >
                        <Download size={14} className="mr-1.5" />
                        {downloadingId === doc.id ? "Mengunduh..." : "Unduh"}
                      </Button>
                      {canDelete && (
                        <Button
                          size="sm"
                          variant="destructive"
                          disabled={deleteMutation.isPending}
                          onClick={() => {
                            if (confirm(`Hapus dokumen "${doc.title}"?`)) {
                              deleteMutation.mutate(doc.id);
                            }
                          }}
                        >
                          <Trash2 size={14} />
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
