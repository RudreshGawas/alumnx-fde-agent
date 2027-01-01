/**
 * Server-only environment configuration.
 * NEVER import this file inside client ("use client") components.
 */

export const MODEL_PRICING_PER_1M: Record<
  string,
  { input: number; output: number }
> = {
  "gemini-3.1-flash-lite": { input: 0.25, output: 1.5 },
  "gemini-3.5-flash-lite": { input: 0.25, output: 1.5 },
  "gemini-3.6-flash": { input: 0.5, output: 3.0 },
  "gemini-4-hydrogen": { input: 1.25, output: 10.0 },
  "gemini-embedding-001": { input: 0.15, output: 0 },
};

export function getEnv() {
  const apiKey =
    process.env.GEMINI_FDE_TALENT_HUNT_KEY?.trim() ||
    process.env.GEMINI_API_KEY?.trim() ||
    "";

  return {
    GEMINI_API_KEY: apiKey,
    GEMINI_BASE_URL:
      process.env.GEMINI_BASE_URL?.trim() ||
      "https://fde-talent-hunt-geminikeys.onrender.com",
    GEMINI_MODEL: process.env.GEMINI_MODEL?.trim() || "gemini-3.1-flash-lite",
    GEMINI_FALLBACK_MODEL:
      process.env.GEMINI_FALLBACK_MODEL?.trim() || "gemini-3.5-flash-lite",
    GEMINI_EMBEDDING_MODEL:
      process.env.GEMINI_EMBEDDING_MODEL?.trim() || "gemini-embedding-001",
    ALUMNX_MCP_URL: process.env.ALUMNX_MCP_URL?.trim() || "",
    SUPABASE_URL: process.env.SUPABASE_URL?.trim() || "",
    SUPABASE_SERVICE_ROLE_KEY:
      process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || "",
    USD_TO_INR: Number(process.env.USD_TO_INR || "85") || 85,
  };
}

export function isSupabaseConfigured(): boolean {
  const env = getEnv();
  return Boolean(
    env.SUPABASE_URL &&
      env.SUPABASE_SERVICE_ROLE_KEY &&
      !env.SUPABASE_URL.includes("your-project-id")
  );
}

export function computeCostUsd(
  model: string,
  inputTokens: number,
  outputTokens: number
): number {
  const rates =
    MODEL_PRICING_PER_1M[model] ||
    MODEL_PRICING_PER_1M["gemini-3.1-flash-lite"];
  const cost =
    (inputTokens * rates.input + outputTokens * rates.output) / 1_000_000;
  return Number(cost.toFixed(8));
}
