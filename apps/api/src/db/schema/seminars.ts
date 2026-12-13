import { integer, pgTable, text, uuid, varchar } from "drizzle-orm/pg-core";
import { pk, ts } from "./_helpers";
import { thesisProjects } from "./academic";
import { lecturers, users } from "./identity";

export const seminars = pgTable("seminars", {
  id: pk(),
  thesisId: uuid("thesis_id").notNull().references(() => thesisProjects.id, { onDelete: "cascade" }),
  proposalDocumentUrl: text("proposal_document_url").notNull().default(""),
  presentationNotes: text("presentation_notes"),
  status: varchar("status", { length: 50 }).notNull().default("MENUNGGU_PENUGASAN"),
  outcome: varchar("outcome", { length: 50 }),
  scheduledAt: ts("scheduled_at"),
  location: text("location"),
  assignedBy: uuid("assigned_by").references(() => users.id),
  assignedAt: ts("assigned_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const seminarDocuments = pgTable("seminar_documents", {
  id: pk(),
  seminarId: uuid("seminar_id").notNull().references(() => seminars.id, { onDelete: "cascade" }),
  fileName: text("file_name").notNull(),
  mimeType: varchar("mime_type", { length: 150 }).notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  sha256Checksum: varchar("sha256_checksum", { length: 64 }).notNull(),
  storageType: varchar("storage_type", { length: 20 }).notNull().default("LOCAL"),
  objectKey: text("object_key").notNull(),
  uploadedBy: uuid("uploaded_by").notNull().references(() => users.id),
  uploadedAt: ts("uploaded_at").notNull().defaultNow(),
});

export const seminarExaminers = pgTable("seminar_examiners", {
  id: pk(),
  seminarId: uuid("seminar_id").notNull().references(() => seminars.id, { onDelete: "cascade" }),
  lecturerId: uuid("lecturer_id").notNull().references(() => lecturers.id),
  examinerRole: varchar("examiner_role", { length: 50 }).notNull(),
  assignedAt: ts("assigned_at").notNull().defaultNow(),
});

export const seminarEvaluations = pgTable("seminar_evaluations", {
  id: pk(),
  seminarId: uuid("seminar_id").notNull().references(() => seminars.id, { onDelete: "cascade" }),
  lecturerId: uuid("lecturer_id").notNull().references(() => lecturers.id),
  examinerRole: varchar("examiner_role", { length: 50 }).notNull(),
  theoryMasteryScore: integer("theory_mastery_score").notNull(),
  methodologyScore: integer("methodology_score").notNull(),
  writingQualityScore: integer("writing_quality_score").notNull(),
  comments: text("comments"),
  decision: varchar("decision", { length: 50 }).notNull(),
  submittedAt: ts("submitted_at").notNull().defaultNow(),
});
