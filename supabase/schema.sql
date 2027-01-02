-- ============================================================================
-- Alumnx AI Labs — AI FDE Assistant Database Schema (Supabase PostgreSQL)
-- Run this once in Supabase SQL Editor (https://supabase.com/dashboard)
-- ============================================================================

create extension if not exists "pgcrypto";

-- 1. Users (cross-session identity + long-term memory summary)
create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  display_name text not null default 'Guest Learner',
  memory_summary text not null default '',
  pii_redact_default boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. Conversations (persistent WhatsApp-style chat threads)
create table if not exists conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  title text not null default 'New Chat',
  rolling_summary text not null default '',
  total_tokens_in integer not null default 0,
  total_tokens_out integer not null default 0,
  total_cost_usd double precision not null default 0,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_conversations_user_updated
  on conversations(user_id, updated_at desc);

-- 3. Messages (query-level conversation turns, citations, totals)
create table if not exists messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references conversations(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  intent text,
  question_category text,
  citations_json jsonb not null default '[]'::jsonb,
  attachment_meta_json jsonb,
  query_tokens_in integer not null default 0,
  query_tokens_out integer not null default 0,
  query_cost_usd double precision not null default 0,
  latency_ms integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists idx_messages_conversation_created
  on messages(conversation_id, created_at asc);

-- 4. Stage-Wise Token & Cost Logs (observability across every LLM/embedding stage)
create table if not exists token_stage_logs (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references messages(id) on delete cascade,
  conversation_id uuid not null references conversations(id) on delete cascade,
  stage text not null,
  model_name text not null,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  latency_ms integer not null default 0,
  cost_usd double precision not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists idx_token_stage_logs_message on token_stage_logs(message_id);
create index if not exists idx_token_stage_logs_created on token_stage_logs(created_at desc);

-- 5. Feedback & Sentiment Events (strictly separates HUMAN_PROVIDED vs AI_EVALUATED)
create table if not exists feedback_events (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references conversations(id) on delete cascade,
  message_id uuid references messages(id) on delete cascade,
  sentiment text not null check (sentiment in ('happy', 'neutral', 'not_happy')),
  source text not null check (source in ('HUMAN_PROVIDED', 'AI_EVALUATED')),
  rationale text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists idx_feedback_events_conv on feedback_events(conversation_id, created_at desc);
create index if not exists idx_feedback_events_source on feedback_events(source);

-- 6. Structured Resume Profiles (ephemeral binary parsing; only structured profile saved)
create table if not exists resume_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  conversation_id uuid not null references conversations(id) on delete cascade,
  file_name text not null,
  file_size_bytes integer not null default 0,
  pii_redacted boolean not null default true,
  skills_json jsonb not null default '[]'::jsonb,
  years_experience double precision,
  seniority_level text not null default 'Unknown',
  primary_domain text not null default 'Software / AI',
  education text not null default '',
  target_roles_json jsonb not null default '[]'::jsonb,
  skill_gaps_json jsonb not null default '[]'::jsonb,
  sanitized_summary text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists idx_resume_profiles_user on resume_profiles(user_id, created_at desc);

-- 7. Ranked Job Recommendations (persisted MCP results + explainable 0-100% scores)
create table if not exists job_recommendations (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references messages(id) on delete cascade,
  conversation_id uuid not null references conversations(id) on delete cascade,
  resume_profile_id uuid references resume_profiles(id) on delete set null,
  title text not null,
  company text not null default '',
  location text not null default '',
  job_url text not null,
  fit_score integer not null check (fit_score between 0 and 100),
  score_breakdown_json jsonb not null default '{}'::jsonb,
  matched_skills_json jsonb not null default '[]'::jsonb,
  missing_skills_json jsonb not null default '[]'::jsonb,
  rationale text not null default '',
  mcp_tool_used text not null default 'search_jobs_by_resume',
  created_at timestamptz not null default now()
);

create index if not exists idx_job_recommendations_message on job_recommendations(message_id);

-- 8. Knowledge Base Chunks + Embedded Vectors (~22 chunks, cached in memory for <0.5ms RRF)
create table if not exists kb_chunks (
  id text primary key,
  section_path text not null,
  title text not null,
  content text not null,
  token_count integer not null default 0,
  has_table boolean not null default false,
  embedding_json jsonb,
  updated_at timestamptz not null default now()
);

-- Enforce Row Level Security on all tables (server-side service_role key only; blocks direct public anon access)
alter table users enable row level security;
alter table conversations enable row level security;
alter table messages enable row level security;
alter table token_stage_logs enable row level security;
alter table feedback_events enable row level security;
alter table resume_profiles enable row level security;
alter table job_recommendations enable row level security;
alter table kb_chunks enable row level security;
