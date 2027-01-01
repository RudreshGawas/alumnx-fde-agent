import { NextResponse } from "next/server";
import { getKBChunks } from "@/agent/kb-retriever";
import { getStorageMode } from "@/lib/db";
import { getEnv } from "@/lib/env";

export const runtime = "nodejs";

export async function GET() {
  const env = getEnv();
  const chunks = await getKBChunks();
  const vectorized = chunks.filter(
    (c) => Array.isArray(c.embedding) && c.embedding.length > 0
  ).length;

  return NextResponse.json({
    status: "ok",
    model: env.GEMINI_MODEL,
    storage_mode: getStorageMode(),
    gemini_configured: Boolean(
      env.GEMINI_API_KEY && !env.GEMINI_API_KEY.includes("your_gemini")
    ),
    mcp_configured: Boolean(
      env.ALUMNX_MCP_URL && !env.ALUMNX_MCP_URL.includes("your_personal_token")
    ),
    kb_chunks_loaded: chunks.length,
    kb_chunks_vectorized: vectorized,
    mcp_security_policy: {
      allowed_tools: ["search_jobs_by_resume", "search_jobs_by_keyword"],
      blocked_tools: ["post_job"],
    },
  });
}
