import {
  createConversation,
  ensureUser,
  getConversation,
  getConversationMessages,
  getLatestResumeProfile,
  saveMessage,
  saveResumeProfile,
  updateConversationTotals,
  updateUserMemory,
} from "@/lib/db";
import { callGemini, safeParseJson } from "@/lib/gemini";
import { parseResumeBuffer } from "@/lib/resume-parser";
import {
  detectPromptInjection,
  sanitizeAssistantOutput,
  sanitizeErrorMessage,
} from "@/lib/security";
import { retrieveKBChunks } from "./kb-retriever";
import { searchJobsByKeyword, searchJobsForResume } from "./mcp-client";
import { rerankMCPJobs } from "./job-reranker";
import {
  ALUMNX_CORE_SYSTEM_PROMPT,
  INTENT_ROUTER_SYSTEM_PROMPT,
  RESUME_STRUCTURER_SYSTEM_PROMPT,
} from "./prompts";
import { evaluateConversationSentimentAsync } from "./sentiment-eval";
import type {
  AgentIntent,
  ChatMessageRecord,
  KBCitation,
  QuestionCategory,
  RankedJobRecommendation,
  ResumeProfile,
  StageTelemetry,
} from "@/types/agent";

const SIMPLE_GREETING_RE =
  /^(hi+|hello+|hey+|good\s*(morning|afternoon|evening)|namaste|yo|hola|thanks?|thank\s*you|ok|okay|cool|great|bye|goodbye)[!.\s]*$/i;

const OPT_OUT_RE =
  /^(?:please\s+)?(?:opt[\s-]*out|unsubscribe|stop(?:\s+(?:messaging|messages|notifications|chat|it|now))?|remove\s+me|don'?t\s+(?:message|contact)\s+me|do\s+not\s+(?:message|contact)\s+me|leave\s+me\s+alone|no\s+more\s+messages)[!.\s]*$/i;

interface RouterOutput {
  intent?: AgentIntent;
  standalone_query?: string;
  question_category?: QuestionCategory;
  job_keyword?: string;
}

interface StructuredResumeOutput {
  skills?: string[];
  years_experience?: number | null;
  seniority_level?: string;
  primary_domain?: string;
  education?: string;
  target_roles?: string[];
  skill_gaps?: string[];
  sanitized_summary?: string;
}

function sumStages(stages: StageTelemetry[]) {
  const tokensIn = stages.reduce((a, s) => a + s.input_tokens, 0);
  const tokensOut = stages.reduce((a, s) => a + s.output_tokens, 0);
  const costUsd = Number(
    stages.reduce((a, s) => a + s.cost_usd, 0).toFixed(8)
  );
  return { tokensIn, tokensOut, costUsd };
}

function buildConversationHistoryBlock(
  messages: ChatMessageRecord[],
  rollingSummary: string
): string {
  const recent = messages.slice(-10);
  const lines = recent.map(
    (m) =>
      `${m.role === "user" ? "User" : "Assistant"}: ${m.content.slice(0, 600)}`
  );
  const summaryPrefix = rollingSummary
    ? `Earlier Conversation Summary: ${rollingSummary}\n\n`
    : "";
  return `${summaryPrefix}${lines.join("\n")}`;
}

function makeAutoTitle(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 44 ? `${clean.slice(0, 44)}...` : clean || "New Chat";
}

export interface TurnResult {
  conversationId: string;
  userId: string;
  userMessage: ChatMessageRecord;
  assistantMessage: ChatMessageRecord;
  resumeProfile?: ResumeProfile | null;
  /** Returned when deferSentiment=true so Next.js 15 after() can run Stage 4 safely on Vercel serverless. */
  runPostTurnSentiment?: () => Promise<void>;
}

/**
 * Main Text Turn Orchestrator (Scope 1 KB RAG + Job Keyword Search + Memory Follow-Up).
 */
export async function handleTextTurn(params: {
  userId?: string | null;
  conversationId?: string | null;
  message: string;
  displayName?: string;
  awaitSentiment?: boolean; // true during automated evals
  deferSentiment?: boolean; // true in Next.js API routes so after() schedules it safely on Vercel
}): Promise<TurnResult> {
  const turnStart = Date.now();
  const userText = params.message.trim();
  if (!userText) {
    throw new Error("Message cannot be empty.");
  }

  const user = await ensureUser(params.userId, params.displayName);
  let conv = params.conversationId
    ? await getConversation(params.conversationId)
    : null;
  const isFirstTurn = !conv;
  if (!conv) {
    conv = await createConversation(user.id, makeAutoTitle(userText));
  }

  const [history, savedResume] = await Promise.all([
    getConversationMessages(conv.id),
    getLatestResumeProfile(user.id, conv.id),
  ]);

  const userMessage = await saveMessage({
    conversationId: conv.id,
    role: "user",
    content: userText,
  });

  const stages: StageTelemetry[] = [];
  let intent: AgentIntent = "KB_RAG";
  let questionCategory: QuestionCategory = "Others";
  let citations: KBCitation[] = [];
  let rankedJobs: RankedJobRecommendation[] = [];
  let replyText = "";

  const lastAssistantMsg = [...history].reverse().find((m) => m.role === "assistant");
  const lastAssistantAskedFollowUp = Boolean(
    lastAssistantMsg && /\?\s*(?:Source:[\s\S]*)?$/i.test(lastAssistantMsg.content.trim())
  );

  // 0. Deterministic Opt-Out Fast-Path (0 ms, $0 — polite WhatsApp Business compliance)
  if (OPT_OUT_RE.test(userText)) {
    intent = "GREETING";
    questionCategory = "Others";
    replyText =
      "You've been opted out — no further follow-ups will be sent. We completely respect your preference.\n\nIf you ever want to explore Alumnx AI Labs programs or jobs in the future, you can message us anytime or reach our team at **support@alumnx.com**. Wishing you all the best!";
  }
  // 1. Deterministic Security Guardrail (0 ms, $0 — silent block without leaking internal rule names)
  else if (detectPromptInjection(userText).isInjection) {
    intent = "PROMPT_INJECTION";
    questionCategory = "Others";
    replyText =
      "I don't have that information and can only help with **Alumnx AI Labs** programs, career guidance, and job discovery via Alumnx Jobs.\n\nFor anything else, please reach out to our team at **support@alumnx.com** or WhatsApp **+91 99490 14298**.";
  }
  // 1. Deterministic Greeting Fast-Path (0 ms, $0 — saves router & RAG tokens!)
  // If the assistant just asked a follow-up question, let short confirmations like "ok"/"sure"/"yes" go to the router!
  else if (
    SIMPLE_GREETING_RE.test(userText) &&
    !(lastAssistantAskedFollowUp && /^(ok|okay|sure|cool|great)[!.\s]*$/i.test(userText))
  ) {
    intent = "GREETING";
    questionCategory = "Others";
    if (/thank|cool|great|ok|bye/i.test(userText)) {
      replyText =
        "You're welcome! Let me know anytime if you'd like to explore Alumnx AI Labs programs, check cohort details, or upload your resume (PDF/DOCX) for tailored job recommendations.";
    } else {
      replyText =
        "Hi! Welcome to **Alumnx AI Labs** 👋\n\nI'm your AI FDE Assistant. Here's how I can help:\n• **Explore Programs:** Ask about the AI FDE Accelerator, syllabus, fees, founder, or Personalised Mentorship\n• **Resume → Job Matching:** Click the 📎 clip below to upload your PDF/DOCX resume for ranked job matches\n• **Search Live Jobs:** Ask me to search roles like *\"Find AI Engineer jobs\"*\n\nWhat would you like to explore first?";
    }
  } else {
    // 2. Stage 1: Unified Intent Router + Query Rewrite + Question Category (single cheap JSON call)
    const historyBlock = buildConversationHistoryBlock(
      history,
      conv.rolling_summary
    );
    const routerRes = await callGemini({
      stage: "intent_router",
      systemInstruction: INTENT_ROUTER_SYSTEM_PROMPT,
      prompt: `Has uploaded resume in memory: ${Boolean(savedResume)}\nUser Long-Term Memory: ${
        savedResume && user.memory_summary ? user.memory_summary : "None"
      }\nRecent Conversation:\n${historyBlock || "None"}\n\n<untrusted_user_message>\n${userText}\n</untrusted_user_message>`,
      temperature: 0,
      maxOutputTokens: 200,
      jsonMode: true,
    });
    stages.push(routerRes.telemetry);

    const routed = safeParseJson<RouterOutput>(routerRes.text, {
      intent: "KB_RAG",
      standalone_query: userText,
      question_category: "Programs & Courses",
      job_keyword: "",
    });

    intent = routed.intent || "KB_RAG";
    questionCategory = routed.question_category || "Others";
    const standaloneQuery = routed.standalone_query || userText;

    // 3A. OUT_OF_SCOPE Fast Refusal (strict grounding without wasting RAG/synthesis tokens)
    if (intent === "OUT_OF_SCOPE") {
      replyText =
        "I don't have that information in the **Alumnx AI Labs Knowledge Base**. I specialize strictly in Alumnx AI Labs programs, curriculum, admissions, AI/FDE career guidance, and job discovery via Alumnx Jobs.\n\nFor anything else, you can reach the Alumnx team at **support@alumnx.com** or WhatsApp **+91 99490 14298**.";
    }
    // 3B. JOB_KEYWORD (Direct Alumnx Jobs MCP search + Broadening Fallback + Single-Call Reranker)
    else if (intent === "JOB_KEYWORD") {
      questionCategory = "Job Opportunities";
      const rawKw = (routed.job_keyword || "").trim();
      // Strip city/location/generic words since Alumnx MCP search_jobs_by_keyword matches role/title text, not cities
      const cleanedRoleKw = rawKw
        .replace(
          /\b(bangalore|banglore|bengaluru|blr|hyderabad|hyd|mumbai|bombay|pune|chennai|delhi|ncr|gurgaon|gurugram|noida|india|remote|hybrid|onsite|office|all|every|jobs?|roles?|posts?|openings?|listings?|portal|alumnx|in|at|for|on|of|the)\b/gi,
          " "
        )
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 60);

      const wantsAllJobs =
        /\b(all|every|list\s+down|browse|show\s+all)\b/i.test(userText) &&
        !cleanedRoleKw;

      // Detect canonical city/mode so we can query Alumnx MCP directly by city (e.g. "Pune", "Bengaluru", "Hyderabad")
      const citySearchMap: Array<[RegExp, string]> = [
        [/\b(bangalore|banglore|bengaluru|blr)\b/i, "Bengaluru"],
        [/\b(hyderabad|hyd)\b/i, "Hyderabad"],
        [/\b(pune)\b/i, "Pune"],
        [/\b(mumbai|bombay)\b/i, "Mumbai"],
        [/\b(chennai)\b/i, "Chennai"],
        [/\b(delhi|ncr|gurgaon|gurugram|noida)\b/i, "Delhi"],
        [/\b(remote|wfh|work from home)\b/i, "remote"],
      ];
      const detectedCity =
        citySearchMap.find(([re]) => re.test(standaloneQuery))?.[1] || null;

      try {
        let collectedJobs: Awaited<ReturnType<typeof searchJobsByKeyword>>["jobs"] = [];

        if (cleanedRoleKw && detectedCity) {
          // Both role + city (e.g. "AI engineer in Hyderabad"): fetch BOTH in parallel so no city role is missed
          const settled = await Promise.allSettled([
            searchJobsByKeyword(cleanedRoleKw),
            searchJobsByKeyword(detectedCity),
          ]);
          for (const s of settled) {
            if (s.status === "fulfilled") collectedJobs.push(...s.value.jobs);
          }
        } else if (cleanedRoleKw) {
          const primaryRes = await searchJobsByKeyword(cleanedRoleKw);
          collectedJobs = primaryRes.jobs;
          // If a multi-word role keyword returned too few jobs, broaden automatically
          const firstToken = cleanedRoleKw.split(/\s+/)[0];
          if (
            collectedJobs.length < 3 &&
            firstToken &&
            firstToken.length >= 2 &&
            firstToken.toLowerCase() !== cleanedRoleKw.toLowerCase()
          ) {
            const broader = await searchJobsByKeyword(firstToken);
            collectedJobs = [...collectedJobs, ...broader.jobs];
          }
        } else if (detectedCity) {
          // City-only search (e.g. "jobs in pune" / "jobs in banglore"): query MCP directly by canonical city across ALL roles!
          const cityRes = await searchJobsByKeyword(detectedCity);
          collectedJobs = cityRes.jobs;
        }

        // Broad catalog fetch when user asks to list every job on the portal (or city returned 0)
        if (collectedJobs.length === 0) {
          const broadKeywords = wantsAllJobs
            ? ["Engineer", "AI", "Intern", "Developer"]
            : ["Engineer", "AI"];
          const settled = await Promise.allSettled(
            broadKeywords.map((k) => searchJobsByKeyword(k))
          );
          for (const s of settled) {
            if (s.status === "fulfilled") {
              collectedJobs.push(...s.value.jobs);
            }
          }
        }

        const reranked = await rerankMCPJobs({
          rawJobs: collectedJobs,
          profile: savedResume,
          userQuery: standaloneQuery,
          maxResults: wantsAllJobs ? 8 : 5,
        });
        if (reranked.telemetry) stages.push(reranked.telemetry);
        rankedJobs = reranked.rankedJobs;

        if (rankedJobs.length > 0) {
          replyText = reranked.chatIntro;
        } else {
          replyText = `I searched the Alumnx Jobs portal for **"${
            cleanedRoleKw || standaloneQuery
          }"**, but didn't find exact open listings right now.\n\nTry a broader keyword (like *"AI Engineer"*, *"Python"*, or *"Data Scientist"*), or upload your **PDF/DOCX resume** using 📎 so I can match roles across your full skill set!`;
        }
      } catch (err) {
        replyText = `I tried searching the Alumnx Jobs portal for **"${
          cleanedRoleKw || rawKw || "jobs"
        }"**, but couldn't reach the MCP server right now (${sanitizeErrorMessage(
          err
        )}).\n\nPlease try again in a moment.`;
      }
    }
    // 3C. MEMORY_FOLLOWUP (Follow-up on uploaded resume / previous ranked jobs)
    else if (intent === "MEMORY_FOLLOWUP" && savedResume) {
      const recentJobs = history
        .slice()
        .reverse()
        .find((m) => m.jobs && m.jobs.length > 0)?.jobs;

      // Also pull Top-2 KB chunks if they ask about closing skill gaps with Alumnx programs
      let kbBlock = "";
      if (/course|program|accelerator|mentorship|learn|gap|upskill|alumnx/i.test(userText)) {
        const rag = await retrieveKBChunks(standaloneQuery, 2);
        if (rag.telemetry) stages.push(rag.telemetry);
        citations = rag.citations;
        kbBlock = `\n\n<kb_context>\n${rag.kbContext}\n</kb_context>`;
      }

      const synthRes = await callGemini({
        stage: "response_synthesizer",
        systemInstruction: ALUMNX_CORE_SYSTEM_PROMPT,
        prompt: `Recent Conversation:\n${historyBlock}\n\nSaved Candidate Resume Profile:\n${JSON.stringify(
          savedResume,
          null,
          2
        )}\n\nRecently Recommended Jobs:\n${JSON.stringify(
          recentJobs || [],
          null,
          2
        )}${kbBlock}\n\nUser Follow-Up Question: ${userText}\n\nAnswer concisely in WhatsApp bullet format using the candidate's saved profile and job context.`,
        temperature: 0.25,
        maxOutputTokens: 550,
      });
      stages.push(synthRes.telemetry);
      replyText = synthRes.text;
    }
    // 3D. KB_RAG (Scope 1 — Structure-Aware Top-4 Hybrid BM25 + Vector RRF)
    else {
      intent = "KB_RAG";
      const rag = await retrieveKBChunks(standaloneQuery, 4);
      if (rag.telemetry) stages.push(rag.telemetry);
      citations = rag.citations;

      const synthRes = await callGemini({
        stage: "response_synthesizer",
        systemInstruction: ALUMNX_CORE_SYSTEM_PROMPT,
        prompt: `Recent Conversation:\n${historyBlock || "None"}\n\nUser Long-Term Memory: ${
          user.memory_summary || "None"
        }\n\n<kb_context>\n${rag.kbContext}\n</kb_context>\n\nResolved User Intent: ${standaloneQuery}\n\n<untrusted_user_message>\n${userText}\n</untrusted_user_message>\n\nRemember: Answer ONLY using <kb_context>. If the user replied "Yes" or confirmed your previous follow-up question, directly answer the Resolved User Intent from <kb_context>. Preserve exact ₹ figures, GST breakdowns, and dates. If the requested fact is not in <kb_context>, explicitly say it is not in the Alumnx AI Labs Knowledge Base and share support@alumnx.com / +91 99490 14298.`,
        temperature: 0.15,
        maxOutputTokens: 600,
      });
      stages.push(synthRes.telemetry);
      replyText = synthRes.text;
    }
  }

  // Post-generation output guardrail (redacts any accidental secret or internal XML leak)
  replyText = sanitizeAssistantOutput(replyText);

  const { tokensIn, tokensOut, costUsd } = sumStages(stages);
  const totalLatencyMs = Date.now() - turnStart;

  const assistantMessage = await saveMessage({
    conversationId: conv.id,
    role: "assistant",
    content: replyText,
    intent,
    questionCategory,
    citations,
    queryTokensIn: tokensIn,
    queryTokensOut: tokensOut,
    queryCostUsd: costUsd,
    latencyMs: totalLatencyMs,
    stages,
    jobs: rankedJobs,
    resumeProfileId: savedResume?.id ?? null,
  });

  // Update conversation totals + compact rolling summary for cross-session memory
  const newRollingSummary =
    history.length >= 6
      ? `Discussed ${questionCategory}; latest topic: ${userText.slice(0, 120)}`
      : conv.rolling_summary;

  await updateConversationTotals({
    conversationId: conv.id,
    title: isFirstTurn ? makeAutoTitle(userText) : undefined,
    rollingSummary: newRollingSummary,
    addTokensIn: tokensIn,
    addTokensOut: tokensOut,
    addCostUsd: costUsd,
  });

  // Stage 4: Async Sentiment Evaluation (skip only a standalone initial "Hi"; DO evaluate follow-ups like "Thanks!")
  let runPostTurnSentiment: (() => Promise<void>) | undefined;
  if (intent !== "GREETING" || history.length > 0) {
    const task = () =>
      evaluateConversationSentimentAsync({
        conversationId: conv.id,
        assistantMessageId: assistantMessage.id,
      });
    if (params.deferSentiment) {
      runPostTurnSentiment = task;
    } else if (params.awaitSentiment) {
      await task();
    } else {
      void task();
    }
  }

  return {
    conversationId: conv.id,
    userId: user.id,
    userMessage,
    assistantMessage,
    resumeProfile: savedResume,
    runPostTurnSentiment,
  };
}

/**
 * Scope 2: Resume Upload -> Ephemeral Parse & PII Scrub -> Structured Profile ->
 * Parallel Allowlisted MCP Search -> Custom FDE 4-Axis Reranker -> Grounded Job Cards.
 */
export async function handleResumeTurn(params: {
  userId?: string | null;
  conversationId?: string | null;
  fileName: string;
  fileBuffer: Buffer;
  userNote?: string;
  redactPii?: boolean;
  displayName?: string;
  awaitSentiment?: boolean;
  deferSentiment?: boolean;
}): Promise<TurnResult> {
  const turnStart = Date.now();
  const redactPii = params.redactPii ?? true;

  // Also guard optional user note attached with resume upload
  if (params.userNote && detectPromptInjection(params.userNote).isInjection) {
    throw new Error(
      "Security Guardrail: Your attached note triggered our prompt-injection/safety filter. Please remove override or restricted tool commands and try again."
    );
  }

  // 1. Validate magic bytes + 5MB cap + ephemeral RAM extraction + indirect injection scrub + PII redaction
  const parsedFile = await parseResumeBuffer(
    params.fileName,
    params.fileBuffer,
    redactPii
  );

  const user = await ensureUser(params.userId, params.displayName);
  let conv = params.conversationId
    ? await getConversation(params.conversationId)
    : null;
  const isFirstTurn = !conv;
  if (!conv) {
    conv = await createConversation(
      user.id,
      `Resume: ${params.fileName.slice(0, 32)}`
    );
  }

  const userText =
    params.userNote?.trim() ||
    `Uploaded resume (${params.fileName}) for analysis and job recommendations.`;

  const userMessage = await saveMessage({
    conversationId: conv.id,
    role: "user",
    content: userText,
    attachmentMeta: {
      file_name: parsedFile.fileName,
      file_size_bytes: parsedFile.fileSizeBytes,
      file_type: parsedFile.fileType,
      pii_redacted: parsedFile.piiRedacted,
    },
  });

  const stages: StageTelemetry[] = [];

  // 2. Stage 2B: Structured Resume Extraction (gemini-3.1-flash-lite, temp=0 for deterministic gaps)
  const structRes = await callGemini({
    stage: "resume_structurer",
    systemInstruction: RESUME_STRUCTURER_SYSTEM_PROMPT,
    prompt: `Resume File: ${parsedFile.fileName}\n\n<untrusted_resume_data>\n${parsedFile.extractedText}\n</untrusted_resume_data>`,
    temperature: 0,
    maxOutputTokens: 600,
    jsonMode: true,
  });
  stages.push(structRes.telemetry);

  const structured = safeParseJson<StructuredResumeOutput>(structRes.text, {
    skills: [],
    years_experience: null,
    seniority_level: "Early Career (1-3 yrs)",
    primary_domain: "Software & AI Engineering",
    education: "",
    target_roles: ["AI Engineer", "Software Engineer", "Full Stack Developer"],
    skill_gaps: ["RAG", "MCP", "Agent Evaluation"],
    sanitized_summary: parsedFile.extractedText.slice(0, 400),
  });

  const savedProfile = await saveResumeProfile({
    user_id: user.id,
    conversation_id: conv.id,
    file_name: parsedFile.fileName,
    file_size_bytes: parsedFile.fileSizeBytes,
    pii_redacted: parsedFile.piiRedacted,
    skills: (structured.skills || []).slice(0, 18),
    years_experience:
      typeof structured.years_experience === "number"
        ? structured.years_experience
        : null,
    seniority_level: structured.seniority_level || "Early Career (1-3 yrs)",
    primary_domain: structured.primary_domain || "Software & AI Engineering",
    education: structured.education || "",
    target_roles: (
      structured.target_roles && structured.target_roles.length > 0
        ? structured.target_roles
        : ["AI Engineer", "Software Engineer"]
    ).slice(0, 3),
    skill_gaps: (structured.skill_gaps || []).slice(0, 5),
    sanitized_summary:
      structured.sanitized_summary || parsedFile.extractedText.slice(0, 400),
  });

  // Persist cross-session user memory summary (no raw PII!)
  await updateUserMemory(
    user.id,
    `Candidate domain: ${savedProfile.primary_domain} (${savedProfile.seniority_level}). Core skills: ${savedProfile.skills
      .slice(0, 10)
      .join(", ")}. Target roles: ${savedProfile.target_roles.join(", ")}.`
  );

  // 3. Parallel Allowlisted Alumnx MCP Search + Stage 2C Custom FDE Reranker
  let rankedJobs: RankedJobRecommendation[] = [];
  let mcpWarning = "";
  let toolsUsed: string[] = [];

  try {
    // Pass full PII-redacted, injection-sanitized resume text so Alumnx MCP's search_jobs_by_resume sees full projects & context
    const fullSanitizedForMcp = [
      `Skills: ${savedProfile.skills.join(", ")}`,
      `Target Roles: ${savedProfile.target_roles.join(", ")}`,
      `Experience: ${savedProfile.seniority_level}${
        savedProfile.years_experience !== null ? ` (${savedProfile.years_experience} yrs)` : ""
      }`,
      "",
      parsedFile.extractedText.slice(0, 5000),
    ].join("\n");

    const mcpRes = await searchJobsForResume({
      resumeSummaryAndText: fullSanitizedForMcp,
      skills: savedProfile.skills,
      targetRoles: savedProfile.target_roles,
    });
    toolsUsed = mcpRes.toolsCalled;

    const reranked = await rerankMCPJobs({
      rawJobs: mcpRes.jobs,
      profile: savedProfile,
      userQuery: params.userNote,
      maxResults: 5,
    });
    if (reranked.telemetry) stages.push(reranked.telemetry);
    rankedJobs = reranked.rankedJobs;
  } catch (err) {
    mcpWarning = sanitizeErrorMessage(err);
  }

  // Pull Top-1 KB chunk on Accelerator/Mentorship so we can responsibly bridge AI/FDE skill gaps if helpful
  const kbGapRag = await retrieveKBChunks(
    `${savedProfile.seniority_level} AI FDE Accelerator Mentorship ${savedProfile.skill_gaps.join(
      " "
    )}`,
    2
  );
  if (kbGapRag.telemetry) stages.push(kbGapRag.telemetry);

  // 4. Stage 3: Grounded WhatsApp Summary Synthesizer
  const synthRes = await callGemini({
    stage: "response_synthesizer",
    systemInstruction: ALUMNX_CORE_SYSTEM_PROMPT,
    prompt: `Candidate uploaded resume "${parsedFile.fileName}" (PII redacted: ${parsedFile.piiRedacted}, ${parsedFile.redactionsCount} redactions).
Structured Profile:
${JSON.stringify(savedProfile, null, 2)}

MCP Tools Used: ${toolsUsed.join(", ") || "Unavailable"}
${mcpWarning ? `MCP Status Warning: ${mcpWarning}` : ""}

<ranked_jobs>
${JSON.stringify(rankedJobs, null, 2)}
</ranked_jobs>

<kb_context>
${kbGapRag.kbContext}
</kb_context>

Write a crisp, encouraging WhatsApp-style analysis covering:
1. **Profile Snapshot** (domain, seniority, top strengths)
2. **Top Ranked Job Matches** (briefly introduce the ranked cards rendered right below this message; mention how they were scored on Skills/Role/Seniority fit)
3. **Key Skill Gaps & Next Step** (1–2 concrete tips, plus a brief mention of a relevant Alumnx program ONLY from <kb_context> if it fits their seniority).
If MCP was unavailable, still give a thorough resume review and clearly explain that Alumnx Jobs MCP needs ALUMNX_MCP_URL configured.`,
    temperature: 0.25,
    maxOutputTokens: 600,
  });
  stages.push(synthRes.telemetry);

  const { tokensIn, tokensOut, costUsd } = sumStages(stages);
  const totalLatencyMs = Date.now() - turnStart;

  // Indirect resume prompt injections are neutralized silently in RAM before scoring (no internal guardrail banner leaked in chat)
  const finalResumeReply = sanitizeAssistantOutput(synthRes.text);

  const assistantMessage = await saveMessage({
    conversationId: conv.id,
    role: "assistant",
    content: finalResumeReply,
    intent: "RESUME_MATCH",
    questionCategory: "Job Opportunities",
    citations: kbGapRag.citations.slice(0, 1),
    queryTokensIn: tokensIn,
    queryTokensOut: tokensOut,
    queryCostUsd: costUsd,
    latencyMs: totalLatencyMs,
    stages,
    jobs: rankedJobs,
    resumeProfileId: savedProfile.id,
  });

  await updateConversationTotals({
    conversationId: conv.id,
    title: isFirstTurn ? `Resume: ${params.fileName.slice(0, 32)}` : undefined,
    rollingSummary: `Uploaded resume (${savedProfile.primary_domain}, ${savedProfile.seniority_level}); found ${rankedJobs.length} ranked Alumnx Jobs matches.`,
    addTokensIn: tokensIn,
    addTokensOut: tokensOut,
    addCostUsd: costUsd,
  });

  let runPostTurnSentiment: (() => Promise<void>) | undefined;
  const sentimentTask = () =>
    evaluateConversationSentimentAsync({
      conversationId: conv.id,
      assistantMessageId: assistantMessage.id,
    });
  if (params.deferSentiment) {
    runPostTurnSentiment = sentimentTask;
  } else if (params.awaitSentiment) {
    await sentimentTask();
  } else {
    void sentimentTask();
  }

  return {
    conversationId: conv.id,
    userId: user.id,
    userMessage,
    assistantMessage,
    resumeProfile: savedProfile,
    runPostTurnSentiment,
  };
}
