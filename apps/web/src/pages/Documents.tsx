import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  Eye,
  FileText,
  Folder,
  FolderOpen,
  Globe,
  Link2,
  Lock,
  Search,
  Trash2,
  Upload,
  User,
  X,
} from "lucide-react";
import { apiFetch, auth } from "@/lib/api";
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
  isPublic: boolean;
  publicUrl: string | null;
  createdAt: string;
  file: {
    id: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    objectKey: string;
    uploadedBy: string;
    uploadedAt: string;
  } | null;
}

const CATEGORIES = [
  { value: "TEMPLATE", label: "Template & Panduan" },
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

type PreviewKind = "pdf" | "image" | "text" | null;

// Hanya izinkan preview inline untuk format non-aktif yang telah diverifikasi server (tanpa SVG/HTML/JS)
function getPreviewKind(mimeType: string, fileName: string): PreviewKind {
  const mime = mimeType.toLowerCase();
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  if (mime === "application/pdf" || ext === "pdf") return "pdf";
  if (mime === "image/png" || mime === "image/jpeg" || ["png", "jpg", "jpeg"].includes(ext)) return "image";
  if (mime.startsWith("text/plain") || ext === "txt") {
    return "text";
  }
  return null;
}

interface PreviewState {
  doc: DocumentItem;
  kind: Exclude<PreviewKind, null>;
  objectUrl?: string;
  textContent?: string;
}

export function DocumentsPage() {
  const qc = useQueryClient();
  const { data: me } = useMe();
  const currentRole = me?.role ?? auth.role;
  const isSuperAdmin = currentRole === "ADMIN_TI";
  const isStudent = currentRole === "MAHASISWA";
  const isStaff =
    currentRole === "ADMIN_PRODI" ||
    currentRole === "KEPALA_PRODI" ||
    currentRole === "KOORDINATOR" ||
    isSuperAdmin;

  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("PROPOSAL");
  const [file, setFile] = useState<File | null>(null);
  const [uploadPublic, setUploadPublic] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [filterCategory, setFilterCategory] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [collapsedOwners, setCollapsedOwners] = useState<Set<string>>(() => new Set());
  const [collapsedCategories, setCollapsedCategories] = useState<Set<string>>(() => new Set());
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [previewingId, setPreviewingId] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const closePreview = () => {
    setPreview((prev) => {
      if (prev?.objectUrl) URL.revokeObjectURL(prev.objectUrl);
      return null;
    });
  };

  useEffect(() => {
    if (!preview) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") closePreview();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [preview]);

  useEffect(() => {
    return () => {
      if (preview?.objectUrl) URL.revokeObjectURL(preview.objectUrl);
    };
  }, [preview?.objectUrl]);

  const { data: docs = [], isLoading } = useQuery<DocumentItem[]>({
    queryKey: ["documents", filterCategory, currentRole],
    queryFn: async () => {
      const qs = filterCategory ? `?category=${encodeURIComponent(filterCategory)}` : "";
      const res = await apiFetch(`/api/documents${qs}`);
      const body = await res.json().catch(() => []);
      if (!res.ok) throw new Error(body?.error ?? "Gagal memuat daftar dokumen");
      return body;
    },
  });

  const { data: publicDocs = [] } = useQuery<DocumentItem[]>({
    queryKey: ["public-documents"],
    enabled: isStudent,
    queryFn: async () => {
      const res = await apiFetch("/api/documents/public");
      if (!res.ok) return [];
      return res.json();
    },
  });

  const visiblePublicDocs = useMemo(() => {
    if (!filterCategory) return publicDocs;
    return publicDocs.filter((d) => d.category === filterCategory || d.category === "TEMPLATE");
  }, [publicDocs, filterCategory]);

  const uploadMutation = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error("Pilih file terlebih dahulu");
      const formData = new FormData();
      formData.append("file", file);
      formData.append("category", category);
      if (title.trim()) formData.append("title", title.trim());
      if (isStaff && uploadPublic) formData.append("isPublic", "true");

      const res = await apiFetch("/api/documents/upload", {
        method: "POST",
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
      setUploadPublic(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
      qc.invalidateQueries({ queryKey: ["documents"] });
    },
    onError: (err: any) => {
      setErrorMsg(err?.message ?? "Gagal mengunggah dokumen");
    },
  });

  const toggleVisibilityMutation = useMutation({
    mutationFn: async ({ docId, isPublic }: { docId: string; isPublic: boolean }) => {
      const res = await apiFetch(`/api/documents/${docId}/visibility`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isPublic }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error ?? "Gagal mengubah visibilitas dokumen");
      return body;
    },
    onSuccess: () => {
      setErrorMsg(null);
      qc.invalidateQueries({ queryKey: ["documents"] });
    },
    onError: (err: any) => {
      setErrorMsg(err?.message ?? "Gagal mengubah visibilitas dokumen");
    },
  });

  const handleCopyPublicUrl = async (doc: DocumentItem) => {
    const fullUrl = `${window.location.origin}${doc.publicUrl ?? `/api/documents/public/${doc.id}`}`;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopiedId(doc.id);
      setTimeout(() => setCopiedId((prev) => (prev === doc.id ? null : prev)), 2000);
    } catch {
      window.prompt("Salin tautan publik berikut:", fullUrl);
    }
  };

  const deleteMutation = useMutation({
    mutationFn: async (docId: string) => {
      const res = await apiFetch(`/api/documents/${docId}`, {
        method: "DELETE",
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
      const res = await apiFetch(`/api/documents/${doc.id}/download`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error ?? "Gagal mengunduh file");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = doc.file?.fileName ?? `${doc.title}`;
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

  const handlePreview = async (doc: DocumentItem) => {
    const fileInfo = doc.file;
    if (!fileInfo) return;
    const kind = getPreviewKind(fileInfo.mimeType, fileInfo.fileName);
    if (!kind) return;

    setPreviewingId(doc.id);
    setErrorMsg(null);
    try {
      const res = await apiFetch(`/api/documents/${doc.id}/download?inline=1`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error ?? "Gagal memuat preview dokumen");
      }
      const rawBlob = await res.blob();
      if (kind === "text") {
        const textContent = await rawBlob.text();
        closePreview();
        setPreview({ doc, kind, textContent });
      } else {
        const typedBlob =
          kind === "pdf" && rawBlob.type !== "application/pdf"
            ? new Blob([rawBlob], { type: "application/pdf" })
            : rawBlob;
        const objectUrl = URL.createObjectURL(typedBlob);
        closePreview();
        setPreview({ doc, kind, objectUrl });
      }
    } catch (err: any) {
      setErrorMsg(err?.message ?? "Gagal memuat preview dokumen");
    } finally {
      setPreviewingId(null);
    }
  };

  const filteredDocs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return docs;
    return docs.filter(
      (d) =>
        d.ownerName.toLowerCase().includes(q) ||
        d.title.toLowerCase().includes(q) ||
        d.category.toLowerCase().includes(q) ||
        (d.file?.fileName ?? "").toLowerCase().includes(q) ||
        (d.thesisTitle ?? "").toLowerCase().includes(q)
    );
  }, [docs, searchQuery]);

  const ownerRoots = useMemo(() => {
    const ownerMap = new Map<
      string,
      {
        ownerUserId: string;
        ownerName: string;
        thesisTitle: string | null;
        categories: Map<string, DocumentItem[]>;
        totalFiles: number;
      }
    >();

    for (const doc of filteredDocs) {
      let group = ownerMap.get(doc.ownerUserId);
      if (!group) {
        group = {
          ownerUserId: doc.ownerUserId,
          ownerName: doc.ownerName,
          thesisTitle: doc.thesisTitle,
          categories: new Map(),
          totalFiles: 0,
        };
        ownerMap.set(doc.ownerUserId, group);
      }
      if (!group.thesisTitle && doc.thesisTitle) {
        group.thesisTitle = doc.thesisTitle;
      }
      const list = group.categories.get(doc.category) ?? [];
      list.push(doc);
      group.categories.set(doc.category, list);
      group.totalFiles += 1;
    }

    return Array.from(ownerMap.values())
      .sort((a, b) => a.ownerName.localeCompare(b.ownerName, "id"))
      .map((g) => ({
        ...g,
        categoryList: Array.from(g.categories.entries()).sort(([a], [b]) => a.localeCompare(b)),
      }));
  }, [filteredDocs]);

  const toggleOwner = (ownerId: string) => {
    setCollapsedOwners((prev) => {
      const next = new Set(prev);
      if (next.has(ownerId)) next.delete(ownerId);
      else next.add(ownerId);
      return next;
    });
  };

  const toggleCategory = (key: string) => {
    setCollapsedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const allCollapsed = ownerRoots.length > 0 && ownerRoots.every((o) => collapsedOwners.has(o.ownerUserId));
  const toggleAllRoots = () => {
    if (allCollapsed) {
      setCollapsedOwners(new Set());
      setCollapsedCategories(new Set());
    } else {
      setCollapsedOwners(new Set(ownerRoots.map((o) => o.ownerUserId)));
    }
  };

  const categoryLabel = (code: string) => CATEGORIES.find((c) => c.value === code)?.label ?? code;

  return (
    <div className="flex flex-col gap-5 sm:gap-6 w-full max-w-6xl mx-auto">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight">Dokumen Pendukung</h1>
        <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
          {isSuperAdmin
            ? "Akses penuh seluruh dokumen tersimpan di storage SFTPGo."
            : "Unggah dan kelola dokumen pendukung, proposal, maupun lampiran bimbingan (format terverifikasi: PDF, DOCX, PPTX, XLSX, PNG, JPG, TXT)."}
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
                {CATEGORIES.filter((c) => isStaff || c.value !== "TEMPLATE").map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs sm:text-sm">File (PDF/Office/Gambar/ZIP, maks. 25 MB)</Label>
              <Input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.docx,.pptx,.xlsx,.png,.jpg,.jpeg,.txt,.zip"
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

            {isStaff && (
              <label className="md:col-span-4 flex items-center gap-2 text-xs sm:text-sm text-foreground cursor-pointer select-none pt-1">
                <input
                  type="checkbox"
                  checked={uploadPublic}
                  onChange={(e) => setUploadPublic(e.target.checked)}
                  className="h-4 w-4 rounded border-border accent-primary cursor-pointer"
                />
                <Globe size={14} className="text-emerald-600 shrink-0" />
                <span>
                  Jadikan <strong>Dokumen Publik</strong> (Template / Panduan — tampil untuk semua pengguna &amp; dapat diakses lewat tautan langsung tanpa login)
                </span>
              </label>
            )}
          </form>
        </CardContent>
      </Card>

      {/* Template & Panduan Resmi untuk Mahasiswa (sesuai kategori yang dipilih / TEMPLATE) */}
      {isStudent && visiblePublicDocs.length > 0 && (
        <Card className="border-emerald-200/80 bg-emerald-50/20">
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <Globe size={17} className="text-emerald-600" />
              <span>Template &amp; Panduan Resmi</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-1">
            <div className="divide-y divide-border/70 rounded-lg border border-border bg-white">
              {visiblePublicDocs.map((doc) => {
                const previewKind = doc.file
                  ? getPreviewKind(doc.file.mimeType, doc.file.fileName)
                  : null;
                return (
                  <div
                    key={doc.id}
                    className="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <FileText size={17} className="text-emerald-600 shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-medium text-xs sm:text-sm text-foreground truncate">{doc.title}</span>
                          <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
                            {categoryLabel(doc.category)}
                          </span>
                        </div>
                        <div className="text-[11px] text-muted-foreground mt-0.5 flex flex-wrap gap-x-2.5">
                          <span className="font-mono">{doc.file?.fileName ?? "-"}</span>
                          {doc.file && <span className="tabular-nums">{formatBytes(doc.file.sizeBytes)}</span>}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {previewKind && (
                        <Button
                          size="sm"
                          variant="secondary"
                          className="h-7.5 px-2.5 text-xs"
                          disabled={previewingId === doc.id}
                          onClick={() => handlePreview(doc)}
                        >
                          <Eye size={13} className="mr-1" />
                          {previewingId === doc.id ? "Memuat..." : "Preview"}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7.5 px-2.5 text-xs"
                        disabled={downloadingId === doc.id}
                        onClick={() => handleDownload(doc)}
                      >
                        <Download size={13} className="mr-1" />
                        {downloadingId === doc.id ? "Mengunduh..." : "Unduh"}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Root Explorer Dokumen */}
      <Card>
        <CardHeader className="flex flex-col gap-3 pb-3">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <CardTitle className="text-base flex items-center gap-2">
              <FolderOpen size={18} className="text-primary" />
              <span>
                {isStudent
                  ? `Dokumen Saya (${filteredDocs.length} berkas)`
                  : `Root Dokumen (${filteredDocs.length} berkas · ${ownerRoots.length} pemilik)`}
              </span>
            </CardTitle>
            {ownerRoots.length > 0 && (
              <Button type="button" size="sm" variant="outline" className="h-8 text-xs self-start sm:self-auto" onClick={toggleAllRoots}>
                {allCollapsed ? "Buka Semua Folder" : "Tutup Semua Folder"}
              </Button>
            )}
          </div>

          <div className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  isStudent
                    ? "Cari judul dokumen atau nama berkas…"
                    : "Cari nama pemilik, judul dokumen, atau nama berkas…"
                }
                className="pl-9 h-9 text-xs sm:text-sm"
              />
            </div>
            <div className="w-full sm:w-52">
              <Select value={filterCategory} onChange={(e) => setFilterCategory(e.target.value)} className="h-9 text-xs sm:text-sm">
                <option value="">Semua Kategori</option>
                {CATEGORIES.filter((c) => !isStudent || c.value !== "TEMPLATE").map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </Select>
            </div>
          </div>
        </CardHeader>

        <CardContent>
          {isLoading ? (
            <p className="text-sm text-muted-foreground py-6 text-center">Memuat struktur dokumen...</p>
          ) : ownerRoots.length === 0 ? (
            <p className="text-sm text-muted-foreground py-8 text-center">
              Belum ada dokumen yang cocok dengan filter ini.
            </p>
          ) : (
            <div className="space-y-3">
              {/* Root Path Indicator */}
              <div className="flex items-center gap-1.5 text-xs font-mono text-muted-foreground px-2 py-1 rounded-md bg-muted/50 border border-border/60">
                <FolderOpen size={13} className="text-primary shrink-0" />
                <span>/documents</span>
              </div>

              {ownerRoots.map((owner) => {
                const ownerOpen = Boolean(searchQuery.trim()) || !collapsedOwners.has(owner.ownerUserId);

                return (
                  <div key={owner.ownerUserId} className="rounded-lg border border-border bg-white overflow-hidden">
                    {/* Level 1: Folder Pemilik */}
                    <button
                      type="button"
                      onClick={() => toggleOwner(owner.ownerUserId)}
                      className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 bg-muted/35 hover:bg-muted/65 transition-colors text-left cursor-pointer"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {ownerOpen ? (
                          <ChevronDown size={16} className="text-muted-foreground shrink-0" />
                        ) : (
                          <ChevronRight size={16} className="text-muted-foreground shrink-0" />
                        )}
                        {ownerOpen ? (
                          <FolderOpen size={18} className="text-amber-600 shrink-0" />
                        ) : (
                          <Folder size={18} className="text-amber-600 shrink-0" />
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-semibold text-foreground flex items-center gap-1.5">
                              <User size={13} className="text-primary shrink-0" />
                              {owner.ownerName}
                            </span>
                            {owner.ownerUserId === me?.id && (
                              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-primary/10 text-primary">
                                Saya
                              </span>
                            )}
                          </div>
                          {owner.thesisTitle && (
                            <div className="text-[11px] text-muted-foreground truncate max-w-xl mt-0.5">
                              {owner.thesisTitle}
                            </div>
                          )}
                        </div>
                      </div>

                      <span className="text-[11px] font-medium text-muted-foreground shrink-0 tabular-nums">
                        {owner.categoryList.length} folder · {owner.totalFiles} berkas
                      </span>
                    </button>

                    {/* Level 2: Subfolder Kategori */}
                    {ownerOpen && (
                      <div className="p-2.5 sm:p-3 space-y-2 border-t border-border/70">
                        {owner.categoryList.map(([catCode, catDocs]) => {
                          const catKey = `${owner.ownerUserId}:${catCode}`;
                          const catOpen = Boolean(searchQuery.trim()) || !collapsedCategories.has(catKey);

                          return (
                            <div key={catKey} className="ml-2 sm:ml-4 border-l-2 border-border/80 pl-3 sm:pl-4">
                              <button
                                type="button"
                                onClick={() => toggleCategory(catKey)}
                                className="w-full flex items-center justify-between gap-2 py-1.5 px-2 rounded-md hover:bg-muted/50 transition-colors text-left cursor-pointer"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  {catOpen ? (
                                    <ChevronDown size={14} className="text-muted-foreground shrink-0" />
                                  ) : (
                                    <ChevronRight size={14} className="text-muted-foreground shrink-0" />
                                  )}
                                  {catOpen ? (
                                    <FolderOpen size={15} className="text-primary shrink-0" />
                                  ) : (
                                    <Folder size={15} className="text-primary shrink-0" />
                                  )}
                                  <span className="text-xs sm:text-sm font-semibold text-foreground">
                                    {categoryLabel(catCode)}
                                  </span>
                                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
                                    /{catCode.toLowerCase()}
                                  </span>
                                </div>
                                <span className="text-[11px] text-muted-foreground tabular-nums shrink-0">
                                  {catDocs.length} berkas
                                </span>
                              </button>

                              {/* Level 3: Daftar Berkas di dalam Kategori */}
                              {catOpen && (
                                <div className="mt-1.5 ml-3 sm:ml-4 border-l border-border/70 pl-3 divide-y divide-border/70">
                                  {catDocs.map((doc) => {
                                    const canDelete = isSuperAdmin || doc.ownerUserId === me?.id;
                                    const previewKind = doc.file
                                      ? getPreviewKind(doc.file.mimeType, doc.file.fileName)
                                      : null;

                                    return (
                                      <div
                                        key={doc.id}
                                        className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                                      >
                                        <div className="flex items-start gap-2.5 min-w-0">
                                          <FileText size={17} className="text-primary shrink-0 mt-0.5" />
                                          <div className="min-w-0">
                                            <div className="flex items-center gap-2 flex-wrap">
                                              {previewKind ? (
                                                <button
                                                  type="button"
                                                  onClick={() => handlePreview(doc)}
                                                  className="font-medium text-xs sm:text-sm truncate text-left hover:text-primary hover:underline cursor-pointer max-w-full"
                                                >
                                                  {doc.title}
                                                </button>
                                              ) : (
                                                <span className="font-medium text-xs sm:text-sm truncate">{doc.title}</span>
                                              )}
                                              {doc.isPublic && (
                                                <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200">
                                                  <Globe size={10} /> Publik
                                                </span>
                                              )}
                                            </div>
                                            <div className="text-[11px] text-muted-foreground mt-0.5 flex flex-wrap gap-x-2.5 gap-y-0.5">
                                              <span className="font-mono">{doc.file?.fileName ?? "-"}</span>
                                              {doc.file && <span className="tabular-nums">{formatBytes(doc.file.sizeBytes)}</span>}
                                              <span>{fmtDateTime(doc.file?.uploadedAt ?? doc.createdAt)}</span>
                                            </div>
                                          </div>
                                        </div>

                                        <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                                          {doc.isPublic && (
                                            <Button
                                              size="sm"
                                              variant="outline"
                                              className="h-7.5 px-2.5 text-xs border-emerald-200 text-emerald-700 hover:bg-emerald-50"
                                              onClick={() => handleCopyPublicUrl(doc)}
                                              title="Salin tautan publik untuk dibagikan ke luar aplikasi"
                                            >
                                              {copiedId === doc.id ? (
                                                <>
                                                  <Check size={13} className="mr-1" /> Tersalin
                                                </>
                                              ) : (
                                                <>
                                                  <Link2 size={13} className="mr-1" /> Salin Link
                                                </>
                                              )}
                                            </Button>
                                          )}
                                          {isStaff && (
                                            <Button
                                              size="sm"
                                              variant="ghost"
                                              className="h-7.5 px-2 text-xs text-muted-foreground hover:text-foreground"
                                              disabled={toggleVisibilityMutation.isPending}
                                              onClick={() =>
                                                toggleVisibilityMutation.mutate({
                                                  docId: doc.id,
                                                  isPublic: !doc.isPublic,
                                                })
                                              }
                                              title={doc.isPublic ? "Ubah menjadi Privat" : "Jadikan Dokumen Publik"}
                                            >
                                              {doc.isPublic ? <Lock size={13} /> : <Globe size={13} />}
                                            </Button>
                                          )}
                                          {previewKind && (
                                            <Button
                                              size="sm"
                                              variant="secondary"
                                              className="h-7.5 px-2.5 text-xs"
                                              disabled={previewingId === doc.id}
                                              onClick={() => handlePreview(doc)}
                                            >
                                              <Eye size={13} className="mr-1" />
                                              {previewingId === doc.id ? "Memuat..." : "Preview"}
                                            </Button>
                                          )}
                                          <Button
                                            size="sm"
                                            variant="outline"
                                            className="h-7.5 px-2.5 text-xs"
                                            disabled={downloadingId === doc.id}
                                            onClick={() => handleDownload(doc)}
                                          >
                                            <Download size={13} className="mr-1" />
                                            {downloadingId === doc.id ? "Mengunduh..." : "Unduh"}
                                          </Button>
                                          {canDelete && (
                                            <Button
                                              size="sm"
                                              variant="destructive"
                                              className="h-7.5 px-2 text-xs"
                                              disabled={deleteMutation.isPending}
                                              onClick={() => {
                                                if (confirm(`Hapus dokumen "${doc.title}"?`)) {
                                                  deleteMutation.mutate(doc.id);
                                                }
                                              }}
                                            >
                                              <Trash2 size={13} />
                                            </Button>
                                          )}
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Modal Preview Dokumen */}
      {preview && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 sm:p-6"
          onClick={closePreview}
        >
          <div
            className="flex flex-col w-full max-w-5xl max-h-[90vh] rounded-lg bg-white shadow-xl border border-border overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
              <div className="min-w-0">
                <div className="font-semibold text-sm sm:text-base truncate">{preview.doc.title}</div>
                <div className="text-xs text-muted-foreground truncate">
                  {preview.doc.file?.fileName}
                  {preview.doc.file ? ` • ${formatBytes(preview.doc.file.sizeBytes)}` : ""}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={downloadingId === preview.doc.id}
                  onClick={() => handleDownload(preview.doc)}
                >
                  <Download size={14} className="mr-1.5" />
                  Unduh
                </Button>
                <Button size="icon" variant="ghost" onClick={closePreview} aria-label="Tutup preview">
                  <X size={18} />
                </Button>
              </div>
            </div>

            <div className="flex-1 overflow-auto bg-muted/30 p-3 sm:p-4 flex items-center justify-center">
              {preview.kind === "pdf" && preview.objectUrl && (
                <iframe
                  src={preview.objectUrl}
                  title={preview.doc.title}
                  className="w-full h-[75vh] rounded border border-border bg-white"
                />
              )}
              {preview.kind === "image" && preview.objectUrl && (
                <img
                  src={preview.objectUrl}
                  alt={preview.doc.title}
                  className="max-w-full max-h-[75vh] object-contain rounded shadow-xs"
                />
              )}
              {preview.kind === "text" && (
                <pre className="w-full max-h-[75vh] overflow-auto rounded border border-border bg-white p-4 text-xs font-mono whitespace-pre-wrap break-words self-start">
                  {preview.textContent ?? ""}
                </pre>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
