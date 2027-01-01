import "dotenv/config";
import dotenv from "dotenv";
import path from "node:path";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });

import { createClient } from "@supabase/supabase-js";

/**
 * Cleans out raw automated eval/test conversations from Supabase BEFORE live deployment
 * while keeping the seeded `kb_chunks` Knowledge Base embeddings 100% intact.
 */
async function main() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY required.");
    process.exit(1);
  }

  const sb = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  console.log("=== Cleaning Test/Eval Conversations (Preserving kb_chunks) ===");

  // Cascade delete via users cleans conversations, messages, token_stage_logs, feedback_events, resume_profiles, job_recommendations
  const { error: delUsersErr } = await sb
    .from("users")
    .delete()
    .neq("id", "00000000-0000-0000-0000-000000000000");

  if (delUsersErr) {
    console.error("Failed cleaning users:", delUsersErr.message);
    process.exit(1);
  }

  const { count: kbCount } = await sb
    .from("kb_chunks")
    .select("*", { count: "exact", head: true });
  const { count: convCount } = await sb
    .from("conversations")
    .select("*", { count: "exact", head: true });

  console.log(`Done! Remaining conversations: ${convCount ?? 0} | Preserved KB chunks: ${kbCount ?? 0}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
