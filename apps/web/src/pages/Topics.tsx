import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Check,
  CheckCircle2,
  Clock,
  Compass,
  Copy,
  Cpu,
  Edit2,
  ExternalLink,
  Globe,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Trash2,
  UserCheck,
  Wrench,
  X,
  XCircle,
} from "lucide-react";
import { apiFetch, client, unwrap } from "@/lib/api";
import { fmtDateTime } from "@/lib/utils";
import { Button, Card, CardContent, CardHeader, CardTitle, Input, Label, Select, Textarea } from "@/components/ui";
import { useMe } from "@/components/Layout";
import { InlineCyraBox } from "@/components/InlineCyraBox";
import { RichText } from "@/components/RichText";

type Topic = {
  id: string;
  title: string;
  description: string;
  focusArea: string;
  quota: number;
  taken: number;
  status: "TERSEDIA" | "PENUH" | "DITUTUP";
  lecturer: {
    id: string;
    name: string;
    nip: string;
    expertise: string | null;
  };
  term: string;
  program: string;
};

interface SupervisorOption {
  id: string;
  name: string;
  nip: string;
  expertise: string | null;
  activeSupervisees: number;
  quota: number;
  isAvailable: boolean;
}

interface PendingProposal {
  thesisId: string;
  title: string;
  studentName: string;
  nim: string;
  lecturerId: string;
  lecturerName: string;
  lecturerNip: string;
  term: string;
  proposedAt: string;
}

interface CrawledReference {
  title: string;
  authors: string[];
  year: number | null;
  venue: string | null;
  doi: string | null;
  url: string;
  citedByCount: number | null;
  source: "OpenAlex" | "Crossref" | "arXiv";
  citationText: string;
}

interface TopicAnalysisResult {
  analyzedAt: string;
  subject: {
    topicId: string | null;
    title: string;
    focusArea: string;
    lecturerName: string | null;
    lecturerExpertise: string | null;
  };
  readinessScore: number;
  readinessLabel: "Siap Diajukan" | "Layak dengan Catatan" | "Perlu Penyempurnaan";
  scoreBreakdown: {
    structureScore: number;
    uniquenessScore: number;
    supervisorFitScore: number;
    literatureScore: number;
  };
  structureAudit: {
    hasProblemSignal: boolean;
    hasMethodSignal: boolean;
    hasObjectSignal: boolean;
    hasEvaluationSignal: boolean;
    titleWordCount: number;
    descriptionWordCount: number;
  };
  supervisorFit: {
    expertiseMatchPercent: number;
    matchedKeywords: string[];
    topicQuotaRemaining: number | null;
    supervisorQuotaRemaining: number | null;
    isQuotaAvailable: boolean | null;
  };
  uniqueness: {
    maxSimilarityPercent: number;
    uniquenessLabel: "Sangat Unik" | "Cukup Unik" | "Perlu Diferensiasi";
    similarWorks: Array<{
      id: string;
      title: string;
      kind: "THESIS" | "TOPIC";
      statusLabel: string;
      ownerOrLecturer: string;
      similarityPercent: number;
    }>;
  };
  strengths: string[];
  gaps: string[];
  recommendations: string[];
  requiredSkills: string[];
  requiredDevices: Array<{
    name: string;
    spec: string;
    reason: string;
  }>;
  aiReview?: {
    enabled: boolean;
    model: string;
    summary: string;
    error?: string;
  } | null;
  crawler: {
    status: "OK" | "PARTIAL" | "OFFLINE";
    queryUsed: string;
    sources: Array<{
      name: "OpenAlex" | "Crossref" | "arXiv";
      ok: boolean;
      count: number;
      note?: string;
    }>;
    references: CrawledReference[];
  };
}

export function TopicsPage() {
  const { data: me } = useMe();
  const qc = useQueryClient();
  const nav = useNavigate();

  const [search, setSearch] = useState("");
  const [selectedFocus, setSelectedFocus] = useState<string>("SEMUA");
  const [modalOpen, setModalOpen] = useState(false);
  const [editingTopic, setEditingTopic] = useState<Topic | null>(null);
  const [activeTab, setActiveTab] = useState<"catalog" | "propose">("catalog");
  const [analysisModalOpen, setAnalysisModalOpen] = useState(false);
  const [analysisResult, setAnalysisResult] = useState<TopicAnalysisResult | null>(null);
  const [analyzingId, setAnalyzingId] = useState<string | null>(null);
  const [copiedCitationIdx, setCopiedCitationIdx] = useState<number | null>(null);
  const [lastDraftPayload, setLastDraftPayload] = useState<{
    title: string;
    description: string;
    focusArea: string;
    lecturerId: string;
  } | null>(null);

  // Form State Topik Admin / Dosen
  const [formTitle, setFormTitle] = useState("");
  const [formDesc, setFormDesc] = useState("");
  const [formFocus, setFormFocus] = useState("");
  const [formLecturerId, setFormLecturerId] = useState("");
  const [formQuota, setFormQuota] = useState(2);

  // Form State Pengajuan Topik Mandiri Mahasiswa
  const [propTitle, setPropTitle] = useState("");
  const [propDesc, setPropDesc] = useState("");
  const [propFocus, setPropFocus] = useState("Digital Forensics");
  const [propLecturerId, setPropLecturerId] = useState("");

  const isStudent = me?.role === "MAHASISWA";
  const isPureSupervisor = me?.role === "PEMBIMBING";
  const canDelete =
    me?.role === "ADMIN_PRODI" ||
    me?.role === "KOORDINATOR" ||
    me?.role === "KEPALA_PRODI" ||
    me?.role === "ADMIN_TI";
  const canManage = canDelete || isPureSupervisor;

  // Data Topik
  const { data: topics = [], isLoading } = useQuery({
    queryKey: ["topics"],
    queryFn: () => unwrap(client.api.topics.$get()),
  });

  // Data Dosen Pembimbing beserta Batas Kuota Bimbingan Dinamis dari Database
  const { data: supervisorsWithQuota = [] } = useQuery<SupervisorOption[]>({
    queryKey: ["supervisors-quota"],
    queryFn: async () => {
      const res = await apiFetch("/api/topics/supervisors");
      if (!res.ok) return [];
      return res.json();
    },
  });

  // Daftar pengajuan topik mandiri yang menunggu persetujuan
  const { data: pendingProposals = [] } = useQuery<PendingProposal[]>({
    queryKey: ["topic-proposals", me?.role],
    enabled: Boolean(me),
    queryFn: async () => {
      const res = await apiFetch("/api/topics/proposals");
      if (!res.ok) return [];
      return res.json();
    },
  });

  // Profil tesis mahasiswa saat ini untuk menandai topik yang sedang diambil
  const { data: myThesis } = useQuery({
    queryKey: ["my-thesis"],
    enabled: isStudent,
    queryFn: () => unwrap(client.api.thesis.me.$get()).catch(() => null),
  });

  const myPendingProposal = isStudent ? pendingProposals[0] ?? null : null;
  const hasActiveTopic = isStudent && !!myThesis?.title;
  const hasPendingProposal = isStudent && Boolean(myPendingProposal);
  const myLecturerOption = supervisorsWithQuota.find((lc) => me?.nip && lc.nip === me.nip);

  // Mutasi: Pilih Topik (Mahasiswa)
  const selectMutation = useMutation({
    mutationFn: async (topicId: string) => {
      const res = await apiFetch(`/api/topics/${topicId}/select`, {
        method: "POST",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Gagal memilih topik");
      return data;
    },
    onSuccess: (data) => {
      alert(`Berhasil! ${data.message}`);
      qc.invalidateQueries();
      nav({ to: "/" });
    },
    onError: (err: Error) => {
      alert(`Peringatan: ${err.message}`);
    },
  });

  // Mutasi: Ajukan Topik Mandiri Mahasiswa ke Pembimbing
  const proposeMutation = useMutation({
    mutationFn: async (payload: { title: string; description: string; focusArea: string; lecturerId: string }) => {
      const res = await apiFetch("/api/topics/propose", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Gagal mengajukan topik mandiri");
      return data;
    },
    onSuccess: (data) => {
      alert(`Berhasil! ${data.message}`);
      setPropTitle("");
      setPropDesc("");
      qc.invalidateQueries();
      setActiveTab("catalog");
    },
    onError: (err: Error) => {
      alert(`Gagal: ${err.message}`);
    },
  });

  // Mutasi: Setujui / Tolak Pengajuan Topik Mandiri (Dosen / Koordinator / Kaprodi / Admin)
  const decideProposalMutation = useMutation({
    mutationFn: async (v: { thesisId: string; decision: "DISETUJUI" | "DITOLAK" }) => {
      const res = await apiFetch(`/api/topics/proposals/${v.thesisId}/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: v.decision }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Gagal memproses pengajuan topik");
      return data;
    },
    onSuccess: (data) => {
      alert(data.message ?? "Pengajuan berhasil diproses");
      qc.invalidateQueries();
    },
    onError: (err: Error) => {
      alert(`Gagal: ${err.message}`);
    },
  });

  // Mutasi: Simpan Topik (Admin/Dosen)
  const saveMutation = useMutation({
    mutationFn: async (topicData: any) => {
      const isEdit = !!editingTopic;
      const url = isEdit ? `/api/topics/${editingTopic.id}` : "/api/topics";
      const method = isEdit ? "PUT" : "POST";

      const res = await apiFetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(topicData),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Gagal menyimpan topik");
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["topics"] });
      closeModal();
    },
    onError: (err: Error) => {
      alert(`Gagal: ${err.message}`);
    },
  });

  // Mutasi: Hapus Topik
  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiFetch(`/api/topics/${id}`, {
        method: "DELETE",
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? "Gagal menghapus topik");
      return body;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["topics"] });
    },
    onError: (err: Error) => {
      alert(`Gagal: ${err.message}`);
    },
  });

  // Mutasi: Analisa 1-Klik Topik Katalog + Crawl Referensi (+ Opsional AI)
  const analyzeTopicMutation = useMutation({
    mutationFn: async (v: { topicId: string; useAi?: boolean }) => {
      setAnalyzingId(v.topicId);
      const res = await apiFetch(`/api/topics/${v.topicId}/analyze`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ useAi: Boolean(v.useAi) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Gagal menganalisa topik");
      return data as TopicAnalysisResult;
    },
    onSuccess: (data) => {
      setAnalysisResult(data);
      setCopiedCitationIdx(null);
      setAnalysisModalOpen(true);
    },
    onError: (err: Error) => {
      alert(`Gagal analisa: ${err.message}`);
    },
    onSettled: () => {
      setAnalyzingId(null);
    },
  });

  // Mutasi: Analisa 1-Klik Draft Topik Mandiri (+ Opsional AI)
  const analyzeDraftMutation = useMutation({
    mutationFn: async (payload: {
      title: string;
      description: string;
      focusArea: string;
      lecturerId: string;
      useAi?: boolean;
    }) => {
      setAnalyzingId("draft");
      setLastDraftPayload({
        title: payload.title,
        description: payload.description,
        focusArea: payload.focusArea,
        lecturerId: payload.lecturerId,
      });
      const res = await apiFetch("/api/topics/analyze-draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Gagal menganalisa draft topik");
      return data as TopicAnalysisResult;
    },
    onSuccess: (data) => {
      setAnalysisResult(data);
      setCopiedCitationIdx(null);
      setAnalysisModalOpen(true);
    },
    onError: (err: Error) => {
      alert(`Gagal analisa draft: ${err.message}`);
    },
    onSettled: () => {
      setAnalyzingId(null);
    },
  });

  const handleCopyCitation = (text: string, idx: number) => {
    navigator.clipboard?.writeText(text);
    setCopiedCitationIdx(idx);
    setTimeout(() => setCopiedCitationIdx((curr) => (curr === idx ? null : curr)), 2000);
  };

  const openCreateModal = () => {
    setEditingTopic(null);
    setFormTitle("");
    setFormDesc("");
    setFormFocus("Digital Forensics");
    setFormQuota(2);
    if (isPureSupervisor && myLecturerOption) {
      setFormLecturerId(myLecturerOption.id);
    } else if (supervisorsWithQuota.length > 0) {
      setFormLecturerId(supervisorsWithQuota[0]!.id);
    }
    setModalOpen(true);
  };

  const openEditModal = (t: Topic) => {
    setEditingTopic(t);
    setFormTitle(t.title);
    setFormDesc(t.description);
    setFormFocus(t.focusArea);
    setFormQuota(t.quota);
    setFormLecturerId(t.lecturer.id);
    setModalOpen(true);
  };

  const closeModal = () => {
    setModalOpen(false);
    setEditingTopic(null);
  };

  const focusAreas = ["SEMUA", ...Array.from(new Set(topics.map((t) => t.focusArea)))];
  const filteredTopics = topics.filter((t) => {
    const matchSearch =
      t.title.toLowerCase().includes(search.toLowerCase()) ||
      t.description.toLowerCase().includes(search.toLowerCase()) ||
      t.lecturer.name.toLowerCase().includes(search.toLowerCase());
    const matchFocus = selectedFocus === "SEMUA" || t.focusArea === selectedFocus;
    return matchSearch && matchFocus;
  });

  return (
    <div className="flex flex-col gap-5 sm:gap-6 w-full max-w-6xl mx-auto">
      {/* Header Halaman Responsif */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Compass className="text-primary h-6 w-6" />
            <h1 className="text-lg sm:text-2xl font-bold tracking-tight">
              {isStudent ? "Pilihan Topik Riset (Topic Shopping)" : "Katalog Topik Riset Tesis"}
            </h1>
          </div>
          <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
            {isStudent
              ? "Jelajahi dan pilih tema riset tesis beserta dosen pembimbing yang Anda minati di awal semester."
              : "Kelola daftar topik riset, persetujuan topik mandiri, dan alokasi kuota bimbingan mahasiswa."}
          </p>
        </div>

        {canManage && (
          <Button onClick={openCreateModal} className="w-full sm:w-auto h-9 text-xs sm:text-sm gap-1.5">
            <Plus size={16} /> Tambah Topik Riset
          </Button>
        )}
      </div>

      {/* Panel Persetujuan Topik Mandiri untuk Dosen / Pengelola Prodi */}
      {!isStudent && canManage && pendingProposals.length > 0 && (
        <Card className="shadow-xs border-border border-l-4 border-l-amber-600 bg-white">
          <CardHeader className="p-4 pb-2">
            <CardTitle className="text-sm sm:text-base flex items-center gap-2 text-amber-900">
              <Clock size={17} className="text-amber-700" />
              Pengajuan Topik Mandiri Menunggu Persetujuan ({pendingProposals.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="p-4 pt-2 space-y-2.5">
            {pendingProposals.map((p) => (
              <div
                key={p.thesisId}
                className="rounded-lg border border-amber-200 bg-white p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-sm font-bold text-foreground">{p.title}</div>
                  <div className="text-xs text-muted-foreground mt-0.5">
                    Mahasiswa: <strong className="text-foreground">{p.studentName}</strong> ({p.nim}) · Calon Pembimbing:{" "}
                    <strong className="text-foreground">{p.lecturerName}</strong> · Diajukan {fmtDateTime(p.proposedAt)}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-xs h-8 border-rose-600 text-rose-700 hover:bg-rose-600 hover:text-white"
                    disabled={decideProposalMutation.isPending}
                    onClick={() => {
                      if (confirm(`Tolak pengajuan topik mandiri "${p.title}" dari ${p.studentName}?`)) {
                        decideProposalMutation.mutate({ thesisId: p.thesisId, decision: "DITOLAK" });
                      }
                    }}
                  >
                    <XCircle size={14} className="mr-1" /> Tolak
                  </Button>
                  <Button
                    size="sm"
                    className="text-xs h-8"
                    disabled={decideProposalMutation.isPending}
                    onClick={() => {
                      if (confirm(`Setujui topik mandiri "${p.title}" dan aktifkan bimbingan untuk ${p.studentName}?`)) {
                        decideProposalMutation.mutate({ thesisId: p.thesisId, decision: "DISETUJUI" });
                      }
                    }}
                  >
                    <Check size={14} className="mr-1" /> Setujui
                  </Button>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Status Pengajuan Mandiri Mahasiswa yang Sedang Menunggu Persetujuan */}
      {isStudent && myPendingProposal && (
        <div className="rounded-lg border border-border border-l-4 border-l-amber-600 bg-white p-3.5 sm:p-4 text-xs sm:text-sm">
          <div className="font-semibold text-amber-900 flex items-center gap-1.5">
            <Clock size={16} /> Pengajuan Topik Mandiri Menunggu Persetujuan Dosen Pembimbing
          </div>
          <p className="text-amber-950 font-medium mt-1">"{myPendingProposal.title}"</p>
          <p className="text-amber-800 text-xs mt-0.5">
            Calon Dosen Pembimbing: <strong>{myPendingProposal.lecturerName}</strong> · Diajukan pada{" "}
            {fmtDateTime(myPendingProposal.proposedAt)}
          </p>
        </div>
      )}

      {/* Tab Switcher Mahasiswa: Topic Shopping vs Pengajuan Mandiri */}
      {isStudent && (
        <div className="flex border-b border-border gap-2">
          <button
            type="button"
            onClick={() => setActiveTab("catalog")}
            className={`pb-2.5 px-3 text-xs sm:text-sm font-semibold border-b-2 transition-all cursor-pointer ${activeTab === "catalog"
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
          >
            Katalog Topic Shopping
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab("propose");
              if (!propLecturerId && supervisorsWithQuota.length > 0) {
                const firstAvailable = supervisorsWithQuota.find((s) => s.isAvailable);
                if (firstAvailable) setPropLecturerId(firstAvailable.id);
              }
            }}
            className={`pb-2.5 px-3 text-xs sm:text-sm font-semibold border-b-2 transition-all cursor-pointer ${activeTab === "propose"
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
          >
            Ajukan Topik Mandiri ke Dosen Pembimbing
          </button>
        </div>
      )}

      {/* FORM PENGAJUAN TOPIK MANDIRI MAHASISWA */}
      {isStudent && activeTab === "propose" ? (
        <Card className="shadow-xs border-border">
          <CardHeader className="p-4 sm:p-5 pb-2">
            <CardTitle className="text-base sm:text-lg">Formulir Pengajuan Topik Mandiri</CardTitle>
            <p className="text-xs text-muted-foreground mt-0.5">
              Jika Anda tidak memilih topik dari katalog, Anda dapat mengusulkan tema riset mandiri kepada dosen pembimbing yang kuotanya masih tersedia untuk ditinjau dan disetujui.
            </p>
          </CardHeader>
          <CardContent className="p-4 sm:p-5 pt-2">
            {hasActiveTopic ? (
              <div className="rounded-lg border border-border border-l-4 border-l-primary bg-white p-4 text-xs sm:text-sm text-foreground">
                <span className="font-bold text-primary block mb-1">Anda Sudah Memiliki Topik Tugas Akhir Aktif</span>
                Judul: <strong>"{myThesis?.title}"</strong>
                <p className="text-muted-foreground mt-1">
                  Mahasiswa yang telah memilih topik atau memiliki judul tesis aktif tidak dapat memilih atau mengajukan topik baru lagi.
                </p>
              </div>
            ) : hasPendingProposal ? (
              <div className="rounded-lg border border-border border-l-4 border-l-amber-600 bg-white p-4 text-xs sm:text-sm text-foreground">
                <span className="font-bold text-amber-700 block mb-1">Pengajuan Topik Mandiri Anda Sedang Ditinjau</span>
                Judul: <strong>"{myPendingProposal?.title}"</strong> (Calon Pembimbing: {myPendingProposal?.lecturerName}).
                <p className="mt-1 text-muted-foreground">
                  Silakan tunggu persetujuan dosen pembimbing sebelum mengajukan topik lainnya.
                </p>
              </div>
            ) : (
              <form
                className="flex flex-col gap-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!propLecturerId) {
                    alert("Pilih dosen pembimbing tujuan");
                    return;
                  }
                  proposeMutation.mutate({
                    title: propTitle,
                    description: propDesc,
                    focusArea: propFocus,
                    lecturerId: propLecturerId,
                  });
                }}
              >
                <div>
                  <Label className="text-xs sm:text-sm">Judul Topik Riset yang Diajukan</Label>
                  <Input
                    className="mt-1"
                    placeholder="mis. Analisis Keamanan Protokol Komunikasi IoT Menggunakan Kriptografi Ringan"
                    value={propTitle}
                    onChange={(e) => setPropTitle(e.target.value)}
                    required
                  />
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <Label className="text-xs sm:text-sm">Bidang Fokus Riset</Label>
                    <Select className="mt-1" value={propFocus} onChange={(e) => setPropFocus(e.target.value)}>
                      <option value="Digital Forensics">Digital Forensics</option>
                      <option value="Malware Analysis">Malware Analysis</option>
                      <option value="Network Security">Network Security</option>
                      <option value="Cloud Security">Cloud Security</option>
                      <option value="Cryptography">Cryptography</option>
                      <option value="Incident Response">Incident Response</option>
                    </Select>
                  </div>

                  <div>
                    <Label className="text-xs sm:text-sm">Pilih Dosen Pembimbing Tujuan (Batas Kuota Dinamis)</Label>
                    <Select
                      className="mt-1"
                      value={propLecturerId}
                      onChange={(e) => setPropLecturerId(e.target.value)}
                      required
                    >
                      <option value="" disabled>
                        -- Pilih Dosen Pembimbing --
                      </option>
                      {supervisorsWithQuota.map((lc) => (
                        <option key={lc.id} value={lc.id} disabled={!lc.isAvailable}>
                          {lc.name} ({lc.activeSupervisees}/{lc.quota} Bimbingan {!lc.isAvailable ? "— KUOTA PENUH" : "— Tersedia"})
                        </option>
                      ))}
                    </Select>
                  </div>
                </div>

                <div>
                  <Label className="text-xs sm:text-sm">Deskripsi & Latar Belakang Riset</Label>
                  <Textarea
                    rows={4}
                    className="mt-1"
                    placeholder="Jelaskan latar belakang masalah, urgensi riset, serta metode yang direncanakan…"
                    value={propDesc}
                    onChange={(e) => setPropDesc(e.target.value)}
                    required
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2.5 mt-1">
                  <Button type="submit" className="w-full sm:w-auto" disabled={proposeMutation.isPending}>
                    {proposeMutation.isPending ? "Mengajukan Topik…" : "Ajukan Topik ke Dosen Pembimbing"}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full sm:w-auto"
                    disabled={analyzingId === "draft" || propTitle.trim().length < 5}
                    onClick={() =>
                      analyzeDraftMutation.mutate({
                        title: propTitle,
                        description: propDesc,
                        focusArea: propFocus,
                        lecturerId: propLecturerId,
                      })
                    }
                  >
                    {analyzingId === "draft" ? (
                      <>
                        <Loader2 size={14} className="mr-1.5 animate-spin" /> Menganalisa & Crawl…
                      </>
                    ) : (
                      <>
                        <BarChart3 size={14} className="mr-1.5" /> Analisa Draft & Referensi
                      </>
                    )}
                  </Button>
                </div>
              </form>
            )}
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Bar Pencarian & Filter Bidang Fokus */}
          <Card className="shadow-xs p-3 sm:p-4">
            <div className="flex flex-col sm:flex-row gap-2.5 sm:gap-3 items-stretch sm:items-center">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Cari judul riset, kata kunci, atau nama dosen pembimbing..."
                  className="pl-9 text-xs sm:text-sm h-9"
                />
              </div>
              <div className="flex items-center gap-2">
                <Label className="text-xs sm:text-sm shrink-0 text-muted-foreground hidden sm:inline">Bidang:</Label>
                <Select
                  value={selectedFocus}
                  onChange={(e) => setSelectedFocus(e.target.value)}
                  className="w-full sm:w-52 text-xs sm:text-sm h-9"
                >
                  {focusAreas.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
          </Card>

          {/* Status Mahasiswa saat ini */}
          {isStudent && myThesis && (
            <div className="rounded-lg border border-border border-l-4 border-l-primary bg-white p-3.5 sm:p-4 text-xs sm:text-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="font-semibold text-primary flex items-center gap-1.5">
                  <BookOpen size={16} /> Topik & Dosen Pembimbing Anda Saat Ini:
                </div>
                <p className="text-foreground font-medium mt-1">{myThesis.title}</p>
                <div className="text-muted-foreground text-xs mt-0.5">
                  Pembimbing: {myThesis.supervisors?.[0]?.name ?? "Belum ditentukan"} ({myThesis.stage})
                </div>
              </div>
              <Button variant="outline" size="sm" onClick={() => nav({ to: "/" })} className="text-xs h-8 whitespace-nowrap self-start sm:self-auto">
                Lihat di Dashboard
              </Button>
            </div>
          )}

          {/* Grid Katalog Topik */}
          {isLoading ? (
            <p className="text-xs sm:text-sm text-muted-foreground p-4">Memuat katalog topik…</p>
          ) : filteredTopics.length === 0 ? (
            <Card className="p-8 text-center text-xs sm:text-sm text-muted-foreground">
              Tidak ada topik riset yang cocok dengan kriteria pencarian Anda.
            </Card>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {filteredTopics.map((topic) => {
                const isFull = topic.taken >= topic.quota || topic.status !== "TERSEDIA";
                const remainingQuota = Math.max(0, topic.quota - topic.taken);
                const isCurrentTopic = isStudent && myThesis?.title === topic.title;
                const canEditThis =
                  canDelete || (isPureSupervisor && Boolean(me?.nip && topic.lecturer.nip === me.nip));

                return (
                  <Card key={topic.id} className="flex flex-col justify-between shadow-xs border-border hover:border-red-300 transition-all">
                    <CardHeader className="p-4 sm:p-5 pb-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                        <span className="inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-semibold bg-primary text-white">
                          {topic.focusArea}
                        </span>
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${isFull
                              ? "bg-rose-600 text-white"
                              : topic.taken > 0
                                ? "bg-amber-600 text-white"
                                : "bg-emerald-600 text-white"
                            }`}
                        >
                          {isFull ? "Kuota Penuh" : `Sisa Kuota: ${remainingQuota} dari ${topic.quota}`}
                        </span>
                      </div>
                      <CardTitle className="text-base sm:text-lg font-bold text-foreground leading-snug">
                        {topic.title}
                      </CardTitle>
                    </CardHeader>

                    <CardContent className="p-4 sm:p-5 pt-2 flex flex-col gap-3.5 flex-1 justify-between">
                      <p className="text-xs sm:text-sm text-muted-foreground line-clamp-3 leading-relaxed">
                        {topic.description}
                      </p>

                      <div className="rounded-lg border border-border bg-slate-50 p-3 text-xs">
                        <div className="font-semibold text-foreground flex items-center gap-1.5">
                          <UserCheck size={14} className="text-primary" /> {topic.lecturer.name}
                        </div>
                        <div className="text-muted-foreground mt-0.5">NIP: {topic.lecturer.nip}</div>
                        {topic.lecturer.expertise && (
                          <div className="text-muted-foreground italic mt-0.5 truncate">
                            Keahlian: {topic.lecturer.expertise}
                          </div>
                        )}
                      </div>

                      <div className="pt-2 border-t border-border flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] text-muted-foreground">{topic.term}</span>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="text-xs h-8 px-2.5"
                            disabled={analyzingId === topic.id}
                            onClick={() => analyzeTopicMutation.mutate({ topicId: topic.id, useAi: false })}
                          >
                            {analyzingId === topic.id ? (
                              <>
                                <Loader2 size={13} className="mr-1 animate-spin" /> Analisa…
                              </>
                            ) : (
                              <>
                                <BarChart3 size={13} className="mr-1 text-primary" /> Analisa
                              </>
                            )}
                          </Button>

                          {isStudent && (
                            <>
                              {isCurrentTopic ? (
                                <span className="inline-flex items-center gap-1 text-xs font-semibold text-white bg-emerald-600 px-2.5 py-1 rounded-md">
                                  <Check size={14} /> Topik Aktif Anda
                                </span>
                              ) : hasActiveTopic || hasPendingProposal ? null : (
                                <Button
                                  size="sm"
                                  disabled={isFull || selectMutation.isPending}
                                  onClick={() => {
                                    if (confirm(`Pilih topik "${topic.title}" dan tetapkan ${topic.lecturer.name} sebagai Pembimbing 1?`)) {
                                      selectMutation.mutate(topic.id);
                                    }
                                  }}
                                  className="text-xs h-8 px-3"
                                >
                                  {isFull ? "Penuh" : "Pilih Topik Ini"}
                                </Button>
                              )}
                            </>
                          )}

                          {canManage && (
                            <>
                              {canEditThis && (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="text-xs h-8 px-2.5"
                                  onClick={() => openEditModal(topic)}
                                >
                                  <Edit2 size={13} className="mr-1" /> Edit
                                </Button>
                              )}
                              {canDelete && (
                                <Button
                                  variant="destructive"
                                  size="sm"
                                  className="text-xs h-8 px-2.5"
                                  disabled={topic.taken > 0}
                                  title={topic.taken > 0 ? "Topik yang sudah diambil mahasiswa tidak dapat dihapus" : "Hapus topik"}
                                  onClick={() => {
                                    if (confirm(`Hapus topik "${topic.title}"?`)) {
                                      deleteMutation.mutate(topic.id);
                                    }
                                  }}
                                >
                                  <Trash2 size={13} />
                                </Button>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* Modal Tambah / Edit Topik */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
          <div className="relative w-full max-w-lg rounded-xl border border-border bg-white p-5 sm:p-6 shadow-2xl">
            <h2 className="text-base sm:text-lg font-bold text-foreground">
              {editingTopic ? "Edit Topik Riset" : "Tambah Topik Riset Baru"}
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Lengkapi informasi topik riset yang ditawarkan untuk mahasiswa.
            </p>

            <form
              className="mt-4 flex flex-col gap-3.5"
              onSubmit={(e) => {
                e.preventDefault();
                saveMutation.mutate({
                  title: formTitle,
                  description: formDesc,
                  focusArea: formFocus,
                  lecturerId: formLecturerId,
                  quota: formQuota,
                  status: "TERSEDIA",
                });
              }}
            >
              <div>
                <Label className="text-xs sm:text-sm">Judul Topik Riset</Label>
                <Input
                  className="mt-1 text-xs sm:text-sm"
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  placeholder="mis. Analisis Serangan Ransomware pada Smart Grid..."
                  required
                />
              </div>

              <div>
                <Label className="text-xs sm:text-sm">Dosen Pembimbing</Label>
                <Select
                  className="mt-1 text-xs sm:text-sm"
                  value={formLecturerId}
                  onChange={(e) => setFormLecturerId(e.target.value)}
                  disabled={isPureSupervisor && Boolean(myLecturerOption)}
                  required
                >
                  <option value="">-- Pilih Dosen Pembimbing --</option>
                  {supervisorsWithQuota.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} (NIP: {s.nip})
                    </option>
                  ))}
                </Select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label className="text-xs sm:text-sm">Bidang Fokus</Label>
                  <Input
                    className="mt-1 text-xs sm:text-sm"
                    value={formFocus}
                    onChange={(e) => setFormFocus(e.target.value)}
                    placeholder="mis. Digital Forensics"
                    required
                  />
                </div>
                <div>
                  <Label className="text-xs sm:text-sm">Kuota Mahasiswa</Label>
                  <Input
                    type="number"
                    min={editingTopic ? Math.max(1, editingTopic.taken) : 1}
                    max={10}
                    className="mt-1 text-xs sm:text-sm"
                    value={formQuota}
                    onChange={(e) => setFormQuota(Number(e.target.value))}
                    required
                  />
                </div>
              </div>

              <div>
                <Label className="text-xs sm:text-sm">Deskripsi & Ruang Lingkup Riset</Label>
                <Textarea
                  rows={4}
                  className="mt-1 text-xs sm:text-sm"
                  value={formDesc}
                  onChange={(e) => setFormDesc(e.target.value)}
                  placeholder="Uraikan latar belakang masalah, metodologi yang diharapkan, dan deliverables..."
                  required
                />
              </div>

              <div className="flex justify-end gap-2.5 pt-2">
                <Button type="button" variant="outline" size="sm" onClick={closeModal} disabled={saveMutation.isPending}>
                  Batal
                </Button>
                <Button type="submit" size="sm" disabled={saveMutation.isPending}>
                  {saveMutation.isPending ? "Menyimpan…" : "Simpan Topik"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Hasil Analisa Topik & Crawl Referensi Akademik */}
      {analysisModalOpen && analysisResult && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/40">
          <div className="relative w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-xl border border-border bg-white p-5 sm:p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-border">
              <div>
                <div className="flex flex-wrap items-center gap-2 mb-1">
                  <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold bg-primary text-white">
                    <BarChart3 size={12} /> Analisa Topik Otomatis
                  </span>
                  <span
                    className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${analysisResult.readinessScore >= 75
                        ? "bg-emerald-600 text-white"
                        : analysisResult.readinessScore >= 55
                          ? "bg-amber-600 text-white"
                          : "bg-rose-600 text-white"
                      }`}
                  >
                    Skor {analysisResult.readinessScore}/100 — {analysisResult.readinessLabel}
                  </span>
                </div>
                <h2 className="text-base sm:text-lg font-bold text-foreground leading-snug">
                  {analysisResult.subject.title}
                </h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Bidang: {analysisResult.subject.focusArea}
                  {analysisResult.subject.lecturerName ? ` • Pembimbing: ${analysisResult.subject.lecturerName}` : ""}
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 w-8 p-0 shrink-0"
                onClick={() => setAnalysisModalOpen(false)}
              >
                <X size={16} />
              </Button>
            </div>

            <div className="mt-4 space-y-4">
              {/* Breakdown 4 komponen skor */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="rounded-lg border border-border bg-slate-50 p-2.5">
                  <div className="text-[11px] text-muted-foreground">Struktur Riset</div>
                  <div className="text-sm font-bold text-foreground mt-0.5">
                    {analysisResult.scoreBreakdown.structureScore} / 40
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-slate-50 p-2.5">
                  <div className="text-[11px] text-muted-foreground">Kebaruan Internal</div>
                  <div className="text-sm font-bold text-foreground mt-0.5">
                    {analysisResult.scoreBreakdown.uniquenessScore} / 25
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-slate-50 p-2.5">
                  <div className="text-[11px] text-muted-foreground">Kecocokan Dosen</div>
                  <div className="text-sm font-bold text-foreground mt-0.5">
                    {analysisResult.scoreBreakdown.supervisorFitScore} / 20
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-slate-50 p-2.5">
                  <div className="text-[11px] text-muted-foreground">Dukungan Literatur</div>
                  <div className="text-sm font-bold text-foreground mt-0.5">
                    {analysisResult.scoreBreakdown.literatureScore} / 15
                  </div>
                </div>
              </div>

              {/* Audit Struktur Akademik */}
              <div className="rounded-lg border border-border p-3">
                <div className="text-xs font-semibold text-foreground mb-2">
                  Audit Elemen Proposal ({analysisResult.structureAudit.titleWordCount} kata judul •{" "}
                  {analysisResult.structureAudit.descriptionWordCount} kata deskripsi)
                </div>
                <div className="flex flex-wrap gap-2 text-xs">
                  {[
                    { label: "Masalah / Ancaman", ok: analysisResult.structureAudit.hasProblemSignal },
                    { label: "Metode / Pendekatan", ok: analysisResult.structureAudit.hasMethodSignal },
                    { label: "Objek / Platform", ok: analysisResult.structureAudit.hasObjectSignal },
                    { label: "Metrik Evaluasi", ok: analysisResult.structureAudit.hasEvaluationSignal },
                  ].map((item) => (
                    <span
                      key={item.label}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${item.ok
                          ? "bg-emerald-600 text-white"
                          : "bg-amber-600 text-white"
                        }`}
                    >
                      {item.ok ? <CheckCircle2 size={12} /> : <AlertTriangle size={12} />}
                      {item.label}
                    </span>
                  ))}
                </div>
              </div>

              {/* Kekuatan, Catatan & Rekomendasi */}
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-lg border border-border border-l-4 border-l-emerald-600 bg-white p-3">
                  <div className="text-xs font-semibold text-emerald-700 mb-1.5">Poin Kuat</div>
                  {analysisResult.strengths.length === 0 ? (
                    <p className="text-xs text-muted-foreground">Belum ada poin kuat menonjol.</p>
                  ) : (
                    <ul className="space-y-1 text-xs text-foreground list-disc pl-4">
                      {analysisResult.strengths.map((st, idx) => (
                        <li key={idx}>{st}</li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="rounded-lg border border-border border-l-4 border-l-amber-600 bg-white p-3">
                  <div className="text-xs font-semibold text-amber-700 mb-1.5">Catatan & Rekomendasi</div>
                  {analysisResult.gaps.length === 0 && analysisResult.recommendations.length === 0 ? (
                    <p className="text-xs text-emerald-700 font-medium">Struktur topik sudah lengkap dan siap diajukan.</p>
                  ) : (
                    <ul className="space-y-1 text-xs text-foreground list-disc pl-4">
                      {analysisResult.gaps.map((g, idx) => (
                        <li key={`g-${idx}`}>{g}</li>
                      ))}
                      {analysisResult.recommendations.map((r, idx) => (
                        <li key={`r-${idx}`} className="font-medium">
                          {r}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              {/* Kemampuan & Perangkat yang Dibutuhkan */}
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-lg border border-border border-l-4 border-l-slate-700 bg-white p-3">
                  <div className="text-xs font-semibold text-foreground flex items-center gap-1.5 mb-2">
                    <Wrench size={14} className="text-slate-700" /> Saran Kemampuan yang Dibutuhkan
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {analysisResult.requiredSkills.map((skill, idx) => (
                      <span
                        key={idx}
                        className="inline-flex rounded-md bg-slate-700 text-white px-2.5 py-1 text-[11px] font-medium"
                      >
                        {skill}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="rounded-lg border border-border border-l-4 border-l-blue-600 bg-white p-3">
                  <div className="text-xs font-semibold text-blue-700 flex items-center gap-1.5 mb-2">
                    <Cpu size={14} className="text-blue-600" /> Saran Kebutuhan Pendukung
                  </div>
                  <div className="space-y-2">
                    {analysisResult.requiredDevices.map((dev, idx) => (
                      <div key={idx} className="rounded-md border border-border bg-slate-50 px-2.5 py-2 text-xs">
                        <div className="font-semibold text-foreground">{dev.name}</div>
                        <div className="text-[11px] font-medium text-blue-700 mt-0.5">{dev.spec}</div>
                        <div className="text-[11px] text-muted-foreground mt-0.5">{dev.reason}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Uji Kemiripan Internal Database */}
              <div className="rounded-lg border border-border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                  <div className="text-xs font-semibold text-foreground">
                    Cek Kemiripan Internal (Tesis & Topik Prodi)
                  </div>
                  <span className="text-[11px] font-medium text-muted-foreground">
                    Status: <strong className="text-foreground">{analysisResult.uniqueness.uniquenessLabel}</strong>{" "}
                    (maks. {analysisResult.uniqueness.maxSimilarityPercent}%)
                  </span>
                </div>
                {analysisResult.uniqueness.similarWorks.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    Tidak ditemukan judul tesis atau topik aktif dengan kemiripan signifikan.
                  </p>
                ) : (
                  <div className="space-y-1.5 mt-2">
                    {analysisResult.uniqueness.similarWorks.map((sim) => (
                      <div
                        key={sim.id}
                        className="flex items-center justify-between gap-2 rounded-md bg-slate-50 px-2.5 py-1.5 text-xs"
                      >
                        <div className="min-w-0">
                          <span className="font-medium text-foreground block truncate">{sim.title}</span>
                          <span className="text-[11px] text-muted-foreground">
                            {sim.kind === "THESIS" ? "Tesis Mahasiswa" : "Topik Katalog"} • {sim.ownerOrLecturer} (
                            {sim.statusLabel})
                          </span>
                        </div>
                        <span className="shrink-0 font-semibold text-primary">{sim.similarityPercent}% mirip</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Hasil Crawl Referensi Ilmiah */}
              <div className="rounded-lg border border-border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <div className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                    <Globe size={14} className="text-primary" /> Referensi Ilmiah Terverifikasi ({analysisResult.crawler.references.length} ditemukan)
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {analysisResult.crawler.sources.map((src) => (
                      <span
                        key={src.name}
                        className={`text-[10px] font-medium px-2 py-0.5 rounded-full ${src.ok
                            ? "bg-emerald-600 text-white"
                            : "bg-slate-600 text-white"
                          }`}
                      >
                        {src.name}: {src.ok ? `${src.count} hasil` : "offline"}
                      </span>
                    ))}
                  </div>
                </div>
                <p className="text-[11px] text-muted-foreground mb-2.5">
                  Kata kunci crawl: <code className="bg-muted px-1 py-0.5 rounded">{analysisResult.crawler.queryUsed}</code>
                </p>

                {analysisResult.crawler.references.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {analysisResult.crawler.status === "OFFLINE"
                      ? "Crawler tidak dapat menjangkau API jurnal eksternal saat ini. Analisa lokal tetap valid."
                      : "Belum ada referensi jurnal yang cocok dengan kata kunci tersebut."}
                  </p>
                ) : (
                  <div className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
                    {analysisResult.crawler.references.map((ref, idx) => (
                      <div key={idx} className="rounded-lg border border-border bg-slate-50 p-2.5 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <a
                            href={ref.url}
                            target="_blank"
                            rel="noreferrer"
                            className="font-semibold text-primary hover:underline leading-snug inline-flex items-start gap-1"
                          >
                            <span>{ref.title}</span>
                            <ExternalLink size={12} className="shrink-0 mt-0.5" />
                          </a>
                          <span className="shrink-0 text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                            {ref.source}
                          </span>
                        </div>
                        <div className="text-[11px] text-muted-foreground mt-1">
                          {ref.authors.length > 0 ? ref.authors.join(", ") : "Penulis tidak tercantum"}
                          {ref.year ? ` (${ref.year})` : ""}
                          {ref.venue ? ` • ${ref.venue}` : ""}
                          {ref.citedByCount !== null ? ` • Sitasi: ${ref.citedByCount}` : ""}
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 mt-2 pt-1.5 border-t border-border">
                          <span className="text-[11px] text-muted-foreground truncate">
                            {ref.doi ? `DOI: ${ref.doi}` : ref.url}
                          </span>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-6 px-2 text-[11px]"
                            onClick={() => handleCopyCitation(ref.citationText, idx)}
                          >
                            {copiedCitationIdx === idx ? (
                              <>
                                <Check size={11} className="mr-1 text-emerald-600" /> Tersalin
                              </>
                            ) : (
                              <>
                                <Copy size={11} className="mr-1" /> Salin Sitasi
                              </>
                            )}
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Analisa Lanjutan (jika diaktifkan) */}
            {analysisResult.aiReview && (
              <div className="mt-4 rounded-lg border border-border border-l-4 border-l-primary bg-white p-3.5">
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <div className="text-xs font-semibold text-primary flex items-center gap-1.5">
                    <Sparkles size={14} /> Ulasan Mendalam Topik
                  </div>
                </div>
                {analysisResult.aiReview.enabled ? (
                  <RichText text={analysisResult.aiReview.summary} className="text-xs text-foreground" />
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {analysisResult.aiReview.error ?? "Layanan analisa lanjutan sedang tidak tersedia."}
                  </p>
                )}
              </div>
            )}

            {/* Tanya CYRA terkait analisa topik ini */}
            <div className="mt-4">
              <InlineCyraBox
                resetKey={`${analysisResult.subject.title}-${analysisResult.analyzedAt}`}
                contextSummary={[
                  `Topik: "${analysisResult.subject.title}" (${analysisResult.subject.focusArea})`,
                  `Skor Kesiapan: ${analysisResult.readinessScore}/100 (${analysisResult.readinessLabel})`,
                  `Kemiripan Internal Maks: ${analysisResult.uniqueness.maxSimilarityPercent}%`,
                  `Gap: ${analysisResult.gaps.join("; ") || "Tidak ada"}`,
                  `Rekomendasi: ${analysisResult.recommendations.join("; ") || "Tidak ada"}`,
                  `Skills: ${analysisResult.requiredSkills.join(", ")}`,
                  `Jumlah Referensi Ditemukan: ${analysisResult.crawler.references.length}`,
                ].join("\n")}
                quickPrompts={[
                  "Bagaimana menutup gap topik ini?",
                  "Jelaskan skenario uji & metrik evaluasinya",
                  "Referensi mana yang paling cocok dijadikan acuan utama?",
                ]}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-4 mt-4 border-t border-border">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="border-primary text-primary hover:bg-primary hover:text-white"
                disabled={analyzeTopicMutation.isPending || analyzeDraftMutation.isPending}
                onClick={() => {
                  if (analysisResult.subject.topicId) {
                    analyzeTopicMutation.mutate({ topicId: analysisResult.subject.topicId, useAi: true });
                  } else if (lastDraftPayload) {
                    analyzeDraftMutation.mutate({ ...lastDraftPayload, useAi: true });
                  }
                }}
              >
                {analyzeTopicMutation.isPending || analyzeDraftMutation.isPending ? (
                  <>
                    <Loader2 size={14} className="mr-1.5 animate-spin" /> Meminta Ulasan AI…
                  </>
                ) : (
                  <>
                    <Sparkles size={14} className="mr-1.5" />{" "}
                    {analysisResult.aiReview?.enabled ? "Perbarui Ulasan AI" : "Pendalaman AI"}
                  </>
                )}
              </Button>
              <Button type="button" size="sm" onClick={() => setAnalysisModalOpen(false)}>
                Tutup
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
