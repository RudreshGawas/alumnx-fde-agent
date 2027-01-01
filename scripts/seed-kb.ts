import "dotenv/config";
import dotenv from "dotenv";
import path from "node:path";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });

import { loadDefaultKBChunksFromDisk } from "../src/agent/kb-chunker";
import { embedTextsBatch } from "../src/lib/gemini";
import { getStorageMode, upsertKBChunks } from "../src/lib/db";

async function main() {
  console.log("=== Alumnx AI Labs KB Seeder (Batch Mode) ===");
  console.log(`Storage mode: ${getStorageMode()}`);

  const chunks = loadDefaultKBChunksFromDisk();
  const tokens = chunks.map((c) => c.token_count);
  const tableChunks = chunks.filter((c) => c.has_table).length;

  console.log(
    `Chunked official KB into ${chunks.length} structure-aware chunks (${tableChunks} table-intact chunks).`
  );
  console.log(
    `Token stats -> min: ${Math.min(...tokens)}, avg: ${Math.round(
      tokens.reduce((a, b) => a + b, 0) / tokens.length
    )}, max: ${Math.max(...tokens)}, total: ${tokens.reduce((a, b) => a + b, 0)}`
  );

  // Batch embed all chunks in ONE single gemini-embedding-001 call (respects 30 req/min limit!)
  console.log(
    `Requesting batch embeddings for ${chunks.length} chunks in 1 API call...`
  );
  const vectors = await embedTextsBatch(chunks.map((c) => c.content));

  let embeddedCount = 0;
  for (let i = 0; i < chunks.length; i++) {
    if (vectors[i] && vectors[i]!.length > 0) {
      chunks[i].embedding = vectors[i];
      embeddedCount += 1;
    }
  }
  const dim = vectors.find((v) => v && v.length > 0)?.length || 0;
  console.log(
    `Embeddings generated: ${embeddedCount}/${chunks.length} (${dim}-dim via gemini-embedding-001).`
  );

  await upsertKBChunks(chunks);
  console.log("Saved all chunks + vectors to persistent store successfully!");
}

main().catch((err) => {
  console.error("KB seed failed:", err);
  process.exit(1);
});
