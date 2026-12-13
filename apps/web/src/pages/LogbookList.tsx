import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { createColumnHelper, flexRender, getCoreRowModel, getSortedRowModel, useReactTable, type SortingState } from "@tanstack/react-table";
import { AlertTriangle, BarChart3, CheckCircle2, Loader2, Sparkles, X } from "lucide-react";
import { LOGBOOK_STATUSES, LOGBOOK_STATUS_LABELS } from "@sita/shared";
import { apiFetch, client, unwrap } from "@/lib/api";
import { fmtDate } from "@/lib/utils";
import { Button, Card, Select, StatusBadge } from "@/components/ui";
import { InlineCyraBox } from "@/components/InlineCyraBox";
import { RichText } from "@/components/RichText";

type Status = (typeof LOGBOOK_STATUSES)[number];

interface LogbookAnalysisResult {
  analyzedAt: string;
  totalEntries: number;
  overallScore: number;
  overallLabel: "Sangat Baik" | "Cukup Baik" | "Perlu Perhatian";
  scoreBreakdown: {
    cadenceScore: number;
    qualityScore: number;
    validationScore: number;
    phaseScore: number;
  };
  counts: {
    approved: number;
    pending: number;
    revision: number;
    draft: number;
  };
  cadence: {
    firstSessionDate: string | null;
    lastSessionDate: string | null;
    averageGapDays: number | null;
    maxGapDays: number | null;
    daysSinceLastSession: number | null;
  };
  qualityMetrics: {
    avgProgressWords: number;
    withChallengesPercent: number;
    withNextStepsPercent: number;
    multiRevisionCount: number;
  };
  phaseCoverage: Array<{
    phase: string;
    covered: boolean;
    matchedEntries: number;
  }>;
  studentSummaries: Array<{
    studentName: string;
    nim: string | null;
    totalEntries: number;
    approvedCount: number;
    pendingCount: number;
    revisionCount: number;
    draftCount: number;
    lastSessionDate: string;
    readinessLabel: "Aktif & Lancar" | "Perlu Tindak Lanjut" | "Frekuensi Kurang";
  }>;
  flaggedEntries: Array<{
    id: string;
    sessionDate: string;
    topic: string;
    studentName: string | null;
    status: string;
    issues: string[];
  }>;
  strengths: string[];
  warnings: string[];
  recommendations: string[];
  aiCoaching?: {
    enabled: boolean;
    model: string;
    summary: string;
    error?: string;
  } | null;
}

export function LogbookListPage() {
  const [status, setStatus] = useState<Status | "">("");
  const [sorting, setSorting] = useState<SortingState>([]);
  const [analysisModalOpen, setAnalysisModalOpen] = useState(false);
  const [analysisResult, setAnalysisResult] = useState<LogbookAnalysisResult | null>(null);

  const { data = [], isLoading, error } = useQuery({
    queryKey: ["logbooks", status],
    queryFn: () => unwrap(client.api.logbooks.$get({ query: status ? { status } : {} })),
  });

  const analyzeMutation = useMutation({
    mutationFn: async (useAi: boolean) => {
      const res = await apiFetch("/api/logbooks/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(status ? { status, useAi } : { useAi }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? "Gagal menganalisa logbook");
      return body as LogbookAnalysisResult;
    },
    onSuccess: (res) => {
      setAnalysisResult(res);
      setAnalysisModalOpen(true);
    },
    onError: (err: Error) => {
      alert(`Gagal analisa: ${err.message}`);
    },
  });
  type Row = (typeof data)[number];

  const columns = useMemo(() => {
    const h = createColumnHelper<Row>();
    return [
      h.accessor("sessionDate", {
        header: "Tanggal",
        cell: (c) => <span className="whitespace-nowrap font-medium">{fmtDate(c.getValue())}</span>,
      }),
      h.accessor("lecturerName", {
        header: "Pembimbing",
        cell: (c) => <span className="whitespace-nowrap">{c.getValue() ?? "-"}</span>,
      }),
      h.accessor("topic", {
        header: "Topik",
        cell: (c) => <span className="font-medium line-clamp-2">{c.getValue()}</span>,
      }),
      h.accessor("currentVersion", {
        header: "Versi",
        cell: (c) => <span className="font-mono text-center block">v{c.getValue() || 0}</span>,
      }),
      h.accessor("status", {
        header: "Status Validasi",
        cell: (c) => {
          const s = c.getValue();
          const orig = c.row.original as any;
          const isPending = s === "MENUNGGU_VALIDASI";
          const multi = orig.totalSupervisors > 1;
          const label =
            isPending && multi
              ? `Menunggu (${orig.approvedCount}/${orig.totalSupervisors} Pembimbing)`
              : LOGBOOK_STATUS_LABELS[s];
          return <StatusBadge status={s} label={label} />;
        },
      }),
      h.display({
        id: "aksi",
        header: "Aksi",
        cell: (c) => {
          const s = c.row.original.status;
          return (
            <Button asChild size="sm" variant={s === "PERLU_REVISI" ? "default" : "outline"} className="h-7.5 px-2.5 text-xs">
              <Link to="/logbook/$logbookId/edit" params={{ logbookId: c.row.original.id }}>
                {s === "DRAFT" ? "Edit" : s === "PERLU_REVISI" ? "Revisi" : "Lihat"}
              </Link>
            </Button>
          );
        },
      }),
    ];
  }, []);

  const table = useReactTable({
    data,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  return (
    <div className="flex flex-col gap-5 sm:gap-6 w-full max-w-6xl mx-auto">
      {/* Header Responsif: Flex-col di HP, Row di Tablet/Desktop */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-2xl font-bold tracking-tight">Logbook Bimbingan</h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">Catatan konsultasi riset tesis dengan dosen pembimbing.</p>
        </div>
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 sm:gap-3">
          <Select className="w-full sm:w-44 text-xs sm:text-sm h-9" value={status} onChange={(e) => setStatus(e.target.value as Status | "")}>
            <option value="">Semua status</option>
            {LOGBOOK_STATUSES.map((s) => (
              <option key={s} value={s}>{LOGBOOK_STATUS_LABELS[s]}</option>
            ))}
          </Select>
          <Button
            type="button"
            variant="outline"
            className="w-full sm:w-auto h-9 text-xs sm:text-sm whitespace-nowrap"
            disabled={analyzeMutation.isPending}
            onClick={() => analyzeMutation.mutate(false)}
          >
            {analyzeMutation.isPending ? (
              <>
                <Loader2 size={14} className="mr-1.5 animate-spin" /> Menganalisa…
              </>
            ) : (
              <>
                <BarChart3 size={14} className="mr-1.5 text-primary" /> Analisa
              </>
            )}
          </Button>
          <Button asChild className="w-full sm:w-auto h-9 text-xs sm:text-sm whitespace-nowrap">
            <Link to="/logbook/baru">+ Tambah Logbook</Link>
          </Button>
        </div>
      </div>

      {/* Tabel dengan Scroll Horizontal Halus di Mobile */}
      <Card className="overflow-hidden shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[700px] text-xs sm:text-sm">
            <thead className="border-b border-border bg-muted text-left text-xs uppercase tracking-wider">
              {table.getHeaderGroups().map((g) => (
                <tr key={g.id}>
                  {g.headers.map((hd) => (
                    <th
                      key={hd.id}
                      className="cursor-pointer select-none px-4 py-3 font-semibold text-muted-foreground hover:text-foreground transition-colors"
                      onClick={hd.column.getToggleSortingHandler()}
                    >
                      {flexRender(hd.column.columnDef.header, hd.getContext())}
                      {{ asc: " ▲", desc: " ▼" }[hd.column.getIsSorted() as string] ?? ""}
                    </th>
                  ))}
                </tr>
              ))}
            </thead>
            <tbody className="divide-y divide-border">
              {table.getRowModel().rows.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50 transition-colors">
                  {r.getVisibleCells().map((c) => (
                    <td key={c.id} className="px-3.5 py-3">
                      {flexRender(c.column.columnDef.cell, c.getContext())}
                    </td>
                  ))}
                </tr>
              ))}
              {!isLoading && data.length === 0 && (
                <tr>
                  <td colSpan={7} className="p-8 text-center text-muted-foreground text-xs sm:text-sm">
                    Belum ada catatan logbook pada filter ini.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {isLoading && <p className="p-4 text-xs sm:text-sm text-muted-foreground">Memuat logbook…</p>}
        {error && <p className="p-4 text-xs sm:text-sm text-destructive">{error.message}</p>}
      </Card>

      {/* Modal Hasil Analisa Rule-Based Seluruh Logbook */}
      {analysisModalOpen && analysisResult && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/40">
          <div className="relative w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-xl border border-border bg-white p-5 sm:p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-border">
              <div>
                <div className="flex flex-wrap items-center gap-2 mb-1">
                  <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold bg-primary text-white">
                    <BarChart3 size={12} /> Analisa Logbook
                  </span>
                  <span
                    className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${analysisResult.overallScore >= 75
                        ? "bg-emerald-600 text-white"
                        : analysisResult.overallScore >= 55
                          ? "bg-amber-600 text-white"
                          : "bg-rose-600 text-white"
                      }`}
                  >
                    Skor {analysisResult.overallScore}/100 — {analysisResult.overallLabel}
                  </span>
                </div>
                <h2 className="text-base sm:text-lg font-bold text-foreground">
                  Ringkasan Analisa Seluruh Catatan Bimbingan ({analysisResult.totalEntries} Entri)
                </h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Disetujui: {analysisResult.counts.approved} • Menunggu: {analysisResult.counts.pending} • Perlu Revisi:{" "}
                  {analysisResult.counts.revision} • Draft: {analysisResult.counts.draft}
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
              {/* 4 Komponen Skor */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="rounded-lg border border-border bg-slate-50 p-2.5">
                  <div className="text-[11px] text-muted-foreground">Frekuensi & Ritme</div>
                  <div className="text-sm font-bold text-foreground mt-0.5">
                    {analysisResult.scoreBreakdown.cadenceScore} / 30
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-slate-50 p-2.5">
                  <div className="text-[11px] text-muted-foreground">Kualitas Catatan</div>
                  <div className="text-sm font-bold text-foreground mt-0.5">
                    {analysisResult.scoreBreakdown.qualityScore} / 35
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-slate-50 p-2.5">
                  <div className="text-[11px] text-muted-foreground">Kepatuhan Validasi</div>
                  <div className="text-sm font-bold text-foreground mt-0.5">
                    {analysisResult.scoreBreakdown.validationScore} / 20
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-slate-50 p-2.5">
                  <div className="text-[11px] text-muted-foreground">Cakupan Fase Riset</div>
                  <div className="text-sm font-bold text-foreground mt-0.5">
                    {analysisResult.scoreBreakdown.phaseScore} / 15
                  </div>
                </div>
              </div>

              {/* Metrik Ritme & Kualitas */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                <div className="rounded-lg border border-border bg-white p-2.5">
                  <div className="text-[11px] text-muted-foreground">Rata-rata Jeda Sesi</div>
                  <div className="font-semibold text-foreground mt-0.5">
                    {analysisResult.cadence.averageGapDays !== null
                      ? `${analysisResult.cadence.averageGapDays} hari`
                      : "-"}
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-white p-2.5">
                  <div className="text-[11px] text-muted-foreground">Jeda Terakhir</div>
                  <div className="font-semibold text-foreground mt-0.5">
                    {analysisResult.cadence.daysSinceLastSession !== null
                      ? `${analysisResult.cadence.daysSinceLastSession} hari lalu`
                      : "-"}
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-white p-2.5">
                  <div className="text-[11px] text-muted-foreground">Rata-rata Kata Progres</div>
                  <div className="font-semibold text-foreground mt-0.5">
                    {analysisResult.qualityMetrics.avgProgressWords} kata
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-white p-2.5">
                  <div className="text-[11px] text-muted-foreground">Next Steps Terisi</div>
                  <div className="font-semibold text-foreground mt-0.5">
                    {analysisResult.qualityMetrics.withNextStepsPercent}%
                  </div>
                </div>
              </div>

              {/* Cakupan 4 Fase Riset */}
              <div className="rounded-lg border border-border p-3">
                <div className="text-xs font-semibold text-foreground mb-2">Cakupan Fase Riset di Logbook</div>
                <div className="flex flex-wrap gap-2 text-xs">
                  {analysisResult.phaseCoverage.map((p) => (
                    <span
                      key={p.phase}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${p.covered ? "bg-emerald-600 text-white" : "bg-amber-600 text-white"
                        }`}
                    >
                      {p.covered ? <CheckCircle2 size={12} /> : <AlertTriangle size={12} />}
                      {p.phase} ({p.matchedEntries})
                    </span>
                  ))}
                </div>
              </div>

              {/* Poin Kuat & Catatan / Rekomendasi */}
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-lg border border-border border-l-4 border-l-emerald-600 bg-white p-3">
                  <div className="text-xs font-semibold text-emerald-700 mb-1.5">Poin Kuat</div>
                  {analysisResult.strengths.length === 0 ? (
                    <p className="text-xs text-muted-foreground">Belum ada poin kuat yang menonjol.</p>
                  ) : (
                    <ul className="space-y-1 text-xs text-foreground list-disc pl-4">
                      {analysisResult.strengths.map((st, idx) => (
                        <li key={idx}>{st}</li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="rounded-lg border border-border border-l-4 border-l-amber-600 bg-white p-3">
                  <div className="text-xs font-semibold text-amber-700 mb-1.5">Peringatan & Rekomendasi</div>
                  {analysisResult.warnings.length === 0 && analysisResult.recommendations.length === 0 ? (
                    <p className="text-xs text-emerald-700 font-medium">
                      Seluruh logbook bimbingan dalam kondisi baik dan teratur.
                    </p>
                  ) : (
                    <ul className="space-y-1 text-xs text-foreground list-disc pl-4">
                      {analysisResult.warnings.map((w, idx) => (
                        <li key={`w-${idx}`}>{w}</li>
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

              {/* Ringkasan per Mahasiswa (untuk Pembimbing / Staff jika lebih dari 1 mahasiswa) */}
              {analysisResult.studentSummaries.length > 1 && (
                <div className="rounded-lg border border-border p-3">
                  <div className="text-xs font-semibold text-foreground mb-2">Ringkasan per Mahasiswa</div>
                  <div className="space-y-1.5">
                    {analysisResult.studentSummaries.map((st, idx) => (
                      <div
                        key={idx}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-slate-50 px-2.5 py-2 text-xs"
                      >
                        <div>
                          <span className="font-semibold text-foreground">{st.studentName}</span>
                          {st.nim ? <span className="text-muted-foreground"> ({st.nim})</span> : null}
                          <div className="text-[11px] text-muted-foreground">
                            Total: {st.totalEntries} • Disetujui: {st.approvedCount} • Revisi: {st.revisionCount} •
                            Terakhir: {fmtDate(st.lastSessionDate)}
                          </div>
                        </div>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${st.readinessLabel === "Aktif & Lancar"
                              ? "bg-emerald-600 text-white"
                              : st.readinessLabel === "Perlu Tindak Lanjut"
                                ? "bg-rose-600 text-white"
                                : "bg-amber-600 text-white"
                            }`}
                        >
                          {st.readinessLabel}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Entri Logbook yang Perlu Diperhatikan */}
              {analysisResult.flaggedEntries.length > 0 && (
                <div className="rounded-lg border border-border p-3">
                  <div className="text-xs font-semibold text-foreground mb-2">
                    Catatan Logbook yang Perlu Perbaikan ({analysisResult.flaggedEntries.length})
                  </div>
                  <div className="space-y-2">
                    {analysisResult.flaggedEntries.map((item) => (
                      <div
                        key={item.id}
                        className="rounded-md border border-border border-l-4 border-l-rose-600 bg-white px-3 py-2 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-foreground">
                            {item.topic}{" "}
                            <span className="font-normal text-muted-foreground">({fmtDate(item.sessionDate)})</span>
                          </span>
                          <StatusBadge status={item.status} label={LOGBOOK_STATUS_LABELS[item.status as Status] ?? item.status} />
                        </div>
                        <ul className="mt-1 space-y-0.5 text-[11px] text-rose-700 list-disc pl-4">
                          {item.issues.map((iss, idx) => (
                            <li key={idx}>{iss}</li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Evaluasi Lanjutan (jika diaktifkan) */}
            {analysisResult.aiCoaching && (
              <div className="mt-4 rounded-lg border border-border border-l-4 border-l-primary bg-white p-3.5">
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <div className="text-xs font-semibold text-primary flex items-center gap-1.5">
                    <Sparkles size={14} /> Saran & Evaluasi Lanjutan
                  </div>
                </div>
                {analysisResult.aiCoaching.enabled ? (
                  <RichText text={analysisResult.aiCoaching.summary} className="text-xs text-foreground" />
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {analysisResult.aiCoaching.error ?? "Layanan evaluasi lanjutan sedang tidak tersedia."}
                  </p>
                )}
              </div>
            )}

            {/* Tanya CYRA terkait analisa logbook ini */}
            <div className="mt-4">
              <InlineCyraBox
                resetKey={`${analysisResult.totalEntries}-${analysisResult.analyzedAt}`}
                contextSummary={[
                  `Analisa Logbook (${analysisResult.totalEntries} entri): Skor ${analysisResult.overallScore}/100 (${analysisResult.overallLabel})`,
                  `Status: Disetujui=${analysisResult.counts.approved}, Menunggu=${analysisResult.counts.pending}, Perlu Revisi=${analysisResult.counts.revision}, Draft=${analysisResult.counts.draft}`,
                  `Peringatan: ${analysisResult.warnings.join("; ") || "Tidak ada"}`,
                  `Rekomendasi: ${analysisResult.recommendations.join("; ") || "Tidak ada"}`,
                  `Entri Bermasalah: ${analysisResult.flaggedEntries.map((f) => `${f.topic} (${f.status}): ${f.issues.join(", ")}`).join(" | ") || "Tidak ada"}`,
                ].join("\n")}
                quickPrompts={[
                  "Bagaimana memperbaiki logbook yang perlu revisi?",
                  "Susun target untuk 2 sesi bimbingan berikutnya",
                  "Apa syarat agar logbook ini siap untuk seminar?",
                ]}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-4 mt-4 border-t border-border">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="border-primary text-primary hover:bg-primary hover:text-white"
                disabled={analyzeMutation.isPending}
                onClick={() => analyzeMutation.mutate(true)}
              >
                {analyzeMutation.isPending ? (
                  <>
                    <Loader2 size={14} className="mr-1.5 animate-spin" /> Memproses Evaluasi…
                  </>
                ) : (
                  <>
                    <Sparkles size={14} className="mr-1.5" />{" "}
                    {analysisResult.aiCoaching?.enabled ? "Perbarui Evaluasi" : "Analisa Lanjutan"}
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
