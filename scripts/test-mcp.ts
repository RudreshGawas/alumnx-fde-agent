import "dotenv/config";
import dotenv from "dotenv";
import path from "node:path";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });

import {
  assertToolAllowed,
  inspectMCPConnection,
  MCPSecurityPolicyError,
  searchJobsByKeyword,
} from "../src/agent/mcp-client";

async function main() {
  console.log("=== Alumnx Jobs MCP Verification ===");

  // 1. Verify hard block on post_job
  try {
    assertToolAllowed("post_job");
    console.error("FAIL: post_job was NOT blocked!");
    process.exit(1);
  } catch (err) {
    if (err instanceof MCPSecurityPolicyError) {
      console.log("PASS: post_job is hard-blocked by client security policy.");
    } else {
      throw err;
    }
  }

  // 2. Inspect connection & discovered tools
  const status = await inspectMCPConnection();
  console.log("Connection status:", JSON.stringify(status, null, 2));

  if (!status.connected) {
    console.error("Could not connect to ALUMNX_MCP_URL. Check .env.local.");
    process.exit(1);
  }

  // 3. Test live keyword search
  console.log("\nRunning live test: search_jobs_by_keyword('AI Engineer')...");
  const kwRes = await searchJobsByKeyword("AI Engineer");
  console.log(
    `Transport: ${kwRes.transport} | Jobs returned: ${kwRes.jobs.length}`
  );
  for (const j of kwRes.jobs.slice(0, 5)) {
    console.log(`  - ${j.title} @ ${j.company} (${j.location}) -> ${j.job_url}`);
  }
}

main().catch((err) => {
  console.error("MCP test failed:", err);
  process.exit(1);
});
