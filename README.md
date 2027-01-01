# Alumnx AI Labs — Forward Deployed AI Agent

A production-grade, **WhatsApp-style conversational AI assistant** built for **Alumnx AI Labs** (AI FDE Talent Hunt). It combines **Structure-Aware Hybrid RAG** over the official Alumnx Knowledge Base, **Resume Intelligence + Deterministic-Anchored Hybrid Job Reranking via Alumnx Jobs MCP**, **Exact Stage-Wise Token & Cost Telemetry**, and an **Executive Agent Analytics Dashboard** with strict **`Human Provided` vs `AI Evaluated`** sentiment separation, timezone-aware date filtering, and 1-click styled **Excel (`.xlsx`) / CSV / JSON** exports.

---

## Core Capabilities (All 3 Scopes)

### Scope 1 — Knowledge-Based Conversational Agent & Cost Tracking
- **Structure-Aware Hybrid RAG:** Splits the official Alumnx Knowledge Base (`29.8 KB`) into **16 semantic section/table chunks** (`avg 358 tok`, `max 628 tok` — all **10 Markdown tables kept 100% intact**, so Fee/GST and 6-Week Syllabus tables are never sliced).
- **Top-4 RRF Retrieval:** Combines **BM25 lexical search** + **`gemini-embedding-001` (3072-dim, 1-call batch embedded)** cosine similarity via **Reciprocal Rank Fusion**, injecting only Top-4 chunks (~1,500 tokens/turn instead of ~7,440 — ~78% input token savings) in `< 0.5 ms` from an in-memory cache backed by Supabase PostgreSQL.
- **Zero-Hallucination Grounding & Clickable Citations:** Every KB answer displays clickable **KB Source Chips** showing the exact retrieved passage and cleanly refuses out-of-KB questions with official Alumnx contact details (`support@alumnx.com`, `+91 99490 14298`).
- **Cross-Session Persistent Memory & Privacy Isolation:** Backed by **Supabase PostgreSQL (Row Level Security enabled on all 8 tables)**. Each browser session has isolated conversation history & saved resume memory, while org-wide telemetry feeds the Analytics Dashboard.
- **Stage-Wise Token & Cost Telemetry (99.84% Billing-Verified):** Tracks exact Gemini `usageMetadata` (`input_tokens`, `output_tokens`, `latency_ms`, USD & INR cost) across all 6 stages (`intent_router`, `kb_embedding`, `resume_structurer`, `job_reranker`, `response_synthesizer`, `sentiment_evaluator`) — inspectable inline on every AI message, per conversation, and on the executive dashboard.

### Scope 2 — Resume Analysis & Custom Job Recommendations (Alumnx MCP)
- **Hardened Ephemeral Resume Parsing:** Upload `.pdf` or `.docx` (≤ 5 MB) right in WhatsApp chat. Enforces magic-byte verification (`%PDF-` / `PK`), parses purely in RAM (never writes raw resume files to disk or DB), scrubs hidden **indirect prompt injections** inside resumes before LLM processing, and ships with **PII Redaction ON by default** (scrubs **Email, Phone, Indian PAN, and Aadhaar** while preserving city names & graduation years).
- **Allowlisted MCP Integration (`@modelcontextprotocol/sdk`):** Connects to the personal Alumnx Jobs MCP server via `ALUMNX_MCP_URL` (Streamable HTTP with SSE fallback and explicit 15s timeout). Hard-blocks `post_job` at the TypeScript code boundary (`ALLOWED_MCP_TOOLS = { search_jobs_by_resume, search_jobs_by_keyword }`).
- **Deterministic-Anchored Hybrid Job Reranker (Beyond Raw MCP):** Runs `search_jobs_by_resume` + targeted `search_jobs_by_keyword` in parallel, deduplicates by portal URL, and scores candidates on **4 transparent axes (0–100% Fit)**:
  - **75% Deterministic Math (`±0 pts` drift):** Canonical Skill & Alias Overlap (`0–45`) + Parsed MCP Experience Band Fit (`0–20`) + Location/Work-Mode Match (`0–10`).
  - **25% Semantic Role Evaluation (`temperature: 0`):** LLM role fit (`0–25`), matched skills, canonical AI/FDE skill gaps, and 1-line rationale — preserving exact unmodified `https://alumnx.com/jobs/...` links.

### Scope 3 — Analytics Dashboard, Calibrated Sentiment & Executive Exports
- **1-Click Explicit User Feedback:** Every AI response offers WhatsApp-style `Happy` / `Neutral` / `Not happy` reactions saved as **`Human Provided`**.
- **Serverless-Safe Calibrated AI Sentiment (`Next.js 15 after()`):** Stage 4 runs asynchronously via `after()` so Vercel serverless functions never drop background writes. Calibrated against positivity bias (single-turn neutral lookups default to `Neutral`; `Happy` / `Not Happy` require actual user cues) with a 1-line auditable rationale displayed on the dashboard.
- **Executive Analytics Dashboard:**
  - 4 KPI cards (Conversations, Queries, Tokens In/Out, Est. Cost in `$` & `₹`), Question Types, Sentiment Donut, **`Human Provided` vs `AI Evaluated`** visual split & filter pills, Dual-Axis Token/Cost Trend, Stage-Wise Cost table, Admin Runtime & Guardrails strip, and clickable **Conversation Drill-Down Drawer**.
  - **Timezone-Aware Date Range Filtering:** `All Time` · `Today` · `Yesterday` · `Last 7 Days` · `Last 30 Days` + custom single-day / range pickers pushed directly to Supabase SQL queries.
  - **Boardroom-Ready Exports:** 1-click **4-sheet styled Excel workbook (`.xlsx`)** via `/api/analytics/export` (`Executive Summary`, `Conversations`, `Stage Costs`, `Daily Trend`), clean flat tabular **CSV**, and structured **JSON** (all respecting active date & source filters, with spreadsheet formula-injection neutralization).

---

## Key Technical Decisions & Trade-Offs

| Decision | Choice | Why (FDE Rationale) |
| :--- | :--- | :--- |
| **LLM** | `gemini-3.1-flash-lite` (502 fallback: `gemini-3.5-flash-lite`) | Lowest cost (`$0.25/1M in`, `$1.50/1M out`) via FDE Talent Hunt Gemini proxy (`GEMINI_BASE_URL`); measured `~$0.0008` (~₹0.07) per KB query |
| **Orchestration** | Direct typed TS state pipeline (`@google/genai`) + Next.js 15 `after()` | Zero framework bloat, exact per-stage `usageMetadata`, deterministic security gates, serverless-safe background sentiment |
| **Vector Store** | Unified **Supabase PostgreSQL (RLS)** + in-memory cache | Durable serverless persistence; 16 vectors run exact cosine + BM25 RRF in `< 0.5 ms` with zero external vector DB latency (`pgvector` ready at scale) |
| **Job Reranking** | 75% deterministic math + 25% `temp=0` LLM | Eliminates run-to-run score jitter (`±0 pts` verified across repeat runs) while keeping rich semantic rationale & skill-gap coaching |
| **MCP Safety** | Code-level allowlist (`src/agent/mcp-client.ts`) | Prompt instructions can be jailbroken; code policy guarantees `post_job` can never execute |

---

## Local Setup & Running the Project

### 1. Prerequisites
- Node.js 20+ (`npm install`)
- Your FDE Talent Hunt Gemini API key (`GEMINI_FDE_TALENT_HUNT_KEY` or `GEMINI_API_KEY`)
- Your personal Alumnx Jobs MCP URL (`ALUMNX_MCP_URL` from https://alumnx.com/jobs → **Connect through MCP**)
- A free [Supabase](https://supabase.com) PostgreSQL project (`SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY`)

### 2. Configure Environment Variables
```bash
cp .env.example .env.local
```
Fill in `.env.local` (**never commit `.env.local` to GitHub**):
```env
GEMINI_FDE_TALENT_HUNT_KEY=your_key_from_email
GEMINI_BASE_URL=https://fde-talent-hunt-geminikeys.onrender.com
GEMINI_MODEL=gemini-3.1-flash-lite
GEMINI_FALLBACK_MODEL=gemini-3.5-flash-lite
GEMINI_EMBEDDING_MODEL=gemini-embedding-001
ALUMNX_MCP_URL=https://api.alumnx.com/mcp/your_token
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your_service_role_key
USD_TO_INR=85
```

### 3. Initialize Supabase Schema & Seed Knowledge Base
1. Paste `supabase/schema.sql` into your Supabase **SQL Editor** and run it with **Row Level Security (RLS) enabled**.
2. Chunk & embed the official Alumnx Knowledge Base into Supabase (1 batch embedding call):
```bash
npm run seed:kb
```

### 4. Verify MCP Connection, Red-Team Security & Automated Evals
```bash
npm run test:mcp
npm run test:security
npm run evals
```
Full 30-question automated eval results are saved in [`eval_report.md`](./eval_report.md).

### 5. Run Locally
```bash
npm run dev
```
Open `http://localhost:3000`.

---

## Verification & Evaluation Results

Verified live against `gemini-3.1-flash-lite` + `gemini-embedding-001` + **Supabase PostgreSQL (RLS)** + **Alumnx Jobs MCP**:

| Verification Suite | Result | Highlights |
| :--- | :---: | :--- |
| **KB Fact Accuracy** (`npm run evals`) | **12 / 12 (100%)** | Exact ₹ fees with/without GST, cohort dates, 6-week syllabus, founder bio, alumni, Talent Hunt |
| **Out-of-KB Refusal** (`npm run evals`) | **6 / 6 (100%)** | Zero hallucinations on unlisted programs, discounts, or off-topic queries |
| **Hybrid RAG Retrieval** (`npm run evals`) | **6 / 6 (100%)** | 16 chunks (10 table-intact, avg 358 tok, max 628 tok) — 100% Top-4 recall |
| **7-Layer Security Red-Team** (`npm run test:security`) | **17 / 17 (100%)** | Direct/Unicode/Base64 injection (`$0`), indirect PDF/DOCX resume injection scrub, hard MCP `post_job` block, magic-byte & corrupted-file 400 checks, Email/Phone/PAN/Aadhaar PII scrub, output leak filter, sliding-window rate limiter |
| **Reranker Repeatability** (`scripts/test-reranker-stability.ts`) | **100% Stable (`±0 pts`)** | Identical Top-5 ranking & exact scores across consecutive runs |
| **Full Live End-to-End QA** (fresh Supabase DB, PDF + poisoned DOCX, calibrated sentiment, date filter, Excel export) | **23 / 23 (100%)** | **99.84% billing accuracy** (`$0.022179` app-tracked vs `$0.022214` official proxy `/v1/usage`) |

**Verified Per-Query Economics:**
- Standard KB Q&A turn: **`~$0.0008` (~₹0.07 / query)**
- Full Resume Upload (PDF/DOCX) + Parallel MCP + Custom 4-Axis Rerank: **`~$0.0039` (~₹0.33 / analysis)**

---

## Deployment (Vercel — Recommended)
1. Push the repository to a public GitHub repo (`.env.local` is gitignored — zero secrets in git).
2. Import the repository into **Vercel** (Next.js auto-detected; disable Vercel Deployment Protection on Production so judges can access the live link without a Vercel login).
3. Add these environment variables in **Vercel → Project Settings → Environment Variables**:
   - `GEMINI_API_KEY` (or `GEMINI_FDE_TALENT_HUNT_KEY`)
   - `GEMINI_BASE_URL` (`https://fde-talent-hunt-geminikeys.onrender.com`)
   - `GEMINI_MODEL` (`gemini-3.1-flash-lite`)
   - `GEMINI_FALLBACK_MODEL` (`gemini-3.5-flash-lite`)
   - `GEMINI_EMBEDDING_MODEL` (`gemini-embedding-001`)
   - `ALUMNX_MCP_URL`
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `USD_TO_INR` (`85`)
4. Deploy and verify `GET /api/health` returns `storage_mode: "supabase"`, `gemini_configured: true`, `mcp_configured: true`, and `kb_chunks_vectorized: 16`.
