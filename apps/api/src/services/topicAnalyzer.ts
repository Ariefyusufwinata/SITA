import { count, eq } from "drizzle-orm";
import { db, schema as s } from "../db";
import { callLlmChat } from "./llmClient";

export interface CrawledReference {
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

export interface SimilarInternalWork {
  id: string;
  title: string;
  kind: "THESIS" | "TOPIC";
  statusLabel: string;
  ownerOrLecturer: string;
  similarityPercent: number;
}

export interface TopicAnalysisResult {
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
    similarWorks: SimilarInternalWork[];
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

const STOPWORDS = new Set([
  // Indonesian
  "yang", "dan", "di", "ke", "dari", "pada", "untuk", "dengan", "dalam", "atau",
  "adalah", "sebagai", "oleh", "ini", "itu", "tersebut", "akan", "dapat", "bisa",
  "tidak", "belum", "sudah", "telah", "agar", "guna", "serta", "melalui", "berbasis",
  "menggunakan", "studi", "kasus", "analisis", "perancangan", "implementasi", "rancang",
  "bangun", "sistem", "aplikasi", "penelitian", "skripsi", "tesis", "topik", "riset",
  "terhadap", "secara", "antara", "lebih", "sangat", "bagi", "para", "dalam", "saat",
  // English
  "the", "and", "for", "with", "from", "that", "this", "into", "using", "based",
  "study", "case", "analysis", "design", "implementation", "system", "research",
  "approach", "method", "model", "towards", "via", "over", "under", "are", "was",
  "were", "been", "being", "have", "has", "had", "can", "could", "will", "would",
  "should", "about", "between", "through", "during", "without", "within", "new",
]);

const PROBLEM_KEYWORDS = [
  "analisis", "deteksi", "kerentanan", "serangan", "ancaman", "anomali", "kebocoran",
  "audit", "evaluasi", "risiko", "eksploitasi", "identifikasi", "investigasi", "mitigasi",
  "pencegahan", "vulnerability", "attack", "threat", "detection", "anomaly", "breach",
  "risk", "exploit", "malware", "ransomware", "phishing", "intrusion", "ddos", "xss",
  "sqli", "injection", "spoofing", "tampering", "forensic", "forensik", "insiden", "incident",
];

const METHOD_KEYWORDS = [
  "metode", "algoritma", "pendekatan", "arsitektur", "framework", "simulasi", "klasifikasi",
  "klastering", "machine learning", "deep learning", "neural", "random forest", "xgboost",
  "svm", "lstm", "cnn", "transformer", "zero trust", "blockchain", "kriptografi", "enkripsi",
  "aes", "rsa", "ecc", "ecies", "nist", "iso", "mitre", "att&ck", "osint", "siem",
  "ids", "ips", "honeypot", "yara", "sigma", "ebpf", "sandbox", "static", "dynamic",
  "hybrid", "fuzzing", "pentest", "penetration", "reverse engineering", "taint",
];

const OBJECT_KEYWORDS = [
  "iot", "internet of things", "cloud", "aws", "azure", "gcp", "jaringan", "network",
  "android", "mobile", "ios", "web", "api", "rest", "graphql", "server", "container",
  "docker", "kubernetes", "smart contract", "solidity", "database", "sql", "endpoint",
  "router", "scada", "ics", "plc", "windows", "linux", "log", "memory", "ram", "pcap",
  "traffic", "paket", "firmware", "edge", "microservices", "vpn", "dns", "tls", "ssl",
];

const EVALUATION_KEYWORDS = [
  "akurasi", "accuracy", "precision", "recall", "f1", "latensi", "latency", "throughput",
  "performa", "performance", "efektivitas", "efisiensi", "perbandingan", "komparasi",
  "benchmark", "pengujian", "validasi", "skenario", "dataset", "cicids", "unsw",
  "nsl-kdd", "virustotal", "true positive", "false positive", "roc", "auc", "metrik",
  "eksperimen", "overhead", "cpu", "memori",
];

function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenize(text: string, removeStopwords = true): string[] {
  const norm = normalizeText(text);
  if (!norm) return [];
  return norm
    .split(" ")
    .filter((w) => w.length >= 2 && (!removeStopwords || !STOPWORDS.has(w)));
}

function makeBigrams(tokens: string[]): string[] {
  const res: string[] = [];
  for (let i = 0; i < tokens.length - 1; i++) {
    res.push(`${tokens[i]}_${tokens[i + 1]}`);
  }
  return res;
}

function jaccardSimilarity(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function computeTextSimilarity(textA: string, textB: string): number {
  const tokensA = tokenize(textA, true);
  const tokensB = tokenize(textB, true);
  if (tokensA.length === 0 || tokensB.length === 0) return 0;
  const unigram = jaccardSimilarity(tokensA, tokensB);
  const bigram = jaccardSimilarity(makeBigrams(tokensA), makeBigrams(tokensB));
  return Math.min(1, unigram * 0.7 + bigram * 0.3);
}

function hasAnySignal(normalizedFullText: string, keywords: string[]): boolean {
  return keywords.some((kw) => normalizedFullText.includes(kw));
}

function buildCrawlerQuery(title: string, focusArea: string): string {
  const titleTokens = tokenize(title, true);
  const focusTokens = tokenize(focusArea, true);
  const combined: string[] = [];
  for (const t of [...titleTokens, ...focusTokens]) {
    if (!combined.includes(t)) combined.push(t);
    if (combined.length >= 7) break;
  }
  if (combined.length === 0) {
    return title.trim().slice(0, 80);
  }
  return combined.join(" ");
}

function formatCitation(
  authors: string[],
  year: number | null,
  title: string,
  venue: string | null,
  doi: string | null,
  url: string
): string {
  const authorPart =
    authors.length === 0
      ? "Anon."
      : authors.length === 1
        ? authors[0]!
        : authors.length === 2
          ? `${authors[0]} & ${authors[1]}`
          : `${authors[0]} et al.`;
  const yearPart = year ? `(${year})` : "(n.d.)";
  const venuePart = venue ? ` ${venue}.` : "";
  const linkPart = doi ? ` https://doi.org/${doi}` : ` ${url}`;
  return `${authorPart} ${yearPart}. ${title}.${venuePart}${linkPart}`;
}

async function crawlOpenAlex(query: string): Promise<{ ok: boolean; items: CrawledReference[]; note?: string }> {
  try {
    const url = `https://api.openalex.org/works?search=${encodeURIComponent(query)}&per-page=25&sort=relevance_score:desc`;
    const res = await fetch(url, {
      headers: {
        "User-Agent": "SITA-Academic-Analyzer/1.0 (mailto:admin@sita.local)",
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { ok: false, items: [], note: `HTTP ${res.status}` };
    const data = (await res.json()) as {
      results?: Array<{
        id?: string;
        doi?: string | null;
        title?: string | null;
        publication_year?: number | null;
        cited_by_count?: number | null;
        authorships?: Array<{ author?: { display_name?: string } }>;
        primary_location?: {
          landing_page_url?: string | null;
          source?: { display_name?: string | null } | null;
        } | null;
        open_access?: { oa_url?: string | null } | null;
      }>;
    };

    const items: CrawledReference[] = [];
    for (const w of data.results ?? []) {
      const title = w.title?.trim();
      if (!title) continue;
      const doiClean = w.doi ? w.doi.replace(/^https?:\/\/doi\.org\//i, "").trim() : null;
      const refUrl =
        (doiClean ? `https://doi.org/${doiClean}` : null) ??
        w.open_access?.oa_url ??
        w.primary_location?.landing_page_url ??
        w.id ??
        "";
      if (!refUrl) continue;
      const authors = (w.authorships ?? [])
        .map((a) => a.author?.display_name?.trim())
        .filter((n): n is string => Boolean(n))
        .slice(0, 4);
      const year = w.publication_year ?? null;
      const venue = w.primary_location?.source?.display_name?.trim() ?? null;
      items.push({
        title,
        authors,
        year,
        venue,
        doi: doiClean,
        url: refUrl,
        citedByCount: w.cited_by_count ?? null,
        source: "OpenAlex",
        citationText: formatCitation(authors, year, title, venue, doiClean, refUrl),
      });
    }
    return { ok: true, items };
  } catch (err) {
    return {
      ok: false,
      items: [],
      note: err instanceof Error ? err.message : "Request gagal",
    };
  }
}

async function crawlCrossref(query: string): Promise<{ ok: boolean; items: CrawledReference[]; note?: string }> {
  try {
    const url = `https://api.crossref.org/works?query=${encodeURIComponent(query)}&rows=25&select=DOI,title,author,published,container-title,is-referenced-by-count,URL`;
    const res = await fetch(url, {
      headers: {
        "User-Agent": "SITA-Academic-Analyzer/1.0 (mailto:admin@sita.local)",
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { ok: false, items: [], note: `HTTP ${res.status}` };
    const data = (await res.json()) as {
      message?: {
        items?: Array<{
          DOI?: string;
          title?: string[];
          author?: Array<{ given?: string; family?: string }>;
          published?: { "date-parts"?: number[][] };
          "container-title"?: string[];
          "is-referenced-by-count"?: number;
          URL?: string;
        }>;
      };
    };

    const items: CrawledReference[] = [];
    for (const w of data.message?.items ?? []) {
      const title = w.title?.[0]?.replace(/\s+/g, " ").trim();
      if (!title) continue;
      const doiClean = w.DOI?.trim() ?? null;
      const refUrl = doiClean ? `https://doi.org/${doiClean}` : w.URL ?? "";
      if (!refUrl) continue;
      const authors = (w.author ?? [])
        .map((a) => [a.given, a.family].filter(Boolean).join(" ").trim())
        .filter(Boolean)
        .slice(0, 4);
      const year = w.published?.["date-parts"]?.[0]?.[0] ?? null;
      const venue = w["container-title"]?.[0]?.trim() ?? null;
      items.push({
        title,
        authors,
        year,
        venue,
        doi: doiClean,
        url: refUrl,
        citedByCount: w["is-referenced-by-count"] ?? null,
        source: "Crossref",
        citationText: formatCitation(authors, year, title, venue, doiClean, refUrl),
      });
    }
    return { ok: true, items };
  } catch (err) {
    return {
      ok: false,
      items: [],
      note: err instanceof Error ? err.message : "Request gagal",
    };
  }
}

function extractXmlTag(block: string, tag: string): string | null {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i");
  const m = block.match(re);
  return m?.[1]?.replace(/\s+/g, " ").trim() ?? null;
}

async function crawlArxiv(query: string): Promise<{ ok: boolean; items: CrawledReference[]; note?: string }> {
  try {
    const terms = query
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 5)
      .map((t) => `all:${t}`)
      .join("+AND+");
    if (!terms) return { ok: true, items: [] };
    const url = `https://export.arxiv.org/api/query?search_query=${terms}&start=0&max_results=20&sortBy=relevance&sortOrder=descending`;
    const res = await fetch(url, {
      headers: { "User-Agent": "SITA-Academic-Analyzer/1.0" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { ok: false, items: [], note: `HTTP ${res.status}` };
    const xml = await res.text();
    const entries = xml.match(/<entry>[\s\S]*?<\/entry>/gi) ?? [];
    const items: CrawledReference[] = [];
    for (const entry of entries) {
      const title = extractXmlTag(entry, "title");
      const idUrl = extractXmlTag(entry, "id");
      if (!title || !idUrl) continue;
      const published = extractXmlTag(entry, "published");
      const yearMatch = published?.match(/^(\d{4})/);
      const year = yearMatch ? Number(yearMatch[1]) : null;
      const authorMatches = [...entry.matchAll(/<author>\s*<name>([^<]+)<\/name>\s*<\/author>/gi)];
      const authors = authorMatches.map((m) => m[1]!.trim()).slice(0, 4);
      const refUrl = idUrl.replace(/^http:\/\//i, "https://");
      items.push({
        title,
        authors,
        year,
        venue: "arXiv Preprint",
        doi: null,
        url: refUrl,
        citedByCount: null,
        source: "arXiv",
        citationText: formatCitation(authors, year, title, "arXiv Preprint", null, refUrl),
      });
    }
    return { ok: true, items };
  } catch (err) {
    return {
      ok: false,
      items: [],
      note: err instanceof Error ? err.message : "Request gagal",
    };
  }
}

async function crawlScholarlyReferences(query: string) {
  const [oa, cr, ax] = await Promise.all([
    crawlOpenAlex(query),
    crawlCrossref(query),
    crawlArxiv(query),
  ]);

  const sources: TopicAnalysisResult["crawler"]["sources"] = [
    { name: "OpenAlex", ok: oa.ok, count: oa.items.length, note: oa.note },
    { name: "Crossref", ok: cr.ok, count: cr.items.length, note: cr.note },
    { name: "arXiv", ok: ax.ok, count: ax.items.length, note: ax.note },
  ];

  // Deduplicate by DOI first, then normalized title
  const seenDois = new Set<string>();
  const seenTitles = new Set<string>();
  const merged: CrawledReference[] = [];

  for (const item of [...oa.items, ...cr.items, ...ax.items]) {
    const doiKey = item.doi?.toLowerCase();
    const titleKey = normalizeText(item.title);
    if (doiKey && seenDois.has(doiKey)) continue;
    if (seenTitles.has(titleKey)) continue;
    if (doiKey) seenDois.add(doiKey);
    seenTitles.add(titleKey);
    merged.push(item);
  }

  const okCount = sources.filter((s) => s.ok).length;
  const status: TopicAnalysisResult["crawler"]["status"] =
    okCount === 0 ? "OFFLINE" : okCount === sources.length ? "OK" : "PARTIAL";

  return {
    status,
    queryUsed: query,
    sources,
    references: merged,
  };
}

export interface AnalyzeTopicInput {
  topicId?: string | null;
  title: string;
  description: string;
  focusArea: string;
  lecturerId?: string | null;
  topicQuotaRemaining?: number | null;
  useAi?: boolean;
}

export async function analyzeTopic(input: AnalyzeTopicInput): Promise<TopicAnalysisResult> {
  const fullText = `${input.title} ${input.description} ${input.focusArea}`;
  const normalizedFull = normalizeText(fullText);

  // 1. Structure & completeness check
  const titleWords = input.title.trim().split(/\s+/).filter(Boolean).length;
  const descWords = input.description.trim().split(/\s+/).filter(Boolean).length;

  const hasProblemSignal = hasAnySignal(normalizedFull, PROBLEM_KEYWORDS);
  const hasMethodSignal = hasAnySignal(normalizedFull, METHOD_KEYWORDS);
  const hasObjectSignal = hasAnySignal(normalizedFull, OBJECT_KEYWORDS);
  const hasEvaluationSignal = hasAnySignal(normalizedFull, EVALUATION_KEYWORDS);

  let structureScore = 0;
  if (titleWords >= 5 && titleWords <= 24) structureScore += 10;
  else if (titleWords >= 3) structureScore += 5;

  if (descWords >= 25) structureScore += 10;
  else if (descWords >= 10) structureScore += 5;

  if (hasProblemSignal) structureScore += 5;
  if (hasMethodSignal) structureScore += 5;
  if (hasObjectSignal) structureScore += 5;
  if (hasEvaluationSignal) structureScore += 5;

  // 2. Internal DB similarity check + Lecturer expertise & quota check
  const [thesesRows, topicsRows, lecturerRow] = await Promise.all([
    db.query.thesisProjects.findMany({
      with: { student: { with: { user: true } } },
    }),
    db.query.researchTopics.findMany({
      with: { lecturer: { with: { user: true } } },
    }),
    input.lecturerId
      ? db.query.lecturers.findFirst({
          where: eq(s.lecturers.id, input.lecturerId),
          with: { user: true },
        })
      : Promise.resolve(undefined),
  ]);

  let supervisorQuotaRemaining: number | null = null;
  if (lecturerRow) {
    const [activeCountRow] = await db
      .select({ value: count() })
      .from(s.supervisorAssignments)
      .where(eq(s.supervisorAssignments.lecturerId, lecturerRow.id));
    // Recompute accurately for active = true
    const activeAssignments = await db.query.supervisorAssignments.findMany({
      where: (sa, { and, eq: eqFn }) => and(eqFn(sa.lecturerId, lecturerRow.id), eqFn(sa.active, true)),
    });
    const activeTotal = activeAssignments.length || Number(activeCountRow?.value ?? 0);
    supervisorQuotaRemaining = Math.max(0, lecturerRow.quota - activeTotal);
  }

  const candidateText = `${input.title} ${input.description} ${input.focusArea}`;
  const similarList: SimilarInternalWork[] = [];

  for (const th of thesesRows) {
    if (th.status === "NONAKTIF") continue;
    const sim = Math.round(computeTextSimilarity(candidateText, th.title) * 100);
    if (sim >= 15) {
      similarList.push({
        id: th.id,
        title: th.title,
        kind: "THESIS",
        statusLabel: `${th.stage} (${th.status})`,
        ownerOrLecturer: th.student.user.name,
        similarityPercent: sim,
      });
    }
  }

  for (const tp of topicsRows) {
    if (input.topicId && tp.id === input.topicId) continue;
    const sim = Math.round(computeTextSimilarity(candidateText, `${tp.title} ${tp.description} ${tp.focusArea}`) * 100);
    if (sim >= 18) {
      similarList.push({
        id: tp.id,
        title: tp.title,
        kind: "TOPIC",
        statusLabel: tp.status,
        ownerOrLecturer: tp.lecturer.user.name,
        similarityPercent: sim,
      });
    }
  }

  similarList.sort((a, b) => b.similarityPercent - a.similarityPercent);
  const topSimilar = similarList.slice(0, 3);
  const maxSimilarityPercent = topSimilar[0]?.similarityPercent ?? 0;

  const uniquenessLabel: TopicAnalysisResult["uniqueness"]["uniquenessLabel"] =
    maxSimilarityPercent >= 60
      ? "Perlu Diferensiasi"
      : maxSimilarityPercent >= 35
        ? "Cukup Unik"
        : "Sangat Unik";

  const uniquenessScore =
    maxSimilarityPercent >= 70
      ? 6
      : maxSimilarityPercent >= 50
        ? 14
        : maxSimilarityPercent >= 30
          ? 20
          : 25;

  // 3. Supervisor expertise match
  const expertiseText = lecturerRow?.expertise ?? "";
  const subjectTokens = new Set(tokenize(`${input.focusArea} ${input.title} ${input.description}`, true));
  const expertiseTokens = tokenize(expertiseText, true);
  const matchedKeywords: string[] = [];
  for (const et of expertiseTokens) {
    if (subjectTokens.has(et) && !matchedKeywords.includes(et)) {
      matchedKeywords.push(et);
    }
  }
  const focusNormalized = normalizeText(input.focusArea);
  const expertiseNormalized = normalizeText(expertiseText);
  const directFocusMatch =
    Boolean(focusNormalized) && Boolean(expertiseNormalized) && expertiseNormalized.includes(focusNormalized);

  const expertiseMatchPercent =
    !lecturerRow || !expertiseText
      ? 50
      : directFocusMatch
        ? Math.max(85, Math.min(100, 75 + matchedKeywords.length * 8))
        : expertiseTokens.length === 0
          ? 50
          : Math.min(100, Math.round((matchedKeywords.length / Math.min(4, expertiseTokens.length)) * 100));

  const isQuotaAvailable =
    input.topicQuotaRemaining !== undefined && input.topicQuotaRemaining !== null
      ? input.topicQuotaRemaining > 0 && (supervisorQuotaRemaining === null || supervisorQuotaRemaining > 0)
      : supervisorQuotaRemaining !== null
        ? supervisorQuotaRemaining > 0
        : null;

  const { requiredSkills, requiredDevices } = inferRequirements(normalizedFull);

  let supervisorFitScore = 10;
  if (lecturerRow) {
    supervisorFitScore = Math.round((expertiseMatchPercent / 100) * 14);
    if (isQuotaAvailable === true) supervisorFitScore += 6;
    else if (isQuotaAvailable === null) supervisorFitScore += 3;
  }

  // 4. Crawl live scholarly references
  const crawlerQuery = buildCrawlerQuery(input.title, input.focusArea);
  const crawler = await crawlScholarlyReferences(crawlerQuery);

  let literatureScore = 0;
  if (crawler.status === "OFFLINE") {
    // Do not penalize offline environments harshly; give neutral baseline
    literatureScore = 9;
  } else if (crawler.references.length >= 5) {
    literatureScore = 15;
  } else if (crawler.references.length >= 2) {
    literatureScore = 11;
  } else if (crawler.references.length === 1) {
    literatureScore = 7;
  } else {
    literatureScore = 4;
  }

  const readinessScore = Math.min(
    100,
    Math.max(0, structureScore + uniquenessScore + supervisorFitScore + literatureScore)
  );

  const readinessLabel: TopicAnalysisResult["readinessLabel"] =
    readinessScore >= 75
      ? "Siap Diajukan"
      : readinessScore >= 55
        ? "Layak dengan Catatan"
        : "Perlu Penyempurnaan";

  // 5. Generate concrete strengths, gaps, and recommendations
  const strengths: string[] = [];
  const gaps: string[] = [];
  const recommendations: string[] = [];

  if (hasProblemSignal) strengths.push("Masalah atau ancaman keamanan yang diteliti sudah terlihat jelas.");
  else {
    gaps.push("Rumusan masalah atau celah keamanan (problem statement) belum eksplisit.");
    recommendations.push("Tambahkan fokus masalah spesifik, misalnya jenis serangan, kerentanan, atau celah forensik yang diangkat.");
  }

  if (hasMethodSignal) strengths.push("Metode, algoritma, atau kerangka kerja riset sudah disebutkan.");
  else {
    gaps.push("Metode atau pendekatan teknis penyelesaian belum tercantum.");
    recommendations.push("Cantumkan metode/teknik utama (mis. Machine Learning, NIST/MITRE, analisis statis/dinamis, atau kriptografi).");
  }

  if (hasObjectSignal) strengths.push("Objek atau domain target penelitian terdefinisi dengan baik.");
  else {
    gaps.push("Objek/platform target (mis. IoT, Cloud, Android, API, Log Server) belum spesifik.");
    recommendations.push("Tentukan lingkungan atau objek uji agar ruang lingkup tesis tetap terukur.");
  }

  if (hasEvaluationSignal) strengths.push("Indikator evaluasi atau metrik pengujian sudah direncanakan.");
  else {
    gaps.push("Parameter evaluasi atau metrik keberhasilan belum disebutkan dalam deskripsi.");
    recommendations.push("Tambahkan rencana evaluasi (mis. akurasi, precision/recall, latensi, atau perbandingan skenario uji).");
  }

  if (descWords < 20) {
    gaps.push(`Deskripsi masih terlalu singkat (${descWords} kata).`);
    recommendations.push("Perluas deskripsi minimal 25–40 kata mencakup latar belakang, metode, dan target keluaran.");
  }

  if (maxSimilarityPercent >= 60 && topSimilar[0]) {
    gaps.push(`Kemiripan tinggi (${maxSimilarityPercent}%) dengan "${topSimilar[0].title}".`);
    recommendations.push("Perjelas kebaruan (novelty), dataset, atau pembeda metode dibanding topik/tesis yang sudah ada.");
  } else if (maxSimilarityPercent < 35) {
    strengths.push("Tingkat kemiripan internal rendah — topik memiliki kebaruan yang baik di prodi.");
  }

  if (lecturerRow) {
    if (expertiseMatchPercent >= 70) {
      strengths.push(`Selaras dengan bidang keahlian pembimbing (${lecturerRow.user.name}).`);
    } else if (lecturerRow.expertise) {
      gaps.push(`Keterkaitan kata kunci dengan keahlian pembimbing (${lecturerRow.expertise}) masih minim.`);
      recommendations.push("Diskusikan penyelarasan fokus riset dengan bidang keahlian calon dosen pembimbing.");
    }
    if (isQuotaAvailable === false) {
      gaps.push("Kuota topik atau kuota bimbingan dosen saat ini penuh.");
      recommendations.push("Pilih topik lain yang masih tersedia atau ajukan topik mandiri ke dosen dengan kuota kosong.");
    }
  }

  if (crawler.status === "OFFLINE") {
    gaps.push("Crawler referensi eksternal sedang offline/timeout; hasil berdasarkan analisa lokal database.");
  } else if (crawler.references.length > 0) {
    strengths.push(`Ditemukan ${crawler.references.length} referensi ilmiah terverifikasi dari ${crawler.sources.filter((s) => s.count > 0).map((s) => s.name).join(", ")}.`);
  } else {
    gaps.push("Referensi ilmiah otomatis belum menemukan kecocokan persis dengan kata kunci judul.");
    recommendations.push("Gunakan istilah teknis bahasa Inggris yang umum di literatur keamanan siber agar pencarian referensi lebih kaya.");
  }

  let aiReview: TopicAnalysisResult["aiReview"] = null;
  if (input.useAi) {
    const refList = crawler.references
      .slice(0, 4)
      .map((r, i) => `${i + 1}. ${r.title} (${r.year ?? "n.d."}) ${r.doi ? `DOI:${r.doi}` : r.url}`)
      .join("\n");

    const llmRes = await callLlmChat(
      [
        {
          role: "system",
          content:
            "Anda adalah pembimbing akademik Magister Cybersecurity & Forensics. Berikan ulasan kritis yang ringkas, terstruktur, dan praktis dalam bahasa Indonesia berdasarkan hasil analisa rule-based dan referensi crawler yang diberikan. Jangan mengarang DOI atau referensi baru di luar daftar.",
        },
        {
          role: "user",
          content: [
            `Judul Topik: ${input.title}`,
            `Bidang: ${input.focusArea || "Umum"}`,
            `Deskripsi: ${input.description || "(belum diisi)"}`,
            `Skor Rule-Based: ${readinessScore}/100 (${readinessLabel})`,
            `Kemiripan Internal Maksimal: ${maxSimilarityPercent}%`,
            `Catatan Gap: ${gaps.join("; ") || "Tidak ada"}`,
            `Referensi Terverifikasi:\n${refList || "(tidak tersedia)"}`,
            "",
            "Berikan 3 poin singkat:",
            "1) Penajaman Rumusan Masalah & Novelty",
            "2) Rekomendasi Metode, Dataset, & Skenario Uji Konkret",
            "3) Cara Memanfaatkan Referensi di Atas sebagai State of the Art",
          ].join("\n"),
        },
      ],
      { maxTokens: 700, temperature: 0.35 }
    );

    aiReview = llmRes.ok
      ? { enabled: true, model: llmRes.model, summary: llmRes.content }
      : {
          enabled: false,
          model: llmRes.model,
          summary: "",
          error: llmRes.error ?? "AI tidak tersedia saat ini",
        };
  }

  return {
    analyzedAt: new Date().toISOString(),
    subject: {
      topicId: input.topicId ?? null,
      title: input.title,
      focusArea: input.focusArea || "Umum",
      lecturerName: lecturerRow?.user.name ?? null,
      lecturerExpertise: lecturerRow?.expertise ?? null,
    },
    readinessScore,
    readinessLabel,
    scoreBreakdown: {
      structureScore,
      uniquenessScore,
      supervisorFitScore,
      literatureScore,
    },
    structureAudit: {
      hasProblemSignal,
      hasMethodSignal,
      hasObjectSignal,
      hasEvaluationSignal,
      titleWordCount: titleWords,
      descriptionWordCount: descWords,
    },
    supervisorFit: {
      expertiseMatchPercent,
      matchedKeywords,
      topicQuotaRemaining: input.topicQuotaRemaining ?? null,
      supervisorQuotaRemaining,
      isQuotaAvailable,
    },
    uniqueness: {
      maxSimilarityPercent,
      uniquenessLabel,
      similarWorks: topSimilar,
    },
    strengths,
    gaps,
    recommendations,
    requiredSkills,
    requiredDevices,
    aiReview,
    crawler,
  };
}

export function inferRequirements(normalizedFull: string): {
  requiredSkills: string[];
  requiredDevices: Array<{ name: string; spec: string; reason: string }>;
} {
  const skills = new Set<string>();
  const devices = new Map<string, { name: string; spec: string; reason: string }>();

  const addDevice = (name: string, spec: string, reason: string) => {
    if (!devices.has(name)) devices.set(name, { name, spec, reason });
  };

  if (/\b(malware|ransomware|fileless|memory|ram|volatility|reverse|sandbox|yara|ebpf|proc|ptrace)\b/.test(normalizedFull)) {
    skills.add("Malware Analysis (Static & Dynamic Analysis)");
    skills.add("Memory & OS Forensics (Volatility / eBPF / YARA)");
    addDevice(
      "Workstation / Laptop Lab",
      "CPU 6+ Core, RAM min. 16–32 GB, SSD 512 GB",
      "Menjalankan VM sandbox terisolasi dan memproses dump memori berukuran besar tanpa bottleneck."
    );
    addDevice(
      "Hypervisor & Sandbox Terisolasi",
      "VMware / VirtualBox / QEMU-KVM (Host-Only Network)",
      "Eksekusi sampel malware/ransomware dan observasi perilaku sistem secara aman."
    );
  }

  if (/\b(machine learning|deep learning|neural|random forest|xgboost|svm|lstm|cnn|transformer|klasifikasi|perilaku|dataset|cicids|unsw)\b/.test(normalizedFull)) {
    skills.add("Python Data Science & ML (scikit-learn / PyTorch / TensorFlow)");
    skills.add("Feature Engineering & Evaluasi Metrik (Precision, Recall, F1, ROC-AUC)");
    addDevice(
      "Compute GPU / Akselerator ML",
      "GPU NVIDIA CUDA (VRAM >= 6 GB) atau Cloud GPU (Colab/Kaggle)",
      "Mempercepat pelatihan model, ekstraksi fitur, dan validasi silang pada dataset besar."
    );
  }

  if (/\b(cloud|aws|azure|gcp|docker|kubernetes|container|microservices|serverless)\b/.test(normalizedFull)) {
    skills.add("Cloud & Container Security (Docker, Kubernetes, IAM)");
    skills.add("Runtime Monitoring & Log Telemetry (Falco / Sysdig / CloudTrail)");
    addDevice(
      "Cloud Sandbox / Cluster Container",
      "Akun Cloud Lab (AWS/GCP) atau Local k3s / Docker Engine",
      "Menjalankan workload container/cloud untuk simulasi serangan dan pengumpulan log."
    );
  }

  if (/\b(jaringan|network|ids|ips|ddos|traffic|pcap|wireshark|zeek|suricata|dns|vpn|tls|zero trust)\b/.test(normalizedFull)) {
    skills.add("Network Packet & Traffic Analysis (Wireshark / Zeek / Suricata)");
    skills.add("Konfigurasi IDS/IPS & Simulasi Lalu Lintas Jaringan");
    addDevice(
      "Virtual Network Lab / Dual-NIC Host",
      "GNS3 / EVE-NG / Mininet atau Router Lab",
      "Mensimulasikan topologi jaringan, perekaman PCAP, dan pengujian skenario serangan."
    );
  }

  if (/\b(iot|internet of things|scada|ics|plc|firmware|esp32|raspberry|mqtt|zigbee)\b/.test(normalizedFull)) {
    skills.add("IoT Protocol & Firmware Analysis (MQTT, CoAP, Binwalk)");
    skills.add("Embedded Device Testing & Network Sniffing");
    addDevice(
      "Perangkat IoT Testbed",
      "Raspberry Pi / ESP32 / Mikrotik + USB-TTL Adapter",
      "Menghasilkan trafik telemetri nyata dan menguji ketahanan protokol perangkat IoT."
    );
  }

  if (/\b(forensik|forensic|incident|log|siem|disk|android|mobile|ios|autopsy|osint)\b/.test(normalizedFull)) {
    skills.add("Digital Evidence Acquisition & Chain of Custody");
    skills.add("Log Correlation & Timeline Forensics (SIEM / Autopsy / ADB)");
    addDevice(
      "Media Storage & Target Device Uji",
      "SSD Eksternal >= 500 GB / Perangkat Uji (Android/OS Image)",
      "Menyimpan forensic image secara utuh dan melakukan akuisisi artefak digital."
    );
  }

  if (/\b(kriptografi|enkripsi|aes|rsa|ecc|ecies|blockchain|smart contract|solidity)\b/.test(normalizedFull)) {
    skills.add("Applied Cryptography & Security Proof Analysis");
    skills.add("Benchmarking Kinerja Kriptografi (Latensi, Throughput, Key Size)");
    addDevice(
      "Node Uji / Benchmark Environment",
      "CPU Multi-Core (x64/ARM) / Local Testnet (Hardhat/Ganache)",
      "Mengukur overhead komputasi, latensi enkripsi-dekripsi, dan validasi protokol."
    );
  }

  if (/\b(web|api|rest|graphql|xss|sqli|injection|pentest|owasp|burp)\b/.test(normalizedFull)) {
    skills.add("Web & API Penetration Testing (OWASP Top 10 / Burp Suite)");
    skills.add("Secure Code Review & Automated Vulnerability Scanning");
    addDevice(
      "Target App Sandbox",
      "Dockerized Web/API Target (mis. OWASP Juice Shop / Staging VM)",
      "Lingkungan uji terkontrol untuk reproduksi celah keamanan dan validasi patch."
    );
  }

  // Baseline guarantees
  if (devices.size === 0) {
    addDevice(
      "PC / Laptop Riset Utama",
      "CPU min. 4 Core, RAM min. 16 GB, SSD 256+ GB",
      "Menjalankan lingkungan pengembangan, skrip pengujian, dan penyusunan laporan tesis."
    );
    addDevice(
      "Lingkungan Virtualisasi (VM / Docker)",
      "Docker Desktop / VirtualBox / WSL2",
      "Menjaga eksperimen keamanan terisolasi dan mudah direproduksi (reproducible)."
    );
  }

  if (skills.size < 3) {
    skills.add("Metodologi Riset Keamanan Siber & Studi Literatur");
    skills.add("Pengolahan Data Eksperimen & Dokumentasi Reproducible");
  }

  return {
    requiredSkills: Array.from(skills),
    requiredDevices: Array.from(devices.values()),
  };
}
