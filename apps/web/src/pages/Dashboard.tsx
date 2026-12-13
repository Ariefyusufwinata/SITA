import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  BookOpen,
  CheckCircle2,
  Compass,
  GraduationCap,
  LayoutDashboard,
  Presentation,
  UserCheck,
} from "lucide-react";
import { LOGBOOK_STATUS_LABELS, PROPOSAL_STAGES, ROLE_LABELS, THESIS_STAGE_LABELS } from "@sita/shared";
import { client, unwrap } from "@/lib/api";
import { cn, fmtDate } from "@/lib/utils";
import { Button, Card, CardContent, CardHeader, CardTitle, Progress, StatusBadge } from "@/components/ui";
import { useMe } from "@/components/Layout";

export function DashboardPage() {
  const { data: me } = useMe();
  const { data, isLoading, error } = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => unwrap(client.api.dashboard.$get()),
  });

  if (isLoading) return <p className="text-sm text-muted-foreground p-4">Memuat dashboard…</p>;
  if (error || !data) return <p className="text-sm text-destructive p-4">Gagal memuat dashboard.</p>;

  const isStudent = data.role === "MAHASISWA";
  const thesis = data.thesis;
  const lecturer = data.lecturer;
  const stageDist = data.stageDistribution ?? {};
  const visibleTasks = data.tasks.slice(0, 4);

  // Indeks tahapan saat ini untuk mapping visual dinamis (skup proposal: 3 tahap)
  const currentStageIdx = thesis?.stage ? PROPOSAL_STAGES.indexOf(thesis.stage as any) : -1;

  const stats = [
    { label: "Disetujui", value: data.counts.disetujui, color: "text-emerald-600", bg: "bg-emerald-50/70 border-emerald-200/60" },
    { label: "Menunggu", value: data.counts.menunggu, color: "text-amber-600", bg: "bg-amber-50/70 border-amber-200/60" },
    { label: "Perlu Revisi", value: data.counts.perluRevisi, color: "text-rose-600", bg: "bg-rose-50/70 border-rose-200/60" },
  ];

  return (
    <div className="flex flex-col gap-3.5 sm:gap-4 w-full max-w-6xl mx-auto">
      {/* Header Dashboard Ringkas */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2.5 border-b border-border/70">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <LayoutDashboard className="text-primary h-5 w-5 shrink-0" />
            <h1 className="text-lg sm:text-xl font-bold tracking-tight truncate">
              Dashboard {ROLE_LABELS[data.role]}
            </h1>
          </div>
          <p className="text-xs text-muted-foreground mt-0.5 truncate">
            Selamat datang kembali, <strong className="text-foreground">{me?.name}</strong> · {data.scopeLabel}.
          </p>
        </div>

        {isStudent && (
          <div className="flex items-center gap-2 shrink-0">
            {!thesis ? (
              <Button asChild size="sm" className="gap-1.5 text-xs">
                <Link to="/topik">
                  <Compass size={14} /> Pilih Topik Riset
                </Link>
              </Button>
            ) : (
              <Button asChild size="sm" variant="outline" className="gap-1.5 text-xs">
                <Link to="/logbook/baru">
                  <BookOpen size={14} /> Catat Bimbingan
                </Link>
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Layout Grid 2 Kolom Seimbang (Muat 1 Layar Desktop Tanpa Scroll) */}
      <div className="grid gap-3.5 sm:gap-4 lg:grid-cols-12 items-start">
        {/* KOLOM KIRI (Profil, Tahapan Tesis, & Metrik Bimbingan) */}
        <div className="lg:col-span-7 xl:col-span-8 flex flex-col gap-3.5 sm:gap-4">
          {isStudent ? (
            thesis ? (
              <Card>
                <CardHeader className="p-3.5 sm:p-4 pb-2.5 border-b border-border/70">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-primary/10 text-primary">
                      {thesis.program} · {thesis.term}
                    </span>
                    <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                      Status: {thesis.status}
                    </span>
                  </div>
                  <CardTitle className="text-sm sm:text-base font-bold text-foreground mt-1.5 leading-snug line-clamp-2">
                    {thesis.title}
                  </CardTitle>
                </CardHeader>

                <CardContent className="p-3.5 sm:p-4 pt-3 flex flex-col gap-3">
                  {/* Tahap Saat Ini */}
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-[11px] font-bold text-foreground uppercase tracking-wider flex items-center gap-1.5">
                        <GraduationCap size={14} className="text-primary" /> Tahap Saat Ini
                      </span>
                      <span className="text-xs font-bold text-primary">
                        {(THESIS_STAGE_LABELS as any)[thesis.stage] ?? thesis.stage}
                      </span>
                    </div>

                    <ol className="grid grid-cols-3 gap-2">
                      {PROPOSAL_STAGES.map((stg, i) => {
                        const isPast = currentStageIdx !== -1 && i < currentStageIdx;
                        const isCurrent = i === currentStageIdx;

                        return (
                          <li
                            key={stg}
                            className={cn(
                              "rounded-lg border px-2.5 py-2 text-center text-xs transition-all flex items-center justify-center gap-1.5",
                              isPast && "bg-emerald-50/80 border-emerald-300 text-emerald-800 font-semibold",
                              isCurrent && "bg-primary border-primary text-primary-foreground font-bold shadow-2xs",
                              !isPast && !isCurrent && "border-border text-muted-foreground bg-muted/20"
                            )}
                          >
                            <span className="truncate font-medium">{THESIS_STAGE_LABELS[stg]}</span>
                            {isPast && <CheckCircle2 size={13} className="text-emerald-700 shrink-0" />}
                            {isCurrent && (
                              <span className="hidden sm:inline text-[10px] bg-white/20 px-1.5 py-0.5 rounded-full font-bold shrink-0">
                                Aktif
                              </span>
                            )}
                          </li>
                        );
                      })}
                    </ol>
                  </div>

                  {/* Ringkasan Dosen Pembimbing */}
                  <div className="pt-2.5 border-t border-border/70">
                    <span className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider block mb-1.5">
                      Dosen Pembimbing Tugas Akhir
                    </span>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {thesis.supervisors?.map((sp: any, idx: number) => (
                        <div key={idx} className="rounded-lg border border-border p-2.5 bg-muted/25 text-xs">
                          <div className="font-semibold text-foreground flex items-center gap-1.5 truncate">
                            <UserCheck size={13} className="text-primary shrink-0" />
                            <span className="truncate">{sp.name}</span>
                          </div>
                          <div className="text-muted-foreground mt-0.5 text-[11px] truncate">
                            <span className="font-semibold text-primary">{sp.type.replace("_", " ")}</span> · NIP: {sp.nip}
                          </div>
                          {sp.expertise && (
                            <div className="text-[11px] text-muted-foreground italic mt-0.5 truncate">
                              {sp.expertise}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                </CardContent>
              </Card>
            ) : (
              /* Mahasiswa Belum Memiliki Topik */
              <Card className="border-dashed border-primary/40 bg-primary/5 p-5 text-center">
                <Compass className="h-9 w-9 text-primary mx-auto mb-2 opacity-80" />
                <h3 className="text-sm sm:text-base font-bold text-foreground">Anda Belum Memilih Topik Riset Tesis</h3>
                <p className="text-xs text-muted-foreground max-w-md mx-auto mt-1">
                  Silakan pilih topik riset yang disediakan dosen pada katalog Topic Shopping atau ajukan topik mandiri Anda.
                </p>
                <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                  <Button asChild size="sm" className="gap-1.5 text-xs">
                    <Link to="/topik">
                      <Compass size={14} /> Buka Topic Shopping
                    </Link>
                  </Button>
                </div>
              </Card>
            )
          ) : (
            /* Tampilan Profil Dosen Pembimbing & Distribusi Mahasiswa */
            lecturer && (
              <Card>
                <CardHeader className="p-3.5 sm:p-4 pb-2.5 border-b border-border/70">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-primary/10 text-primary">
                      Profil Akademik Dosen
                    </span>
                    <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 tabular-nums">
                      Bimbingan Aktif: {lecturer.activeSupervisees} / {lecturer.quota} Mahasiswa
                    </span>
                  </div>
                  <CardTitle className="text-sm sm:text-base font-bold text-foreground mt-1">
                    {lecturer.name}
                  </CardTitle>
                  <p className="text-xs text-muted-foreground truncate">
                    NIP: {lecturer.nip} · Keahlian: {lecturer.expertise ?? "Digital Forensics & Cybersecurity"}
                  </p>
                </CardHeader>
                <CardContent className="p-3.5 sm:p-4 pt-3">
                  <span className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider block mb-2">
                    Distribusi Tahapan Mahasiswa Bimbingan
                  </span>
                  <div className="grid grid-cols-3 gap-2">
                    {PROPOSAL_STAGES.map((stg) => {
                      const count = stageDist[stg] ?? 0;
                      return (
                        <div key={stg} className="rounded-lg border border-border p-2.5 text-center bg-muted/25">
                          <div className="text-[11px] font-semibold text-muted-foreground truncate">{THESIS_STAGE_LABELS[stg]}</div>
                          <div className="text-lg font-bold text-primary mt-0.5 tabular-nums">{count}</div>
                          <div className="text-[10px] text-muted-foreground">Mahasiswa</div>
                        </div>
                      );
                    })}
                  </div>
                </CardContent>
              </Card>
            )
          )}

          {/* Grid Statistik Bimbingan (3 Kartu Metrik) */}
          <div className="grid grid-cols-3 gap-2.5 sm:gap-3.5">
            {stats.map((s) => (
              <Card key={s.label} className={cn("border", s.bg)}>
                <CardContent className="p-3 sm:p-4">
                  <div className="text-[11px] sm:text-xs text-muted-foreground font-semibold truncate">
                    Bimbingan {s.label}
                  </div>
                  <div className={`text-2xl sm:text-3xl font-extrabold mt-0.5 tabular-nums ${s.color}`}>
                    {s.value}
                  </div>
                  <div className="text-[10px] sm:text-[11px] text-muted-foreground mt-0.5 truncate">
                    Sesi tercatat
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>

        {/* KOLOM KANAN (Target Semester, Antrean Tugas, & Pintasan Cepat) */}
        <div className="lg:col-span-5 xl:col-span-4 flex flex-col gap-3.5 sm:gap-4">
          {/* Target Capaian Semester */}
          <Card>
            <CardHeader className="p-3.5 sm:p-4 pb-1.5">
              <CardTitle className="text-sm sm:text-base flex items-center justify-between">
                <span>Pencapaian Target</span>
                <span className="text-xs font-bold text-primary tabular-nums">{data.percent}%</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="p-3.5 sm:p-4 pt-1">
              <div className="mb-1.5 flex items-center justify-between text-xs">
                <span className="tabular-nums">{data.counts.disetujui} dari {data.target} disetujui</span>
                <span className="font-mono text-muted-foreground text-[11px] tabular-nums">Target: {data.target}</span>
              </div>
              <Progress value={data.percent} />
              <p className="mt-2 text-[11px] text-muted-foreground leading-snug">
                {isStudent
                  ? `Minimal 4 bimbingan disetujui untuk mendaftar Seminar Proposal.`
                  : `Target bimbingan semester berjalan: ${data.target} sesi per mahasiswa.`}
              </p>
            </CardContent>
          </Card>

          {/* Antrean / Tugas Terbaru */}
          <Card>
            <CardHeader className="p-3.5 sm:p-4 pb-2 border-b border-border/70">
              <CardTitle className="text-sm sm:text-base flex items-center justify-between">
                <span>{isStudent ? "Tugas & Riwayat Saya" : "Antrean Validasi Terbaru"}</span>
                <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-primary/10 text-primary tabular-nums">
                  {data.tasks.length}
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent className="p-3.5 sm:p-4 pt-2">
              {visibleTasks.length === 0 ? (
                <div className="py-5 text-center text-xs text-muted-foreground">
                  <CheckCircle2 size={22} className="mx-auto mb-1 text-emerald-600 opacity-80" />
                  Tidak ada tugas atau antrean yang tertunda.
                </div>
              ) : (
                <ul className="divide-y divide-border/70">
                  {visibleTasks.map((t) => (
                    <li key={t.id} className="flex flex-col gap-1 py-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <div className="font-semibold text-foreground truncate">{t.topic}</div>
                        <StatusBadge status={t.status} label={LOGBOOK_STATUS_LABELS[t.status]} />
                      </div>
                      <div className="text-[11px] text-muted-foreground flex items-center justify-between">
                        <span className="truncate">{t.studentName} · {fmtDate(t.sessionDate)}</span>
                        {isStudent ? (
                          <Link
                            className="font-bold text-primary hover:underline shrink-0"
                            to="/logbook/$logbookId/edit"
                            params={{ logbookId: t.id }}
                          >
                            Buka
                          </Link>
                        ) : (
                          <Link className="font-bold text-primary hover:underline shrink-0" to="/validasi">
                            Validasi
                          </Link>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          {/* Pintasan Cepat Horizontal */}
          <Card className="p-2.5 bg-card">
            <div className="grid grid-cols-3 gap-1.5 text-center">
              <Link
                to="/topik"
                className="flex flex-col items-center justify-center gap-1 rounded-lg p-2 hover:bg-muted text-[11px] font-medium text-foreground transition-colors"
              >
                <Compass size={15} className="text-primary" />
                <span className="truncate w-full">Topik</span>
              </Link>
              <Link
                to="/logbook"
                className="flex flex-col items-center justify-center gap-1 rounded-lg p-2 hover:bg-muted text-[11px] font-medium text-foreground transition-colors"
              >
                <BookOpen size={15} className="text-primary" />
                <span className="truncate w-full">Logbook</span>
              </Link>
              <Link
                to="/seminar"
                className="flex flex-col items-center justify-center gap-1 rounded-lg p-2 hover:bg-muted text-[11px] font-medium text-foreground transition-colors"
              >
                <Presentation size={15} className="text-primary" />
                <span className="truncate w-full">Seminar</span>
              </Link>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
