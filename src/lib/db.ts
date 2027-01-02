import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { getEnv, isSupabaseConfigured } from "./env";
import type {
  AnalyticsSummary,
  AttachmentMeta,
  AgentIntent,
  ChatMessageRecord,
  ConversationRecord,
  FeedbackEvent,
  FeedbackSource,
  KBChunk,
  KBCitation,
  QuestionCategory,
  RankedJobRecommendation,
  ResumeProfile,
  SentimentValue,
  StageTelemetry,
  UserRecord,
} from "@/types/agent";

// ---------------------------------------------------------------------------
// Supabase singleton
// ---------------------------------------------------------------------------
let supabaseClient: SupabaseClient | null = null;

function getSupabase(): SupabaseClient | null {
  if (!isSupabaseConfigured()) return null;
  if (!supabaseClient) {
    const env = getEnv();
    supabaseClient = createClient(
      env.SUPABASE_URL,
      env.SUPABASE_SERVICE_ROLE_KEY,
      {
        auth: { persistSession: false, autoRefreshToken: false },
      }
    );
  }
  return supabaseClient;
}

export function getStorageMode(): "supabase" | "local_fallback" {
  return isSupabaseConfigured() ? "supabase" : "local_fallback";
}

// ---------------------------------------------------------------------------
// Local dev JSON fallback (used ONLY when SUPABASE_URL is not configured yet)
// ---------------------------------------------------------------------------
interface LocalStore {
  users: UserRecord[];
  conversations: ConversationRecord[];
  messages: ChatMessageRecord[];
  token_stage_logs: Array<
    StageTelemetry & {
      id: string;
      message_id: string;
      conversation_id: string;
      created_at: string;
    }
  >;
  feedback_events: FeedbackEvent[];
  resume_profiles: Array<ResumeProfile & { id: string; created_at: string }>;
  job_recommendations: Array<
    RankedJobRecommendation & {
      id: string;
      message_id: string;
      conversation_id: string;
      resume_profile_id?: string | null;
      created_at: string;
    }
  >;
  kb_chunks: KBChunk[];
}

const LOCAL_STORE_PATH = path.join(process.cwd(), ".data", "local-store.json");

function readLocalStore(): LocalStore {
  try {
    if (fs.existsSync(LOCAL_STORE_PATH)) {
      const raw = fs.readFileSync(LOCAL_STORE_PATH, "utf8");
      return JSON.parse(raw) as LocalStore;
    }
  } catch {
    // ignore corrupt local cache
  }
  return {
    users: [],
    conversations: [],
    messages: [],
    token_stage_logs: [],
    feedback_events: [],
    resume_profiles: [],
    job_recommendations: [],
    kb_chunks: [],
  };
}

function writeLocalStore(store: LocalStore) {
  const dir = path.dirname(LOCAL_STORE_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(LOCAL_STORE_PATH, JSON.stringify(store, null, 2), "utf8");
}

function newId(): string {
  return crypto.randomUUID();
}

function nowIso(): string {
  return new Date().toISOString();
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------
export async function ensureUser(
  userId?: string | null,
  displayName: string = "Guest Learner"
): Promise<UserRecord> {
  const sb = getSupabase();
  if (sb) {
    if (userId) {
      const { data } = await sb
        .from("users")
        .select("*")
        .eq("id", userId)
        .maybeSingle();
      if (data) return data as UserRecord;
    }
    const id = userId || newId();
    const { data, error } = await sb
      .from("users")
      .upsert({
        id,
        display_name: displayName,
        memory_summary: "",
        pii_redact_default: true,
      })
      .select("*")
      .single();
    if (error) throw new Error(`Supabase ensureUser failed: ${error.message}`);
    return data as UserRecord;
  }

  const store = readLocalStore();
  if (userId) {
    const existing = store.users.find((u) => u.id === userId);
    if (existing) return existing;
  }
  const user: UserRecord = {
    id: userId || newId(),
    display_name: displayName,
    memory_summary: "",
    pii_redact_default: true,
    created_at: nowIso(),
    updated_at: nowIso(),
  };
  store.users.push(user);
  writeLocalStore(store);
  return user;
}

export async function updateUserMemory(
  userId: string,
  memorySummary: string
): Promise<void> {
  const sb = getSupabase();
  if (sb) {
    await sb
      .from("users")
      .update({ memory_summary: memorySummary, updated_at: nowIso() })
      .eq("id", userId);
    return;
  }
  const store = readLocalStore();
  const u = store.users.find((x) => x.id === userId);
  if (u) {
    u.memory_summary = memorySummary;
    u.updated_at = nowIso();
    writeLocalStore(store);
  }
}

// ---------------------------------------------------------------------------
// Conversations
// ---------------------------------------------------------------------------
export async function createConversation(
  userId: string,
  title: string = "New Chat"
): Promise<ConversationRecord> {
  const sb = getSupabase();
  if (sb) {
    const { data, error } = await sb
      .from("conversations")
      .insert({ user_id: userId, title })
      .select("*")
      .single();
    if (error)
      throw new Error(`Supabase createConversation failed: ${error.message}`);
    return data as ConversationRecord;
  }

  const store = readLocalStore();
  const conv: ConversationRecord = {
    id: newId(),
    user_id: userId,
    title,
    rolling_summary: "",
    total_tokens_in: 0,
    total_tokens_out: 0,
    total_cost_usd: 0,
    created_at: nowIso(),
    updated_at: nowIso(),
  };
  store.conversations.unshift(conv);
  writeLocalStore(store);
  return conv;
}

const DELETED_SENTINEL = "[DELETED_BY_USER]";

function isConversationSoftDeleted(c: {
  deleted_at?: string | null;
  rolling_summary?: string | null;
}): boolean {
  return Boolean(
    c.deleted_at || (c.rolling_summary || "").startsWith(DELETED_SENTINEL)
  );
}

export async function listConversations(
  userId?: string
): Promise<ConversationRecord[]> {
  const sb = getSupabase();
  if (sb) {
    let q = sb
      .from("conversations")
      .select("*")
      .order("updated_at", { ascending: false })
      .limit(80);
    if (userId) q = q.eq("user_id", userId);

    const { data: convs, error } = await q;
    if (error)
      throw new Error(`Supabase listConversations failed: ${error.message}`);
    const list = ((convs || []) as ConversationRecord[])
      .filter((c) => !isConversationSoftDeleted(c))
      .slice(0, 50);
    if (list.length === 0) return [];

    const ids = list.map((c) => c.id);
    const [{ data: msgs }, { data: fbs }] = await Promise.all([
      sb
        .from("messages")
        .select("conversation_id, content, created_at")
        .in("conversation_id", ids)
        .order("created_at", { ascending: false }),
      sb
        .from("feedback_events")
        .select("conversation_id, sentiment, source, rationale, created_at")
        .in("conversation_id", ids)
        .order("created_at", { ascending: false }),
    ]);

    const msgMap = new Map<string, { preview: string; count: number }>();
    for (const m of msgs || []) {
      const prev = msgMap.get(m.conversation_id);
      if (!prev) {
        msgMap.set(m.conversation_id, {
          preview: String(m.content || "").slice(0, 90),
          count: 1,
        });
      } else {
        prev.count += 1;
      }
    }

    const fbMap = new Map<
      string,
      { sentiment: SentimentValue; source: FeedbackSource; rationale: string }
    >();
    // Prefer HUMAN_PROVIDED over AI_EVALUATED when summarizing conversation sentiment
    for (const f of fbs || []) {
      const existing = fbMap.get(f.conversation_id);
      if (!existing || (existing.source === "AI_EVALUATED" && f.source === "HUMAN_PROVIDED")) {
        fbMap.set(f.conversation_id, {
          sentiment: f.sentiment as SentimentValue,
          source: f.source as FeedbackSource,
          rationale: f.rationale || "",
        });
      }
    }

    return list.map((c) => ({
      ...c,
      last_message_preview: msgMap.get(c.id)?.preview || "Start chatting...",
      message_count: msgMap.get(c.id)?.count || 0,
      latest_sentiment: fbMap.get(c.id) || null,
    }));
  }

  const store = readLocalStore();
  const filtered = (
    userId
      ? store.conversations.filter((c) => c.user_id === userId)
      : store.conversations
  ).filter((c) => !isConversationSoftDeleted(c));

  return filtered
    .slice()
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .map((c) => {
      const msgs = store.messages.filter((m) => m.conversation_id === c.id);
      const last = msgs[msgs.length - 1];
      const fbs = store.feedback_events
        .filter((f) => f.conversation_id === c.id)
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      const human = fbs.find((f) => f.source === "HUMAN_PROVIDED");
      const chosen = human || fbs[0];
      return {
        ...c,
        last_message_preview: last ? last.content.slice(0, 90) : "Start chatting...",
        message_count: msgs.length,
        latest_sentiment: chosen
          ? {
              sentiment: chosen.sentiment,
              source: chosen.source,
              rationale: chosen.rationale,
            }
          : null,
      };
    });
}

export async function getConversation(
  conversationId: string
): Promise<ConversationRecord | null> {
  const sb = getSupabase();
  if (sb) {
    const { data } = await sb
      .from("conversations")
      .select("*")
      .eq("id", conversationId)
      .maybeSingle();
    return (data as ConversationRecord) || null;
  }
  const store = readLocalStore();
  return store.conversations.find((c) => c.id === conversationId) || null;
}

export async function updateConversationTotals(params: {
  conversationId: string;
  title?: string;
  rollingSummary?: string;
  addTokensIn: number;
  addTokensOut: number;
  addCostUsd: number;
}): Promise<void> {
  const existing = await getConversation(params.conversationId);
  if (!existing) return;

  const updatedIn = (existing.total_tokens_in || 0) + params.addTokensIn;
  const updatedOut = (existing.total_tokens_out || 0) + params.addTokensOut;
  const updatedCost = Number(
    ((existing.total_cost_usd || 0) + params.addCostUsd).toFixed(8)
  );

  const sb = getSupabase();
  if (sb) {
    const patch: Record<string, unknown> = {
      total_tokens_in: updatedIn,
      total_tokens_out: updatedOut,
      total_cost_usd: updatedCost,
      updated_at: nowIso(),
    };
    if (params.title) patch.title = params.title;
    if (params.rollingSummary !== undefined)
      patch.rolling_summary = params.rollingSummary;
    await sb.from("conversations").update(patch).eq("id", params.conversationId);
    return;
  }

  const store = readLocalStore();
  const c = store.conversations.find((x) => x.id === params.conversationId);
  if (c) {
    c.total_tokens_in = updatedIn;
    c.total_tokens_out = updatedOut;
    c.total_cost_usd = updatedCost;
    c.updated_at = nowIso();
    if (params.title) c.title = params.title;
    if (params.rollingSummary !== undefined)
      c.rolling_summary = params.rollingSummary;
    writeLocalStore(store);
  }
}

/**
 * Privacy-First Token Ledger (Option B):
 * 1) Hard-erases uploaded resume_profiles for this conversation (and stale user memory_summary if none remain)
 * 2) Redacts raw message text to "[Message deleted by user]" so deleted chat content is never exposed
 * 3) Soft-deletes the conversation (hiding it from the user's sidebar) while preserving 100% immutable
 *    token_stage_logs, cost_usd, question_category, and sentiment metrics in Analytics!
 */
export async function deleteConversation(conversationId: string): Promise<void> {
  const sb = getSupabase();
  const deletedTs = nowIso();
  if (sb) {
    const { data: conv } = await sb
      .from("conversations")
      .select("user_id")
      .eq("id", conversationId)
      .maybeSingle();

    // 1. Hard-erase resume profile(s) linked to this chat (privacy)
    await sb
      .from("resume_profiles")
      .delete()
      .eq("conversation_id", conversationId);

    // 2. Redact message text while preserving token/cost/category/latency columns
    await sb
      .from("messages")
      .update({
        content: "[Message deleted by user]",
        citations_json: [],
        attachment_meta_json: null,
      })
      .eq("conversation_id", conversationId);

    // 3. Soft-delete conversation (try deleted_at column first; gracefully fall back to sentinel if migration not yet run)
    const { error: softErr } = await sb
      .from("conversations")
      .update({
        title: "Deleted conversation",
        rolling_summary: DELETED_SENTINEL,
        deleted_at: deletedTs,
        updated_at: deletedTs,
      })
      .eq("id", conversationId);

    if (softErr && /deleted_at/i.test(softErr.message)) {
      await sb
        .from("conversations")
        .update({
          title: "Deleted conversation",
          rolling_summary: DELETED_SENTINEL,
          updated_at: deletedTs,
        })
        .eq("id", conversationId);
    }

    // 4. If the user has no saved resumes left, clear stale user memory_summary too
    if (conv?.user_id) {
      const { count } = await sb
        .from("resume_profiles")
        .select("id", { count: "exact", head: true })
        .eq("user_id", conv.user_id);
      if (!count || count === 0) {
        await sb
          .from("users")
          .update({ memory_summary: "", updated_at: deletedTs })
          .eq("id", conv.user_id);
      }
    }
    return;
  }

  const store = readLocalStore();
  const target = store.conversations.find((c) => c.id === conversationId);
  if (target) {
    target.title = "Deleted conversation";
    target.rolling_summary = DELETED_SENTINEL;
    target.deleted_at = deletedTs;
    target.updated_at = deletedTs;
  }
  for (const m of store.messages) {
    if (m.conversation_id === conversationId) {
      m.content = "[Message deleted by user]";
      m.citations = [];
      m.attachment_meta = null;
    }
  }
  store.resume_profiles = store.resume_profiles.filter(
    (r) => r.conversation_id !== conversationId
  );
  if (target?.user_id) {
    const hasLeft = store.resume_profiles.some((r) => r.user_id === target.user_id);
    if (!hasLeft) {
      const u = store.users.find((x) => x.id === target.user_id);
      if (u) u.memory_summary = "";
    }
  }
  writeLocalStore(store);
}

export async function clearUserResumeMemory(userId: string): Promise<void> {
  const sb = getSupabase();
  if (sb) {
    await Promise.all([
      sb.from("resume_profiles").delete().eq("user_id", userId),
      sb
        .from("users")
        .update({ memory_summary: "", updated_at: nowIso() })
        .eq("id", userId),
    ]);
    return;
  }
  const store = readLocalStore();
  store.resume_profiles = store.resume_profiles.filter(
    (r) => r.user_id !== userId
  );
  const u = store.users.find((x) => x.id === userId);
  if (u) u.memory_summary = "";
  writeLocalStore(store);
}

// ---------------------------------------------------------------------------
// Messages + Stage Logs + Jobs
// ---------------------------------------------------------------------------
export async function saveMessage(params: {
  conversationId: string;
  role: "user" | "assistant";
  content: string;
  intent?: AgentIntent | null;
  questionCategory?: QuestionCategory | null;
  citations?: KBCitation[];
  attachmentMeta?: AttachmentMeta | null;
  queryTokensIn?: number;
  queryTokensOut?: number;
  queryCostUsd?: number;
  latencyMs?: number;
  stages?: StageTelemetry[];
  jobs?: RankedJobRecommendation[];
  resumeProfileId?: string | null;
}): Promise<ChatMessageRecord> {
  const sb = getSupabase();
  const id = newId();
  const createdAt = nowIso();

  if (sb) {
    const { error } = await sb.from("messages").insert({
      id,
      conversation_id: params.conversationId,
      role: params.role,
      content: params.content,
      intent: params.intent ?? null,
      question_category: params.questionCategory ?? null,
      citations_json: params.citations ?? [],
      attachment_meta_json: params.attachmentMeta ?? null,
      query_tokens_in: params.queryTokensIn ?? 0,
      query_tokens_out: params.queryTokensOut ?? 0,
      query_cost_usd: params.queryCostUsd ?? 0,
      latency_ms: params.latencyMs ?? 0,
      created_at: createdAt,
    });
    if (error) throw new Error(`Supabase saveMessage failed: ${error.message}`);

    if (params.stages && params.stages.length > 0) {
      await sb.from("token_stage_logs").insert(
        params.stages.map((s) => ({
          message_id: id,
          conversation_id: params.conversationId,
          stage: s.stage,
          model_name: s.model_name,
          input_tokens: s.input_tokens,
          output_tokens: s.output_tokens,
          latency_ms: s.latency_ms,
          cost_usd: s.cost_usd,
        }))
      );
    }

    if (params.jobs && params.jobs.length > 0) {
      await sb.from("job_recommendations").insert(
        params.jobs.map((j) => ({
          message_id: id,
          conversation_id: params.conversationId,
          resume_profile_id: params.resumeProfileId ?? null,
          title: j.title,
          company: j.company,
          location: j.location,
          job_url: j.job_url,
          fit_score: j.fit_score,
          score_breakdown_json: j.score_breakdown,
          matched_skills_json: j.matched_skills,
          missing_skills_json: j.missing_skills,
          rationale: j.rationale,
          mcp_tool_used: j.mcp_tool_used,
        }))
      );
    }

    return {
      id,
      conversation_id: params.conversationId,
      role: params.role,
      content: params.content,
      intent: params.intent ?? null,
      question_category: params.questionCategory ?? null,
      citations: params.citations ?? [],
      attachment_meta: params.attachmentMeta ?? null,
      jobs: params.jobs ?? [],
      stages: params.stages ?? [],
      feedback: null,
      query_tokens_in: params.queryTokensIn ?? 0,
      query_tokens_out: params.queryTokensOut ?? 0,
      query_cost_usd: params.queryCostUsd ?? 0,
      latency_ms: params.latencyMs ?? 0,
      created_at: createdAt,
    };
  }

  const store = readLocalStore();
  const rec: ChatMessageRecord = {
    id,
    conversation_id: params.conversationId,
    role: params.role,
    content: params.content,
    intent: params.intent ?? null,
    question_category: params.questionCategory ?? null,
    citations: params.citations ?? [],
    attachment_meta: params.attachmentMeta ?? null,
    jobs: params.jobs ?? [],
    stages: params.stages ?? [],
    feedback: null,
    query_tokens_in: params.queryTokensIn ?? 0,
    query_tokens_out: params.queryTokensOut ?? 0,
    query_cost_usd: params.queryCostUsd ?? 0,
    latency_ms: params.latencyMs ?? 0,
    created_at: createdAt,
  };
  store.messages.push(rec);

  for (const s of params.stages || []) {
    store.token_stage_logs.push({
      ...s,
      id: newId(),
      message_id: id,
      conversation_id: params.conversationId,
      created_at: createdAt,
    });
  }

  for (const j of params.jobs || []) {
    store.job_recommendations.push({
      ...j,
      id: newId(),
      message_id: id,
      conversation_id: params.conversationId,
      resume_profile_id: params.resumeProfileId ?? null,
      created_at: createdAt,
    });
  }

  writeLocalStore(store);
  return rec;
}

export async function addStageLog(
  messageId: string,
  conversationId: string,
  stage: StageTelemetry
): Promise<void> {
  const sb = getSupabase();
  if (sb) {
    await sb.from("token_stage_logs").insert({
      message_id: messageId,
      conversation_id: conversationId,
      stage: stage.stage,
      model_name: stage.model_name,
      input_tokens: stage.input_tokens,
      output_tokens: stage.output_tokens,
      latency_ms: stage.latency_ms,
      cost_usd: stage.cost_usd,
    });
  } else {
    const store = readLocalStore();
    store.token_stage_logs.push({
      ...stage,
      id: newId(),
      message_id: messageId,
      conversation_id: conversationId,
      created_at: nowIso(),
    });
    writeLocalStore(store);
  }

  await updateConversationTotals({
    conversationId,
    addTokensIn: stage.input_tokens,
    addTokensOut: stage.output_tokens,
    addCostUsd: stage.cost_usd,
  });
}

export async function getConversationMessages(
  conversationId: string
): Promise<ChatMessageRecord[]> {
  const sb = getSupabase();
  if (sb) {
    const [{ data: msgs }, { data: stages }, { data: jobs }, { data: fbs }] =
      await Promise.all([
        sb
          .from("messages")
          .select("*")
          .eq("conversation_id", conversationId)
          .order("created_at", { ascending: true }),
        sb
          .from("token_stage_logs")
          .select("*")
          .eq("conversation_id", conversationId)
          .order("created_at", { ascending: true }),
        sb
          .from("job_recommendations")
          .select("*")
          .eq("conversation_id", conversationId)
          .order("fit_score", { ascending: false }),
        sb
          .from("feedback_events")
          .select("*")
          .eq("conversation_id", conversationId)
          .order("created_at", { ascending: false }),
      ]);

    const stagesByMsg = new Map<string, StageTelemetry[]>();
    for (const s of stages || []) {
      const arr = stagesByMsg.get(s.message_id) || [];
      arr.push({
        id: s.id,
        stage: s.stage,
        model_name: s.model_name,
        input_tokens: s.input_tokens,
        output_tokens: s.output_tokens,
        latency_ms: s.latency_ms,
        cost_usd: s.cost_usd,
      });
      stagesByMsg.set(s.message_id, arr);
    }

    const jobsByMsg = new Map<string, RankedJobRecommendation[]>();
    for (const j of jobs || []) {
      const arr = jobsByMsg.get(j.message_id) || [];
      arr.push({
        id: j.id,
        title: j.title,
        company: j.company,
        location: j.location,
        job_url: j.job_url,
        fit_score: j.fit_score,
        score_breakdown: j.score_breakdown_json || {
          skills: 0,
          role: 0,
          seniority: 0,
          context: 0,
        },
        matched_skills: j.matched_skills_json || [],
        missing_skills: j.missing_skills_json || [],
        rationale: j.rationale || "",
        mcp_tool_used: j.mcp_tool_used || "search_jobs_by_resume",
      });
      jobsByMsg.set(j.message_id, arr);
    }

    const fbByMsg = new Map<string, FeedbackEvent>();
    for (const f of fbs || []) {
      if (f.message_id && !fbByMsg.has(f.message_id)) {
        fbByMsg.set(f.message_id, f as FeedbackEvent);
      }
    }

    return (msgs || []).map((m) => ({
      id: m.id,
      conversation_id: m.conversation_id,
      role: m.role,
      content: m.content,
      intent: m.intent,
      question_category: m.question_category,
      citations: m.citations_json || [],
      attachment_meta: m.attachment_meta_json || null,
      jobs: jobsByMsg.get(m.id) || [],
      stages: stagesByMsg.get(m.id) || [],
      feedback: fbByMsg.get(m.id) || null,
      query_tokens_in: m.query_tokens_in || 0,
      query_tokens_out: m.query_tokens_out || 0,
      query_cost_usd: m.query_cost_usd || 0,
      latency_ms: m.latency_ms || 0,
      created_at: m.created_at,
    }));
  }

  const store = readLocalStore();
  return store.messages
    .filter((m) => m.conversation_id === conversationId)
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((m) => {
      const stages = store.token_stage_logs.filter((s) => s.message_id === m.id);
      const jobs = store.job_recommendations
        .filter((j) => j.message_id === m.id)
        .sort((a, b) => b.fit_score - a.fit_score);
      const fb =
        store.feedback_events
          .filter((f) => f.message_id === m.id)
          .sort((a, b) => b.created_at.localeCompare(a.created_at))[0] || null;
      return { ...m, stages, jobs, feedback: fb };
    });
}

// ---------------------------------------------------------------------------
// Resume Profiles (Structured only — never raw binary)
// ---------------------------------------------------------------------------
export async function saveResumeProfile(
  profile: ResumeProfile
): Promise<ResumeProfile & { id: string }> {
  const sb = getSupabase();
  const id = newId();

  if (sb) {
    const { error } = await sb.from("resume_profiles").insert({
      id,
      user_id: profile.user_id,
      conversation_id: profile.conversation_id,
      file_name: profile.file_name,
      file_size_bytes: profile.file_size_bytes,
      pii_redacted: profile.pii_redacted,
      skills_json: profile.skills,
      years_experience: profile.years_experience,
      seniority_level: profile.seniority_level,
      primary_domain: profile.primary_domain,
      education: profile.education,
      target_roles_json: profile.target_roles,
      skill_gaps_json: profile.skill_gaps,
      sanitized_summary: profile.sanitized_summary,
    });
    if (error)
      throw new Error(`Supabase saveResumeProfile failed: ${error.message}`);
    return { ...profile, id, created_at: nowIso() };
  }

  const store = readLocalStore();
  const saved = { ...profile, id, created_at: nowIso() };
  store.resume_profiles.unshift(saved);
  writeLocalStore(store);
  return saved;
}

export async function getLatestResumeProfile(
  userId: string,
  conversationId?: string
): Promise<ResumeProfile | null> {
  const sb = getSupabase();
  if (sb) {
    if (conversationId) {
      const { data } = await sb
        .from("resume_profiles")
        .select("*")
        .eq("conversation_id", conversationId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (data) return mapResumeRow(data);
    }
    const { data } = await sb
      .from("resume_profiles")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    return data ? mapResumeRow(data) : null;
  }

  const store = readLocalStore();
  const byConv = conversationId
    ? store.resume_profiles.find((r) => r.conversation_id === conversationId)
    : null;
  if (byConv) return byConv;
  return store.resume_profiles.find((r) => r.user_id === userId) || null;
}

function mapResumeRow(row: Record<string, unknown>): ResumeProfile {
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    conversation_id: String(row.conversation_id),
    file_name: String(row.file_name || "resume"),
    file_size_bytes: Number(row.file_size_bytes || 0),
    pii_redacted: Boolean(row.pii_redacted ?? true),
    skills: (row.skills_json as string[]) || [],
    years_experience:
      row.years_experience === null || row.years_experience === undefined
        ? null
        : Number(row.years_experience),
    seniority_level: String(row.seniority_level || "Unknown"),
    primary_domain: String(row.primary_domain || "Software / AI"),
    education: String(row.education || ""),
    target_roles: (row.target_roles_json as string[]) || [],
    skill_gaps: (row.skill_gaps_json as string[]) || [],
    sanitized_summary: String(row.sanitized_summary || ""),
    created_at: String(row.created_at || ""),
  };
}

// ---------------------------------------------------------------------------
// Feedback & Sentiment (Strict HUMAN_PROVIDED vs AI_EVALUATED separation)
// ---------------------------------------------------------------------------
export async function recordFeedback(params: {
  conversationId: string;
  messageId?: string | null;
  sentiment: SentimentValue;
  source: FeedbackSource;
  rationale?: string;
}): Promise<FeedbackEvent> {
  const sb = getSupabase();
  const id = newId();
  const createdAt = nowIso();

  if (sb) {
    // If human clicks feedback on the same message again, update cleanly instead of duplicating
    if (params.source === "HUMAN_PROVIDED" && params.messageId) {
      await sb
        .from("feedback_events")
        .delete()
        .eq("message_id", params.messageId)
        .eq("source", "HUMAN_PROVIDED");
    }
    // Keep only latest AI_EVALUATED record per conversation so counts stay 1:1 per conversation
    if (params.source === "AI_EVALUATED") {
      await sb
        .from("feedback_events")
        .delete()
        .eq("conversation_id", params.conversationId)
        .eq("source", "AI_EVALUATED");
    }

    const { error } = await sb.from("feedback_events").insert({
      id,
      conversation_id: params.conversationId,
      message_id: params.messageId ?? null,
      sentiment: params.sentiment,
      source: params.source,
      rationale: params.rationale || "",
      created_at: createdAt,
    });
    if (error) throw new Error(`Supabase recordFeedback failed: ${error.message}`);
  } else {
    const store = readLocalStore();
    if (params.source === "HUMAN_PROVIDED" && params.messageId) {
      store.feedback_events = store.feedback_events.filter(
        (f) => !(f.message_id === params.messageId && f.source === "HUMAN_PROVIDED")
      );
    }
    if (params.source === "AI_EVALUATED") {
      store.feedback_events = store.feedback_events.filter(
        (f) => !(f.conversation_id === params.conversationId && f.source === "AI_EVALUATED")
      );
    }
    store.feedback_events.push({
      id,
      conversation_id: params.conversationId,
      message_id: params.messageId ?? null,
      sentiment: params.sentiment,
      source: params.source,
      rationale: params.rationale || "",
      created_at: createdAt,
    });
    writeLocalStore(store);
  }

  return {
    id,
    conversation_id: params.conversationId,
    message_id: params.messageId ?? null,
    sentiment: params.sentiment,
    source: params.source,
    rationale: params.rationale || "",
    created_at: createdAt,
  };
}

// ---------------------------------------------------------------------------
// Knowledge Base Chunks (stored in Supabase PG + cached in memory)
// ---------------------------------------------------------------------------
export async function upsertKBChunks(chunks: KBChunk[]): Promise<void> {
  const sb = getSupabase();
  if (sb) {
    const rows = chunks.map((c) => ({
      id: c.id,
      section_path: c.section_path,
      title: c.title,
      content: c.content,
      token_count: c.token_count,
      has_table: c.has_table,
      embedding_json: c.embedding ?? null,
      updated_at: nowIso(),
    }));
    const { error } = await sb.from("kb_chunks").upsert(rows, { onConflict: "id" });
    if (error) throw new Error(`Supabase upsertKBChunks failed: ${error.message}`);
    return;
  }

  const store = readLocalStore();
  store.kb_chunks = chunks;
  writeLocalStore(store);
}

export async function loadKBChunksFromDB(): Promise<KBChunk[]> {
  const sb = getSupabase();
  if (sb) {
    const { data, error } = await sb.from("kb_chunks").select("*");
    if (error || !data) return [];
    return data.map((r) => ({
      id: String(r.id),
      section_path: String(r.section_path),
      title: String(r.title),
      content: String(r.content),
      token_count: Number(r.token_count || 0),
      has_table: Boolean(r.has_table),
      embedding: (r.embedding_json as number[] | null) || null,
    }));
  }

  const store = readLocalStore();
  return store.kb_chunks || [];
}

export interface AnalyticsDateFilter {
  fromIso?: string | null;
  toIso?: string | null;
  tzOffsetMin?: number | null;
}

function toBucketDate(iso: string, tzOffsetMin?: number | null): string {
  const raw = iso || nowIso();
  if (typeof tzOffsetMin !== "number" || !Number.isFinite(tzOffsetMin)) {
    return raw.slice(0, 10);
  }
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) return raw.slice(0, 10);
  // getTimezoneOffset() is UTC - local in minutes (e.g. -330 for IST +05:30)
  const localMs = ms - tzOffsetMin * 60_000;
  return new Date(localMs).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Scope 3: Live Analytics Aggregation
// ---------------------------------------------------------------------------
export async function getAnalyticsSummary(
  sourceFilter: "ALL" | FeedbackSource = "ALL",
  dateFilter?: AnalyticsDateFilter
): Promise<AnalyticsSummary> {
  const env = getEnv();
  const sb = getSupabase();
  const fromIso = dateFilter?.fromIso || null;
  const toIso = dateFilter?.toIso || null;
  const tzOffsetMin = dateFilter?.tzOffsetMin ?? null;
  const hasDateFilter = Boolean(fromIso || toIso);
  const fromMs = fromIso ? Date.parse(fromIso) : null;
  const toMs = toIso ? Date.parse(toIso) : null;

  const inRange = (iso?: string | null): boolean => {
    if (!hasDateFilter) return true;
    const ms = iso ? Date.parse(iso) : NaN;
    if (Number.isNaN(ms)) return false;
    if (fromMs !== null && !Number.isNaN(fromMs) && ms < fromMs) return false;
    if (toMs !== null && !Number.isNaN(toMs) && ms > toMs) return false;
    return true;
  };

  let conversations: ConversationRecord[] = [];
  let messages: Array<{
    id: string;
    conversation_id: string;
    role: string;
    content: string;
    question_category?: string | null;
    query_tokens_in: number;
    query_tokens_out: number;
    query_cost_usd: number;
    latency_ms: number;
    created_at: string;
  }> = [];
  let stageLogs: Array<{
    conversation_id: string;
    stage: string;
    input_tokens: number;
    output_tokens: number;
    latency_ms: number;
    cost_usd: number;
    created_at: string;
  }> = [];
  let feedbacks: FeedbackEvent[] = [];
  let resumeRows: Array<{
    pii_redacted: boolean;
    seniority_level: string;
    skills: string[];
    skill_gaps: string[];
    created_at: string;
  }> = [];
  let jobRows: Array<{
    fit_score: number;
    created_at: string;
  }> = [];

  if (sb) {
    let mQuery = sb
      .from("messages")
      .select(
        "id, conversation_id, role, content, question_category, query_tokens_in, query_tokens_out, query_cost_usd, latency_ms, created_at"
      )
      .order("created_at", { ascending: true });
    let sQuery = sb
      .from("token_stage_logs")
      .select(
        "conversation_id, stage, input_tokens, output_tokens, latency_ms, cost_usd, created_at"
      );
    let fQuery = sb
      .from("feedback_events")
      .select("*")
      .order("created_at", { ascending: false });
    let rQuery = sb
      .from("resume_profiles")
      .select("pii_redacted, seniority_level, skills_json, skill_gaps_json, created_at");
    let jQuery = sb
      .from("job_recommendations")
      .select("fit_score, created_at");

    if (fromIso) {
      mQuery = mQuery.gte("created_at", fromIso);
      sQuery = sQuery.gte("created_at", fromIso);
      fQuery = fQuery.gte("created_at", fromIso);
      rQuery = rQuery.gte("created_at", fromIso);
      jQuery = jQuery.gte("created_at", fromIso);
    }
    if (toIso) {
      mQuery = mQuery.lte("created_at", toIso);
      sQuery = sQuery.lte("created_at", toIso);
      fQuery = fQuery.lte("created_at", toIso);
      rQuery = rQuery.lte("created_at", toIso);
      jQuery = jQuery.lte("created_at", toIso);
    }

    const [cRes, mRes, sRes, fRes, rRes, jRes] = await Promise.all([
      sb
        .from("conversations")
        .select("*")
        .order("updated_at", { ascending: false }),
      mQuery,
      sQuery,
      fQuery,
      rQuery,
      jQuery,
    ]);

    conversations = (cRes.data || []) as ConversationRecord[];
    messages = (mRes.data || []) as typeof messages;
    stageLogs = (sRes.data || []) as typeof stageLogs;
    feedbacks = (fRes.data || []) as FeedbackEvent[];
    resumeRows = (rRes.data || []).map((r) => ({
      pii_redacted: Boolean(r.pii_redacted),
      seniority_level: String(r.seniority_level || "Unknown"),
      skills: Array.isArray(r.skills_json) ? (r.skills_json as string[]) : [],
      skill_gaps: Array.isArray(r.skill_gaps_json)
        ? (r.skill_gaps_json as string[])
        : [],
      created_at: String(r.created_at || ""),
    }));
    jobRows = (jRes.data || []).map((j) => ({
      fit_score: Number(j.fit_score || 0),
      created_at: String(j.created_at || ""),
    }));
  } else {
    const store = readLocalStore();
    conversations = store.conversations;
    messages = store.messages.filter((m) => inRange(m.created_at));
    stageLogs = store.token_stage_logs.filter((s) => inRange(s.created_at));
    feedbacks = store.feedback_events.filter((f) => inRange(f.created_at));
    resumeRows = store.resume_profiles
      .filter((r) => inRange(r.created_at))
      .map((r) => ({
        pii_redacted: Boolean(r.pii_redacted),
        seniority_level: r.seniority_level || "Unknown",
        skills: r.skills || [],
        skill_gaps: r.skill_gaps || [],
        created_at: r.created_at,
      }));
    jobRows = store.job_recommendations
      .filter((j) => inRange(j.created_at))
      .map((j) => ({
        fit_score: Number(j.fit_score || 0),
        created_at: j.created_at,
      }));
  }

  // Scope conversations to those active within the selected date window
  if (hasDateFilter) {
    const activeConvIds = new Set<string>();
    for (const m of messages) activeConvIds.add(m.conversation_id);
    for (const s of stageLogs) activeConvIds.add(s.conversation_id);
    for (const f of feedbacks) activeConvIds.add(f.conversation_id);
    conversations = conversations.filter(
      (c) => activeConvIds.has(c.id) || inRange(c.created_at)
    );
  }

  const userQueries = messages.filter((m) => m.role === "user");
  const assistantMsgs = messages.filter((m) => m.role === "assistant");

  const totalTokensIn = stageLogs.reduce((acc, s) => acc + (s.input_tokens || 0), 0);
  const totalTokensOut = stageLogs.reduce((acc, s) => acc + (s.output_tokens || 0), 0);
  const totalCostUsd = Number(
    stageLogs.reduce((acc, s) => acc + (s.cost_usd || 0), 0).toFixed(6)
  );
  const avgLatencyMs =
    assistantMsgs.length > 0
      ? Math.round(
          assistantMsgs.reduce((acc, m) => acc + (m.latency_ms || 0), 0) /
            assistantMsgs.length
        )
      : 0;

  // Per-conversation cost/token totals within the active date window
  const convRangeUsage = new Map<
    string,
    { tokens_in: number; tokens_out: number; cost_usd: number }
  >();
  for (const s of stageLogs) {
    const prev = convRangeUsage.get(s.conversation_id) || {
      tokens_in: 0,
      tokens_out: 0,
      cost_usd: 0,
    };
    prev.tokens_in += s.input_tokens || 0;
    prev.tokens_out += s.output_tokens || 0;
    prev.cost_usd += s.cost_usd || 0;
    convRangeUsage.set(s.conversation_id, prev);
  }

  // Question category breakdown
  const catCounts = new Map<string, number>();
  for (const m of assistantMsgs) {
    const cat = m.question_category || "Others";
    catCounts.set(cat, (catCounts.get(cat) || 0) + 1);
  }
  const totalCategorized = Math.max(1, assistantMsgs.length);
  const questionTypes = Array.from(catCounts.entries())
    .map(([category, count]) => ({
      category,
      count,
      percentage: Math.round((count / totalCategorized) * 100),
    }))
    .sort((a, b) => b.count - a.count);

  // Per-conversation effective sentiment (Human Provided overrides AI Evaluated)
  const convSentimentMap = new Map<
    string,
    { sentiment: SentimentValue; source: FeedbackSource; rationale: string }
  >();
  for (const fb of feedbacks) {
    const prev = convSentimentMap.get(fb.conversation_id);
    if (
      !prev ||
      (prev.source === "AI_EVALUATED" && fb.source === "HUMAN_PROVIDED")
    ) {
      convSentimentMap.set(fb.conversation_id, {
        sentiment: fb.sentiment,
        source: fb.source,
        rationale: fb.rationale || "",
      });
    }
  }

  let humanCount = 0;
  let aiCount = 0;
  for (const entry of convSentimentMap.values()) {
    if (entry.source === "HUMAN_PROVIDED") humanCount += 1;
    else aiCount += 1;
  }
  const sourceTotal = Math.max(1, humanCount + aiCount);

  // Filtered sentiment distribution
  const dist = { happy: 0, neutral: 0, not_happy: 0, total: 0 };
  for (const entry of convSentimentMap.values()) {
    if (sourceFilter !== "ALL" && entry.source !== sourceFilter) continue;
    dist[entry.sentiment] += 1;
    dist.total += 1;
  }

  // Stage-wise cost breakdown
  const stageAgg = new Map<
    string,
    {
      calls: number;
      input_tokens: number;
      output_tokens: number;
      cost_usd: number;
      latency_sum: number;
    }
  >();
  for (const s of stageLogs) {
    const prev = stageAgg.get(s.stage) || {
      calls: 0,
      input_tokens: 0,
      output_tokens: 0,
      cost_usd: 0,
      latency_sum: 0,
    };
    prev.calls += 1;
    prev.input_tokens += s.input_tokens || 0;
    prev.output_tokens += s.output_tokens || 0;
    prev.cost_usd += s.cost_usd || 0;
    prev.latency_sum += s.latency_ms || 0;
    stageAgg.set(s.stage, prev);
  }
  const stageCosts = Array.from(stageAgg.entries())
    .map(([stage, v]) => ({
      stage,
      calls: v.calls,
      input_tokens: v.input_tokens,
      output_tokens: v.output_tokens,
      cost_usd: Number(v.cost_usd.toFixed(6)),
      avg_latency_ms: Math.round(v.latency_sum / Math.max(1, v.calls)),
    }))
    .sort((a, b) => b.cost_usd - a.cost_usd);

  // Daily token & cost trend (bucketed in caller's local timezone when provided)
  const dayMap = new Map<
    string,
    { tokens: number; cost_usd: number; queries: number }
  >();
  for (const s of stageLogs) {
    const day = toBucketDate(s.created_at, tzOffsetMin);
    const prev = dayMap.get(day) || { tokens: 0, cost_usd: 0, queries: 0 };
    prev.tokens += (s.input_tokens || 0) + (s.output_tokens || 0);
    prev.cost_usd += s.cost_usd || 0;
    dayMap.set(day, prev);
  }
  for (const m of userQueries) {
    const day = toBucketDate(m.created_at, tzOffsetMin);
    const prev = dayMap.get(day) || { tokens: 0, cost_usd: 0, queries: 0 };
    prev.queries += 1;
    dayMap.set(day, prev);
  }
  const dailyTrend = Array.from(dayMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, v]) => ({
      date,
      tokens: v.tokens,
      cost_usd: Number(v.cost_usd.toFixed(6)),
      queries: v.queries,
    }));

  // Recent conversations table
  const recentConversations = conversations
    .map((c) => {
      const cMsgs = messages.filter((m) => m.conversation_id === c.id);
      const firstUser = cMsgs.find((m) => m.role === "user");
      const lastAssistant = [...cMsgs]
        .reverse()
        .find((m) => m.role === "assistant");
      const sent = convSentimentMap.get(c.id) || null;
      const usage = hasDateFilter ? convRangeUsage.get(c.id) : null;
      return {
        id: c.id,
        title: c.title,
        sample_question: firstUser?.content?.slice(0, 110) || c.title,
        question_category: lastAssistant?.question_category || "Others",
        sentiment: sent?.sentiment || null,
        sentiment_source: sent?.source || null,
        sentiment_rationale: sent?.rationale || "",
        tokens_in: hasDateFilter ? usage?.tokens_in || 0 : c.total_tokens_in || 0,
        tokens_out: hasDateFilter ? usage?.tokens_out || 0 : c.total_tokens_out || 0,
        cost_usd: Number(
          (hasDateFilter ? usage?.cost_usd || 0 : c.total_cost_usd || 0).toFixed(6)
        ),
        message_count: cMsgs.length,
        updated_at: c.updated_at,
      };
    })
    .filter((row) => {
      if (sourceFilter === "ALL") return true;
      return row.sentiment_source === sourceFilter;
    })
    .slice(0, 25);

  // Resume & Skill-Gap Funnel Aggregation (Scope 2 Business Intelligence)
  const resumesAnalyzed = resumeRows.length;
  const piiRedactedCount = resumeRows.filter((r) => r.pii_redacted).length;
  const piiRedactedPct =
    resumesAnalyzed > 0
      ? Math.round((piiRedactedCount / resumesAnalyzed) * 100)
      : 0;
  const jobsRecommended = jobRows.length;
  const avgFitScore =
    jobsRecommended > 0
      ? Math.round(
          jobRows.reduce((acc, j) => acc + (j.fit_score || 0), 0) /
            jobsRecommended
        )
      : 0;

  const gapCounts = new Map<string, number>();
  const skillCounts = new Map<string, number>();
  const seniorityCounts = new Map<string, number>();

  for (const r of resumeRows) {
    const sev = r.seniority_level || "Unknown";
    seniorityCounts.set(sev, (seniorityCounts.get(sev) || 0) + 1);
    for (const g of new Set(r.skill_gaps.map((x) => x.trim()).filter(Boolean))) {
      gapCounts.set(g, (gapCounts.get(g) || 0) + 1);
    }
    for (const sk of new Set(r.skills.map((x) => x.trim()).filter(Boolean))) {
      skillCounts.set(sk, (skillCounts.get(sk) || 0) + 1);
    }
  }

  const topSkillGaps = Array.from(gapCounts.entries())
    .map(([skill, count]) => ({
      skill,
      count,
      percentage:
        resumesAnalyzed > 0 ? Math.round((count / resumesAnalyzed) * 100) : 0,
    }))
    .sort((a, b) => b.count - a.count || a.skill.localeCompare(b.skill))
    .slice(0, 6);

  const topCandidateSkills = Array.from(skillCounts.entries())
    .map(([skill, count]) => ({ skill, count }))
    .sort((a, b) => b.count - a.count || a.skill.localeCompare(b.skill))
    .slice(0, 10);

  const seniorityBreakdown = Array.from(seniorityCounts.entries())
    .map(([level, count]) => ({ level, count }))
    .sort((a, b) => b.count - a.count);

  return {
    kpis: {
      total_conversations: conversations.length,
      total_queries: userQueries.length,
      total_tokens_in: totalTokensIn,
      total_tokens_out: totalTokensOut,
      total_tokens: totalTokensIn + totalTokensOut,
      total_cost_usd: totalCostUsd,
      total_cost_inr: Number((totalCostUsd * env.USD_TO_INR).toFixed(2)),
      avg_latency_ms: avgLatencyMs,
    },
    question_types: questionTypes,
    sentiment_distribution: dist,
    feedback_sources: {
      human_provided: humanCount,
      ai_evaluated: aiCount,
      human_pct:
        humanCount + aiCount > 0 ? Math.round((humanCount / sourceTotal) * 100) : 0,
      ai_pct:
        humanCount + aiCount > 0 ? Math.round((aiCount / sourceTotal) * 100) : 0,
    },
    stage_costs: stageCosts,
    daily_trend: dailyTrend,
    resume_funnel: {
      resumes_analyzed: resumesAnalyzed,
      pii_redacted_count: piiRedactedCount,
      pii_redacted_pct: piiRedactedPct,
      jobs_recommended: jobsRecommended,
      avg_fit_score: avgFitScore,
      top_skill_gaps: topSkillGaps,
      top_candidate_skills: topCandidateSkills,
      seniority_breakdown: seniorityBreakdown,
    },
    recent_conversations: recentConversations,
    storage_mode: getStorageMode(),
  };
}
