import { and, desc, eq } from "drizzle-orm";
import { db, schema as s } from "../db";
import { activeThesisOfStudent, isStaffRole, lecturerOf, studentOf, type SessionUser } from "../lib";
import { analyzeLogbooks } from "./logbookAnalyzer";
import { inferRequirements } from "./topicAnalyzer";
import { callLlmChat, type LlmChatMessage } from "./llmClient";

export type ChatMode = "auto" | "rules" | "ai";

export interface ChatHistoryItem {
  sender: "user" | "agent";
  text: string;
}

export interface ChatAgentLink {
  label: string;
  to: string;
}

export interface ChatAgentResponse {
  agentName: string;
  intent: string;
  engine: "rules" | "ai";
  model?: string;
  reply: string;
  suggestions: string[];
  links: ChatAgentLink[];
}

type IntentId =
  | "greeting"
  | "revision"
  | "skills_devices"
  | "seminar"
  | "forecast"
  | "topic"
  | "progress_status"
  | "fallback";

const INTENT_PATTERNS: Array<{ intent: IntentId; patterns: RegExp[]; weight: number }> = [
  {
    intent: "forecast",
    weight: 12,
    patterns: [
      /\b(forecast|forecasting|prediksi|estimasi|proyeksi|tren|trajectory)\b/i,
      /\b(kapan lulus|berapa lama)\b/i,
    ],
  },
  {
    intent: "revision",
    weight: 11,
    patterns: [
      /\b(revisi|perbaiki|ditolak|tolak|catatan dosen|komentar dosen|evaluasi logbook)\b/i,
      /\b(logbook|bimbingan|validasi|draft)\b/i,
    ],
  },
  {
    intent: "skills_devices",
    weight: 11,
    patterns: [
      /\b(kemampuan|skill|keahlian|kompetensi|belajar apa|tools|teknologi)\b/i,
      /\b(device|devices|perangkat|laptop|pc|spek|spesifikasi|hardware|lab|sandbox)\b/i,
    ],
  },
  {
    intent: "seminar",
    weight: 10,
    patterns: [
      /\b(seminar|sempro|sidang|syarat|persyaratan|jadwal seminar|penguji)\b/i,
      /\b(dokumen|template|panduan|berkas)\b/i,
    ],
  },
  {
    intent: "topic",
    weight: 9,
    patterns: [
      /\b(topik|judul|topic shopping|tema|riset|rekomendasi topik|pembimbing|kuota)\b/i,
    ],
  },
  {
    intent: "progress_status",
    weight: 8,
    patterns: [
      /\b(progres|status|tahap|posisi|ringkasan|tesis saya|perkembangan)\b/i,
    ],
  },
  {
    intent: "greeting",
    weight: 5,
    patterns: [
      /^(halo|hai|hi|hello|pagi|siang|sore|malam|assalamualaikum)\b/i,
      /\b(help|bantuan|menu|fitur|bisa apa|siapa kamu)\b/i,
    ],
  },
];

function detectIntent(message: string): IntentId {
  const clean = message.trim();
  let bestIntent: IntentId = "fallback";
  let bestScore = 0;

  for (const rule of INTENT_PATTERNS) {
    let matches = 0;
    for (const p of rule.patterns) {
      if (p.test(clean)) matches++;
    }
    if (matches > 0) {
      const score = matches * rule.weight;
      if (score > bestScore) {
        bestScore = score;
        bestIntent = rule.intent;
      }
    }
  }
  return bestIntent;
}

const DEFAULT_SUGGESTIONS = [
  "Cek revisi & logbook saya",
  "Skill & devices untuk topik saya",
  "Syarat & kesiapan seminar",
  "Forecasting kemampuan & lulus",
  "Rekomendasi topik tersedia",
];

function shouldEscalateToAi(message: string, intent: IntentId, mode: ChatMode): boolean {
  if (mode === "ai") return true;
  if (mode === "rules") return false;
  if (intent === "fallback") return true;
  const words = message.trim().split(/\s+/).length;
  if (words > 14) return true;
  return /\b(jelaskan lebih|detailkan|contoh|bagaimana cara|kenapa|mengapa|bandingkan|buatkan|susun|rumusan masalah|hipotesis|metodologi|skenario uji)\b/i.test(
    message
  );
}

export async function handleChatMessage(
  user: SessionUser,
  rawMessage: string,
  options?: { mode?: ChatMode; history?: ChatHistoryItem[] }
): Promise<ChatAgentResponse> {
  const message = rawMessage.trim();
  const mode: ChatMode = options?.mode ?? "auto";
  const intent = detectIntent(message);

  // Load contextual data based on user role
  const student = user.role === "MAHASISWA" ? await studentOf(user.sub) : null;
  const activeThesis = student ? await activeThesisOfStudent(student.id) : null;

  const supervisors = activeThesis
    ? await db.query.supervisorAssignments.findMany({
        where: and(eq(s.supervisorAssignments.thesisId, activeThesis.id), eq(s.supervisorAssignments.active, true)),
        with: { lecturer: { with: { user: true } } },
      })
    : [];

  const logbooks = activeThesis
    ? await db.query.logbooks.findMany({
        where: eq(s.logbooks.thesisId, activeThesis.id),
        orderBy: desc(s.logbooks.sessionDate),
        with: {
          lecturer: { with: { user: true } },
          versions: {
            with: { evaluations: { with: { lecturer: { with: { user: true } } } } },
            orderBy: desc(s.logbookVersions.versionNo),
          },
        },
      })
    : [];

  const seminars = activeThesis
    ? await db.query.seminars.findMany({
        where: eq(s.seminars.thesisId, activeThesis.id),
        orderBy: desc(s.seminars.createdAt),
      })
    : [];

  const availableTopics = await db.query.researchTopics.findMany({
    where: eq(s.researchTopics.status, "TERSEDIA"),
    with: { lecturer: { with: { user: true } } },
    orderBy: desc(s.researchTopics.createdAt),
  });

  // Analyze logbooks if student has any
  const shapedLogbooks = logbooks.map((l) => ({
    id: l.id,
    thesisId: l.thesisId,
    studentName: user.name,
    nim: student?.nim ?? null,
    lecturerName: l.lecturer?.user?.name ?? null,
    sessionDate: l.sessionDate.toISOString(),
    topic: l.topic,
    progress: l.progress,
    challenges: l.challenges ?? "",
    nextSteps: l.nextSteps ?? "",
    status: l.status,
    currentVersion: l.currentVersion,
  }));
  const lbAnalysis = analyzeLogbooks(shapedLogbooks);

  // Non-student helper context
  const isSupervisor = user.role === "PEMBIMBING";
  const isStaff = isStaffRole(user.role);

  // Hybrid AI path when requested ("ai") or auto-escalated for deeper/open questions
  if (shouldEscalateToAi(message, intent, mode)) {
    const supNames = supervisors.map((x) => x.lecturer?.user?.name).filter(Boolean).join(", ");
    const revComments = logbooks
      .filter((l) => l.status === "PERLU_REVISI")
      .slice(0, 3)
      .map((l) => {
        const cmt = l.versions[0]?.evaluations?.find((e) => e.decision === "PERLU_REVISI")?.comments ?? "";
        return `- ${l.topic}: ${cmt}`;
      })
      .join("\n");

    const availList = availableTopics
      .filter((t) => t.taken < t.quota)
      .slice(0, 5)
      .map((t) => `- ${t.title} (${t.focusArea}, Pembimbing: ${t.lecturer.user.name}, sisa ${t.quota - t.taken})`)
      .join("\n");

    const systemContext = [
      `Anda adalah CYRA (Cyber Research Assistant), asisten akademik & riset untuk sistem SITA Magister Cybersecurity & Forensics.`,
      `Jawab dalam bahasa Indonesia yang ringkas, terstruktur, praktis, dan berbasis data nyata pengguna berikut:`,
      `- Nama: ${user.name} | Role: ${user.role}`,
      activeThesis
        ? `- Tesis Aktif: "${activeThesis.title}" | Tahap: ${activeThesis.stage} | Pembimbing: ${supNames || "-"}`
        : `- Tesis Aktif: Belum memilih topik`,
      `- Ringkasan Logbook: Total=${lbAnalysis.totalEntries}, Disetujui=${lbAnalysis.counts.approved}, Menunggu=${lbAnalysis.counts.pending}, Perlu Revisi=${lbAnalysis.counts.revision}, Draft=${lbAnalysis.counts.draft}, Skor=${lbAnalysis.overallScore}/100`,
      revComments ? `- Catatan Revisi Dosen:\n${revComments}` : "",
      `- Seminar Proposal: ${seminars[0]?.status ?? "Belum mengajukan"}`,
      availList ? `- Topik Katalog Tersedia:\n${availList}` : "",
      `Jangan mengarang data database atau DOI palsu. Jika ada langkah lanjutan di SITA, arahkan dengan jelas.`,
    ]
      .filter(Boolean)
      .join("\n");

    const historyMsgs: LlmChatMessage[] = (options?.history ?? [])
      .slice(-6)
      .map((h) => ({
        role: h.sender === "user" ? "user" : "assistant",
        content: h.text,
      }));

    const llmRes = await callLlmChat(
      [{ role: "system", content: systemContext }, ...historyMsgs, { role: "user", content: message }],
      { maxTokens: 850, temperature: 0.4 }
    );

    if (llmRes.ok) {
      return {
        agentName: "CYRA",
        intent: intent === "fallback" ? "ai_open" : intent,
        engine: "ai",
        model: llmRes.model,
        reply: llmRes.content,
        suggestions: DEFAULT_SUGGESTIONS,
        links: activeThesis
          ? [
              { label: "Topik & Proposal", to: "/topik" },
              { label: "Logbook Bimbingan", to: "/logbook" },
            ]
          : [{ label: "Pilih Topik", to: "/topik" }],
      };
    }
    // If AI fails/unavailable, continue smoothly into rule-based handler below
  }

  const ruleResult = await buildRuleBasedReply({
    user,
    message,
    intent,
    activeThesis,
    supervisors,
    logbooks,
    seminars,
    availableTopics,
    lbAnalysis,
    isSupervisor,
    isStaff,
  });

  return { ...ruleResult, engine: "rules" };
}

async function buildRuleBasedReply(ctx: {
  user: SessionUser;
  message: string;
  intent: IntentId;
  activeThesis: Awaited<ReturnType<typeof activeThesisOfStudent>> | null;
  supervisors: any[];
  logbooks: any[];
  seminars: any[];
  availableTopics: any[];
  lbAnalysis: ReturnType<typeof analyzeLogbooks>;
  isSupervisor: boolean;
  isStaff: boolean;
}): Promise<Omit<ChatAgentResponse, "engine">> {
  const { user, message, intent, activeThesis, supervisors, logbooks, seminars, availableTopics, lbAnalysis, isSupervisor, isStaff } =
    ctx;

  if (intent === "greeting") {
    const roleHint =
      user.role === "MAHASISWA"
        ? activeThesis
          ? `Saat ini tesis aktif Anda berjudul **"${activeThesis.title}"** (tahap **${activeThesis.stage}**).`
          : "Saat ini Anda **belum memilih topik tesis aktif**."
        : `Anda masuk sebagai **${user.role}**.`;

    return {
      agentName: "CYRA",
      intent,
      reply: [
        `Halo **${user.name}**! Saya **CYRA** (*Cyber Research Assistant*), asisten akademik berbasis aturan di SITA.`,
        roleHint,
        "",
        "Saya bisa membantu Anda mengecek:",
        "• **Topik & Rekomendasi** (topik tersedia, kuota pembimbing, dan analisa topik)",
        "• **Kemampuan & Devices** (skill teknis & spesifikasi perangkat lab yang dibutuhkan)",
        "• **Revisi & Logbook** (daftar logbook yang perlu revisi beserta catatan dosen)",
        "• **Kebutuhan Seminar** (syarat bimbingan, status pengajuan seminar, dan dokumen/template)",
        "• **Forecasting Kemampuan** (proyeksi kesiapan, kecepatan bimbingan, dan gap fase riset)",
      ].join("\n"),
      suggestions: DEFAULT_SUGGESTIONS,
      links: [
        { label: "Topik & Proposal", to: "/topik" },
        { label: "Logbook Bimbingan", to: "/logbook" },
      ],
    };
  }

  if (intent === "revision") {
    if (user.role !== "MAHASISWA") {
      const lec = isSupervisor ? await lecturerOf(user.sub) : null;
      return {
        agentName: "CYRA",
        intent,
        reply: isSupervisor
          ? `Sebagai Dosen Pembimbing${lec ? "" : ""}, Anda dapat memvalidasi logbook mahasiswa di menu **Antrean Validasi** dan menjalankan **Analisa Logbook** (1 tombol) di halaman **Logbook Bimbingan** untuk melihat mahasiswa mana yang revisinya tertahan atau jeda bimbingannya terlalu lama.`
          : `Sebagai ${user.role}, Anda dapat memantau seluruh status logbook dan menjalankan **Analisa Logbook** pada menu **Logbook Bimbingan**.`,
        suggestions: ["Analisa kebutuhan seminar", "Rekomendasi topik tersedia"],
        links: [
          { label: "Logbook Bimbingan", to: "/logbook" },
          ...(isSupervisor || isStaff ? [{ label: "Antrean Validasi", to: "/validasi" }] : []),
        ],
      };
    }

    if (!activeThesis) {
      return {
        agentName: "CYRA",
        intent,
        reply:
          "Anda belum memiliki topik tesis aktif, sehingga belum ada catatan logbook atau revisi. Silakan pilih topik dari **Katalog Topic Shopping** atau ajukan topik mandiri terlebih dahulu.",
        suggestions: ["Rekomendasi topik tersedia", "Skill & devices untuk topik riset"],
        links: [{ label: "Pilih Topik", to: "/topik" }],
      };
    }

    const needRevision = logbooks.filter((l) => l.status === "PERLU_REVISI");
    const drafts = logbooks.filter((l) => l.status === "DRAFT");
    const lines: string[] = [
      `Ringkasan Logbook Anda (**${lbAnalysis.totalEntries} entri**, Skor Kualitas **${lbAnalysis.overallScore}/100**):`,
      `• Disetujui: **${lbAnalysis.counts.approved}** | Menunggu: **${lbAnalysis.counts.pending}** | Perlu Revisi: **${lbAnalysis.counts.revision}** | Draft: **${lbAnalysis.counts.draft}**`,
    ];

    if (needRevision.length > 0) {
      lines.push("", "**Logbook yang Perlu Direvisi:**");
      for (const item of needRevision.slice(0, 3)) {
        const latestVer = item.versions[0];
        const revEval = latestVer?.evaluations?.find((e: any) => e.decision === "PERLU_REVISI");
        const comment = revEval?.comments?.trim() || "Periksa kembali kelengkapan progres, kendala, dan next steps.";
        lines.push(`• **${item.topic}** (v${item.currentVersion}) — Catatan dosen: _"${comment}"_`);
      }
    } else if (drafts.length > 0) {
      lines.push("", `Tidak ada logbook berstatus PERLU REVISI, tetapi ada **${drafts.length} DRAFT** yang belum diajukan ke pembimbing.`);
    } else {
      lines.push("", "Bagus! Tidak ada logbook berstatus **PERLU REVISI** saat ini.");
    }

    if (lbAnalysis.recommendations.length > 0) {
      lines.push("", "**Saran Perbaikan:**", ...lbAnalysis.recommendations.slice(0, 3).map((r) => `• ${r}`));
    }

    return {
      agentName: "CYRA",
      intent,
      reply: lines.join("\n"),
      suggestions: ["Forecasting kemampuan & lulus", "Syarat & kesiapan seminar", "Skill & devices untuk topik saya"],
      links: [{ label: "Buka Logbook Bimbingan", to: "/logbook" }],
    };
  }

  if (intent === "skills_devices") {
    const contextText = activeThesis
      ? activeThesis.title
      : message.length > 25
        ? message
        : "Cybersecurity Digital Forensics Network Security";
    const { requiredSkills, requiredDevices } = inferRequirements(contextText.toLowerCase());

    const heading = activeThesis
      ? `Berdasarkan topik aktif Anda (**"${activeThesis.title}"**), berikut kebutuhan teknisnya:`
      : "Berdasarkan pertanyaan Anda, berikut gambaran kebutuhan skill & perangkat riset keamanan siber:";

    const lines: string[] = [
      heading,
      "",
      "**Kemampuan (Skills) yang Dibutuhkan:**",
      ...requiredSkills.map((sk) => `• ${sk}`),
      "",
      "**Devices & Lingkungan Lab yang Disarankan:**",
      ...requiredDevices.map((dv) => `• **${dv.name}** (${dv.spec}) — ${dv.reason}`),
    ];

    return {
      agentName: "CYRA",
      intent,
      reply: lines.join("\n"),
      suggestions: ["Forecasting kemampuan & lulus", "Cek revisi & logbook saya", "Syarat & kesiapan seminar"],
      links: [{ label: "Topik & Analisa", to: "/topik" }],
    };
  }

  if (intent === "seminar") {
    if (user.role !== "MAHASISWA") {
      return {
        agentName: "CYRA",
        intent,
        reply:
          "Pada modul **Seminar Proposal**, koordinator/kaprodi/admin prodi dapat meninjau berkas pengajuan mahasiswa, menjadwalkan seminar, menetapkan penguji, serta mengunggah dokumen panduan resmi di menu **Dokumen**.",
        suggestions: ["Rekomendasi topik tersedia", "Cek revisi & logbook"],
        links: [
          { label: "Buka Seminar Proposal", to: "/seminar" },
          { label: "Buka Dokumen", to: "/dokumen" },
        ],
      };
    }

    if (!activeThesis) {
      return {
        agentName: "CYRA",
        intent,
        reply:
          "Untuk mendaftar **Seminar Proposal**, Anda harus terlebih dahulu memiliki **topik tesis aktif** dan pembimbing, kemudian memenuhi minimal logbook bimbingan yang disetujui.",
        suggestions: ["Rekomendasi topik tersedia", "Skill & devices untuk topik riset"],
        links: [{ label: "Pilih Topik", to: "/topik" }],
      };
    }

    const minApprovedLogbooks = 4;
    const approved = lbAnalysis.counts.approved;
    const latestSem = seminars[0];
    const logbookReady = approved >= minApprovedLogbooks;

    const lines: string[] = [
      `Status Kesiapan Seminar Proposal untuk **"${activeThesis.title}"**:`,
      `• Tahap Tesis Saat Ini: **${activeThesis.stage}**`,
      `• Logbook Disetujui: **${approved} / ${minApprovedLogbooks} minimum** (${logbookReady ? "Terpenuhi" : `Kurang ${minApprovedLogbooks - approved} lagi`})`,
      `• Status Pengajuan Seminar: **${latestSem ? latestSem.status : "Belum Mengajukan"}**`,
      "",
      "**Kebutuhan Berkas & Persiapan Seminar:**",
      "• Naskah Proposal Tesis (PDF/DOCX) + Slide Presentasi (PPTX/PDF) sesuai format di **Template & Panduan Resmi**.",
      "• Pastikan tidak ada logbook berstatus **PERLU REVISI** yang tertahan.",
      "• Siapkan ringkasan: rumusan masalah, arsitektur/metode, skenario pengujian, dan metrik evaluasi.",
    ];

    return {
      agentName: "CYRA",
      intent,
      reply: lines.join("\n"),
      suggestions: ["Cek revisi & logbook saya", "Forecasting kemampuan & lulus", "Skill & devices untuk topik saya"],
      links: [
        { label: "Buka Seminar Proposal", to: "/seminar" },
        { label: "Unduh Template Dokumen", to: "/dokumen" },
      ],
    };
  }

  if (intent === "forecast") {
    if (user.role !== "MAHASISWA" || !activeThesis) {
      return {
        agentName: "CYRA",
        intent,
        reply:
          user.role === "MAHASISWA"
            ? "Saya belum bisa memproyeksikan kesiapan Anda karena belum ada topik tesis aktif dan riwayat logbook. Pilih topik terlebih dahulu untuk memulai pelacakan."
            : "Fitur **Forecasting Kemampuan & Kesiapan** menghitung proyeksi penyelesaian tesis mahasiswa berdasarkan ritme logbook, rasio validasi, dan cakupan 4 fase riset.",
        suggestions: ["Rekomendasi topik tersedia", "Skill & devices untuk topik riset"],
        links: [{ label: "Topik & Proposal", to: "/topik" }],
      };
    }

    const targetSessions = 8;
    const remainingSessions = Math.max(0, targetSessions - lbAnalysis.counts.approved);
    const gapDays = lbAnalysis.cadence.averageGapDays ?? 14;
    const estWeeks = Math.max(1, Math.ceil((remainingSessions * gapDays) / 7));
    const coveredCount = lbAnalysis.phaseCoverage.filter((p) => p.covered).length;
    const missingPhases = lbAnalysis.phaseCoverage.filter((p) => !p.covered).map((p) => p.phase);
    const { requiredSkills } = inferRequirements(activeThesis.title.toLowerCase());

    const lines: string[] = [
      `**Forecasting Kemampuan & Kesiapan Tesis** (${activeThesis.stage}):`,
      `• Skor Kesiapan Logbook Saat Ini: **${lbAnalysis.overallScore}/100 (${lbAnalysis.overallLabel})**`,
      `• Progres Bimbingan Valid: **${lbAnalysis.counts.approved} / ${targetSessions} sesi target**`,
      `• Ritme Rata-rata: **${gapDays} hari/sesi** → Estimasi menuju target siap sidang/seminar: **±${estWeeks} minggu lagi** (${remainingSessions} sesi tersisa pada ritme saat ini).`,
      "",
      `**Forecasting Cakupan Fase Riset (${coveredCount}/4 Fase):**`,
      ...lbAnalysis.phaseCoverage.map((p) => `• ${p.covered ? "[Tercapai]" : "[Belum]"} ${p.phase} (${p.matchedEntries} catatan)`),
    ];

    if (missingPhases.length > 0) {
      lines.push(
        "",
        "**Fokus Penguatan Berikutnya:**",
        `• Segera agendakan bimbingan untuk fase yang belum terekam: **${missingPhases.join(", ")}**.`,
        `• Prioritaskan penguasaan skill inti topik: **${requiredSkills.slice(0, 3).join(", ")}**.`
      );
    } else {
      lines.push("", "Seluruh 4 fase riset sudah terekam! Pertahankan konsistensi hingga tahap seminar/sidang.");
    }

    return {
      agentName: "CYRA",
      intent,
      reply: lines.join("\n"),
      suggestions: ["Cek revisi & logbook saya", "Syarat & kesiapan seminar", "Skill & devices untuk topik saya"],
      links: [
        { label: "Logbook Bimbingan", to: "/logbook" },
        { label: "Dashboard Progres", to: "/" },
      ],
    };
  }

  if (intent === "topic") {
    const topAvailable = availableTopics
      .filter((t) => t.taken < t.quota)
      .slice(0, 4);

    if (user.role === "MAHASISWA" && activeThesis) {
      const supNames = supervisors.map((x) => x.lecturer?.user?.name).filter(Boolean).join(", ");
      return {
        agentName: "CYRA",
        intent,
        reply: [
          `Anda sudah memiliki topik aktif: **"${activeThesis.title}"**`,
          `• Tahap: **${activeThesis.stage}** | Pembimbing: **${supNames || "Belum ditetapkan"}**`,
          "",
          "Anda dapat meninjau kebutuhan skill/perangkat topik tersebut atau mengecek referensi jurnalnya lewat tombol **Analisa** di halaman Topik & Proposal.",
        ].join("\n"),
        suggestions: ["Skill & devices untuk topik saya", "Cek revisi & logbook saya", "Forecasting kemampuan & lulus"],
        links: [{ label: "Buka Topik & Proposal", to: "/topik" }],
      };
    }

    const lines: string[] = [
      `Saat ini ada **${topAvailable.length > 0 ? availableTopics.filter((t) => t.taken < t.quota).length : 0} topik riset tersedia** di katalog:`,
      "",
      ...(topAvailable.length > 0
        ? topAvailable.map(
            (t) =>
              `• **${t.title}** (${t.focusArea}) — Pembimbing: ${t.lecturer.user.name} (Sisa kuota: ${t.quota - t.taken}/${t.quota})`
          )
        : ["• Belum ada topik katalog dengan kuota kosong. Anda dapat mengajukan **Topik Mandiri** ke dosen yang kuotanya masih tersedia."]),
      "",
      "Tip: Gunakan tombol **Analisa** pada setiap kartu topik (atau **Analisa Draft & Referensi** saat mengajukan topik mandiri) untuk melihat skor kesiapan, skill, perangkat, dan referensi jurnal terverifikasi.",
    ];

    return {
      agentName: "CYRA",
      intent,
      reply: lines.join("\n"),
      suggestions: ["Skill & devices untuk topik riset", "Syarat & kesiapan seminar"],
      links: [{ label: "Buka Katalog Topik", to: "/topik" }],
    };
  }

  if (intent === "progress_status") {
    if (user.role !== "MAHASISWA") {
      return {
        agentName: "CYRA",
        intent,
        reply: `Anda masuk sebagai **${user.role}**. Gunakan **Dashboard** untuk ringkasan mahasiswa bimbingan/prodi, **Antrean Validasi** untuk memproses logbook, dan **Analisa Logbook** untuk evaluasi menyeluruh.`,
        suggestions: ["Cek revisi & logbook", "Rekomendasi topik tersedia"],
        links: [{ label: "Buka Dashboard", to: "/" }],
      };
    }

    if (!activeThesis) {
      return {
        agentName: "CYRA",
        intent,
        reply:
          "Status Anda saat ini: **Belum memiliki topik tesis aktif**. Langkah pertama Anda adalah memilih topik dari katalog atau mengajukan topik mandiri.",
        suggestions: ["Rekomendasi topik tersedia", "Syarat & kesiapan seminar"],
        links: [{ label: "Pilih Topik", to: "/topik" }],
      };
    }

    const supNames = supervisors.map((x) => x.lecturer?.user?.name).filter(Boolean).join(", ");
    return {
      agentName: "CYRA",
      intent,
      reply: [
        `**Ringkasan Status Akademik ${user.name}:**`,
        `• Judul Tesis: **"${activeThesis.title}"**`,
        `• Tahap: **${activeThesis.stage}** (${activeThesis.status})`,
        `• Pembimbing: **${supNames || "-"}**`,
        `• Logbook: **${lbAnalysis.counts.approved} disetujui**, ${lbAnalysis.counts.pending} menunggu, ${lbAnalysis.counts.revision} perlu revisi.`,
        `• Seminar Proposal: **${seminars[0]?.status ?? "Belum diajukan"}**`,
      ].join("\n"),
      suggestions: ["Forecasting kemampuan & lulus", "Cek revisi & logbook saya", "Syarat & kesiapan seminar"],
      links: [
        { label: "Dashboard", to: "/" },
        { label: "Logbook", to: "/logbook" },
      ],
    };
  }

  // Fallback
  return {
    agentName: "CYRA",
    intent: "fallback",
    reply: [
      `Saya belum menangkap kata kunci spesifik dari pertanyaan Anda, tetapi saya siap membantu seputar:`,
      "1. **Topik & Pembimbing** — rekomendasi topik tersedia dan kuota",
      "2. **Kemampuan & Devices** — skill teknis dan spesifikasi lab yang dibutuhkan",
      "3. **Revisi & Logbook** — cek catatan revisi dosen dan kualitas logbook",
      "4. **Kebutuhan Seminar** — syarat jumlah bimbingan, dokumen, dan status seminar",
      "5. **Forecasting** — proyeksi kesiapan dan estimasi waktu penyelesaian",
      "",
      "Silakan pilih salah satu topik cepat di bawah atau ketik pertanyaan lebih spesifik.",
    ].join("\n"),
    suggestions: DEFAULT_SUGGESTIONS,
    links: [],
  };
}
