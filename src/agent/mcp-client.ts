import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { getEnv } from "@/lib/env";
import { sanitizeErrorMessage } from "@/lib/security";
import type { RawMCPJob } from "@/types/agent";

/**
 * HARD SECURITY POLICY:
 * Only read-only job search tools are permitted.
 * `post_job` is explicitly blocked at the client code boundary so prompt injection
 * can NEVER create a real submission on the Alumnx Jobs portal.
 */
export const ALLOWED_MCP_TOOLS = new Set<string>([
  "search_jobs_by_resume",
  "search_jobs_by_keyword",
]);

export const BLOCKED_MCP_TOOLS = new Set<string>(["post_job"]);

export class MCPSecurityPolicyError extends Error {
  constructor(toolName: string) {
    super(
      `Security Policy Violation: MCP tool "${toolName}" is strictly blocked. Only read-only job search tools are allowed.`
    );
    this.name = "MCPSecurityPolicyError";
  }
}

interface DiscoveredTool {
  name: string;
  description?: string;
  inputSchema?: {
    type?: string;
    properties?: Record<string, { type?: string; description?: string }>;
    required?: string[];
  };
}

interface MCPConnection {
  client: Client;
  tools: DiscoveredTool[];
  transportType: "streamable-http" | "sse";
  close: () => Promise<void>;
}

const MCP_TIMEOUT_MS = 15_000;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`));
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function openMCPConnection(): Promise<MCPConnection> {
  const { ALUMNX_MCP_URL } = getEnv();
  if (!ALUMNX_MCP_URL || ALUMNX_MCP_URL.includes("your_personal_token")) {
    throw new Error(
      "ALUMNX_MCP_URL is not configured in environment variables."
    );
  }

  const endpoint = new URL(ALUMNX_MCP_URL);

  // Try Streamable HTTP first (MCP 2025 standard), fallback cleanly to SSE
  try {
    const client = new Client({
      name: "alumnx-fde-agent",
      version: "1.0.0",
    });
    const transport = new StreamableHTTPClientTransport(endpoint);
    await withTimeout(client.connect(transport), MCP_TIMEOUT_MS, "MCP connect");
    const listed = await withTimeout(client.listTools(), MCP_TIMEOUT_MS, "MCP listTools");
    return {
      client,
      tools: (listed.tools || []) as DiscoveredTool[],
      transportType: "streamable-http",
      close: async () => {
        try {
          await client.close();
        } catch {
          // ignore close errors
        }
      },
    };
  } catch (streamableErr) {
    try {
      const client = new Client({
        name: "alumnx-fde-agent",
        version: "1.0.0",
      });
      const transport = new SSEClientTransport(endpoint);
      await withTimeout(client.connect(transport), MCP_TIMEOUT_MS, "MCP SSE connect");
      const listed = await withTimeout(client.listTools(), MCP_TIMEOUT_MS, "MCP SSE listTools");
      return {
        client,
        tools: (listed.tools || []) as DiscoveredTool[],
        transportType: "sse",
        close: async () => {
          try {
            await client.close();
          } catch {
            // ignore close errors
          }
        },
      };
    } catch (sseErr) {
      throw new Error(
        `Could not connect to Alumnx Jobs MCP server (Streamable HTTP: ${sanitizeErrorMessage(
          streamableErr
        )} | SSE: ${sanitizeErrorMessage(sseErr)})`
      );
    }
  }
}

/**
 * Enforces hard allowlist before ANY MCP tool invocation.
 */
export function assertToolAllowed(toolName: string): void {
  if (BLOCKED_MCP_TOOLS.has(toolName) || !ALLOWED_MCP_TOOLS.has(toolName)) {
    throw new MCPSecurityPolicyError(toolName);
  }
}

function buildAdaptiveArgs(
  tool: DiscoveredTool | undefined,
  toolName: "search_jobs_by_resume" | "search_jobs_by_keyword",
  value: string,
  extraSkills?: string[]
): Record<string, unknown> {
  const props = tool?.inputSchema?.properties || {};
  const keys = Object.keys(props);

  if (keys.length === 0) {
    return toolName === "search_jobs_by_resume"
      ? { resume_text: value }
      : { keyword: value };
  }

  const args: Record<string, unknown> = {};

  if (toolName === "search_jobs_by_keyword") {
    const primaryKey =
      keys.find((k) => /keyword|query|search|term|title|role/i.test(k)) ||
      keys[0];
    args[primaryKey] = value;
    const limitKey = keys.find((k) => /topN|limit|count|max/i.test(k));
    if (limitKey && props[limitKey]?.type === "number") {
      args[limitKey] = 12;
    }
    return args;
  }

  // search_jobs_by_resume
  const resumeKey = keys.find((k) =>
    /resumeText|resume|text|content|profile|cv|summary/i.test(k)
  );
  const skillsKey = keys.find((k) => /skill/i.test(k));

  if (resumeKey) {
    args[resumeKey] = value;
  }
  if (skillsKey) {
    if (props[skillsKey]?.type === "array") {
      args[skillsKey] = extraSkills && extraSkills.length > 0 ? extraSkills : [value];
    } else {
      args[skillsKey] =
        extraSkills && extraSkills.length > 0 ? extraSkills.join(", ") : value;
    }
  }
  if (Object.keys(args).length === 0) {
    args[keys[0]] = value;
  }
  const limitKey = keys.find((k) => /topN|limit|count|max/i.test(k));
  if (limitKey && props[limitKey]?.type === "number") {
    args[limitKey] = 20;
  }
  return args;
}

/**
 * Normalizes heterogeneous MCP tool responses (JSON arrays, wrapped objects, or text blocks)
 * into clean RawMCPJob[] while strictly preserving exact portal URLs.
 */
function normalizeMCPToolOutput(
  result: unknown,
  sourceTool: "search_jobs_by_resume" | "search_jobs_by_keyword"
): RawMCPJob[] {
  const resObj = result as {
    content?: Array<{ type?: string; text?: string }>;
    structuredContent?: unknown;
  };

  let rawCandidates: unknown[] = [];

  // 1. Check structuredContent first
  if (resObj?.structuredContent) {
    rawCandidates = extractArray(resObj.structuredContent);
  }

  // 2. Parse text content items
  const textBlocks = (resObj?.content || [])
    .filter((c) => c.type === "text" && typeof c.text === "string")
    .map((c) => c.text || "");

  if (rawCandidates.length === 0) {
    for (const block of textBlocks) {
      const trimmed = block.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        const extracted = extractArray(parsed);
        if (extracted.length > 0) {
          rawCandidates.push(...extracted);
          continue;
        }
      } catch {
        // Fallback: parse markdown/text job entries if server returned plain text
        const textJobs = parsePlainTextJobs(trimmed, sourceTool);
        if (textJobs.length > 0) return textJobs;
      }
    }
  }

  const jobs: RawMCPJob[] = [];
  for (let i = 0; i < rawCandidates.length; i++) {
    const item = rawCandidates[i] as Record<string, unknown>;
    if (!item || typeof item !== "object") continue;

    const title = String(
      item.title ||
        item.job_title ||
        item.role ||
        item.position ||
        item.name ||
        ""
    ).trim();
    if (!title) continue;

    const company = String(
      item.company ||
        item.company_name ||
        item.organization ||
        item.employer ||
        "Alumnx Partner"
    ).trim();

    const location = String(
      item.location ||
        item.city ||
        item.work_mode ||
        item.remote ||
        "India / Remote"
    ).trim();

    const rawUrl = String(
      item.url ||
        item.job_url ||
        item.link ||
        item.apply_url ||
        item.apply_link ||
        item.portal_url ||
        ""
    ).trim();

    const idVal = String(item.id || item._id || item.job_id || `${sourceTool}-${i}`);
    const jobUrl = rawUrl || `https://alumnx.com/jobs`;

    const description = String(
      item.description ||
        item.summary ||
        item.snippet ||
        item.requirements ||
        item.details ||
        ""
    )
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 700);

    let skills: string[] = [];
    const rawSkills = item.skills || item.tags || item.required_skills || item.tech_stack;
    if (Array.isArray(rawSkills)) {
      skills = rawSkills.map((s) => String(s).trim()).filter(Boolean);
    } else if (typeof rawSkills === "string") {
      skills = rawSkills
        .split(/[,;|]/)
        .map((s) => s.trim())
        .filter(Boolean);
    }

    jobs.push({
      id: idVal,
      title,
      company,
      location,
      description,
      skills,
      job_url: jobUrl,
      source_tool: sourceTool,
    });
  }

  return jobs;
}

function extractArray(data: unknown): unknown[] {
  if (Array.isArray(data)) return data;
  if (data && typeof data === "object") {
    const obj = data as Record<string, unknown>;
    for (const key of ["jobs", "results", "data", "items", "matches", "listings"]) {
      if (Array.isArray(obj[key])) return obj[key] as unknown[];
    }
    if (obj.title || obj.job_title) return [obj];
  }
  return [];
}

function parsePlainTextJobs(
  text: string,
  sourceTool: "search_jobs_by_resume" | "search_jobs_by_keyword"
): RawMCPJob[] {
  const jobs: RawMCPJob[] = [];
  const urlRegex = /https?:\/\/[^\s)\]>"]+/g;
  const blocks = text
    .split(/\n{2,}|(?=^\d+\.\s)/m)
    .filter((b) => b.trim().length > 15);

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const urls = block.match(urlRegex);
    if (!urls || urls.length === 0) continue;

    const lines = block
      .split("\n")
      .map((l) => l.replace(/^[\d.*•\-\s]+/, "").replace(/\*\*/g, "").trim())
      .filter(Boolean);

    const rawHeader = lines[0] || "AI / Engineering Role";
    // Only split company when explicitly formatted with " at " or " @ " (never break "Forward Deployed Engineer - AI")
    let title = rawHeader;
    let company =
      block.match(/(?:Company|Organization):\s*([^|\n]+)/i)?.[1]?.trim() || "";
    if (!company && /\s+(?:at|@)\s+/i.test(rawHeader)) {
      const [tPart, cPart] = rawHeader.split(/\s+(?:at|@)\s+/i);
      title = tPart.trim();
      company = cPart.trim();
    }
    if (!company) {
      company = "Alumnx Jobs Partner";
    }

    const mode = block.match(/Mode:\s*([^|\n]+)/i)?.[1]?.trim() || "";
    const experience =
      block.match(/Experience:\s*([^|\n]+)/i)?.[1]?.trim() || "";
    const locMatch = block.match(
      /Location:\s*([^\n]+?)(?:\s*\|\s*Experience:|$)/i
    );
    const locationClean = (locMatch?.[1] || "India / Remote")
      .replace(/\|\s*$/g, "")
      .trim();
    const location = mode ? `${locationClean} (${mode})` : locationClean;

    const skillsMatch = block.match(/Skills:\s*([^\n]+)/i)?.[1];
    const skills = skillsMatch
      ? skillsMatch
          .split(/[,;|]/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

    const extraDesc = [
      experience ? `Experience required: ${experience}` : "",
      mode ? `Work mode: ${mode}` : "",
      block
        .replace(urlRegex, "")
        .replace(/\*\*/g, "")
        .replace(/\s+/g, " ")
        .trim(),
    ]
      .filter(Boolean)
      .join(" | ")
      .slice(0, 600);

    jobs.push({
      id: `${sourceTool}-txt-${i}`,
      title: title.slice(0, 110),
      company: company.slice(0, 80),
      location: location.slice(0, 100),
      description: extraDesc,
      skills,
      job_url: urls[0].replace(/[.,;]+$/, ""),
      source_tool: sourceTool,
    });
  }
  return jobs;
}

/**
 * Safe public MCP client facade.
 */
export async function searchJobsByKeyword(keyword: string): Promise<{
  jobs: RawMCPJob[];
  transport: string;
}> {
  assertToolAllowed("search_jobs_by_keyword");
  const conn = await openMCPConnection();
  try {
    const tool = conn.tools.find((t) => t.name === "search_jobs_by_keyword");
    const args = buildAdaptiveArgs(tool, "search_jobs_by_keyword", keyword);
    const res = await withTimeout(
      conn.client.callTool({
        name: "search_jobs_by_keyword",
        arguments: args,
      }),
      MCP_TIMEOUT_MS,
      "MCP search_jobs_by_keyword"
    );
    return {
      jobs: normalizeMCPToolOutput(res, "search_jobs_by_keyword"),
      transport: conn.transportType,
    };
  } finally {
    await conn.close();
  }
}

export async function searchJobsForResume(params: {
  resumeSummaryAndText: string;
  skills: string[];
  targetRoles: string[];
}): Promise<{
  jobs: RawMCPJob[];
  toolsCalled: string[];
  transport: string;
}> {
  assertToolAllowed("search_jobs_by_resume");
  assertToolAllowed("search_jobs_by_keyword");

  const conn = await openMCPConnection();
  try {
    const resumeTool = conn.tools.find((t) => t.name === "search_jobs_by_resume");
    const keywordTool = conn.tools.find((t) => t.name === "search_jobs_by_keyword");

    const toolsCalled: string[] = [];
    const calls: Array<Promise<RawMCPJob[]>> = [];

    // 1. Primary resume search
    if (resumeTool) {
      toolsCalled.push("search_jobs_by_resume");
      const resumeArgs = buildAdaptiveArgs(
        resumeTool,
        "search_jobs_by_resume",
        params.resumeSummaryAndText,
        params.skills
      );
      calls.push(
        conn.client
          .callTool({ name: "search_jobs_by_resume", arguments: resumeArgs })
          .then((r) => normalizeMCPToolOutput(r, "search_jobs_by_resume"))
          .catch(() => [])
      );
    }

    // 2. Parallel recall expansion with top 2 extracted target roles
    const uniqueRoles = Array.from(
      new Set(params.targetRoles.map((r) => r.trim()).filter(Boolean))
    ).slice(0, 2);

    if (keywordTool) {
      for (const role of uniqueRoles) {
        toolsCalled.push(`search_jobs_by_keyword(${role})`);
        const kwArgs = buildAdaptiveArgs(keywordTool, "search_jobs_by_keyword", role);
        calls.push(
          conn.client
            .callTool({ name: "search_jobs_by_keyword", arguments: kwArgs })
            .then((r) => normalizeMCPToolOutput(r, "search_jobs_by_keyword"))
            .catch(() => [])
        );
      }
    }

    const results = await Promise.all(calls);
    return {
      jobs: results.flat(),
      toolsCalled,
      transport: conn.transportType,
    };
  } finally {
    await conn.close();
  }
}

export async function inspectMCPConnection(): Promise<{
  connected: boolean;
  transport?: string;
  discoveredTools: string[];
  allowedTools: string[];
  blockedTools: string[];
  error?: string;
}> {
  try {
    const conn = await openMCPConnection();
    const discovered = conn.tools.map((t) => t.name);
    const transport = conn.transportType;
    await conn.close();
    return {
      connected: true,
      transport,
      discoveredTools: discovered,
      allowedTools: discovered.filter((n) => ALLOWED_MCP_TOOLS.has(n)),
      blockedTools: discovered.filter((n) => !ALLOWED_MCP_TOOLS.has(n)),
    };
  } catch (err) {
    return {
      connected: false,
      discoveredTools: [],
      allowedTools: [],
      blockedTools: ["post_job"],
      error: sanitizeErrorMessage(err),
    };
  }
}
