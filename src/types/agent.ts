export type AgentIntent =
  | "GREETING"
  | "KB_RAG"
  | "RESUME_MATCH"
  | "JOB_KEYWORD"
  | "MEMORY_FOLLOWUP"
  | "OUT_OF_SCOPE"
  | "PROMPT_INJECTION";

export type QuestionCategory =
  | "Programs & Courses"
  | "Job Opportunities"
  | "Admission & Cohorts"
  | "Career Guidance"
  | "Projects & Alumni"
  | "Others";

export type SentimentValue = "happy" | "neutral" | "not_happy";
export type FeedbackSource = "HUMAN_PROVIDED" | "AI_EVALUATED";

export type PipelineStageName =
  | "intent_router"
  | "kb_embedding"
  | "resume_structurer"
  | "job_reranker"
  | "response_synthesizer"
  | "sentiment_evaluator";

export interface StageTelemetry {
  id?: string;
  stage: PipelineStageName;
  model_name: string;
  input_tokens: number;
  output_tokens: number;
  latency_ms: number;
  cost_usd: number;
}

export interface KBCitation {
  chunk_id: string;
  section_path: string;
  title: string;
  snippet: string;
  score: number;
}

export interface ResumeProfile {
  id?: string;
  user_id: string;
  conversation_id: string;
  file_name: string;
  file_size_bytes: number;
  pii_redacted: boolean;
  skills: string[];
  years_experience: number | null;
  seniority_level: string;
  primary_domain: string;
  education: string;
  target_roles: string[];
  skill_gaps: string[];
  sanitized_summary: string;
  created_at?: string;
}

export interface RawMCPJob {
  id: string;
  title: string;
  company: string;
  location: string;
  description: string;
  skills: string[];
  job_url: string;
  source_tool: "search_jobs_by_resume" | "search_jobs_by_keyword";
  raw?: unknown;
}

export interface RankedJobRecommendation {
  id?: string;
  title: string;
  company: string;
  location: string;
  job_url: string;
  fit_score: number;
  score_breakdown: {
    skills: number;
    role: number;
    seniority: number;
    context: number;
  };
  matched_skills: string[];
  missing_skills: string[];
  rationale: string;
  mcp_tool_used: string;
}

export interface FeedbackEvent {
  id: string;
  conversation_id: string;
  message_id?: string | null;
  sentiment: SentimentValue;
  source: FeedbackSource;
  rationale: string;
  created_at: string;
}

export interface AttachmentMeta {
  file_name: string;
  file_size_bytes: number;
  file_type: "pdf" | "docx";
  pii_redacted: boolean;
  skills_detected?: number;
}

export interface ChatMessageRecord {
  id: string;
  conversation_id: string;
  role: "user" | "assistant";
  content: string;
  intent?: AgentIntent | null;
  question_category?: QuestionCategory | null;
  citations: KBCitation[];
  attachment_meta?: AttachmentMeta | null;
  jobs?: RankedJobRecommendation[];
  stages?: StageTelemetry[];
  feedback?: FeedbackEvent | null;
  query_tokens_in: number;
  query_tokens_out: number;
  query_cost_usd: number;
  latency_ms: number;
  created_at: string;
}

export interface ConversationRecord {
  id: string;
  user_id: string;
  title: string;
  rolling_summary: string;
  total_tokens_in: number;
  total_tokens_out: number;
  total_cost_usd: number;
  last_message_preview?: string;
  message_count?: number;
  latest_sentiment?: {
    sentiment: SentimentValue;
    source: FeedbackSource;
    rationale: string;
  } | null;
  deleted_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface UserRecord {
  id: string;
  display_name: string;
  memory_summary: string;
  pii_redact_default: boolean;
  created_at: string;
  updated_at: string;
}

export interface KBChunk {
  id: string;
  section_path: string;
  title: string;
  content: string;
  token_count: number;
  has_table: boolean;
  embedding?: number[] | null;
}

export interface AnalyticsSummary {
  kpis: {
    total_conversations: number;
    total_queries: number;
    total_tokens_in: number;
    total_tokens_out: number;
    total_tokens: number;
    total_cost_usd: number;
    total_cost_inr: number;
    avg_latency_ms: number;
  };
  question_types: Array<{ category: string; count: number; percentage: number }>;
  sentiment_distribution: {
    happy: number;
    neutral: number;
    not_happy: number;
    total: number;
  };
  feedback_sources: {
    human_provided: number;
    ai_evaluated: number;
    human_pct: number;
    ai_pct: number;
  };
  stage_costs: Array<{
    stage: string;
    calls: number;
    input_tokens: number;
    output_tokens: number;
    cost_usd: number;
    avg_latency_ms: number;
  }>;
  daily_trend: Array<{
    date: string;
    tokens: number;
    cost_usd: number;
    queries: number;
  }>;
  resume_funnel: {
    resumes_analyzed: number;
    pii_redacted_count: number;
    pii_redacted_pct: number;
    jobs_recommended: number;
    avg_fit_score: number;
    top_skill_gaps: Array<{ skill: string; count: number; percentage: number }>;
    top_candidate_skills: Array<{ skill: string; count: number }>;
    seniority_breakdown: Array<{ level: string; count: number }>;
  };
  recent_conversations: Array<{
    id: string;
    title: string;
    sample_question: string;
    question_category: string;
    sentiment: SentimentValue | null;
    sentiment_source: FeedbackSource | null;
    sentiment_rationale: string;
    tokens_in: number;
    tokens_out: number;
    cost_usd: number;
    message_count: number;
    updated_at: string;
  }>;
  storage_mode: "supabase" | "local_fallback";
}
