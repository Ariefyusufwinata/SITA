import { z } from "zod";
import { ROLE_CODES, DECISIONS } from "./enums";

export function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export const devLoginSchema = z.object({
  identifier: z.string().min(1).max(120).optional(),
  userId: z.string().uuid().optional(),
  role: z.enum(ROLE_CODES),
});

const score = z.coerce.number().int().min(1).max(5);

export const logbookInputSchema = z.object({
  lecturerId: z.string().uuid({ message: "Pilih pembimbing" }),
  sessionDate: z.string().min(1, "Tanggal wajib diisi").max(40),
  topic: z.string().trim().min(3, "Topik minimal 3 karakter").max(300, "Topik maksimal 300 karakter"),
  progress: z.string().trim().min(3, "Progres wajib diisi").max(5000, "Progres maksimal 5000 karakter"),
  challenges: z.string().max(3000, "Kendala maksimal 3000 karakter").default(""),
  nextSteps: z.string().max(3000, "Rencana tindak lanjut maksimal 3000 karakter").default(""),
  attachmentName: z.string().max(200).nullable().optional(),
  attachmentKey: z.string().max(500).nullable().optional(),
});
export type LogbookInput = z.infer<typeof logbookInputSchema>;

export const logbookSaveSchema = logbookInputSchema.extend({
  submit: z.boolean().default(false),
});

export const evaluationSchema = z
  .object({
    logbookId: z.string().uuid(),
    researchProgressScore: score,
    scheduleComplianceScore: score,
    onTimeCompletionScore: score,
    comments: z.string().max(3000, "Komentar maksimal 3000 karakter").default(""),
    decision: z.enum(DECISIONS),
  })
  .refine((v) => v.decision !== "PERLU_REVISI" || v.comments.trim().length > 0, {
    message: "Komentar wajib diisi jika memilih Perlu Revisi",
    path: ["comments"],
  });
export type EvaluationInput = z.infer<typeof evaluationSchema>;

export const topicInputSchema = z.object({
  title: z.string().trim().min(5, "Judul topik minimal 5 karakter").max(300, "Judul topik maksimal 300 karakter"),
  description: z.string().trim().min(10, "Deskripsi topik minimal 10 karakter").max(5000, "Deskripsi maksimal 5000 karakter"),
  focusArea: z.string().trim().min(3, "Bidang fokus riset wajib diisi").max(100, "Bidang fokus maksimal 100 karakter"),
  lecturerId: z.string().uuid("Pilih dosen pembimbing"),
  quota: z.coerce.number().int().min(1, "Minimal kuota 1").max(10).default(1),
  status: z.enum(["TERSEDIA", "PENUH", "DITUTUP"]).default("TERSEDIA"),
});
export type TopicInput = z.infer<typeof topicInputSchema>;

export const selectTopicSchema = z.object({
  topicId: z.string().uuid("Pilih topik yang valid"),
});
export type SelectTopicInput = z.infer<typeof selectTopicSchema>;

export const proposeTopicSchema = z.object({
  title: z.string().trim().min(5, "Judul topik minimal 5 karakter").max(300, "Judul topik maksimal 300 karakter"),
  description: z.string().trim().min(10, "Deskripsi topik minimal 10 karakter").max(5000, "Deskripsi maksimal 5000 karakter"),
  focusArea: z.string().trim().min(3, "Bidang fokus riset wajib diisi").max(100, "Bidang fokus maksimal 100 karakter"),
  lecturerId: z.string().uuid("Pilih dosen pembimbing yang dituju"),
});
export type ProposeTopicInput = z.infer<typeof proposeTopicSchema>;

export const topicDraftAnalyzeSchema = z.object({
  title: z.string().trim().min(5, "Judul topik minimal 5 karakter").max(300, "Judul topik maksimal 300 karakter"),
  description: z.string().trim().max(5000, "Deskripsi maksimal 5000 karakter").optional().default(""),
  focusArea: z.string().trim().max(100, "Bidang fokus maksimal 100 karakter").optional().default(""),
  lecturerId: z.string().uuid("Dosen pembimbing tidak valid").optional().or(z.literal("")),
  useAi: z.boolean().optional().default(false),
});

export type TopicDraftAnalyzeInput = z.infer<typeof topicDraftAnalyzeSchema>;

export const topicProposalDecisionSchema = z.object({
  decision: z.enum(["DISETUJUI", "DITOLAK"]),
});
export type TopicProposalDecisionInput = z.infer<typeof topicProposalDecisionSchema>;

export const seminarSubmissionSchema = z.object({
  proposalDocumentUrl: z
    .string()
    .trim()
    .max(2000, "Tautan dokumen terlalu panjang")
    .default("")
    .refine((v) => v === "" || isSafeHttpUrl(v), {
      message: "Tautan dokumen wajib berupa URL http:// atau https:// yang valid",
    }),
  presentationNotes: z.string().max(3000, "Catatan maksimal 3000 karakter").default(""),
});
export type SeminarSubmissionInput = z.infer<typeof seminarSubmissionSchema>;

export const seminarAssignSchema = z
  .object({
    scheduledAt: z.string().min(1, "Tanggal & waktu seminar wajib diisi").max(60),
    location: z.string().max(300, "Lokasi/tautan maksimal 300 karakter").default(""),
    examiner1Id: z.string().uuid("Pilih Dosen Penguji 1"),
    examiner2Id: z.string().uuid("Pilih Dosen Penguji 2"),
  })
  .refine((v) => v.examiner1Id !== v.examiner2Id, {
    message: "Dosen Penguji 1 dan Penguji 2 harus berbeda",
    path: ["examiner2Id"],
  });
export type SeminarAssignInput = z.infer<typeof seminarAssignSchema>;

export const seminarEvaluationSchema = z.object({
  seminarId: z.string().uuid("Pilih seminar yang valid"),
  theoryMasteryScore: score,
  methodologyScore: score,
  writingQualityScore: score,
  comments: z.string().max(3000, "Komentar maksimal 3000 karakter").default(""),
  decision: z.enum(["LULUS", "LULUS_DENGAN_REVISI", "TIDAK_LULUS"]),
});
export type SeminarEvaluationInput = z.infer<typeof seminarEvaluationSchema>;
