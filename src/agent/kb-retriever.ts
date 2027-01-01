import { loadKBChunksFromDB } from "@/lib/db";
import { embedText } from "@/lib/gemini";
import { loadDefaultKBChunksFromDisk } from "./kb-chunker";
import type { KBChunk, KBCitation, StageTelemetry } from "@/types/agent";

let cachedChunks: KBChunk[] | null = null;
let cachedAt = 0;
const CACHE_TTL_MS = 5 * 60 * 1000;

const STOP_WORDS = new Set([
  "the", "is", "are", "was", "were", "a", "an", "and", "or", "of", "to", "in",
  "on", "for", "with", "at", "by", "from", "about", "as", "into", "this", "that",
  "it", "be", "do", "does", "did", "can", "could", "will", "would", "should",
  "what", "when", "where", "who", "how", "why", "tell", "me", "please", "i",
  "you", "we", "they", "their", "your", "my", "our", "have", "has", "had",
]);

function tokenize(text: string): string[] {
  // Preserve currency figures like 20060 / 25000, GST, MCP, RAG, FDE, dates
  const normalized = text
    .toLowerCase()
    .replace(/₹/g, " inr ")
    .replace(/(\d),(\d)/g, "$1$2")
    .replace(/[^a-z0-9+]+/g, " ");
  return normalized
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (!a || !b || a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

/**
 * Loads ~22 KB chunks (+ 768-dim vectors if seeded in Supabase) into server memory.
 * Exact search over ~22 chunks executes in <0.5 ms with zero external vector DB latency.
 */
export async function getKBChunks(forceRefresh = false): Promise<KBChunk[]> {
  if (!forceRefresh && cachedChunks && Date.now() - cachedAt < CACHE_TTL_MS) {
    return cachedChunks;
  }

  try {
    const dbChunks = await loadKBChunksFromDB();
    if (dbChunks.length > 0) {
      cachedChunks = dbChunks;
      cachedAt = Date.now();
      return cachedChunks;
    }
  } catch {
    // fall back to local markdown chunks
  }

  cachedChunks = loadDefaultKBChunksFromDisk();
  cachedAt = Date.now();
  return cachedChunks;
}

export interface HybridRetrievalResult {
  chunks: KBChunk[];
  citations: KBCitation[];
  kbContext: string;
  usedVectors: boolean;
  topScore: number;
  telemetry: StageTelemetry | null;
}

/**
 * Hybrid BM25 + Dense Vector Similarity fused with Reciprocal Rank Fusion (RRF).
 * Returns ONLY Top-K (default 4) intact table-preserving chunks (~1,600 tokens).
 * Automatically falls back to BM25-only if embeddings are unavailable.
 */
export async function retrieveKBChunks(
  query: string,
  topK: number = 4
): Promise<HybridRetrievalResult> {
  const chunks = await getKBChunks();
  const queryTokens = tokenize(query);

  // 1. Sparse BM25 scoring (boosts title/section matches + exact fees/dates)
  const docTokens = chunks.map((c) => ({
    id: c.id,
    bodyTokens: tokenize(c.content),
    titleTokens: tokenize(`${c.section_path} ${c.title}`),
  }));

  const avgDocLen =
    docTokens.reduce((sum, d) => sum + d.bodyTokens.length, 0) /
    Math.max(1, docTokens.length);
  const k1 = 1.5;
  const b = 0.75;
  const N = chunks.length;

  const df = new Map<string, number>();
  for (const d of docTokens) {
    const unique = new Set([...d.bodyTokens, ...d.titleTokens]);
    for (const term of unique) {
      df.set(term, (df.get(term) || 0) + 1);
    }
  }

  const bm25Scores = new Map<string, number>();
  for (const d of docTokens) {
    const tfBody = new Map<string, number>();
    for (const t of d.bodyTokens) tfBody.set(t, (tfBody.get(t) || 0) + 1);
    const tfTitle = new Map<string, number>();
    for (const t of d.titleTokens) tfTitle.set(t, (tfTitle.get(t) || 0) + 1);

    let score = 0;
    for (const q of queryTokens) {
      const n = df.get(q) || 0;
      if (n === 0) continue;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      const f = (tfBody.get(q) || 0) + 1.8 * (tfTitle.get(q) || 0);
      if (f === 0) continue;
      const denom = f + k1 * (1 - b + b * (d.bodyTokens.length / avgDocLen));
      score += idf * ((f * (k1 + 1)) / denom);
    }
    bm25Scores.set(d.id, score);
  }

  const bm25Ranked = [...chunks].sort(
    (a, b) => (bm25Scores.get(b.id) || 0) - (bm25Scores.get(a.id) || 0)
  );

  // 2. Dense Vector Cosine Similarity (only if chunks have precomputed embeddings)
  const hasChunkEmbeddings = chunks.some(
    (c) => Array.isArray(c.embedding) && c.embedding.length > 0
  );

  let usedVectors = false;
  let telemetry: StageTelemetry | null = null;
  const vecScores = new Map<string, number>();
  let vecRanked: KBChunk[] = [];

  if (hasChunkEmbeddings) {
    const embRes = await embedText(query);
    telemetry = embRes.telemetry;
    if (embRes.embedding) {
      usedVectors = true;
      for (const c of chunks) {
        const sim =
          c.embedding && c.embedding.length > 0
            ? cosineSimilarity(embRes.embedding, c.embedding)
            : 0;
        vecScores.set(c.id, sim);
      }
      vecRanked = [...chunks].sort(
        (a, b) => (vecScores.get(b.id) || 0) - (vecScores.get(a.id) || 0)
      );
    }
  }

  // 3. Reciprocal Rank Fusion (RRF, k = 60)
  const RRF_K = 60;
  const rrfScores = new Map<string, number>();

  bm25Ranked.forEach((chunk, idx) => {
    const raw = bm25Scores.get(chunk.id) || 0;
    const contribution = raw > 0 ? 1 / (RRF_K + idx + 1) : 0;
    rrfScores.set(chunk.id, (rrfScores.get(chunk.id) || 0) + contribution);
  });

  if (usedVectors) {
    vecRanked.forEach((chunk, idx) => {
      const sim = vecScores.get(chunk.id) || 0;
      const contribution = sim > 0.35 ? 1 / (RRF_K + idx + 1) : 0;
      rrfScores.set(chunk.id, (rrfScores.get(chunk.id) || 0) + contribution);
    });
  }

  const fused = [...chunks]
    .sort((a, b) => (rrfScores.get(b.id) || 0) - (rrfScores.get(a.id) || 0))
    .slice(0, topK);

  const topChunk = fused[0];
  const topScore = topChunk
    ? usedVectors
      ? Math.max(vecScores.get(topChunk.id) || 0, (bm25Scores.get(topChunk.id) || 0) > 2 ? 0.7 : 0)
      : Math.min(1, (bm25Scores.get(topChunk.id) || 0) / 6)
    : 0;

  const citations: KBCitation[] = fused.map((c) => ({
    chunk_id: c.id,
    section_path: c.section_path,
    title: c.title,
    snippet: c.content.replace(/^\[[^\]]+\]\n/, "").slice(0, 260) + (c.content.length > 260 ? "..." : ""),
    score: Number((rrfScores.get(c.id) || 0).toFixed(4)),
  }));

  const kbContext = fused
    .map(
      (c, i) =>
        `--- CHUNK ${i + 1} | Source: ${c.section_path} ---\n${c.content}`
    )
    .join("\n\n");

  return {
    chunks: fused,
    citations,
    kbContext,
    usedVectors,
    topScore: Number(topScore.toFixed(3)),
    telemetry,
  };
}
