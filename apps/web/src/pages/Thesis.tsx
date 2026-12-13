import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Eye, Search, X } from "lucide-react";
import { PROPOSAL_STAGES, THESIS_STAGES, THESIS_STAGE_LABELS } from "@sita/shared";
import { client, unwrap } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Button, Card, CardContent, CardHeader, CardTitle, Input, Select } from "@/components/ui";
import { useMe } from "@/components/Layout";

type T = {
  id: string;
  title: string;
  stage: (typeof THESIS_STAGES)[number];
  status: string;
  program: string;
  term: string;
  student: { name: string; nim: string; email: string; cohortYear: number; phone: string | null };
  supervisors: { lecturerId: string; name: string; nip: string; type: string; expertise: string | null }[];
};

const PAGE_SIZE = 10;

const STAGE_BADGE: Record<string, string> = {
  PROPOSAL: "bg-slate-100 text-slate-700",
  PEMANTAUAN: "bg-blue-100 text-blue-800",
  SEMINAR: "bg-amber-100 text-amber-800",
  SIDANG_AKHIR: "bg-purple-100 text-purple-800",
  LULUS: "bg-emerald-100 text-emerald-800",
};

function ThesisCard({ t }: { t: T }) {
  const idx = PROPOSAL_STAGES.indexOf(t.stage as any);
  return (
    <div className="flex flex-col gap-4 sm:gap-5 max-w-5xl">
      <Card>
        <CardHeader className="p-4 sm:p-5 pb-2">
          <CardTitle className="text-base sm:text-lg">Judul Tesis</CardTitle>
        </CardHeader>
        <CardContent className="p-4 sm:p-5 pt-2">
          <p className="text-base sm:text-lg font-semibold text-foreground leading-snug">{t.title}</p>
          <p className="mt-1.5 text-xs sm:text-sm text-muted-foreground">
            {t.program} · Semester {t.term} · Status <span className="font-medium text-foreground">{t.status}</span>
          </p>
        </CardContent>
      </Card>

      {/* Tahapan Tesis (Skup Proposal: 3 Tahap) */}
      <Card>
        <CardHeader className="p-4 sm:p-5 pb-2">
          <CardTitle className="text-base sm:text-lg">Tahap Saat Ini</CardTitle>
        </CardHeader>
        <CardContent className="p-4 sm:p-5 pt-2">
          <ol className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {PROPOSAL_STAGES.map((s, i) => (
              <li
                key={s}
                className={cn(
                  "rounded-md border px-3 py-2.5 text-center text-xs sm:text-sm transition-all",
                  idx !== -1 && i < idx && "bg-emerald-50 border-emerald-200 text-emerald-800 font-medium",
                  i === idx && "bg-primary border-primary text-primary-foreground font-semibold shadow-xs",
                  (idx === -1 || i > idx) && "border-border text-muted-foreground bg-muted/20"
                )}
              >
                {THESIS_STAGE_LABELS[s]}
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>

      {/* Identitas & Pembimbing Responsif */}
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader className="p-4 sm:p-5 pb-2">
            <CardTitle className="text-base sm:text-lg">Identitas Mahasiswa</CardTitle>
          </CardHeader>
          <CardContent className="p-4 sm:p-5 pt-2">
            <dl className="grid grid-cols-[90px_1fr] sm:grid-cols-[110px_1fr] gap-y-2 text-xs sm:text-sm">
              <dt className="text-muted-foreground font-medium">Nama</dt>
              <dd className="font-semibold text-foreground">{t.student.name}</dd>
              <dt className="text-muted-foreground font-medium">NIM</dt>
              <dd className="font-mono">{t.student.nim}</dd>
              <dt className="text-muted-foreground font-medium">Email</dt>
              <dd className="break-all">{t.student.email}</dd>
              <dt className="text-muted-foreground font-medium">Angkatan</dt>
              <dd>{t.student.cohortYear}</dd>
              <dt className="text-muted-foreground font-medium">Telepon</dt>
              <dd>{t.student.phone ?? "-"}</dd>
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="p-4 sm:p-5 pb-2">
            <CardTitle className="text-base sm:text-lg">Dosen Pembimbing Aktif</CardTitle>
          </CardHeader>
          <CardContent className="p-4 sm:p-5 pt-2 flex flex-col gap-3">
            {t.supervisors.map((s) => (
              <div key={s.lecturerId} className="rounded-md border border-border p-3 bg-muted/20 text-xs sm:text-sm">
                <div className="font-semibold text-foreground">{s.name}</div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  <span className="font-medium text-primary">{s.type.replace("_", " ")}</span> · NIP {s.nip}
                </div>
                {s.expertise && <div className="mt-1 text-[11px] sm:text-xs text-muted-foreground italic">Bidang: {s.expertise}</div>}
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

export function ThesisPage() {
  const { data: me } = useMe();
  const isStudent = me?.role === "MAHASISWA";

  const [search, setSearch] = useState("");
  const [stageFilter, setStageFilter] = useState("");
  const [page, setPage] = useState(1);
  const [selectedThesis, setSelectedThesis] = useState<T | null>(null);

  const q = useQuery({
    queryKey: ["thesis", me?.role],
    enabled: !!me,
    queryFn: async () => (isStudent ? [await unwrap(client.api.thesis.me.$get())] : await unwrap(client.api.thesis.$get())) as T[],
  });

  useEffect(() => {
    setPage(1);
  }, [search, stageFilter]);

  useEffect(() => {
    if (!selectedThesis) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelectedThesis(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedThesis]);

  const filtered = useMemo(() => {
    const list = q.data ?? [];
    const term = search.trim().toLowerCase();
    return list.filter((t) => {
      if (stageFilter && t.stage !== stageFilter) return false;
      if (!term) return true;
      const supNames = t.supervisors.map((s) => s.name.toLowerCase()).join(" ");
      return (
        t.student.name.toLowerCase().includes(term) ||
        t.student.nim.toLowerCase().includes(term) ||
        t.title.toLowerCase().includes(term) ||
        supNames.includes(term)
      );
    });
  }, [q.data, search, stageFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paginated = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  return (
    <div className="flex flex-col gap-5 sm:gap-6 w-full max-w-6xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <h1 className="text-lg sm:text-2xl font-bold tracking-tight">
            {isStudent ? "Profil Tesis" : "Data Tesis Mahasiswa"}
          </h1>
          {!isStudent && (
            <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
              Daftar tesis aktif ({filtered.length} data). Klik baris atau tombol Detail untuk melihat informasi lengkap.
            </p>
          )}
        </div>
      </div>

      {q.isLoading && <p className="text-sm text-muted-foreground">Memuat data tesis…</p>}
      {q.error && <p className="text-sm text-destructive">{q.error.message}</p>}

      {isStudent && q.data?.map((t) => <ThesisCard key={t.id} t={t} />)}

      {!isStudent && q.data && (
        <Card>
          <CardHeader className="p-4 pb-3 flex flex-col sm:flex-row gap-3 sm:items-center sm:justify-between">
            <div className="relative flex-1 max-w-md">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari nama, NIM, judul tesis, atau pembimbing…"
                className="pl-9"
              />
            </div>
            <div className="w-full sm:w-48">
              <Select value={stageFilter} onChange={(e) => setStageFilter(e.target.value)}>
                <option value="">Semua Tahap</option>
                {THESIS_STAGES.map((st) => (
                  <option key={st} value={st}>
                    {THESIS_STAGE_LABELS[st]}
                  </option>
                ))}
              </Select>
            </div>
          </CardHeader>

          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs sm:text-sm">
                <thead>
                  <tr className="border-y border-border bg-muted/60 text-muted-foreground text-xs uppercase tracking-wider font-semibold">
                    <th className="py-2.5 px-4">Mahasiswa</th>
                    <th className="py-2.5 px-4">Judul Tesis</th>
                    <th className="py-2.5 px-4 whitespace-nowrap">Tahap</th>
                    <th className="py-2.5 px-4">Pembimbing</th>
                    <th className="py-2.5 px-4 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {paginated.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-muted-foreground">
                        Tidak ada data tesis yang cocok.
                      </td>
                    </tr>
                  ) : (
                    paginated.map((t) => (
                      <tr
                        key={t.id}
                        onClick={() => setSelectedThesis(t)}
                        className="hover:bg-muted/30 cursor-pointer transition-colors"
                      >
                        <td className="py-3 px-4 align-top whitespace-nowrap">
                          <div className="font-semibold text-foreground">{t.student.name}</div>
                          <div className="text-xs font-mono text-muted-foreground">{t.student.nim}</div>
                        </td>
                        <td className="py-3 px-4 align-top max-w-md">
                          <div className="font-medium text-foreground line-clamp-2">{t.title}</div>
                          <div className="text-[11px] text-muted-foreground mt-0.5">{t.term}</div>
                        </td>
                        <td className="py-3 px-4 align-top whitespace-nowrap">
                          <span
                            className={cn(
                              "inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-semibold",
                              STAGE_BADGE[t.stage] ?? "bg-muted text-foreground"
                            )}
                          >
                            {THESIS_STAGE_LABELS[t.stage] ?? t.stage}
                          </span>
                        </td>
                        <td className="py-3 px-4 align-top">
                          {t.supervisors.length === 0 ? (
                            <span className="text-muted-foreground">-</span>
                          ) : (
                            <div className="flex flex-col gap-0.5">
                              {t.supervisors.map((s) => (
                                <span key={s.lecturerId} className="text-xs text-foreground truncate max-w-[200px]">
                                  {s.name}
                                </span>
                              ))}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 align-top text-right whitespace-nowrap">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedThesis(t);
                            }}
                          >
                            <Eye size={14} className="mr-1.5" />
                            Detail
                          </Button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {filtered.length > PAGE_SIZE && (
              <div className="flex items-center justify-between border-t border-border px-4 py-3 text-xs text-muted-foreground">
                <span>
                  Menampilkan {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filtered.length)} dari {filtered.length} tesis
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={safePage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    <ChevronLeft size={14} />
                  </Button>
                  <span className="px-2 font-medium text-foreground">
                    {safePage} / {totalPages}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={safePage >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  >
                    <ChevronRight size={14} />
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Modal Detail Tesis */}
      {selectedThesis && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 sm:p-6"
          onClick={() => setSelectedThesis(null)}
        >
          <div
            className="flex flex-col w-full max-w-5xl max-h-[90vh] rounded-lg bg-white shadow-xl border border-border overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
              <div className="min-w-0">
                <div className="font-semibold text-sm sm:text-base truncate">
                  Detail Tesis — {selectedThesis.student.name} ({selectedThesis.student.nim})
                </div>
              </div>
              <Button size="icon" variant="ghost" onClick={() => setSelectedThesis(null)} aria-label="Tutup detail">
                <X size={18} />
              </Button>
            </div>
            <div className="flex-1 overflow-auto p-4 sm:p-5 bg-muted/20">
              <ThesisCard t={selectedThesis} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
