import { callGemini, safeParseJson } from "@/lib/gemini";
import { JOB_RERANKER_SYSTEM_PROMPT } from "./prompts";
import type {
  RankedJobRecommendation,
  RawMCPJob,
  ResumeProfile,
  StageTelemetry,
} from "@/types/agent";

/**
 * Canonical skill alias map for deterministic skill overlap matching (zero LLM drift).
 */
const SKILL_ALIASES: Record<string, string[]> = {
  typescript: ["typescript", "ts", "full stack", "frontend", "software engineer"],
  javascript: ["javascript", "js", "ecmascript", "frontend", "full stack"],
  python: ["python", "py", "ai engineer", "ml", "backend", "automation", "data"],
  "next.js": ["next.js", "nextjs", "next js", "frontend", "full stack"],
  react: ["react", "reactjs", "react.js", "frontend", "full stack"],
  "node.js": ["node.js", "nodejs", "node js", "backend", "full stack"],
  rag: ["rag", "retrieval augmented", "retrieval-augmented", "vector search", "ai engineer", "agent", "cognitive"],
  llm: ["llm", "llms", "genai", "generative ai", "gemini", "openai", "gpt", "claude", "agentic", "agent", "ai engineer", "ai & automation", "forward deployed"],
  ai: ["ai", "artificial intelligence", "genai", "agentic", "llm", "machine learning"],
  "machine learning": ["machine learning", "ml", "deep learning", "pytorch", "tensorflow", "ai/ml"],
  postgresql: ["postgresql", "postgres", "sql", "supabase", "backend"],
  fastapi: ["fastapi", "fast api", "backend", "api"],
  docker: ["docker", "container", "kubernetes", "k8s", "devops", "cloud"],
  mcp: ["mcp", "model context protocol", "agent", "agentic", "forward deployed"],
  fde: ["forward deployed", "fde", "solutions engineer"],
};

const QUERY_STOPWORDS = new Set([
  "in",
  "on",
  "at",
  "of",
  "to",
  "by",
  "as",
  "is",
  "am",
  "or",
  "an",
  "my",
  "me",
  "for",
  "and",
  "the",
  "are",
  "from",
  "with",
  "some",
  "best",
  "good",
  "open",
  "there",
  "any",
  "role",
  "roles",
  "jobs",
  "job",
  "position",
  "positions",
  "opening",
  "openings",
  "listing",
  "listings",
  "based",
  "find",
  "show",
  "can",
  "you",
  "suggest",
  "search",
  "please",
  "looking",
  "want",
  "need",
  "get",
  "alumnx",
  "portal",
  "available",
  "current",
  "latest",
]);

function dedupeCaseInsensitive(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const clean = raw.trim();
    if (!clean || clean.length < 2) continue;
    const key = clean.toLowerCase();
    if (QUERY_STOPWORDS.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

const CITY_SYNONYMS: Array<{ canonical: string; patterns: string[] }> = [
  { canonical: "bengaluru", patterns: ["bengaluru", "bangalore", "banglore", "blr"] },
  { canonical: "hyderabad", patterns: ["hyderabad", "hyd"] },
  { canonical: "mumbai", patterns: ["mumbai", "bombay"] },
  { canonical: "pune", patterns: ["pune"] },
  { canonical: "chennai", patterns: ["chennai"] },
  { canonical: "delhi", patterns: ["delhi", "ncr", "gurgaon", "gurugram", "noida"] },
  { canonical: "remote", patterns: ["remote", "work from home", "wfh"] },
  { canonical: "hybrid", patterns: ["hybrid"] },
  { canonical: "india", patterns: ["india"] },
];

function extractExplicitLocationConstraints(query: string): Array<{ canonical: string; patterns: string[] }> {
  const lower = (query || "").toLowerCase();
  // Exclude broad "india" so city/remote filters stay strict
  return CITY_SYNONYMS.filter(
    (c) =>
      c.canonical !== "india" &&
      c.patterns.some((p) => new RegExp(`\\b${p}\\b`, "i").test(lower))
  );
}

function jobMatchesLocation(
  job: RawMCPJob,
  constraints: Array<{ canonical: string; patterns: string[] }>
): boolean {
  const hay = `${job.location} ${job.description}`.toLowerCase();
  return constraints.some((c) => c.patterns.some((p) => hay.includes(p)));
}

/**
 * Deduplicates raw MCP job candidates from resume + keyword queries.
 */
export function deduplicateMCPJobs(jobs: RawMCPJob[]): RawMCPJob[] {
  const seen = new Map<string, RawMCPJob>();
  for (const job of jobs) {
    const key =
      job.job_url && job.job_url !== "https://alumnx.com/jobs"
        ? job.job_url.toLowerCase().replace(/\/+$/, "")
        : `${job.title.toLowerCase()}|${job.company.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.set(key, job);
    }
  }
  return Array.from(seen.values());
}

function getAliasesForSkill(skill: string): string[] {
  const lower = skill.toLowerCase().trim();
  for (const [canon, aliases] of Object.entries(SKILL_ALIASES)) {
    if (canon === lower || aliases.includes(lower)) {
      return aliases;
    }
  }
  return [lower];
}

function inferCandidateYears(profile: ResumeProfile | null): number | null {
  if (!profile) return null;
  if (typeof profile.years_experience === "number" && !Number.isNaN(profile.years_experience)) {
    return profile.years_experience;
  }
  const s = (profile.seniority_level || "").toLowerCase();
  if (/fresher|student|intern/.test(s)) return 0.5;
  if (/early|junior|1-3/.test(s)) return 2;
  if (/mid|3-6/.test(s)) return 4.5;
  if (/senior|6\+/.test(s)) return 8;
  if (/lead|principal|director|vp|cxo/.test(s)) return 11;
  return null;
}

/**
 * Parses exact Alumnx MCP experience requirements (e.g. "Fresher", "3-7 yrs", "6+ yrs", "Intern").
 */
function parseJobExperienceBand(job: RawMCPJob): [number, number] | null {
  const text = `${job.title} ${job.description}`.toLowerCase();

  // Explicit range e.g. "3-7 yrs" or "2 to 5 years"
  const range = text.match(/(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)\s*(?:yrs?|years?)/i);
  if (range) {
    return [Number(range[1]), Number(range[2])];
  }

  // Open-ended e.g. "6+ yrs" or "10+ years"
  const plus = text.match(/(\d+(?:\.\d+)?)\s*\+\s*(?:yrs?|years?)/i);
  if (plus) {
    const min = Number(plus[1]);
    return [min, min + 6];
  }

  if (/\b(fresher|intern|internship|co-op|coop|entry[\s-]?level|graduate)\b/i.test(text)) {
    return [0, 1.5];
  }
  if (/\b(principal|staff|architect|head|director|lead)\b/i.test(job.title)) {
    return [6, 14];
  }
  if (/\b(senior|sr\.?)\b/i.test(job.title)) {
    return [4, 10];
  }
  if (/\b(mid[\s-]?level|founding)\b/i.test(job.title)) {
    return [2, 6];
  }
  return null;
}

interface DeterministicAnchor {
  skillsScore: number; // 0-45
  seniorityScore: number; // 0-20
  contextScore: number; // 0-10
  roleBaselineScore: number; // 0-25 (fallback if LLM unavailable)
  totalAnchor75: number; // 0-75
  matchedSkills: string[];
  missingSkills: string[];
}

/**
 * Computes 75% of the final fit score with 100% deterministic math (0% run-to-run drift):
 * - Skills Overlap (0-45)
 * - Experience / Seniority Band Alignment (0-20)
 * - Location & Work-Mode Preference Fit (0-10)
 */
export function computeDeterministicAnchor(
  job: RawMCPJob,
  profile: ResumeProfile | null,
  userQuery?: string
): DeterministicAnchor {
  const haystack = `${job.title} ${job.description} ${job.skills.join(" ")}`.toLowerCase();
  const queryLower = (userQuery || "").toLowerCase();

  // ---- 1. Skills / Query Keyword Overlap (0-45 pts) ----
  const hasResume = Boolean(profile && profile.skills.length > 0);
  const rawSkills = hasResume
    ? profile!.skills
    : dedupeCaseInsensitive(queryLower.split(/[^a-z0-9.+#]+/));

  const matched: string[] = [];
  for (const skill of rawSkills) {
    const aliases = getAliasesForSkill(skill);
    if (aliases.some((a) => haystack.includes(a))) {
      matched.push(skill);
    }
  }

  // Only compute missing skill gaps when an actual resume profile exists
  const missing = hasResume
    ? job.skills
        .filter(
          (js) =>
            js.trim().length >= 2 &&
            !rawSkills.some((cs) =>
              getAliasesForSkill(cs).some((a) => js.toLowerCase().includes(a))
            )
        )
        .slice(0, 4)
    : [];

  let skillsScore = 24;
  if (hasResume) {
    // Reward concrete overlaps smoothly (0 matches -> 16, 1 -> 25, 2 -> 32, 3 -> 38, 4+ -> 42-45)
    const count = matched.length;
    const ratio = Math.min(1, count / Math.min(5, profile!.skills.length));
    // Slight bonus if job came from Alumnx's own resume-matching engine (which inspects full job description server-side)
    const mcpResumeBonus = job.source_tool === "search_jobs_by_resume" ? 8 : 0;
    skillsScore = Math.min(45, Math.round(14 + ratio * 26 + mcpResumeBonus));
  } else {
    // Keyword search without resume: reward title + description keyword hits
    const titleLower = job.title.toLowerCase();
    let hits = 0;
    for (const token of rawSkills) {
      const aliases = getAliasesForSkill(token);
      if (aliases.some((a) => titleLower.includes(a))) hits += 2;
      else if (aliases.some((a) => haystack.includes(a))) hits += 1;
    }
    skillsScore = Math.min(45, Math.max(18, 20 + hits * 6));
  }

  // ---- 2. Seniority / Experience Band Alignment (0-20 pts) ----
  const candYears = inferCandidateYears(profile);
  const jobBand = parseJobExperienceBand(job);
  const queryHasExplicitSeniority =
    /\b(intern|internship|fresher|entry[\s-]?level|senior|lead|architect|principal)\b/i.test(
      queryLower
    );
  let seniorityScore = hasResume ? 14 : 0;

  if (candYears !== null && jobBand !== null) {
    const [minY, maxY] = jobBand;
    if (candYears >= minY && candYears <= maxY) {
      seniorityScore = 20;
    } else {
      const dist = candYears < minY ? minY - candYears : candYears - maxY;
      if (dist <= 1.5) seniorityScore = 16;
      else if (dist <= 3) seniorityScore = 10;
      else if (dist <= 5) seniorityScore = 6;
      else seniorityScore = 3;
    }
  } else if (!hasResume && queryHasExplicitSeniority && jobBand !== null) {
    if (/intern|fresher|entry/i.test(queryLower)) {
      seniorityScore = jobBand[0] <= 1 ? 20 : 6;
    } else if (/senior|lead|architect|principal/i.test(queryLower)) {
      seniorityScore = jobBand[0] >= 4 ? 20 : 8;
    }
  }

  // ---- 3. Location & Work-Mode Context (0-10 pts) ----
  const jobLocLower = `${job.location} ${job.description}`.toLowerCase();
  const requestedCities = CITY_SYNONYMS.filter((c) =>
    c.patterns.some((p) => queryLower.includes(p))
  );

  let contextScore = 7;
  if (requestedCities.length > 0) {
    const matchedCity = requestedCities.some((c) =>
      c.patterns.some((p) => jobLocLower.includes(p))
    );
    if (matchedCity) {
      contextScore = 10;
    } else if (jobLocLower.includes("remote") || jobLocLower.includes("india")) {
      contextScore = 6;
    } else {
      contextScore = 2;
    }
  } else {
    if (jobLocLower.includes("remote") || jobLocLower.includes("hybrid")) {
      contextScore = 9;
    } else if (jobLocLower.includes("india")) {
      contextScore = 8;
    }
  }

  // Deterministic role baseline (used only for pre-filter & fallback)
  const targetTerms = [
    ...(profile?.target_roles || []),
    ...(userQuery ? [userQuery] : []),
  ]
    .join(" ")
    .toLowerCase();
  const titleWords = job.title
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 2);
  const titleOverlap = titleWords.filter((w) => targetTerms.includes(w)).length;
  const roleBaselineScore = Math.min(25, Math.max(10, 12 + titleOverlap * 4));

  return {
    skillsScore,
    seniorityScore,
    contextScore,
    roleBaselineScore,
    totalAnchor75: skillsScore + seniorityScore + contextScore,
    matchedSkills: matched.slice(0, 6),
    missingSkills: missing,
  };
}

interface SemanticEvalLLMResponse {
  chat_intro?: string;
  evaluations?: Array<{
    input_index: number;
    role_score: number;
    matched_skills?: string[];
    missing_skills?: string[];
    rationale?: string;
  }>;
}

/**
 * Stage 2C: Production Hybrid Deterministic-Anchored Job Reranker.
 * - 75% of the score (Skills 45 + Seniority Band 20 + Location/Mode 10) is 100% deterministic math.
 * - 25% (Semantic Role Fit) + 1-line rationale + chat_intro run on gemini-3.1-flash-lite at temperature=0.
 * Eliminates run-to-run rank jitter while preserving rich explainability and exact MCP portal URLs.
 */
export async function rerankMCPJobs(params: {
  rawJobs: RawMCPJob[];
  profile: ResumeProfile | null;
  userQuery?: string;
  maxResults?: number;
}): Promise<{
  rankedJobs: RankedJobRecommendation[];
  chatIntro: string;
  telemetry: StageTelemetry | null;
}> {
  const maxResults = params.maxResults ?? 5;
  const deduped = deduplicateMCPJobs(params.rawJobs);
  if (deduped.length === 0) {
    return { rankedJobs: [], chatIntro: "", telemetry: null };
  }

  // Enforce explicit city/work-mode preference (e.g. "Bengaluru", "Hyderabad", "Remote") BEFORE ranking
  const explicitLocations = extractExplicitLocationConstraints(params.userQuery || "");
  let workingPool = deduped;
  let locationFallbackNote = "";
  if (explicitLocations.length > 0) {
    const exactLocMatches = deduped.filter((j) =>
      jobMatchesLocation(j, explicitLocations)
    );
    if (exactLocMatches.length > 0) {
      workingPool = exactLocMatches;
    } else {
      const locNames = explicitLocations
        .map((c) => c.canonical.charAt(0).toUpperCase() + c.canonical.slice(1))
        .join(" / ");
      locationFallbackNote = `I didn't find exact **${locNames}** openings right now, so here are the closest matching India/Remote roles on Alumnx Jobs:\n\n`;
    }
  }

  // Deterministic pre-scoring & stable tie-break by job_url
  const anchored = workingPool
    .map((job) => ({
      job,
      anchor: computeDeterministicAnchor(job, params.profile, params.userQuery),
    }))
    .sort((a, b) => {
      const diff =
        b.anchor.totalAnchor75 +
        b.anchor.roleBaselineScore -
        (a.anchor.totalAnchor75 + a.anchor.roleBaselineScore);
      if (diff !== 0) return diff;
      return a.job.job_url.localeCompare(b.job.job_url);
    })
    .slice(0, 12);

  const candidatePayload = anchored.map((entry, idx) => ({
    input_index: idx,
    title: entry.job.title,
    company: entry.job.company,
    location: entry.job.location,
    description: entry.job.description.slice(0, 280),
    deterministic_scores: {
      skills_of_45: entry.anchor.skillsScore,
      seniority_of_20: entry.anchor.seniorityScore,
      context_of_10: entry.anchor.contextScore,
      matched_skills: entry.anchor.matchedSkills,
    },
    job_url: entry.job.job_url,
    source_tool: entry.job.source_tool,
  }));

  const hasResume = Boolean(params.profile && params.profile.skills.length > 0);
  const profileSummary = hasResume
    ? {
        mode: "RESUME_MATCH",
        skills: params.profile!.skills,
        years_experience: params.profile!.years_experience,
        seniority_level: params.profile!.seniority_level,
        primary_domain: params.profile!.primary_domain,
        target_roles: params.profile!.target_roles,
      }
    : {
        mode: "KEYWORD_SEARCH_ONLY (NO RESUME UPLOADED)",
        search_intent: params.userQuery || "AI / Software roles",
        strict_note:
          "The user has NOT uploaded a resume yet. Score strictly on query/title/location relevance. MUST return missing_skills: [] (NEVER invent personal skill gaps). Do NOT claim to know their experience or career goals. In chat_intro, state that results are ranked by keyword relevance and invite them to attach their PDF/DOCX resume via 📎 for personalized fit & skill-gap scoring.",
      };

  try {
    const res = await callGemini({
      stage: "job_reranker",
      systemInstruction: JOB_RERANKER_SYSTEM_PROMPT,
      prompt: `Candidate Profile:\n${JSON.stringify(profileSummary, null, 2)}\n\nUser Query / Preference: ${
        params.userQuery || "Recommend the best matching roles from my resume."
      }\n\nCandidate Jobs (with pre-computed deterministic anchors):\n${JSON.stringify(
        candidatePayload,
        null,
        2
      )}`,
      temperature: 0, // Zero sampling variance for repeatable rankings
      maxOutputTokens: 850,
      jsonMode: true,
    });

    const parsed = safeParseJson<SemanticEvalLLMResponse>(res.text, {});
    const evalMap = new Map<
      number,
      NonNullable<SemanticEvalLLMResponse["evaluations"]>[number]
    >();
    for (const ev of parsed.evaluations || []) {
      const idx = Number(ev.input_index);
      if (!Number.isNaN(idx) && idx >= 0 && idx < anchored.length && !evalMap.has(idx)) {
        evalMap.set(idx, ev);
      }
    }

    const merged: RankedJobRecommendation[] = anchored.map(({ job, anchor }, idx) => {
      const ev = evalMap.get(idx);
      const roleScore = ev
        ? Math.min(25, Math.max(0, Math.round(Number(ev.role_score) || anchor.roleBaselineScore)))
        : anchor.roleBaselineScore;

      // If no resume and no explicit seniority term, normalize cleanly out of 80 (Query 45 + Role 25 + Location 10)
      const isKeywordWithoutSeniority = !hasResume && anchor.seniorityScore === 0;
      const rawPoints = anchor.skillsScore + roleScore + anchor.seniorityScore + anchor.contextScore;
      const finalFit = isKeywordWithoutSeniority
        ? Math.min(98, Math.max(1, Math.round((rawPoints / 80) * 100)))
        : Math.min(100, Math.max(1, rawPoints));

      // Combine deterministic matched keywords/skills with semantic matches (deduped case-insensitively, zero stopwords)
      const combinedMatched = dedupeCaseInsensitive([
        ...(Array.isArray(ev?.matched_skills) ? ev!.matched_skills : []),
        ...anchor.matchedSkills,
      ]).slice(0, 6);

      // NEVER fabricate personal skill gaps when no resume was uploaded
      const combinedMissing = hasResume
        ? Array.isArray(ev?.missing_skills) && ev!.missing_skills.length > 0
          ? dedupeCaseInsensitive(ev!.missing_skills).slice(0, 3)
          : anchor.missingSkills.slice(0, 3)
        : [];

      return {
        title: job.title,
        company: job.company,
        location: job.location,
        job_url: job.job_url, // Always unmodified MCP URL
        fit_score: finalFit,
        score_breakdown: {
          skills: anchor.skillsScore,
          role: roleScore,
          seniority: anchor.seniorityScore,
          context: anchor.contextScore,
        },
        matched_skills: combinedMatched,
        missing_skills: combinedMissing,
        rationale:
          ev?.rationale ||
          (hasResume
            ? `Matches ${combinedMatched.length} key skills with ${anchor.seniorityScore}/20 seniority and ${anchor.contextScore}/10 location fit.`
            : `Directly matches your search query on title and location relevance.`),
        mcp_tool_used: job.source_tool,
      };
    });

    // Strict deterministic sort: fit_score DESC, then job_url ASC tie-breaker
    merged.sort((a, b) => {
      if (b.fit_score !== a.fit_score) return b.fit_score - a.fit_score;
      return a.job_url.localeCompare(b.job_url);
    });

    const topJobs = merged.slice(0, maxResults);
    const rawIntro = (parsed.chat_intro || "").trim();
    // Ensure any number mentioned in chat_intro matches the exact count of cards rendered below
    const alignedIntro = rawIntro
      ? rawIntro.replace(
          /\b(found|here are(?: the top)?|showing|top)\s+\d+\b/gi,
          (_, prefix: string) => `${prefix} ${topJobs.length}`
        )
      : "";
    const baseIntro =
      alignedIntro ||
      (hasResume
        ? `I found **${topJobs.length} matching ${
            topJobs.length === 1 ? "role" : "roles"
          }** on Alumnx Jobs, ranked using your resume's skill overlap, experience band, location fit, and role relevance.`
        : `I found **${topJobs.length} relevant ${
            topJobs.length === 1 ? "role" : "roles"
          }** on Alumnx Jobs ranked by keyword relevance. Attach your **PDF/DOCX resume** via 📎 anytime for personalized fit scoring and skill-gap analysis.`);
    const intro = `${locationFallbackNote}${baseIntro}`;

    return {
      rankedJobs: topJobs,
      chatIntro: intro,
      telemetry: res.telemetry,
    };
  } catch {
    const fallback = anchored
      .map(({ job, anchor }) => {
        const isKeywordWithoutSeniority = !hasResume && anchor.seniorityScore === 0;
        const rawPoints = anchor.totalAnchor75 + anchor.roleBaselineScore;
        const fit = isKeywordWithoutSeniority
          ? Math.min(98, Math.max(1, Math.round((rawPoints / 80) * 100)))
          : Math.min(100, rawPoints);
        return {
          title: job.title,
          company: job.company,
          location: job.location,
          job_url: job.job_url,
          fit_score: fit,
          score_breakdown: {
            skills: anchor.skillsScore,
            role: anchor.roleBaselineScore,
            seniority: anchor.seniorityScore,
            context: anchor.contextScore,
          },
          matched_skills: dedupeCaseInsensitive(anchor.matchedSkills).slice(0, 6),
          missing_skills: hasResume ? anchor.missingSkills : [],
          rationale: hasResume
            ? `Scored deterministically on skill overlap, experience band, and location fit.`
            : `Ranked by keyword and location relevance to your search.`,
          mcp_tool_used: job.source_tool,
        };
      })
      .sort((a, b) => b.fit_score - a.fit_score || a.job_url.localeCompare(b.job_url))
      .slice(0, maxResults);

    return {
      rankedJobs: fallback,
      chatIntro: hasResume
        ? `Here are the top **${fallback.length} matching roles** from Alumnx Jobs. Expand any card to see your exact score breakdown.`
        : `Here are **${fallback.length} relevant roles** from Alumnx Jobs based on your search. Upload your **PDF/DOCX resume** via 📎 for personalized fit scoring and skill-gap analysis.`,
      telemetry: null,
    };
  }
}
