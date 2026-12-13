import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "@tanstack/react-form";
import {
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Info,
  MapPin,
  Paperclip,
  ShieldCheck,
  Trash2,
  Upload,
  UserCheck,
  Users,
  X,
} from "lucide-react";
import { apiFetch, auth, client, unwrap } from "@/lib/api";
import { fmtDateTime, safeExternalUrl } from "@/lib/utils";
import { useMe } from "@/components/Layout";
import { Button, Card, CardContent, CardHeader, CardTitle, Input, Label, Select, Textarea } from "@/components/ui";

const SCORES = [1, 2, 3, 4, 5];
const ASSIGNER_ROLES = new Set(["KEPALA_PRODI", "KOORDINATOR", "ADMIN_PRODI", "ADMIN_TI"]);
const MAX_SEMINAR_FILES = 10;

interface SeminarFileItem {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedAt: string;
}

type PreviewKind = "pdf" | "image" | "text" | null;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getSeminarPreviewKind(mimeType: string, fileName: string): PreviewKind {
  const mime = mimeType.toLowerCase();
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  if (mime === "application/pdf" || ext === "pdf") return "pdf";
  if (mime === "image/png" || mime === "image/jpeg" || ["png", "jpg", "jpeg"].includes(ext)) return "image";
  if (mime.startsWith("text/plain") || ext === "txt") return "text";
  return null;
}

function toDateTimeLocal(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function roleLabel(code: string): string {
  return code.replaceAll("_", " ");
}

function statusBadge(sem: any): { text: string; cls: string } {
  if (sem.status === "SELESAI") {
    return { text: `Selesai (${sem.outcome ?? "LULUS"})`, cls: "bg-emerald-600 text-white" };
  }
  if (sem.status === "MENUNGGU_PENUGASAN") {
    return { text: "Menunggu Penugasan Penguji", cls: "bg-amber-600 text-white" };
  }
  return {
    text: `Dijadwalkan (${sem.evaluationsCount}/${sem.evaluationsRequired} Penilai)`,
    cls: "bg-blue-600 text-white",
  };
}

function ScheduleAndTeamCard({ sem }: { sem: any }) {
  const supervisorIds = new Set((sem.supervisors ?? []).map((s: any) => s.lecturerId));
  return (
    <div className="rounded-lg border border-border p-3.5 bg-slate-50 space-y-3">
      <div className="grid gap-2.5 sm:grid-cols-2">
        <div className="flex items-start gap-2">
          <Calendar size={15} className="text-primary shrink-0 mt-0.5" />
          <div>
            <span className="text-[11px] text-muted-foreground block">Tanggal & Waktu Seminar</span>
            <span className="text-xs sm:text-sm font-semibold text-foreground">
              {sem.scheduledAt ? fmtDateTime(sem.scheduledAt) : "Belum ditetapkan"}
            </span>
          </div>
        </div>
        <div className="flex items-start gap-2">
          <MapPin size={15} className="text-primary shrink-0 mt-0.5" />
          <div>
            <span className="text-[11px] text-muted-foreground block">Ruang / Tautan</span>
            <span className="text-xs sm:text-sm font-semibold text-foreground">
              {sem.location || "-"}
            </span>
          </div>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 pt-2 border-t border-border">
        <div>
          <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider flex items-center gap-1 mb-1.5">
            <Users size={12} /> Dosen Penguji
          </span>
          {(!sem.examiners || sem.examiners.length === 0) ? (
            <p className="text-xs text-amber-700">Belum ditetapkan oleh Kaprodi / Koordinator / Admin.</p>
          ) : (
            <div className="space-y-1">
              {sem.examiners.map((ex: any) => (
                <div key={ex.lecturerId} className="flex items-center justify-between gap-2 text-xs bg-white rounded border border-border px-2.5 py-1.5">
                  <div className="min-w-0">
                    <div className="font-semibold truncate">{ex.name}</div>
                    <div className="text-[10px] text-muted-foreground">{roleLabel(ex.examinerRole)}</div>
                  </div>
                  <span className={`shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                    ex.evaluated ? "bg-emerald-600 text-white" : "bg-muted text-muted-foreground"
                  }`}>
                    {ex.evaluated ? "Sudah Nilai" : "Menunggu"}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div>
          <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider flex items-center gap-1 mb-1.5">
            <UserCheck size={12} /> Dosen Pembimbing
          </span>
          {(!sem.supervisors || sem.supervisors.length === 0) ? (
            <p className="text-xs text-muted-foreground">-</p>
          ) : (
            <div className="space-y-1">
              {sem.supervisors.map((sp: any) => (
                <div key={sp.lecturerId} className="flex items-center justify-between gap-2 text-xs bg-white rounded border border-border px-2.5 py-1.5">
                  <div className="min-w-0">
                    <div className="font-semibold truncate">{sp.name}</div>
                    <div className="text-[10px] text-muted-foreground">{roleLabel(sp.supervisorType)}</div>
                  </div>
                  <span className={`shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                    sp.evaluated ? "bg-emerald-600 text-white" : "bg-muted text-muted-foreground"
                  }`}>
                    {sp.evaluated ? "Sudah Nilai" : "Menunggu"}
                  </span>
                </div>
              ))}
            </div>
          )}
          {sem.examiners?.some((ex: any) => supervisorIds.has(ex.lecturerId)) && (
            <p className="text-[10px] text-muted-foreground mt-1">
              * Dosen yang merangkap pembimbing & penguji cukup menilai sekali.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

export function SeminarPage() {
  const qc = useQueryClient();
  const { data: me } = useMe();
  const currentRole = me?.role ?? auth.role;
  const isStudent = currentRole === "MAHASISWA";
  const canAssignExaminers = Boolean(currentRole && ASSIGNER_ROLES.has(currentRole));
  const [selectedSeminarId, setSelectedSeminarId] = useState<string | null>(null);

  const [scheduledAtInput, setScheduledAtInput] = useState("");
  const [locationInput, setLocationInput] = useState("");
  const [examiner1Id, setExaminer1Id] = useState("");
  const [examiner2Id, setExaminer2Id] = useState("");

  // Multi-file upload & preview state
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [downloadingFileId, setDownloadingFileId] = useState<string | null>(null);
  const [previewingFileId, setPreviewingFileId] = useState<string | null>(null);
  const [previewState, setPreviewState] = useState<{
    seminarId: string;
    file: SeminarFileItem;
    kind: Exclude<PreviewKind, null>;
    objectUrl?: string;
    textContent?: string;
  } | null>(null);
  const submitFileInputRef = useRef<HTMLInputElement | null>(null);
  const appendFileInputRef = useRef<HTMLInputElement | null>(null);

  const closePreview = () => {
    setPreviewState((prev) => {
      if (prev?.objectUrl) URL.revokeObjectURL(prev.objectUrl);
      return null;
    });
  };

  useEffect(() => {
    if (!previewState) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") closePreview();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [previewState]);

  useEffect(() => {
    return () => {
      if (previewState?.objectUrl) URL.revokeObjectURL(previewState.objectUrl);
    };
  }, [previewState?.objectUrl]);

  // Data untuk mahasiswa
  const eligibility = useQuery({
    queryKey: ["seminar-eligibility"],
    queryFn: () => unwrap(client.api.seminars.eligibility.$get()),
    enabled: isStudent,
  });

  const mySeminar = useQuery({
    queryKey: ["my-seminar"],
    queryFn: () => unwrap(client.api.seminars.my.$get()),
    enabled: isStudent,
  });

  const publicTemplatesQuery = useQuery<
    {
      id: string;
      title: string;
      category: string;
      publicUrl: string;
      file: { fileName: string; sizeBytes: number } | null;
    }[]
  >({
    queryKey: ["public-seminar-templates"],
    enabled: isStudent,
    queryFn: async () => {
      const res = await apiFetch("/api/documents/public");
      if (!res.ok) return [];
      const list = await res.json();
      return Array.isArray(list)
        ? list.filter((d: any) => d.category === "SEMINAR" || d.category === "TEMPLATE")
        : [];
    },
  });
  const seminarTemplates = publicTemplatesQuery.data ?? [];

  // Data untuk dosen & admin
  const allSeminars = useQuery({
    queryKey: ["all-seminars", currentRole],
    queryFn: () => unwrap(client.api.seminars.$get()),
    enabled: Boolean(currentRole) && !isStudent,
  });

  const lecturersQuery = useQuery({
    queryKey: ["seminar-lecturers", currentRole],
    queryFn: () => unwrap(client.api.seminars.lecturers.$get()),
    enabled: Boolean(currentRole) && !isStudent && canAssignExaminers,
  });

  const selectedSeminar = allSeminars.data?.find((s: any) => s.id === selectedSeminarId) ?? null;

  useEffect(() => {
    if (!selectedSeminar) return;
    setScheduledAtInput(toDateTimeLocal(selectedSeminar.scheduledAt));
    setLocationInput(selectedSeminar.location ?? "");
    const ex1 = selectedSeminar.examiners?.find((e: any) => e.examinerRole === "PENGUJI_1");
    const ex2 = selectedSeminar.examiners?.find((e: any) => e.examinerRole === "PENGUJI_2");
    setExaminer1Id(ex1?.lecturerId ?? "");
    setExaminer2Id(ex2?.lecturerId ?? "");
  }, [selectedSeminar?.id, selectedSeminar?.scheduledAt, selectedSeminar?.location]);

  // Mutation Mahasiswa Submit Seminar (mendukung multi-file upload + opsional tautan URL)
  const submitSeminar = useMutation({
    mutationFn: async (val: { proposalDocumentUrl: string; presentationNotes: string; files: File[] }) => {
      const formData = new FormData();
      formData.append("proposalDocumentUrl", val.proposalDocumentUrl.trim());
      formData.append("presentationNotes", val.presentationNotes);
      for (const f of val.files) {
        formData.append("files", f);
      }

      const res = await apiFetch("/api/seminars", {
        method: "POST",
        body: formData,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error ?? "Gagal mengajukan pendaftaran seminar");
      return body;
    },
    onSuccess: () => {
      setSelectedFiles([]);
      setFileError(null);
      if (submitFileInputRef.current) submitFileInputRef.current.value = "";
      qc.invalidateQueries({ queryKey: ["my-seminar"] });
      qc.invalidateQueries({ queryKey: ["seminar-eligibility"] });
      qc.invalidateQueries({ queryKey: ["thesis-me"] });
    },
  });

  // Mutation Mahasiswa Tambah Multi-File ke Seminar yang Sudah Diajukan
  const uploadExtraFiles = useMutation({
    mutationFn: async ({ seminarId, files }: { seminarId: string; files: File[] }) => {
      const formData = new FormData();
      for (const f of files) {
        formData.append("files", f);
      }
      const res = await apiFetch(`/api/seminars/${seminarId}/files`, {
        method: "POST",
        body: formData,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error ?? "Gagal mengunggah berkas tambahan");
      return body;
    },
    onSuccess: () => {
      setFileError(null);
      if (appendFileInputRef.current) appendFileInputRef.current.value = "";
      qc.invalidateQueries({ queryKey: ["my-seminar"] });
      qc.invalidateQueries({ queryKey: ["all-seminars"] });
    },
    onError: (err: any) => {
      setFileError(err?.message ?? "Gagal mengunggah berkas tambahan");
    },
  });

  // Mutation Mahasiswa Hapus Berkas Lampiran Seminar
  const deleteSeminarFile = useMutation({
    mutationFn: async ({ seminarId, fileId }: { seminarId: string; fileId: string }) => {
      const res = await apiFetch(`/api/seminars/${seminarId}/files/${fileId}`, {
        method: "DELETE",
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error ?? "Gagal menghapus berkas");
      return body;
    },
    onSuccess: () => {
      setFileError(null);
      qc.invalidateQueries({ queryKey: ["my-seminar"] });
      qc.invalidateQueries({ queryKey: ["all-seminars"] });
    },
    onError: (err: any) => {
      setFileError(err?.message ?? "Gagal menghapus berkas");
    },
  });

  const handleDownloadSeminarFile = async (seminarId: string, file: SeminarFileItem) => {
    setDownloadingFileId(file.id);
    setFileError(null);
    try {
      const res = await apiFetch(`/api/seminars/${seminarId}/files/${file.id}/download`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error ?? "Gagal mengunduh berkas");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = file.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setFileError(err?.message ?? "Gagal mengunduh berkas");
    } finally {
      setDownloadingFileId(null);
    }
  };

  const handlePreviewSeminarFile = async (seminarId: string, file: SeminarFileItem) => {
    const kind = getSeminarPreviewKind(file.mimeType, file.fileName);
    if (!kind) return;

    setPreviewingFileId(file.id);
    setFileError(null);
    try {
      const res = await apiFetch(`/api/seminars/${seminarId}/files/${file.id}/download?inline=1`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error ?? "Gagal memuat preview berkas");
      }
      const rawBlob = await res.blob();
      if (kind === "text") {
        const textContent = await rawBlob.text();
        closePreview();
        setPreviewState({ seminarId, file, kind, textContent });
      } else {
        const typedBlob =
          kind === "pdf" && rawBlob.type !== "application/pdf"
            ? new Blob([rawBlob], { type: "application/pdf" })
            : rawBlob;
        const objectUrl = URL.createObjectURL(typedBlob);
        closePreview();
        setPreviewState({ seminarId, file, kind, objectUrl });
      }
    } catch (err: any) {
      setFileError(err?.message ?? "Gagal memuat preview berkas");
    } finally {
      setPreviewingFileId(null);
    }
  };

  const addSelectedFiles = (incomingList: FileList | null) => {
    if (!incomingList || incomingList.length === 0) return;
    setFileError(null);
    const next = [...selectedFiles];
    for (const f of Array.from(incomingList)) {
      if (next.length >= MAX_SEMINAR_FILES) {
        setFileError(`Maksimal ${MAX_SEMINAR_FILES} berkas per pendaftaran seminar.`);
        break;
      }
      const dup = next.some((x) => x.name === f.name && x.size === f.size);
      if (!dup) next.push(f);
    }
    setSelectedFiles(next);
  };

  // Mutation Assign Penguji & Jadwal Seminar
  const assignSeminar = useMutation({
    mutationFn: async (val: {
      seminarId: string;
      scheduledAt: string;
      location: string;
      examiner1Id: string;
      examiner2Id: string;
    }) => {
      return unwrap(
        client.api.seminars[":id"].assign.$post({
          param: { id: val.seminarId },
          json: {
            scheduledAt: new Date(val.scheduledAt).toISOString(),
            location: val.location,
            examiner1Id: val.examiner1Id,
            examiner2Id: val.examiner2Id,
          },
        })
      );
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["all-seminars"] });
    },
  });

  // Mutation Penilaian (Pembimbing & Penguji)
  const evaluateSeminar = useMutation({
    mutationFn: async (val: {
      seminarId: string;
      theoryMasteryScore: number;
      methodologyScore: number;
      writingQualityScore: number;
      comments: string;
      decision: "LULUS" | "LULUS_DENGAN_REVISI" | "TIDAK_LULUS";
    }) => {
      return unwrap(client.api.seminars.evaluate.$post({ json: val }));
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["all-seminars"] });
    },
  });

  // Form Pengajuan Seminar (Mahasiswa)
  const submissionForm = useForm({
    defaultValues: {
      proposalDocumentUrl: "",
      presentationNotes: "",
    },
    onSubmit: async ({ value }) => {
      if (!value.proposalDocumentUrl.trim() && selectedFiles.length === 0) {
        setFileError("Unggah minimal 1 berkas proposal/lampiran atau isi tautan dokumen.");
        return;
      }
      await submitSeminar.mutateAsync({ ...value, files: selectedFiles });
    },
  });

  // Form Penilaian (Pembimbing & Penguji)
  const evaluationForm = useForm({
    defaultValues: {
      theoryMasteryScore: 4,
      methodologyScore: 4,
      writingQualityScore: 4,
      comments: "",
      decision: "LULUS" as "LULUS" | "LULUS_DENGAN_REVISI" | "TIDAK_LULUS",
    },
    onSubmit: async ({ value }) => {
      if (!selectedSeminarId) return;
      await evaluateSeminar.mutateAsync({
        seminarId: selectedSeminarId,
        ...value,
      });
    },
  });

  return (
    <div className="flex flex-col gap-5 sm:gap-6 w-full max-w-6xl mx-auto">
      <div>
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold px-2 py-0.5 rounded bg-primary text-white">
            Seminar Proposal
          </span>
        </div>
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight mt-1">Seminar Proposal Thesis</h1>
        <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
          {isStudent
            ? "Pendaftaran seminar proposal setelah minimal 4x bimbingan disetujui, diikuti penjadwalan dan penilaian pembimbing serta penguji."
            : "Penugasan dosen penguji, penjadwalan tanggal seminar, serta penilaian oleh dosen pembimbing dan penguji."}
        </p>
      </div>

      {/* TAMPILAN MAHASISWA */}
      {isStudent && (
        <div className="flex flex-col gap-5">
          <Card className="shadow-xs border-border">
            <CardHeader className="p-4 sm:p-5 pb-2">
              <CardTitle className="text-base sm:text-lg flex items-center justify-between">
                <span>Persyaratan Menuju Seminar</span>
                {eligibility.data?.eligible ? (
                  <span className="flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full bg-emerald-600 text-white">
                    <CheckCircle2 size={14} /> Memenuhi Syarat (≥ 4 Bimbingan)
                  </span>
                ) : (
                  <span className="flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full bg-amber-600 text-white">
                    <Clock size={14} /> Belum Memenuhi Syarat (&lt; 4 Bimbingan)
                  </span>
                )}
              </CardTitle>
            </CardHeader>
            <CardContent className="p-4 sm:p-5 pt-2">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-lg border border-border p-3.5 bg-slate-50">
                  <div className="text-xs text-muted-foreground">Progres Bimbingan Disetujui</div>
                  <div className="text-lg font-bold text-foreground mt-1 flex items-baseline gap-1.5">
                    <span className={eligibility.data?.eligible ? "text-emerald-700 font-extrabold" : "text-amber-700 font-extrabold"}>
                      {eligibility.data?.approvedCount ?? 0}
                    </span>
                    <span className="text-sm font-normal text-muted-foreground">/ minimal 4 bimbingan</span>
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-1.5">
                    {eligibility.data?.eligible
                      ? "Selamat! Anda telah menyelesaikan minimal 4x bimbingan yang divalidasi oleh seluruh dosen pembimbing."
                      : `Anda baru memiliki ${eligibility.data?.approvedCount ?? 0} bimbingan yang disetujui. Silakan lengkapi bimbingan sebelum mendaftar seminar.`}
                  </p>
                </div>

                <div className="rounded-lg border border-border p-3.5 bg-slate-50">
                  <div className="text-xs text-muted-foreground">Status Proposal Thesis</div>
                  <div className="text-sm font-semibold text-foreground mt-1">
                    {eligibility.data?.thesis?.title ?? "Judul Tesis Belum Terdaftar"}
                  </div>
                  <div className="mt-1.5 flex items-center gap-2">
                    <span className="text-[10px] font-medium bg-primary text-white px-2 py-0.5 rounded">
                      Tahap: {eligibility.data?.thesis?.stage ?? "PROPOSAL"}
                    </span>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          {seminarTemplates.length > 0 && (
            <Card className="border-border border-l-4 border-l-emerald-600 bg-white">
              <CardHeader className="p-4 pb-2">
                <CardTitle className="text-sm sm:text-base flex items-center gap-2">
                  <FileText size={16} className="text-emerald-600" />
                  <span>Template &amp; Panduan Seminar</span>
                </CardTitle>
              </CardHeader>
              <CardContent className="p-4 pt-1">
                <div className="divide-y divide-border/70 rounded-lg border border-border bg-white">
                  {seminarTemplates.map((tpl) => (
                    <div
                      key={tpl.id}
                      className="px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="text-xs sm:text-sm font-medium text-foreground truncate">{tpl.title}</div>
                        <div className="text-[11px] text-muted-foreground flex flex-wrap gap-x-2">
                          <span className="font-mono">{tpl.file?.fileName ?? "-"}</span>
                          {tpl.file && <span className="tabular-nums">{formatBytes(tpl.file.sizeBytes)}</span>}
                        </div>
                      </div>
                      <Button asChild size="sm" variant="outline" className="h-7.5 px-2.5 text-xs shrink-0 self-start sm:self-auto">
                        <a href={`${tpl.publicUrl}?download=1`} target="_blank" rel="noopener noreferrer">
                          <Download size={12} className="mr-1" /> Unduh Template
                        </a>
                      </Button>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}

          {mySeminar.data ? (
            <Card className="shadow-xs border-border">
              <CardHeader className="p-4 sm:p-5 pb-2">
                <CardTitle className="text-base sm:text-lg flex items-center justify-between gap-2 flex-wrap">
                  <span>Status Pengajuan Seminar Anda</span>
                  {(() => {
                    const badge = statusBadge(mySeminar.data);
                    return (
                      <span className={`text-xs font-semibold px-2.5 py-1 rounded-full ${badge.cls}`}>
                        {badge.text}
                      </span>
                    );
                  })()}
                </CardTitle>
              </CardHeader>
              <CardContent className="p-4 sm:p-5 pt-2 flex flex-col gap-4">
                <ScheduleAndTeamCard sem={mySeminar.data} />

                <div className="rounded-lg border border-border p-3.5 bg-slate-50 space-y-3">
                  {mySeminar.data.proposalDocumentUrl && (
                    <div>
                      <span className="text-xs text-muted-foreground block">Tautan Dokumen Proposal Thesis:</span>
                      {(() => {
                        const safeUrl = safeExternalUrl(mySeminar.data.proposalDocumentUrl);
                        return safeUrl ? (
                          <a
                            href={safeUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-xs sm:text-sm font-semibold text-primary hover:underline flex items-center gap-1.5 mt-0.5 break-all"
                          >
                            <ExternalLink size={14} className="shrink-0" /> {safeUrl}
                          </a>
                        ) : (
                          <span className="text-xs text-destructive font-medium mt-0.5 block">
                            Tautan ditolak (skema URL tidak aman)
                          </span>
                        );
                      })()}
                    </div>
                  )}

                  {/* Daftar Multi-File Lampiran Seminar (Mahasiswa) */}
                  <div className={mySeminar.data.proposalDocumentUrl ? "pt-2 border-t border-border" : ""}>
                    <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
                      <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                        <Paperclip size={13} className="text-primary" />
                        Berkas Dokumen Seminar ({mySeminar.data.documents?.length ?? 0}/{MAX_SEMINAR_FILES})
                      </span>
                      {mySeminar.data.status !== "SELESAI" &&
                        (mySeminar.data.documents?.length ?? 0) < MAX_SEMINAR_FILES && (
                          <div>
                            <input
                              ref={appendFileInputRef}
                              type="file"
                              multiple
                              accept=".pdf,.docx,.pptx,.xlsx,.png,.jpg,.jpeg,.txt,.zip"
                              className="hidden"
                              onChange={(e) => {
                                const list = Array.from(e.target.files ?? []);
                                if (list.length > 0 && mySeminar.data) {
                                  uploadExtraFiles.mutate({ seminarId: mySeminar.data.id, files: list });
                                }
                              }}
                            />
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-7 text-xs"
                              disabled={uploadExtraFiles.isPending}
                              onClick={() => appendFileInputRef.current?.click()}
                            >
                              <Upload size={12} className="mr-1.5" />
                              {uploadExtraFiles.isPending ? "Mengunggah…" : "+ Tambah Berkas"}
                            </Button>
                          </div>
                        )}
                    </div>

                    {fileError && (
                      <div className="mb-2 rounded border border-border border-l-4 border-l-red-600 bg-white px-3 py-2 text-xs text-red-700">
                        {fileError}
                      </div>
                    )}

                    {(!mySeminar.data.documents || mySeminar.data.documents.length === 0) ? (
                      <p className="text-xs text-muted-foreground">Belum ada berkas terunggah.</p>
                    ) : (
                      <div className="divide-y divide-border/70 rounded-lg border border-border bg-white">
                        {mySeminar.data.documents.map((doc: SeminarFileItem) => {
                          const pKind = getSeminarPreviewKind(doc.mimeType, doc.fileName);
                          return (
                            <div
                              key={doc.id}
                              className="px-3 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <FileText size={15} className="text-primary shrink-0" />
                                <div className="min-w-0">
                                  <div className="text-xs font-medium text-foreground truncate">{doc.fileName}</div>
                                  <div className="text-[11px] text-muted-foreground">
                                    {formatBytes(doc.sizeBytes)} · {fmtDateTime(doc.uploadedAt)}
                                  </div>
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                {pKind && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="secondary"
                                    className="h-7 px-2.5 text-xs"
                                    disabled={previewingFileId === doc.id}
                                    onClick={() => mySeminar.data && handlePreviewSeminarFile(mySeminar.data.id, doc)}
                                  >
                                    <Eye size={12} className="mr-1" />
                                    {previewingFileId === doc.id ? "Memuat…" : "Preview"}
                                  </Button>
                                )}
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="h-7 px-2.5 text-xs"
                                  disabled={downloadingFileId === doc.id}
                                  onClick={() => mySeminar.data && handleDownloadSeminarFile(mySeminar.data.id, doc)}
                                >
                                  <Download size={12} className="mr-1" />
                                  Unduh
                                </Button>
                                {mySeminar.data?.status !== "SELESAI" && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="destructive"
                                    className="h-7 px-2 text-xs"
                                    disabled={deleteSeminarFile.isPending}
                                    onClick={() => {
                                      if (mySeminar.data && confirm(`Hapus berkas "${doc.fileName}"?`)) {
                                        deleteSeminarFile.mutate({ seminarId: mySeminar.data.id, fileId: doc.id });
                                      }
                                    }}
                                  >
                                    <Trash2 size={12} />
                                  </Button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {mySeminar.data.presentationNotes && (
                    <div className="pt-2 border-t border-border">
                      <span className="text-xs text-muted-foreground block">Catatan Tambahan:</span>
                      <p className="text-xs text-foreground mt-0.5">{mySeminar.data.presentationNotes}</p>
                    </div>
                  )}
                </div>

                <div>
                  <h3 className="text-sm font-bold text-foreground mb-2 flex items-center gap-1.5">
                    <UserCheck size={16} className="text-primary" /> Penilaian Pembimbing & Penguji (
                    {mySeminar.data.evaluationsCount}/{mySeminar.data.evaluationsRequired || "-"})
                  </h3>

                  {(!mySeminar.data.evaluations || mySeminar.data.evaluations.length === 0) ? (
                    <div className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                      {mySeminar.data.status === "MENUNGGU_PENUGASAN"
                        ? "Menunggu Kepala Prodi / Koordinator Tesis / Admin Prodi menetapkan dosen penguji dan tanggal seminar."
                        : "Jadwal dan dosen penguji telah ditetapkan. Menunggu penilaian dari dosen pembimbing dan penguji."}
                    </div>
                  ) : (
                    <div className="grid gap-3 sm:grid-cols-2">
                      {mySeminar.data.evaluations.map((ev: any) => (
                        <div key={ev.id} className="rounded-lg border border-border p-3.5 bg-white shadow-2xs">
                          <div className="flex items-center justify-between pb-2 border-b border-border">
                            <div>
                              <div className="text-xs font-bold text-foreground">{ev.examinerName}</div>
                              <div className="text-[10px] text-muted-foreground">{roleLabel(ev.examinerRole)}</div>
                            </div>
                            <span className={`text-[10px] font-bold px-2 py-0.5 rounded ${
                              ev.decision === "LULUS" ? "bg-emerald-600 text-white" :
                              ev.decision === "LULUS_DENGAN_REVISI" ? "bg-amber-600 text-white" : "bg-red-600 text-white"
                            }`}>
                              {ev.decision}
                            </span>
                          </div>

                          <div className="grid grid-cols-3 gap-2 py-2 text-center text-xs border-b border-border">
                            <div className="p-1 rounded bg-slate-50">
                              <div className="text-[10px] text-muted-foreground">Teori</div>
                              <div className="font-bold text-foreground">{ev.theoryMasteryScore} / 5</div>
                            </div>
                            <div className="p-1 rounded bg-slate-50">
                              <div className="text-[10px] text-muted-foreground">Metodologi</div>
                              <div className="font-bold text-foreground">{ev.methodologyScore} / 5</div>
                            </div>
                            <div className="p-1 rounded bg-slate-50">
                              <div className="text-[10px] text-muted-foreground">Penulisan</div>
                              <div className="font-bold text-foreground">{ev.writingQualityScore} / 5</div>
                            </div>
                          </div>

                          {ev.comments && (
                            <div className="pt-2 text-xs">
                              <span className="text-[11px] text-muted-foreground font-semibold">Catatan Penilai:</span>
                              <p className="text-xs text-foreground mt-0.5 italic">"{ev.comments}"</p>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
          ) : (
            <Card className="shadow-xs border-border">
              <CardHeader className="p-4 sm:p-5 pb-2">
                <CardTitle className="text-base sm:text-lg">Formulir Pendaftaran Seminar Proposal</CardTitle>
              </CardHeader>
              <CardContent className="p-4 sm:p-5 pt-2">
                {!eligibility.data?.eligible ? (
                  <div className="rounded-lg border border-border border-l-4 border-l-amber-600 bg-white p-4 text-xs text-amber-900 flex items-start gap-3">
                    <Info size={18} className="shrink-0 text-amber-700 mt-0.5" />
                    <div>
                      <span className="font-bold block">Pendaftaran Seminar Belum Dibuka untuk Akun Anda</span>
                      Anda harus memiliki minimal 4x bimbingan logbook yang telah disetujui oleh seluruh dosen pembimbing sebelum dapat mengumpulkan dokumen proposal thesis.
                    </div>
                  </div>
                ) : (
                  <form
                    className="flex flex-col gap-4"
                    onSubmit={(e) => {
                      e.preventDefault();
                      submissionForm.handleSubmit();
                    }}
                  >
                    {/* Unggah Multi-File Dokumen Seminar */}
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <Label className="text-xs sm:text-sm">
                          Unggah Berkas Proposal & Lampiran (Multi-File)
                        </Label>
                        <span className="text-[11px] text-muted-foreground">
                          {selectedFiles.length}/{MAX_SEMINAR_FILES} berkas
                        </span>
                      </div>
                      <p className="text-[11px] text-muted-foreground mb-2">
                        Pilih satu atau beberapa berkas sekaligus (Proposal PDF, Slide PPTX, Lampiran DOCX/XLSX/Gambar, maks. 25 MB per berkas).
                      </p>

                      <div className="rounded-lg border border-dashed border-border bg-slate-50 p-3.5">
                        <input
                          ref={submitFileInputRef}
                          type="file"
                          multiple
                          accept=".pdf,.docx,.pptx,.xlsx,.png,.jpg,.jpeg,.txt,.zip"
                          className="hidden"
                          onChange={(e) => {
                            addSelectedFiles(e.target.files);
                            e.target.value = "";
                          }}
                        />
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div className="text-xs text-muted-foreground">
                            {selectedFiles.length === 0
                              ? "Belum ada berkas dipilih."
                              : `${selectedFiles.length} berkas siap diunggah bersama pendaftaran.`}
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="text-xs self-start sm:self-auto"
                            disabled={selectedFiles.length >= MAX_SEMINAR_FILES}
                            onClick={() => submitFileInputRef.current?.click()}
                          >
                            <Upload size={14} className="mr-1.5" />
                            {selectedFiles.length === 0 ? "Pilih Berkas (Multi-File)" : "+ Tambah Berkas Lagi"}
                          </Button>
                        </div>

                        {selectedFiles.length > 0 && (
                          <ul className="mt-3 divide-y divide-border/70 rounded-md border border-border bg-white">
                            {selectedFiles.map((f, idx) => (
                              <li
                                key={`${f.name}-${f.size}-${idx}`}
                                className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <FileText size={14} className="text-primary shrink-0" />
                                  <span className="font-medium text-foreground truncate">{f.name}</span>
                                  <span className="text-[11px] text-muted-foreground shrink-0">
                                    ({formatBytes(f.size)})
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => setSelectedFiles((prev) => prev.filter((_, i) => i !== idx))}
                                  className="text-muted-foreground hover:text-destructive p-1 rounded cursor-pointer shrink-0"
                                  aria-label={`Hapus ${f.name}`}
                                >
                                  <X size={14} />
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>

                    <submissionForm.Field name="proposalDocumentUrl">
                      {(f) => (
                        <div>
                          <Label className="text-xs sm:text-sm">
                            Tautan Dokumen Proposal Thesis {selectedFiles.length > 0 ? "(Opsional)" : "(URL / Link Cloud)"}
                          </Label>
                          <p className="text-[11px] text-muted-foreground mb-1">
                            Opsional jika Anda sudah mengunggah berkas di atas, atau masukkan link Google Drive / Docs.
                          </p>
                          <Input
                            placeholder="mis. https://drive.google.com/file/d/proposal-thesis-andi/view"
                            value={f.state.value}
                            onChange={(e) => f.handleChange(e.target.value)}
                            required={selectedFiles.length === 0}
                          />
                        </div>
                      )}
                    </submissionForm.Field>

                    {fileError && <p className="text-xs text-destructive">{fileError}</p>}

                    <submissionForm.Field name="presentationNotes">
                      {(f) => (
                        <div>
                          <Label className="text-xs sm:text-sm">Catatan / Deskripsi Singkat Presentasi (Opsional)</Label>
                          <Textarea
                            rows={3}
                            placeholder="Tuliskan poin-poin fokus atau catatan pengantar untuk dosen penguji…"
                            value={f.state.value}
                            onChange={(e) => f.handleChange(e.target.value)}
                          />
                        </div>
                      )}
                    </submissionForm.Field>

                    <Button
                      type="submit"
                      className="w-full sm:w-auto self-start mt-2"
                      disabled={submitSeminar.isPending}
                    >
                      {submitSeminar.isPending ? "Mengirim Pendaftaran…" : "Ajukan Dokumen & Daftar Seminar"}
                    </Button>

                    {submitSeminar.error && (
                      <p className="text-xs text-destructive">{submitSeminar.error.message}</p>
                    )}
                  </form>
                )}
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {/* TAMPILAN DOSEN / KAPRODI / KOORDINATOR / ADMIN */}
      {!isStudent && (
        <div className="grid gap-5 lg:grid-cols-[380px_1fr]">
          <Card className="shadow-xs border-border h-fit">
            <CardHeader className="p-4 sm:p-5 pb-2">
              <CardTitle className="text-base sm:text-lg flex items-center justify-between">
                <span>Daftar Pengajuan Seminar</span>
                <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-primary text-white">
                  {allSeminars.data?.length ?? 0}
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent className="p-4 sm:p-5 pt-2">
              {allSeminars.isLoading && <p className="text-xs text-muted-foreground">Memuat daftar seminar…</p>}
              {!allSeminars.isLoading && (allSeminars.data?.length ?? 0) === 0 && (
                <p className="text-xs text-muted-foreground py-3">Belum ada pengajuan seminar yang relevan untuk peran Anda.</p>
              )}

              <div className="flex flex-col gap-2.5">
                {allSeminars.data?.map((sem: any) => {
                  const badge = statusBadge(sem);
                  return (
                    <button
                      key={sem.id}
                      type="button"
                      onClick={() => setSelectedSeminarId(sem.id)}
                      className={`w-full cursor-pointer rounded-lg border p-3 text-left transition-all ${
                        sem.id === selectedSeminarId
                          ? "border-primary border-l-4 border-l-primary bg-white shadow-2xs"
                          : "border-border hover:bg-slate-50"
                      }`}
                    >
                      <div className="text-xs font-bold text-foreground line-clamp-1">{sem.thesisTitle}</div>
                      <div className="text-[11px] text-muted-foreground mt-1">
                        {sem.studentName} ({sem.nim})
                      </div>
                      {sem.scheduledAt && (
                        <div className="text-[11px] text-primary font-medium mt-1 flex items-center gap-1">
                          <Calendar size={11} /> {fmtDateTime(sem.scheduledAt)}
                        </div>
                      )}
                      <div className="mt-2 flex items-center justify-between text-[11px]">
                        <span className={`px-2 py-0.5 rounded font-semibold ${badge.cls}`}>{badge.text}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </CardContent>
          </Card>

          <div>
            {!selectedSeminar ? (
              <Card className="shadow-xs border-dashed border-border p-8 text-center text-muted-foreground">
                <FileText size={32} className="mx-auto mb-2 opacity-40 text-primary" />
                <p className="text-sm font-semibold">Pilih mahasiswa dari daftar sebelah kiri</p>
                <p className="text-xs mt-1">
                  Klik salah satu pengajuan seminar untuk menetapkan jadwal & penguji atau mengisi penilaian.
                </p>
              </Card>
            ) : (
              <div className="flex flex-col gap-4">
                <Card className="shadow-xs border-border">
                  <CardHeader className="p-4 sm:p-5 pb-2">
                    <CardTitle className="text-base sm:text-lg flex items-center justify-between gap-2 flex-wrap">
                      <span>Detail Seminar Proposal</span>
                      {(() => {
                        const badge = statusBadge(selectedSeminar);
                        return <span className={`text-xs font-semibold px-2.5 py-0.5 rounded ${badge.cls}`}>{badge.text}</span>;
                      })()}
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="p-4 sm:p-5 pt-2 flex flex-col gap-3">
                    <div>
                      <div className="text-xs text-muted-foreground">Mahasiswa:</div>
                      <div className="text-sm font-bold text-foreground">{selectedSeminar.studentName} ({selectedSeminar.nim})</div>
                      <div className="text-xs font-medium text-foreground mt-1">"{selectedSeminar.thesisTitle}"</div>
                    </div>

                    <ScheduleAndTeamCard sem={selectedSeminar} />

                    <div className="rounded-lg border border-border p-3 bg-slate-50 space-y-2.5">
                      {selectedSeminar.proposalDocumentUrl && (
                        <div>
                          <span className="text-xs text-muted-foreground block font-medium">Tautan Dokumen Proposal:</span>
                          {(() => {
                            const safeUrl = safeExternalUrl(selectedSeminar.proposalDocumentUrl);
                            return safeUrl ? (
                              <a
                                href={safeUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-xs sm:text-sm font-bold text-primary hover:underline flex items-center gap-1.5 mt-1 break-all"
                              >
                                <ExternalLink size={15} className="shrink-0" /> {safeUrl}
                              </a>
                            ) : (
                              <span className="text-xs text-destructive font-medium mt-1 block">
                                Tautan ditolak (skema URL tidak aman)
                              </span>
                            );
                          })()}
                        </div>
                      )}

                      <div className={selectedSeminar.proposalDocumentUrl ? "pt-2 border-t border-border" : ""}>
                        <span className="text-xs font-semibold text-foreground flex items-center gap-1.5 mb-2">
                          <Paperclip size={13} className="text-primary" />
                          Berkas Lampiran Seminar ({selectedSeminar.documents?.length ?? 0})
                        </span>
                        {(!selectedSeminar.documents || selectedSeminar.documents.length === 0) ? (
                          <p className="text-xs text-muted-foreground">Tidak ada berkas yang diunggah.</p>
                        ) : (
                          <div className="divide-y divide-border/70 rounded-lg border border-border bg-white">
                            {selectedSeminar.documents.map((doc: SeminarFileItem) => {
                              const pKind = getSeminarPreviewKind(doc.mimeType, doc.fileName);
                              return (
                                <div
                                  key={doc.id}
                                  className="px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                                >
                                  <div className="flex items-center gap-2 min-w-0">
                                    <FileText size={14} className="text-primary shrink-0" />
                                    <div className="min-w-0">
                                      <div className="text-xs font-medium text-foreground truncate">{doc.fileName}</div>
                                      <div className="text-[11px] text-muted-foreground">
                                        {formatBytes(doc.sizeBytes)} · {fmtDateTime(doc.uploadedAt)}
                                      </div>
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-1.5 shrink-0">
                                    {pKind && (
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="secondary"
                                        className="h-7 px-2.5 text-xs"
                                        disabled={previewingFileId === doc.id}
                                        onClick={() => handlePreviewSeminarFile(selectedSeminar.id, doc)}
                                      >
                                        <Eye size={12} className="mr-1" />
                                        {previewingFileId === doc.id ? "Memuat…" : "Preview"}
                                      </Button>
                                    )}
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      className="h-7 px-2.5 text-xs"
                                      disabled={downloadingFileId === doc.id}
                                      onClick={() => handleDownloadSeminarFile(selectedSeminar.id, doc)}
                                    >
                                      <Download size={12} className="mr-1" />
                                      Unduh
                                    </Button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>

                    {selectedSeminar.evaluations?.length > 0 && (
                      <div className="pt-2">
                        <span className="text-xs font-bold text-muted-foreground uppercase tracking-wider block mb-2">
                          Penilaian Masuk ({selectedSeminar.evaluationsCount}/{selectedSeminar.evaluationsRequired}):
                        </span>
                        <div className="space-y-2">
                          {selectedSeminar.evaluations.map((ev: any) => (
                            <div key={ev.id} className="rounded-lg border border-border p-3 bg-white text-xs">
                              <div className="flex items-center justify-between font-bold">
                                <span>{ev.examinerName} ({roleLabel(ev.examinerRole)})</span>
                                <span className={`px-2 py-0.5 rounded text-[10px] ${
                                  ev.decision === "LULUS" ? "bg-emerald-600 text-white" :
                                  ev.decision === "LULUS_DENGAN_REVISI" ? "bg-amber-600 text-white" : "bg-red-600 text-white"
                                }`}>
                                  {ev.decision}
                                </span>
                              </div>
                              <div className="mt-1.5 text-muted-foreground">
                                Skor Teori: <strong className="text-foreground">{ev.theoryMasteryScore}</strong> ·
                                Metodologi: <strong className="text-foreground">{ev.methodologyScore}</strong> ·
                                Penulisan: <strong className="text-foreground">{ev.writingQualityScore}</strong> (Rata-rata: {ev.averageScore})
                              </div>
                              {ev.comments && <p className="mt-1 text-foreground italic">"{ev.comments}"</p>}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </CardContent>
                </Card>

                {/* Form Penugasan Penguji & Tanggal Seminar */}
                {canAssignExaminers && selectedSeminar.evaluationsCount === 0 && (
                  <Card className="shadow-xs border-border">
                    <CardHeader className="p-4 sm:p-5 pb-2">
                      <CardTitle className="text-base sm:text-lg flex items-center gap-2">
                        <Calendar size={18} className="text-primary" /> Penugasan Dosen Penguji & Jadwal Seminar
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="p-4 sm:p-5 pt-2">
                      <form
                        className="flex flex-col gap-3.5"
                        onSubmit={(e) => {
                          e.preventDefault();
                          assignSeminar.mutate({
                            seminarId: selectedSeminar.id,
                            scheduledAt: scheduledAtInput,
                            location: locationInput,
                            examiner1Id,
                            examiner2Id,
                          });
                        }}
                      >
                        <div className="grid gap-3 sm:grid-cols-2">
                          <div>
                            <Label className="text-xs font-semibold">Tanggal & Waktu Seminar</Label>
                            <Input
                              type="datetime-local"
                              className="mt-1"
                              value={scheduledAtInput}
                              onChange={(e) => setScheduledAtInput(e.target.value)}
                              required
                            />
                          </div>
                          <div>
                            <Label className="text-xs font-semibold">Ruang / Link Seminar (Opsional)</Label>
                            <Input
                              className="mt-1"
                              placeholder="mis. Ruang Sidang 2 / Link Zoom"
                              value={locationInput}
                              onChange={(e) => setLocationInput(e.target.value)}
                            />
                          </div>
                        </div>

                        <div className="grid gap-3 sm:grid-cols-2">
                          <div>
                            <Label className="text-xs font-semibold">Dosen Penguji 1</Label>
                            <Select
                              className="mt-1"
                              value={examiner1Id}
                              onChange={(e) => setExaminer1Id(e.target.value)}
                              required
                            >
                              <option value="">-- Pilih Penguji 1 --</option>
                              {lecturersQuery.data?.map((l: any) => {
                                const isSup = selectedSeminar.supervisors?.some((sp: any) => sp.lecturerId === l.id);
                                return (
                                  <option key={l.id} value={l.id}>
                                    {l.name}{isSup ? " (Pembimbing)" : ""}
                                  </option>
                                );
                              })}
                            </Select>
                          </div>
                          <div>
                            <Label className="text-xs font-semibold">Dosen Penguji 2</Label>
                            <Select
                              className="mt-1"
                              value={examiner2Id}
                              onChange={(e) => setExaminer2Id(e.target.value)}
                              required
                            >
                              <option value="">-- Pilih Penguji 2 --</option>
                              {lecturersQuery.data?.map((l: any) => {
                                const isSup = selectedSeminar.supervisors?.some((sp: any) => sp.lecturerId === l.id);
                                return (
                                  <option key={l.id} value={l.id}>
                                    {l.name}{isSup ? " (Pembimbing)" : ""}
                                  </option>
                                );
                              })}
                            </Select>
                          </div>
                        </div>

                        <Button
                          type="submit"
                          className="w-full sm:w-auto self-start"
                          disabled={assignSeminar.isPending || !scheduledAtInput || !examiner1Id || !examiner2Id}
                        >
                          {assignSeminar.isPending
                            ? "Menyimpan Penugasan…"
                            : selectedSeminar.scheduledAt
                              ? "Perbarui Penguji & Jadwal Seminar"
                              : "Tetapkan Penguji & Jadwal Seminar"}
                        </Button>

                        {assignSeminar.error && (
                          <p className="text-xs text-destructive">{assignSeminar.error.message}</p>
                        )}
                      </form>
                    </CardContent>
                  </Card>
                )}

                {/* Form Penilaian Dosen Pembimbing & Penguji */}
                {selectedSeminar.status === "MENUNGGU_PENUGASAN" ? (
                  <Card className="shadow-xs border-border border-l-4 border-l-amber-600 bg-white">
                    <CardContent className="p-4 text-xs text-amber-900 flex items-start gap-2.5">
                      <Info size={16} className="shrink-0 text-amber-700 mt-0.5" />
                      <div>
                        <span className="font-bold block">Penilaian Belum Dapat Dilakukan</span>
                        Dosen penguji dan tanggal seminar wajib ditetapkan terlebih dahulu oleh Kepala Prodi, Koordinator Tesis, Admin Prodi, atau Admin TI sebelum pembimbing & penguji memberikan penilaian.
                      </div>
                    </CardContent>
                  </Card>
                ) : selectedSeminar.canEvaluate ? (
                  <Card className="shadow-xs border-border">
                    <CardHeader className="p-4 sm:p-5 pb-2">
                      <CardTitle className="text-base sm:text-lg flex items-center gap-2">
                        <ShieldCheck size={18} className="text-primary" /> Formulir Penilaian Seminar (Pembimbing & Penguji)
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="p-4 sm:p-5 pt-2">
                      <form
                        className="flex flex-col gap-4"
                        onSubmit={(e) => {
                          e.preventDefault();
                          evaluationForm.handleSubmit();
                        }}
                      >
                        <div className="grid gap-3 sm:grid-cols-3">
                          <evaluationForm.Field name="theoryMasteryScore">
                            {(f) => (
                              <div>
                                <Label className="text-xs font-semibold">Penguasaan Teori & Konsep (1 - 5)</Label>
                                <Select
                                  className="mt-1"
                                  value={String(f.state.value)}
                                  onChange={(e) => f.handleChange(Number(e.target.value))}
                                >
                                  {SCORES.map((s) => (
                                    <option key={s} value={s}>
                                      {s} — {s === 5 ? "Sangat Baik" : s === 4 ? "Baik" : s === 3 ? "Cukup" : s === 2 ? "Kurang" : "Sangat Kurang"}
                                    </option>
                                  ))}
                                </Select>
                              </div>
                            )}
                          </evaluationForm.Field>

                          <evaluationForm.Field name="methodologyScore">
                            {(f) => (
                              <div>
                                <Label className="text-xs font-semibold">Metodologi Riset (1 - 5)</Label>
                                <Select
                                  className="mt-1"
                                  value={String(f.state.value)}
                                  onChange={(e) => f.handleChange(Number(e.target.value))}
                                >
                                  {SCORES.map((s) => (
                                    <option key={s} value={s}>
                                      {s} — {s === 5 ? "Sangat Baik" : s === 4 ? "Baik" : s === 3 ? "Cukup" : s === 2 ? "Kurang" : "Sangat Kurang"}
                                    </option>
                                  ))}
                                </Select>
                              </div>
                            )}
                          </evaluationForm.Field>

                          <evaluationForm.Field name="writingQualityScore">
                            {(f) => (
                              <div>
                                <Label className="text-xs font-semibold">Kualitas Penulisan (1 - 5)</Label>
                                <Select
                                  className="mt-1"
                                  value={String(f.state.value)}
                                  onChange={(e) => f.handleChange(Number(e.target.value))}
                                >
                                  {SCORES.map((s) => (
                                    <option key={s} value={s}>
                                      {s} — {s === 5 ? "Sangat Baik" : s === 4 ? "Baik" : s === 3 ? "Cukup" : s === 2 ? "Kurang" : "Sangat Kurang"}
                                    </option>
                                  ))}
                                </Select>
                              </div>
                            )}
                          </evaluationForm.Field>
                        </div>

                        <evaluationForm.Field name="decision">
                          {(f) => (
                            <div>
                              <Label className="text-xs font-semibold">Keputusan Akhir Penilai</Label>
                              <Select
                                className="mt-1"
                                value={f.state.value}
                                onChange={(e) => f.handleChange(e.target.value as any)}
                              >
                                <option value="LULUS">Lulus</option>
                                <option value="LULUS_DENGAN_REVISI">Lulus dengan Catatan Revisi</option>
                                <option value="TIDAK_LULUS">Tidak Lulus (Perlu Mengulang)</option>
                              </Select>
                            </div>
                          )}
                        </evaluationForm.Field>

                        <evaluationForm.Field name="comments">
                          {(f) => (
                            <div>
                              <Label className="text-xs font-semibold">Catatan & Masukan Penilai</Label>
                              <Textarea
                                rows={3}
                                className="mt-1"
                                placeholder="Tuliskan catatan perbaikan dan feedback…"
                                value={f.state.value}
                                onChange={(e) => f.handleChange(e.target.value)}
                              />
                            </div>
                          )}
                        </evaluationForm.Field>

                        <Button
                          type="submit"
                          className="w-full sm:w-auto self-start"
                          disabled={evaluateSeminar.isPending}
                        >
                          {evaluateSeminar.isPending ? "Menyimpan Penilaian…" : "Simpan Penilaian Seminar"}
                        </Button>

                        {evaluateSeminar.error && (
                          <p className="text-xs text-destructive">{evaluateSeminar.error.message}</p>
                        )}
                      </form>
                    </CardContent>
                  </Card>
                ) : (
                  <Card className="shadow-xs border-border">
                    <CardContent className="p-4 text-xs text-muted-foreground">
                      {selectedSeminar.status === "SELESAI"
                        ? "Seluruh pembimbing dan penguji telah selesai memberikan penilaian."
                        : "Anda sudah memberikan penilaian atau tidak termasuk tim pembimbing/penguji untuk seminar ini."}
                    </CardContent>
                  </Card>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      {/* Modal Preview Berkas Lampiran Seminar */}
      {previewState && (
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
                <div className="font-semibold text-sm sm:text-base truncate">{previewState.file.fileName}</div>
                <div className="text-xs text-muted-foreground truncate">
                  {formatBytes(previewState.file.sizeBytes)}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={downloadingFileId === previewState.file.id}
                  onClick={() => handleDownloadSeminarFile(previewState.seminarId, previewState.file)}
                >
                  <Download size={14} className="mr-1.5" />
                  Unduh
                </Button>
                <Button size="icon" variant="ghost" onClick={closePreview} aria-label="Tutup preview">
                  <X size={18} />
                </Button>
              </div>
            </div>

            <div className="flex-1 overflow-auto bg-slate-50 p-3 sm:p-4 flex items-center justify-center">
              {previewState.kind === "pdf" && previewState.objectUrl && (
                <iframe
                  src={previewState.objectUrl}
                  title={previewState.file.fileName}
                  className="w-full h-[75vh] rounded border border-border bg-white"
                />
              )}
              {previewState.kind === "image" && previewState.objectUrl && (
                <img
                  src={previewState.objectUrl}
                  alt={previewState.file.fileName}
                  className="max-w-full max-h-[75vh] object-contain rounded shadow-xs"
                />
              )}
              {previewState.kind === "text" && (
                <pre className="w-full max-h-[75vh] overflow-auto rounded border border-border bg-white p-4 text-xs font-mono whitespace-pre-wrap break-words self-start">
                  {previewState.textContent ?? ""}
                </pre>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
