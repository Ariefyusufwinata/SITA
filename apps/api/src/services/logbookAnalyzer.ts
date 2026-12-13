import { callLlmChat } from "./llmClient";

export interface LogbookEntryForAnalysis {
  id: string;
  thesisId: string;
  studentName: string | null;
  nim: string | null;
  lecturerName: string | null;
  sessionDate: string;
  topic: string;
  progress: string;
  challenges: string;
  nextSteps: string;
  status: "DRAFT" | "MENUNGGU_VALIDASI" | "DISETUJUI" | "PERLU_REVISI" | "DIBATALKAN";
  currentVersion: number;
}

export interface LogbookFlaggedEntry {
  id: string;
  sessionDate: string;
  topic: string;
  studentName: string | null;
  status: string;
  issues: string[];
}

export interface LogbookStudentSummary {
  studentName: string;
  nim: string | null;
  totalEntries: number;
  approvedCount: number;
  pendingCount: number;
  revisionCount: number;
  draftCount: number;
  lastSessionDate: string;
  readinessLabel: "Aktif & Lancar" | "Perlu Tindak Lanjut" | "Frekuensi Kurang";
}

export interface LogbookAnalysisResult {
  analyzedAt: string;
  totalEntries: number;
  overallScore: number;
  overallLabel: "Sangat Baik" | "Cukup Baik" | "Perlu Perhatian";
  scoreBreakdown: {
    cadenceScore: number;      // /30
    qualityScore: number;      // /35
    validationScore: number;   // /20
    phaseScore: number;        // /15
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
  studentSummaries: LogbookStudentSummary[];
  flaggedEntries: LogbookFlaggedEntry[];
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

const PHASE_RULES: Array<{ phase: string; pattern: RegExp }> = [
  {
    phase: "Literatur & Rumusan Masalah",
    pattern: /\b(literatur|jurnal|referensi|masalah|rumusan|latar belakang|proposal|studi pustaka|gap|state of the art)\b/i,
  },
  {
    phase: "Desain & Metodologi",
    pattern: /\b(desain|arsitektur|metode|metodologi|skema|algoritma|model|topologi|dataset|rancangan|framework)\b/i,
  },
  {
    phase: "Implementasi & Pengujian",
    pattern: /\b(implementasi|eksperimen|simulasi|uji|pengujian|ujicoba|coding|skrip|deploy|konfigurasi|eksekusi|sandbox)\b/i,
  },
  {
    phase: "Evaluasi & Penulisan Tesis",
    pattern: /\b(evaluasi|akurasi|precision|recall|f1|latensi|hasil|analisis hasil|bab\s*[45]|revisi tesis|sidang|naskah|draft akhir)\b/i,
  },
];

function wordCount(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function analyzeLogbooks(entries: LogbookEntryForAnalysis[]): LogbookAnalysisResult {
  const now = Date.now();
  const total = entries.length;

  const counts = {
    approved: entries.filter((e) => e.status === "DISETUJUI").length,
    pending: entries.filter((e) => e.status === "MENUNGGU_VALIDASI").length,
    revision: entries.filter((e) => e.status === "PERLU_REVISI").length,
    draft: entries.filter((e) => e.status === "DRAFT").length,
  };

  if (total === 0) {
    return {
      analyzedAt: new Date().toISOString(),
      totalEntries: 0,
      overallScore: 0,
      overallLabel: "Perlu Perhatian",
      scoreBreakdown: {
        cadenceScore: 0,
        qualityScore: 0,
        validationScore: 0,
        phaseScore: 0,
      },
      counts,
      cadence: {
        firstSessionDate: null,
        lastSessionDate: null,
        averageGapDays: null,
        maxGapDays: null,
        daysSinceLastSession: null,
      },
      qualityMetrics: {
        avgProgressWords: 0,
        withChallengesPercent: 0,
        withNextStepsPercent: 0,
        multiRevisionCount: 0,
      },
      phaseCoverage: PHASE_RULES.map((r) => ({ phase: r.phase, covered: false, matchedEntries: 0 })),
      studentSummaries: [],
      flaggedEntries: [],
      strengths: [],
      warnings: ["Belum ada catatan logbook bimbingan yang tercatat pada cakupan filter saat ini."],
      recommendations: [
        "Mulai catat setiap sesi konsultasi bimbingan secara rutin minimal setiap 1–2 minggu sekali.",
        "Sertakan topik bahasan, progres nyata, kendala yang dihadapi, dan rencana tindak lanjut.",
      ],
    };
  }

  // Sort chronologically ascending for cadence calculation
  const sortedAsc = [...entries].sort(
    (a, b) => new Date(a.sessionDate).getTime() - new Date(b.sessionDate).getTime()
  );
  const firstSessionDate = sortedAsc[0]!.sessionDate;
  const lastSessionDate = sortedAsc[sortedAsc.length - 1]!.sessionDate;
  const daysSinceLastSession = Math.max(
    0,
    Math.round((now - new Date(lastSessionDate).getTime()) / (1000 * 60 * 60 * 24))
  );

  let averageGapDays: number | null = null;
  let maxGapDays: number | null = null;
  if (sortedAsc.length >= 2) {
    const gaps: number[] = [];
    for (let i = 1; i < sortedAsc.length; i++) {
      const diff =
        (new Date(sortedAsc[i]!.sessionDate).getTime() - new Date(sortedAsc[i - 1]!.sessionDate).getTime()) /
        (1000 * 60 * 60 * 24);
      gaps.push(Math.max(0, diff));
    }
    averageGapDays = Math.round((gaps.reduce((a, b) => a + b, 0) / gaps.length) * 10) / 10;
    maxGapDays = Math.round(Math.max(...gaps));
  }

  // Quality & per-entry rules
  let totalProgressWords = 0;
  let withChallenges = 0;
  let withNextSteps = 0;
  let multiRevisionCount = 0;
  const flaggedEntries: LogbookFlaggedEntry[] = [];

  for (const entry of entries) {
    const progWords = wordCount(entry.progress);
    const chalWords = wordCount(entry.challenges);
    const nextWords = wordCount(entry.nextSteps);
    totalProgressWords += progWords;
    if (chalWords >= 3) withChallenges++;
    if (nextWords >= 3) withNextSteps++;
    if (entry.currentVersion >= 3) multiRevisionCount++;

    const issues: string[] = [];
    if (progWords < 8) {
      issues.push(`Deskripsi progres terlalu singkat (${progWords} kata).`);
    }
    if (nextWords < 3) {
      issues.push("Rencana tindak lanjut (next steps) belum diisi secara spesifik.");
    }
    if (chalWords < 2) {
      issues.push("Kendala bimbingan belum dicatat.");
    }
    if (entry.status === "PERLU_REVISI") {
      issues.push("Status PERLU REVISI — perlu perbaikan dan pengajuan ulang.");
    } else if (entry.status === "DRAFT") {
      const ageDays = Math.round((now - new Date(entry.sessionDate).getTime()) / (1000 * 60 * 60 * 24));
      if (ageDays >= 7) {
        issues.push(`Masih berstatus DRAFT selama ${ageDays} hari — belum diajukan ke pembimbing.`);
      }
    }
    if (entry.currentVersion >= 3) {
      issues.push(`Mengalami revisi berulang (versi v${entry.currentVersion}).`);
    }

    if (issues.length > 0) {
      flaggedEntries.push({
        id: entry.id,
        sessionDate: entry.sessionDate,
        topic: entry.topic,
        studentName: entry.studentName,
        status: entry.status,
        issues,
      });
    }
  }

  const avgProgressWords = Math.round(totalProgressWords / total);
  const withChallengesPercent = Math.round((withChallenges / total) * 100);
  const withNextStepsPercent = Math.round((withNextSteps / total) * 100);

  // Phase coverage across all entries
  const phaseCoverage = PHASE_RULES.map((rule) => {
    let matched = 0;
    for (const e of entries) {
      const text = `${e.topic} ${e.progress} ${e.challenges} ${e.nextSteps}`;
      if (rule.pattern.test(text)) matched++;
    }
    return {
      phase: rule.phase,
      covered: matched > 0,
      matchedEntries: matched,
    };
  });

  // Per-student summary
  const byStudent = new Map<string, LogbookEntryForAnalysis[]>();
  for (const e of entries) {
    const key = `${e.nim ?? ""}::${e.studentName ?? "Mahasiswa"}`;
    const list = byStudent.get(key) ?? [];
    list.push(e);
    byStudent.set(key, list);
  }

  const studentSummaries: LogbookStudentSummary[] = Array.from(byStudent.values())
    .map((list) => {
      const latest = [...list].sort(
        (a, b) => new Date(b.sessionDate).getTime() - new Date(a.sessionDate).getTime()
      )[0]!;
      const approvedCount = list.filter((x) => x.status === "DISETUJUI").length;
      const pendingCount = list.filter((x) => x.status === "MENUNGGU_VALIDASI").length;
      const revisionCount = list.filter((x) => x.status === "PERLU_REVISI").length;
      const draftCount = list.filter((x) => x.status === "DRAFT").length;

      const readinessLabel: LogbookStudentSummary["readinessLabel"] =
        revisionCount > 0 || draftCount >= 2
          ? "Perlu Tindak Lanjut"
          : approvedCount >= 3 && list.length >= 4
            ? "Aktif & Lancar"
            : list.length < 3
              ? "Frekuensi Kurang"
              : "Aktif & Lancar";

      return {
        studentName: latest.studentName ?? "Mahasiswa",
        nim: latest.nim,
        totalEntries: list.length,
        approvedCount,
        pendingCount,
        revisionCount,
        draftCount,
        lastSessionDate: latest.sessionDate,
        readinessLabel,
      };
    })
    .sort((a, b) => b.totalEntries - a.totalEntries);

  // Score calculation (0-100)
  // 1. Cadence (0-30)
  let cadenceScore = Math.min(18, total * 3); // up to 18 pts for >= 6 sessions
  if (averageGapDays === null) {
    cadenceScore += 4;
  } else if (averageGapDays <= 14) {
    cadenceScore += 12;
  } else if (averageGapDays <= 21) {
    cadenceScore += 8;
  } else {
    cadenceScore += 4;
  }
  cadenceScore = Math.min(30, cadenceScore);

  // 2. Quality (0-35)
  let qualityScore = 0;
  if (avgProgressWords >= 20) qualityScore += 15;
  else if (avgProgressWords >= 12) qualityScore += 10;
  else if (avgProgressWords >= 6) qualityScore += 5;
  qualityScore += Math.round((withNextStepsPercent / 100) * 12);
  qualityScore += Math.round((withChallengesPercent / 100) * 8);
  qualityScore = Math.min(35, qualityScore);

  // 3. Validation (0-20)
  const approvedRatio = counts.approved / total;
  let validationScore = Math.round(approvedRatio * 16);
  if (counts.revision === 0 && counts.draft === 0) validationScore += 4;
  else if (counts.revision <= 1) validationScore += 2;
  validationScore = Math.min(20, validationScore);

  // 4. Phase coverage (0-15)
  const coveredPhases = phaseCoverage.filter((p) => p.covered).length;
  const phaseScore = Math.round((coveredPhases / PHASE_RULES.length) * 15);

  const overallScore = Math.min(100, cadenceScore + qualityScore + validationScore + phaseScore);
  const overallLabel: LogbookAnalysisResult["overallLabel"] =
    overallScore >= 75 ? "Sangat Baik" : overallScore >= 55 ? "Cukup Baik" : "Perlu Perhatian";

  // Insights
  const strengths: string[] = [];
  const warnings: string[] = [];
  const recommendations: string[] = [];

  if (counts.approved >= 4) {
    strengths.push(`${counts.approved} dari ${total} catatan bimbingan sudah divalidasi (DISETUJUI).`);
  }
  if (averageGapDays !== null && averageGapDays <= 14) {
    strengths.push(`Ritme bimbingan konsisten dengan rata-rata jeda ${averageGapDays} hari antar sesi.`);
  } else if (averageGapDays !== null && averageGapDays > 21) {
    warnings.push(`Rata-rata jeda antar bimbingan cukup panjang (${averageGapDays} hari).`);
    recommendations.push("Tingkatkan frekuensi konsultasi menjadi minimal 1 kali setiap 1–2 minggu.");
  }
  if (maxGapDays !== null && maxGapDays > 30) {
    warnings.push(`Terdapat jeda terpanjang ${maxGapDays} hari tanpa catatan bimbingan.`);
  }
  if (daysSinceLastSession > 21) {
    warnings.push(`Sesi bimbingan terakhir sudah berlalu ${daysSinceLastSession} hari yang lalu.`);
    recommendations.push("Segera jadwalkan sesi bimbingan terbaru dan catat progres riset terkini.");
  }

  if (avgProgressWords >= 15) {
    strengths.push(`Detail progres bimbingan informatif (rata-rata ${avgProgressWords} kata per catatan).`);
  } else {
    warnings.push(`Catatan progres rata-rata masih singkat (${avgProgressWords} kata per entri).`);
    recommendations.push("Uraikan progres bimbingan secara lebih terukur (hasil uji, metrik, atau bagian bab yang diselesaikan).");
  }

  if (withNextStepsPercent >= 80) {
    strengths.push(`${withNextStepsPercent}% logbook sudah memuat rencana tindak lanjut (next steps).`);
  } else {
    warnings.push(`Baru ${withNextStepsPercent}% logbook yang memiliki rencana tindak lanjut jelas.`);
    recommendations.push("Pastikan setiap sesi bimbingan ditutup dengan target konkret untuk pertemuan berikutnya.");
  }

  if (counts.revision > 0) {
    warnings.push(`Ada ${counts.revision} logbook berstatus PERLU REVISI.`);
    recommendations.push("Prioritaskan perbaikan pada logbook berstatus PERLU REVISI lalu ajukan ulang.");
  }
  if (counts.draft > 0) {
    warnings.push(`Ada ${counts.draft} logbook masih berstatus DRAFT.`);
    recommendations.push("Ajukan logbook DRAFT yang sudah siap agar segera masuk antrean validasi pembimbing.");
  }
  if (counts.pending > 0) {
    warnings.push(`Terdapat ${counts.pending} logbook menunggu validasi pembimbing.`);
  }

  const missingPhases = phaseCoverage.filter((p) => !p.covered).map((p) => p.phase);
  if (missingPhases.length === 0) {
    strengths.push("Seluruh 4 fase riset (Literatur, Desain, Implementasi, hingga Evaluasi) sudah terekam.");
  } else {
    recommendations.push(`Fase riset yang belum terekam di logbook: ${missingPhases.join(", ")}.`);
  }

  return {
    analyzedAt: new Date().toISOString(),
    totalEntries: total,
    overallScore,
    overallLabel,
    scoreBreakdown: {
      cadenceScore,
      qualityScore,
      validationScore,
      phaseScore,
    },
    counts,
    cadence: {
      firstSessionDate,
      lastSessionDate,
      averageGapDays,
      maxGapDays,
      daysSinceLastSession,
    },
    qualityMetrics: {
      avgProgressWords,
      withChallengesPercent,
      withNextStepsPercent,
      multiRevisionCount,
    },
    phaseCoverage,
    studentSummaries,
    flaggedEntries: flaggedEntries.slice(0, 8),
    strengths,
    warnings,
    recommendations,
    aiCoaching: null,
  };
}

export async function analyzeLogbooksHybrid(
  entries: LogbookEntryForAnalysis[],
  useAi = false
): Promise<LogbookAnalysisResult> {
  const base = analyzeLogbooks(entries);
  if (!useAi || base.totalEntries === 0) return base;

  const flaggedText = base.flaggedEntries
    .slice(0, 5)
    .map((f, i) => `${i + 1}. "${f.topic}" (${f.status}) -> ${f.issues.join(" ")}`)
    .join("\n");

  const llmRes = await callLlmChat(
    [
      {
        role: "system",
        content:
          "Anda adalah koordinator & pembimbing riset Magister Cybersecurity & Forensics. Berikan evaluasi & coaching bimbingan tesis yang ringkas, konkret, dan suportif dalam bahasa Indonesia berdasarkan metrik logbook rule-based berikut.",
      },
      {
        role: "user",
        content: [
          `Total Entri: ${base.totalEntries} | Skor: ${base.overallScore}/100 (${base.overallLabel})`,
          `Status: Disetujui=${base.counts.approved}, Menunggu=${base.counts.pending}, Revisi=${base.counts.revision}, Draft=${base.counts.draft}`,
          `Rata-rata jeda sesi: ${base.cadence.averageGapDays ?? "-"} hari | Sesi terakhir: ${base.cadence.daysSinceLastSession ?? "-"} hari lalu`,
          `Cakupan Fase Riset: ${base.phaseCoverage.map((p) => `${p.phase}:${p.covered ? "OK" : "BELUM"}`).join(", ")}`,
          `Entri yang Perlu Perhatian:\n${flaggedText || "(tidak ada)"}`,
          "",
          "Berikan 3 poin singkat:",
          "1) Diagnosis Pola Bimbingan Saat Ini",
          "2) Langkah Prioritas Memperbaiki Logbook/Revisi yang Tertahan",
          "3) Target Konkret untuk 2 Sesi Bimbingan Berikutnya",
        ].join("\n"),
      },
    ],
    { maxTokens: 650, temperature: 0.35 }
  );

  return {
    ...base,
    aiCoaching: llmRes.ok
      ? { enabled: true, model: llmRes.model, summary: llmRes.content }
      : {
          enabled: false,
          model: llmRes.model,
          summary: "",
          error: llmRes.error ?? "AI tidak tersedia saat ini",
        },
  };
}
