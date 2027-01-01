import { GoogleGenAI } from "@google/genai";
import { computeCostUsd, getEnv } from "./env";
import type { PipelineStageName, StageTelemetry } from "@/types/agent";

let cachedClient: GoogleGenAI | null = null;
let cachedSignature = "";

function getClient(): GoogleGenAI {
  const { GEMINI_API_KEY, GEMINI_BASE_URL } = getEnv();
  if (!GEMINI_API_KEY || GEMINI_API_KEY.includes("your_gemini")) {
    throw new Error(
      "GEMINI_FDE_TALENT_HUNT_KEY (or GEMINI_API_KEY) is not configured in .env.local."
    );
  }
  const sig = `${GEMINI_API_KEY}::${GEMINI_BASE_URL}`;
  if (!cachedClient || cachedSignature !== sig) {
    cachedClient = new GoogleGenAI({
      apiKey: GEMINI_API_KEY,
      httpOptions: GEMINI_BASE_URL ? { baseUrl: GEMINI_BASE_URL } : undefined,
    });
    cachedSignature = sig;
  }
  return cachedClient;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface GeminiCallOptions {
  stage: PipelineStageName;
  systemInstruction?: string;
  prompt: string;
  temperature?: number;
  maxOutputTokens?: number;
  jsonMode?: boolean;
}

export interface GeminiCallResult {
  text: string;
  telemetry: StageTelemetry;
}

/**
 * Invokes Gemini via the FDE Talent Hunt proxy (httpOptions.baseUrl) and captures exact
 * usageMetadata tokens, latency, and USD cost.
 * Handles 502 fallback (gemini-3.1-flash-lite -> gemini-3.5-flash-lite) & 429 rate-limit retry cleanly.
 */
export async function callGemini(
  options: GeminiCallOptions
): Promise<GeminiCallResult> {
  const env = getEnv();
  const client = getClient();
  const candidateModels = Array.from(
    new Set([env.GEMINI_MODEL, env.GEMINI_FALLBACK_MODEL])
  );

  // Proxy enforces 200 KB request limit and 4,096 max output tokens
  const safePrompt = options.prompt.slice(0, 120_000);
  const safeMaxOut = Math.min(options.maxOutputTokens ?? 1024, 3072);

  let lastError: unknown;

  for (const model of candidateModels) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const start = Date.now();
      try {
        const response = await client.models.generateContent({
          model,
          contents: safePrompt,
          config: {
            systemInstruction: options.systemInstruction,
            temperature: options.temperature ?? 0.2,
            maxOutputTokens: safeMaxOut,
            responseMimeType: options.jsonMode
              ? "application/json"
              : "text/plain",
          },
        });

        const latencyMs = Date.now() - start;
        const usage = response.usageMetadata;
        const inputTokens = usage?.promptTokenCount ?? 0;
        const outputTokens =
          (usage?.candidatesTokenCount ?? 0) +
          (usage?.thoughtsTokenCount ?? 0);
        const costUsd = computeCostUsd(model, inputTokens, outputTokens);

        return {
          text: (response.text || "").trim(),
          telemetry: {
            stage: options.stage,
            model_name: model,
            input_tokens: inputTokens,
            output_tokens: outputTokens,
            latency_ms: latencyMs,
            cost_usd: costUsd,
          },
        };
      } catch (err: unknown) {
        lastError = err;
        const msg = err instanceof Error ? err.message : String(err);

        // Do not retry monthly budget exhaustion or auth errors
        if (
          msg.includes("Monthly budget") ||
          msg.includes("401") ||
          msg.includes("API key not valid")
        ) {
          throw err;
        }

        // Transient 429 rate-limit (30 req/min) -> exponential backoff and retry same model
        if (msg.includes("429") && attempt < 2) {
          await sleep(attempt === 0 ? 5000 : 10000);
          continue;
        }

        // 502 upstream busy or 400 unknown model -> break inner loop to try fallback model
        if (msg.includes("502") || msg.includes("400") || msg.includes("404")) {
          break;
        }

        throw err;
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("Gemini API call failed.");
}

/**
 * Generates a single embedding via gemini-embedding-001 through the proxy.
 * Returns null gracefully on error so Hybrid RAG falls back cleanly to BM25.
 */
export async function embedText(text: string): Promise<{
  embedding: number[] | null;
  telemetry: StageTelemetry | null;
}> {
  const env = getEnv();
  if (!env.GEMINI_API_KEY || env.GEMINI_API_KEY.includes("your_gemini")) {
    return { embedding: null, telemetry: null };
  }

  const client = getClient();
  const model = env.GEMINI_EMBEDDING_MODEL;
  const start = Date.now();

  try {
    const res = await client.models.embedContent({
      model,
      contents: text,
    });

    const values = res.embeddings?.[0]?.values || null;
    if (!values || values.length === 0) {
      return { embedding: null, telemetry: null };
    }

    const latencyMs = Date.now() - start;
    const estInputTokens = Math.max(1, Math.ceil(text.length / 4));
    const costUsd = computeCostUsd(model, estInputTokens, 0);

    return {
      embedding: values,
      telemetry: {
        stage: "kb_embedding",
        model_name: model,
        input_tokens: estInputTokens,
        output_tokens: 0,
        latency_ms: latencyMs,
        cost_usd: costUsd,
      },
    };
  } catch {
    return { embedding: null, telemetry: null };
  }
}

/**
 * Batch embeds up to 100 texts in ONE single gemini-embedding-001 request.
 * Respects the 30 requests/minute proxy limit cleanly (all 16 KB chunks = 1 request!).
 */
export async function embedTextsBatch(
  texts: string[]
): Promise<Array<number[] | null>> {
  const env = getEnv();
  if (
    texts.length === 0 ||
    !env.GEMINI_API_KEY ||
    env.GEMINI_API_KEY.includes("your_gemini")
  ) {
    return texts.map(() => null);
  }

  const client = getClient();
  const model = env.GEMINI_EMBEDDING_MODEL;

  try {
    const res = await client.models.embedContent({
      model,
      contents: texts,
    });
    const list = res.embeddings || [];
    if (list.length === texts.length) {
      return list.map((e) => e.values || null);
    }
  } catch {
    // Fall back to sequential embedding if batch format differs
  }

  const out: Array<number[] | null> = [];
  for (const t of texts) {
    const r = await embedText(t);
    out.push(r.embedding);
  }
  return out;
}

export function safeParseJson<T>(raw: string, fallback: T): T {
  try {
    const cleaned = raw
      .replace(/^```json\s*/i, "")
      .replace(/^```\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();
    return JSON.parse(cleaned) as T;
  } catch {
    return fallback;
  }
}
