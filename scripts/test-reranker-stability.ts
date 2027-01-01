import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
import { searchJobsByKeyword } from "../src/agent/mcp-client";
import { rerankMCPJobs } from "../src/agent/job-reranker";
import type { ResumeProfile } from "../src/types/agent";

async function main() {
  console.log("=== Reranker Back-to-Back Stability Check (Run 1 vs Run 2) ===");
  const mcpRes = await searchJobsByKeyword("AI Engineer");

  const sampleProfile: ResumeProfile = {
    user_id: "stability-test",
    conversation_id: "stability-conv",
    file_name: "sample.pdf",
    file_size_bytes: 1000,
    pii_redacted: true,
    skills: ["Python", "TypeScript", "Next.js", "RAG", "LLM", "FastAPI", "PostgreSQL"],
    years_experience: 2.5,
    seniority_level: "Early Career (1-3 yrs)",
    primary_domain: "Full-Stack & AI Engineering",
    education: "B.Tech CSE",
    target_roles: ["AI Engineer", "Forward Deployed Engineer", "Full Stack Developer"],
    skill_gaps: ["Kubernetes", "LangGraph"],
    sanitized_summary: "2.5 yrs building LLM apps, RAG pipelines, Python FastAPI and TypeScript Next.js.",
  };

  const r1 = await rerankMCPJobs({
    rawJobs: mcpRes.jobs,
    profile: sampleProfile,
    userQuery: "Find AI Engineer roles in Bengaluru",
    maxResults: 5,
  });

  await new Promise((r) => setTimeout(r, 2500));

  const r2 = await rerankMCPJobs({
    rawJobs: mcpRes.jobs,
    profile: sampleProfile,
    userQuery: "Find AI Engineer roles in Bengaluru",
    maxResults: 5,
  });

  console.log("\nRUN 1:");
  r1.rankedJobs.forEach((j, i) =>
    console.log(
      `  #${i + 1} [${j.fit_score}% = S${j.score_breakdown.skills}+R${j.score_breakdown.role}+E${j.score_breakdown.seniority}+C${j.score_breakdown.context}] ${j.title} (${j.location})`
    )
  );

  console.log("\nRUN 2:");
  r2.rankedJobs.forEach((j, i) =>
    console.log(
      `  #${i + 1} [${j.fit_score}% = S${j.score_breakdown.skills}+R${j.score_breakdown.role}+E${j.score_breakdown.seniority}+C${j.score_breakdown.context}] ${j.title} (${j.location})`
    )
  );

  const top3_1 = new Set(r1.rankedJobs.slice(0, 3).map((j) => j.job_url));
  const top3_2 = new Set(r2.rankedJobs.slice(0, 3).map((j) => j.job_url));
  const overlap = [...top3_1].filter((u) => top3_2.has(u)).length;

  let maxDrift = 0;
  for (const j1 of r1.rankedJobs) {
    const j2 = r2.rankedJobs.find((x) => x.job_url === j1.job_url);
    if (j2) maxDrift = Math.max(maxDrift, Math.abs(j1.fit_score - j2.fit_score));
  }

  console.log(`\nTOP-3 OVERLAP: ${overlap}/3 (${Math.round((overlap / 3) * 100)}%) | MAX SCORE DRIFT: ±${maxDrift} pts`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
