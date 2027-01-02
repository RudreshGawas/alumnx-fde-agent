"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  Search,
  Paperclip,
  Send,
  Trash2,
  ShieldCheck,
  ShieldOff,
  FileText,
  X,
  Loader2,
  CheckCheck,
  MessageSquarePlus,
  Info,
  Lock,
  Briefcase,
  ArrowLeft,
} from "lucide-react";
import { ChatMessage } from "./ChatMessage";
import type {
  ChatMessageRecord,
  ConversationRecord,
  ResumeProfile,
  SentimentValue,
} from "@/types/agent";

interface WhatsAppShellProps {
  userId: string;
  onUserIdReady: (id: string) => void;
  onMetricsChanged?: () => void;
}

const QUICK_REPLIES = [
  "What programs does Alumnx AI Labs offer & what are the fees?",
  "Tell me about the 6-week AI FDE Accelerator curriculum",
  "Who is Vijender Pochampally?",
  "Find AI Engineer jobs on Alumnx Jobs",
];

function getContextualFollowUps(
  messages: ChatMessageRecord[],
  hasResume: boolean
): Array<{ label: string; action: "send" | "upload" }> {
  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
  if (!lastAssistant) return [];

  const askedSet = new Set(
    messages
      .filter((m) => m.role === "user")
      .map((m) => m.content.trim().toLowerCase())
  );
  const content = (lastAssistant.content || "").toLowerCase();
  if (content.includes("you've been opted out")) return [];
  const intent = lastAssistant.intent;

  const candidates: Array<{ label: string; action: "send" | "upload" }> = [];

  if (intent === "RESUME_MATCH" || (lastAssistant.jobs && lastAssistant.jobs.length > 0)) {
    if (hasResume) {
      candidates.push(
        { label: "Which skills should I highlight for the #1 role?", action: "send" },
        { label: "How can Alumnx help close my skill gaps?", action: "send" },
        { label: "Compare Standard vs Placement Support plan", action: "send" }
      );
    } else {
      candidates.push(
        { label: "Upload Resume (PDF / DOCX) for tailored match", action: "upload" },
        { label: "Find remote AI Engineer roles", action: "send" },
        { label: "Tell me about the 6-week AI FDE Accelerator", action: "send" }
      );
    }
  } else if (intent === "OUT_OF_SCOPE" || intent === "PROMPT_INJECTION") {
    candidates.push(
      { label: "What programs does Alumnx AI Labs offer & fees?", action: "send" },
      { label: "Find AI Engineer jobs on Alumnx Jobs", action: "send" },
      { label: "Upload Resume (PDF / DOCX)", action: "upload" }
    );
  } else if (/week 1|curriculum|syllabus|orchard agent/i.test(content)) {
    candidates.push(
      { label: "What is included in the Placement Support plan?", action: "send" },
      { label: "Who is eligible for the AI FDE Accelerator?", action: "send" },
      { label: "Tell me about alumni success stories", action: "send" }
    );
  } else if (/20,060|25,000|1,25,000|gst|placement support/i.test(content)) {
    candidates.push(
      { label: "Tell me about the 6-week AI FDE Accelerator curriculum", action: "send" },
      { label: "When does the next cohort start & class timings?", action: "send" },
      { label: "Does Alumnx guarantee a job?", action: "send" }
    );
  } else if (/vijender|founder|kondapur|hyderabad/i.test(content)) {
    candidates.push(
      { label: "What programs does Alumnx AI Labs offer & fees?", action: "send" },
      { label: "Tell me about alumni placements", action: "send" },
      { label: "Find AI Engineer jobs on Alumnx Jobs", action: "send" }
    );
  } else {
    candidates.push(
      { label: "Compare Standard vs Placement Support plan", action: "send" },
      { label: "Tell me about alumni success stories", action: "send" },
      hasResume
        ? { label: "How can Alumnx help close my resume gaps?", action: "send" }
        : { label: "Find AI Engineer jobs on Alumnx Jobs", action: "send" }
    );
  }

  return candidates
    .filter((c) => !askedSet.has(c.label.toLowerCase()))
    .slice(0, 3);
}

function formatSidebarTime(iso: string): string {
  try {
    const d = new Date(iso);
    const now = new Date();
    const sameDay =
      d.getDate() === now.getDate() &&
      d.getMonth() === now.getMonth() &&
      d.getFullYear() === now.getFullYear();
    if (sameDay) {
      return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    }
    return d.toLocaleDateString([], { month: "short", day: "numeric" });
  } catch {
    return "";
  }
}

const ACTIVE_CONV_STORAGE_KEY = "alumnx_fde_active_conv_id";

export function WhatsAppShell({
  userId,
  onUserIdReady,
  onMetricsChanged,
}: WhatsAppShellProps) {
  const [conversations, setConversations] = useState<ConversationRecord[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [activeConv, setActiveConv] = useState<ConversationRecord | null>(null);
  const [messages, setMessages] = useState<ChatMessageRecord[]>([]);
  const [resumeProfile, setResumeProfile] = useState<ResumeProfile | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [sidebarFilter, setSidebarFilter] = useState<"all" | "jobs" | "rated">(
    "all"
  );
  const [inputText, setInputText] = useState("");
  const [stagedFile, setStagedFile] = useState<File | null>(null);
  const [redactPii, setRedactPii] = useState(true);
  const [sending, setSending] = useState(false);
  const [sendingStatus, setSendingStatus] = useState("");
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [loadingConv, setLoadingConv] = useState(false);
  const [showInfoDrawer, setShowInfoDrawer] = useState(false);
  const [mobileShowList, setMobileShowList] = useState(false);
  const [pendingDeleteConv, setPendingDeleteConv] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [deletingConv, setDeletingConv] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const statusTimersRef = useRef<number[]>([]);
  const postAfterSyncTimerRef = useRef<number | null>(null);

  const clearSendingTimers = () => {
    statusTimersRef.current.forEach((id) => window.clearTimeout(id));
    statusTimersRef.current = [];
  };

  const startSendingPhases = (isResume: boolean, queryText: string) => {
    clearSendingTimers();
    const isJobQuery =
      !/guarantee|placement\s*support|curriculum|syllabus|fee|cohort|vijender|eligible|eligibility/i.test(
        queryText
      ) &&
      /\b(find|search|show|list|suggest|browse|openings?|vacanc|hiring|alumnx\s+jobs)\b/i.test(
        queryText
      ) &&
      /\b(job|jobs|role|roles|position|positions|intern|internship|opening|openings|portal|remote|bengaluru|bangalore|banglore|hyderabad|mumbai|pune|chennai)\b/i.test(
        queryText
      );

    const phases: Array<[number, string]> = isResume
      ? [
          [0, redactPii ? "Parsing resume & scrubbing PII..." : "Parsing resume..."],
          [2200, "Searching Alumnx Jobs..."],
          [5200, "Ranking top job matches..."],
        ]
      : isJobQuery
      ? [
          [0, "Searching Alumnx Jobs..."],
          [2400, "Ranking matching roles..."],
        ]
      : [
          [0, "Searching Alumnx KB..."],
          [1600, "Drafting grounded reply..."],
        ];

    setSendingStatus(phases[0][1]);
    for (const [delay, label] of phases.slice(1)) {
      const id = window.setTimeout(() => setSendingStatus(label), delay);
      statusTimersRef.current.push(id);
    }
  };

  useEffect(() => {
    return () => {
      clearSendingTimers();
      if (postAfterSyncTimerRef.current !== null) {
        window.clearTimeout(postAfterSyncTimerRef.current);
      }
    };
  }, []);

  const scrollToBottom = () => {
    setTimeout(() => {
      chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }, 60);
  };

  const rememberActiveConv = (id: string | null) => {
    try {
      if (id) window.localStorage.setItem(ACTIVE_CONV_STORAGE_KEY, id);
      else window.localStorage.removeItem(ACTIVE_CONV_STORAGE_KEY);
    } catch {
      // ignore
    }
  };

  const loadConversation = async (convId: string) => {
    setLoadingConv(true);
    setErrorMsg(null);
    setMobileShowList(false);
    try {
      const res = await fetch(
        `/api/sessions?conversationId=${encodeURIComponent(convId)}`
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load chat");
      setActiveConvId(convId);
      rememberActiveConv(convId);
      setActiveConv(data.conversation);
      setMessages(data.messages || []);
      if (data.resumeProfile) setResumeProfile(data.resumeProfile);
      scrollToBottom();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to open chat");
    } finally {
      setLoadingConv(false);
    }
  };

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    setLoadingSessions(true);

    (async () => {
      try {
        const res = await fetch(
          `/api/sessions?userId=${encodeURIComponent(userId)}`
        );
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok) throw new Error(data.error || "Failed to load sessions");

        if (data.user?.id && data.user.id !== userId) {
          onUserIdReady(data.user.id);
        }
        const list = (data.conversations || []) as ConversationRecord[];
        setConversations(list);
        if (data.latestResume) setResumeProfile(data.latestResume);

        let savedConvId: string | null = null;
        try {
          savedConvId = window.localStorage.getItem(ACTIVE_CONV_STORAGE_KEY);
        } catch {
          // ignore
        }
        const validSaved = savedConvId && list.some((c) => c.id === savedConvId);
        const targetId = validSaved ? savedConvId : list[0]?.id || null;

        if (targetId && !cancelled) {
          await loadConversation(targetId);
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(
            err instanceof Error ? err.message : "Failed to load chats"
          );
        }
      } finally {
        if (!cancelled) setLoadingSessions(false);
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  const handleNewChat = () => {
    setActiveConvId(null);
    rememberActiveConv(null);
    setActiveConv(null);
    setMessages([]);
    setStagedFile(null);
    setErrorMsg(null);
    setMobileShowList(false);
  };

  const requestDeleteChat = (
    e: React.MouseEvent,
    conv: { id: string; title: string }
  ) => {
    e.stopPropagation();
    setPendingDeleteConv({ id: conv.id, title: conv.title });
  };

  const confirmDeleteChat = async () => {
    if (!pendingDeleteConv || deletingConv) return;
    const convId = pendingDeleteConv.id;
    setDeletingConv(true);
    try {
      const delRes = await fetch(
        `/api/sessions?conversationId=${encodeURIComponent(convId)}${
          userId ? `&userId=${encodeURIComponent(userId)}` : ""
        }`,
        { method: "DELETE" }
      );
      if (delRes.ok) {
        const delData = await delRes.json();
        setResumeProfile(delData.latestResume ?? null);
      }
      const remaining = conversations.filter((c) => c.id !== convId);
      setConversations(remaining);
      if (activeConvId === convId) {
        if (remaining[0]) {
          await loadConversation(remaining[0].id);
        } else {
          handleNewChat();
        }
      }
      onMetricsChanged?.();
      setPendingDeleteConv(null);
    } catch {
      setErrorMsg("Could not delete this chat. Please try again.");
    } finally {
      setDeletingConv(false);
    }
  };

  const handleClearResumeMemory = async () => {
    if (!userId) return;
    try {
      const res = await fetch(
        `/api/sessions?userId=${encodeURIComponent(userId)}&clearResume=true`,
        { method: "DELETE" }
      );
      if (res.ok) {
        setResumeProfile(null);
        onMetricsChanged?.();
      }
    } catch {
      setErrorMsg("Could not clear saved resume profile.");
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);

    const lower = file.name.toLowerCase();
    if (!lower.endsWith(".pdf") && !lower.endsWith(".docx")) {
      setErrorMsg("Please select a PDF (.pdf) or Word (.docx) resume.");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setErrorMsg("Resume file exceeds the 5 MB limit.");
      return;
    }
    setStagedFile(file);
    e.target.value = "";
  };

  const sendMessage = async (overrideText?: string) => {
    const text = (overrideText ?? inputText).trim();
    if ((!text && !stagedFile) || sending) return;

    setSending(true);
    setErrorMsg(null);
    startSendingPhases(Boolean(stagedFile), text);

    const tempId = `temp-${Date.now()}`;
    const optimisticMsg: ChatMessageRecord = {
      id: tempId,
      conversation_id: activeConvId || "pending",
      role: "user",
      content:
        text ||
        (stagedFile
          ? `Uploaded resume (${stagedFile.name}) for analysis and job recommendations.`
          : ""),
      citations: [],
      attachment_meta: stagedFile
        ? {
            file_name: stagedFile.name,
            file_size_bytes: stagedFile.size,
            file_type: stagedFile.name.toLowerCase().endsWith(".pdf")
              ? "pdf"
              : "docx",
            pii_redacted: redactPii,
          }
        : null,
      query_tokens_in: 0,
      query_tokens_out: 0,
      query_cost_usd: 0,
      latency_ms: 0,
      created_at: new Date().toISOString(),
    };

    setMessages((prev) => [...prev, optimisticMsg]);
    setInputText("");
    const fileToSend = stagedFile;
    setStagedFile(null);
    scrollToBottom();

    const fetchWithTransientRetry = async (
      makeReq: () => Promise<Response>
    ): Promise<Response> => {
      try {
        const res = await makeReq();
        if (res.status === 502 || res.status === 504) {
          await new Promise((r) => setTimeout(r, 1500));
          return await makeReq();
        }
        return res;
      } catch {
        // Retry once on transient network drop (e.g. Render proxy cold start)
        await new Promise((r) => setTimeout(r, 1500));
        return await makeReq();
      }
    };

    try {
      let res: Response;
      if (fileToSend) {
        res = await fetchWithTransientRetry(() => {
          const form = new FormData();
          form.append("file", fileToSend);
          if (userId) form.append("userId", userId);
          if (activeConvId) form.append("conversationId", activeConvId);
          if (text) form.append("message", text);
          form.append("redactPii", String(redactPii));
          return fetch("/api/resume", { method: "POST", body: form });
        });
      } else {
        res = await fetchWithTransientRetry(() =>
          fetch("/api/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              userId: userId || undefined,
              conversationId: activeConvId || undefined,
              message: text,
            }),
          })
        );
      }

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Something went wrong.");

      if (data.userId && data.userId !== userId) {
        onUserIdReady(data.userId);
      }

      setActiveConvId(data.conversationId);
      rememberActiveConv(data.conversationId);
      if (data.resumeProfile) setResumeProfile(data.resumeProfile);

      setMessages((prev) => [
        ...prev.filter((m) => m.id !== tempId),
        data.userMessage,
        data.assistantMessage,
      ]);

      const listRes = await fetch(
        `/api/sessions?userId=${encodeURIComponent(data.userId || userId)}`
      );
      if (listRes.ok) {
        const listData = await listRes.json();
        setConversations(listData.conversations || []);
        const updatedConv = (listData.conversations || []).find(
          (c: ConversationRecord) => c.id === data.conversationId
        );
        if (updatedConv) setActiveConv(updatedConv);
      }

      onMetricsChanged?.();
      scrollToBottom();

      // Stage 4 AI sentiment runs asynchronously via Next.js 15 after() (~1-2.5s);
      // quietly re-sync the sidebar once after 3.5s so updated AI emoji appears live without a page reload.
      const effectiveUid = data.userId || userId;
      if (effectiveUid) {
        if (postAfterSyncTimerRef.current !== null) {
          window.clearTimeout(postAfterSyncTimerRef.current);
        }
        postAfterSyncTimerRef.current = window.setTimeout(async () => {
          try {
            const syncRes = await fetch(
              `/api/sessions?userId=${encodeURIComponent(effectiveUid)}`
            );
            if (syncRes.ok) {
              const syncData = await syncRes.json();
              setConversations(syncData.conversations || []);
              onMetricsChanged?.();
            }
          } catch {
            // silent background refresh
          }
        }, 3500);
      }
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.id !== tempId));
      const msg = err instanceof Error ? err.message : "Failed to send message";
      setErrorMsg(
        /failed to fetch|network/i.test(msg)
          ? "Connection briefly interrupted while reaching the AI service. Please try sending again."
          : msg
      );
    } finally {
      clearSendingTimers();
      setSendingStatus("");
      setSending(false);
    }
  };

  const handleFeedback = async (
    messageId: string,
    sentiment: SentimentValue
  ) => {
    if (!activeConvId) return;
    const res = await fetch("/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        conversationId: activeConvId,
        messageId,
        sentiment,
      }),
    });
    if (res.ok) {
      const data = await res.json();
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId ? { ...m, feedback: data.feedback } : m
        )
      );
      setConversations((prev) =>
        prev.map((c) =>
          c.id === activeConvId
            ? {
                ...c,
                latest_sentiment: {
                  sentiment: data.feedback.sentiment,
                  source: data.feedback.source,
                  rationale: data.feedback.rationale || "",
                },
              }
            : c
        )
      );
      onMetricsChanged?.();
    }
  };

  const filteredConversations = conversations.filter((c) => {
    if (
      sidebarFilter === "jobs" &&
      !/resume|job|role|engineer|developer|hiring/i.test(
        `${c.title} ${c.last_message_preview || ""}`
      )
    ) {
      return false;
    }
    if (
      sidebarFilter === "rated" &&
      c.latest_sentiment?.source !== "HUMAN_PROVIDED"
    ) {
      return false;
    }
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      c.title.toLowerCase().includes(q) ||
      (c.last_message_preview || "").toLowerCase().includes(q)
    );
  });

  const convTokens =
    (activeConv?.total_tokens_in || 0) + (activeConv?.total_tokens_out || 0);
  const convCostUsd = activeConv?.total_cost_usd || 0;

  return (
    <div className="flex h-full w-full overflow-hidden bg-white">
      {/* ==================== LEFT CHAT LIST PANEL (WHATSAPP WEB) ==================== */}
      <aside
        className={`${
          mobileShowList ? "flex w-full" : "hidden md:flex md:w-[340px]"
        } shrink-0 flex-col border-r border-[#e9edef] bg-white`}
      >
        {/* WhatsApp Web Chats Header */}
        <div className="flex h-[60px] shrink-0 items-center justify-between px-4 bg-white">
          <h1 className="text-[20px] font-bold tracking-tight text-[#111b21]">
            Chats
          </h1>
          <button
            type="button"
            onClick={handleNewChat}
            title="Start new chat"
            className="flex h-9 w-9 items-center justify-center rounded-full text-[#54656f] transition hover:bg-[#f0f2f5] hover:text-[#111b21]"
          >
            <MessageSquarePlus className="h-5 w-5" />
          </button>
        </div>

        {/* Authentic WhatsApp Search Input */}
        <div className="px-3 pb-2">
          <div className="relative flex items-center">
            <Search className="pointer-events-none absolute left-3 h-4 w-4 text-[#54656f]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search or start new chat"
              className="w-full rounded-lg bg-[#f0f2f5] py-1.5 pl-10 pr-3 text-[13.5px] text-[#111b21] placeholder:text-[#667781] focus:outline-none focus:ring-1 focus:ring-[#00a884]/50"
            />
          </div>

          {/* Authentic WhatsApp Filter Chips */}
          <div className="mt-2 flex items-center gap-1.5">
            {(
              [
                { id: "all", label: "All" },
                { id: "jobs", label: "Jobs & Resumes" },
                { id: "rated", label: "Rated" },
              ] as const
            ).map((chip) => (
              <button
                key={chip.id}
                type="button"
                onClick={() => setSidebarFilter(chip.id)}
                className={`rounded-full px-3 py-1 text-[12px] font-medium transition ${
                  sidebarFilter === chip.id
                    ? "bg-[#e7fce3] text-[#008069]"
                    : "bg-[#f0f2f5] text-[#54656f] hover:bg-[#e9edef]"
                }`}
              >
                {chip.label}
              </button>
            ))}
          </div>
        </div>

        {/* Chat Thread List */}
        <div className="flex-1 overflow-y-auto divide-y divide-[#f0f2f5]">
          {loadingSessions ? (
            <div className="p-3 space-y-3">
              {[1, 2, 3].map((n) => (
                <div key={n} className="flex items-center gap-3 animate-pulse">
                  <div className="h-11 w-11 rounded-full bg-[#f0f2f5] shrink-0" />
                  <div className="flex-1 space-y-1.5">
                    <div className="h-3 w-3/5 rounded bg-[#f0f2f5]" />
                    <div className="h-2.5 w-4/5 rounded bg-[#f0f2f5]" />
                  </div>
                </div>
              ))}
            </div>
          ) : filteredConversations.length === 0 ? (
            <div className="px-6 py-12 text-center text-[13px] text-[#667781]">
              {conversations.length === 0
                ? "Your conversation history with Alumnx AI Labs will appear here."
                : "No chats match this filter."}
            </div>
          ) : (
            filteredConversations.map((c) => {
              const isSelected = c.id === activeConvId;
              const isResumeChat = /^resume:/i.test(c.title);
              return (
                <div
                  key={c.id}
                  onClick={() => loadConversation(c.id)}
                  className={`group flex cursor-pointer items-center gap-3 px-3 py-3 transition ${
                    isSelected ? "bg-[#f0f2f5]" : "bg-white hover:bg-[#f5f6f6]"
                  }`}
                >
                  {/* Contact Avatar */}
                  <div
                    className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full overflow-hidden ${
                      isResumeChat
                        ? "bg-[#008069] text-white"
                        : "bg-white p-1.5 ring-1 ring-[#d1d7db]"
                    }`}
                  >
                    {isResumeChat ? (
                      <Briefcase className="h-5 w-5" />
                    ) : (
                      <img
                        src="/alumnx-logo.png"
                        alt="Alumnx AI Labs"
                        className="h-full w-full object-contain"
                      />
                    )}
                  </div>

                  {/* Title + Preview */}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="truncate text-[14.5px] font-medium text-[#111b21]">
                        {c.title}
                      </p>
                      <span className="shrink-0 text-[11px] text-[#667781]">
                        {formatSidebarTime(c.updated_at)}
                      </span>
                    </div>

                    <div className="mt-0.5 flex items-center justify-between gap-2">
                      <p className="flex items-center gap-1 truncate text-[12.5px] text-[#667781]">
                        <CheckCheck className="h-3.5 w-3.5 shrink-0 text-[#53bdeb]" />
                        <span className="truncate">
                          {c.last_message_preview || "New conversation"}
                        </span>
                      </p>

                      <div className="flex items-center gap-1 shrink-0">
                        {c.latest_sentiment && (
                          <span
                            className="text-[12px]"
                            title={`${c.latest_sentiment.sentiment} (${
                              c.latest_sentiment.source === "HUMAN_PROVIDED"
                                ? "Human Provided"
                                : "AI Evaluated"
                            })`}
                          >
                            {c.latest_sentiment.sentiment === "happy"
                              ? "😊"
                              : c.latest_sentiment.sentiment === "neutral"
                              ? "😐"
                              : "😞"}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={(e) =>
                            requestDeleteChat(e, { id: c.id, title: c.title })
                          }
                          title="Delete chat"
                          aria-label={`Delete chat ${c.title}`}
                          className="opacity-100 md:opacity-0 md:group-hover:opacity-100 rounded p-1 text-[#667781] hover:bg-rose-50 hover:text-rose-600 transition"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* ==================== CENTER ACTIVE WHATSAPP CHAT ==================== */}
      <section
        className={`${
          mobileShowList ? "hidden md:flex" : "flex"
        } flex-1 flex-col min-w-0`}
      >
        {/* Iconic WhatsApp Emerald Header (Matches Alumnx Visual Reference) */}
        <header className="flex h-[60px] shrink-0 items-center justify-between bg-[#075e54] px-4 text-white shadow-[0_1px_2px_rgba(0,0,0,0.12)] z-10">
          <div
            onClick={() => setShowInfoDrawer((v) => !v)}
            className="flex items-center gap-3 min-w-0 cursor-pointer"
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setMobileShowList(true);
              }}
              className="md:hidden rounded-full p-1 hover:bg-white/10"
              aria-label="Back to chats"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>

            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white p-1.5 shadow-2xs overflow-hidden">
              <img
                src="/alumnx-logo.png"
                alt="Alumnx AI Labs"
                className="h-full w-full object-contain"
              />
            </div>

            <div className="min-w-0">
              <h2 className="truncate text-[15.5px] font-semibold leading-tight">
                Alumnx AI Labs Assistant
              </h2>
              <p className="text-[12px] text-white/80 leading-tight mt-0.5">
                {sending ? sendingStatus || "typing..." : "online"}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {/* Compact Conversation Cost Readout */}
            {convTokens > 0 && (
              <button
                type="button"
                onClick={() => setShowInfoDrawer((v) => !v)}
                className="hidden sm:inline-flex items-center gap-1.5 rounded-full bg-white/12 hover:bg-white/20 px-2.5 py-1 text-[11.5px] font-mono text-white/95 transition"
                title="View conversation token & cost summary"
              >
                <span>{convTokens.toLocaleString()} tok</span>
                <span className="opacity-50">·</span>
                <span>₹{(convCostUsd * 85).toFixed(2)}</span>
              </button>
            )}

            {/* Quick New Chat button on Mobile */}
            <button
              type="button"
              onClick={handleNewChat}
              title="Start new chat"
              aria-label="Start new chat"
              className="md:hidden flex h-9 w-9 items-center justify-center rounded-full hover:bg-white/10 transition"
            >
              <MessageSquarePlus className="h-5 w-5" />
            </button>

            {/* Info Drawer Toggle (WhatsApp Contact Info) */}
            <button
              type="button"
              onClick={() => setShowInfoDrawer((v) => !v)}
              title="Chat info, saved resume & privacy settings"
              className={`flex h-9 w-9 items-center justify-center rounded-full transition ${
                showInfoDrawer ? "bg-white/20" : "hover:bg-white/10"
              }`}
            >
              <Info className="h-5 w-5" />
            </button>
          </div>
        </header>

        {/* Authentic WhatsApp Beige Doodle Feed */}
        <div className="wa-wallpaper flex-1 overflow-y-auto px-3 sm:px-8 lg:px-14 py-4 space-y-2.5">
          {/* Date Chip */}
          <div className="flex justify-center">
            <span className="rounded-lg bg-white/90 px-3 py-1 text-[11.5px] font-medium text-[#54656f] shadow-[0_1px_0.5px_rgba(11,20,26,0.1)]">
              {new Date().toLocaleDateString(undefined, {
                month: "short",
                day: "numeric",
                year: "numeric",
              })}
            </span>
          </div>

          {/* Authentic WhatsApp Yellow Privacy Notice Pill */}
          <div className="flex justify-center pb-1">
            <div className="inline-flex items-center gap-1.5 rounded-lg bg-[#ffeecd]/95 px-3 py-1.5 text-[11.5px] text-[#54656f] shadow-[0_1px_0.5px_rgba(11,20,26,0.08)] max-w-lg text-center">
              <Lock className="h-3 w-3 shrink-0 text-[#8a6d3b]" />
              <span>
                Answers are strictly grounded in the Alumnx AI Labs Knowledge
                Base. Uploaded resumes are parsed in memory with PII redaction{" "}
                {redactPii ? "enabled" : "off"}.
              </span>
            </div>
          </div>

          {loadingConv ? (
            <div className="flex items-center justify-center py-12 text-[#54656f] gap-2 text-[13px]">
              <Loader2 className="h-4 w-4 animate-spin text-[#008069]" />
              Loading messages...
            </div>
          ) : messages.length === 0 ? (
            /* Authentic WhatsApp Business Welcome Bubble + Quick Reply Buttons */
            <div className="flex flex-col items-start space-y-2 pt-1">
              <div className="relative ml-2 max-w-[86%] md:max-w-[66%] rounded-lg rounded-tl-none bg-white px-3.5 pt-2.5 pb-2 shadow-[0_1px_0.5px_rgba(11,20,26,0.13)] text-[14.2px] text-[#111b21]">
                <svg
                  viewBox="0 0 8 13"
                  width="8"
                  height="13"
                  className="absolute top-0 -left-[8px] text-white fill-current"
                >
                  <path d="M1.533 3.568L8 12.193V1H2.812C1.042 1 .474 2.156 1.533 3.568z" />
                </svg>
                <p className="leading-[1.45]">
                  Hi! Welcome to <strong>Alumnx AI Labs</strong> 👋
                </p>
                <p className="mt-1.5 leading-[1.45] text-[#3b4a54]">
                  Ask me about our AI FDE Accelerator, syllabus, fees, cohorts,
                  or attach your <strong>PDF / Word resume</strong> (📎) to get
                  ranked job recommendations from Alumnx Jobs.
                </p>
                <div className="mt-1 flex justify-end text-[11px] text-[#667781]">
                  {formatTime(new Date().toISOString())}
                </div>
              </div>

              {/* WhatsApp Business Interactive Quick-Reply Buttons */}
              <div className="ml-2 flex flex-wrap gap-1.5 max-w-[86%] md:max-w-[66%]">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#e7fce3] hover:bg-[#d9fdd3] px-3 py-2 text-left text-[13px] font-semibold text-[#008069] shadow-[0_1px_0.5px_rgba(11,20,26,0.12)] border border-[#00a884]/25 transition"
                >
                  <Paperclip className="h-3.5 w-3.5" />
                  Upload Resume (PDF / DOCX)
                </button>
                {QUICK_REPLIES.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => sendMessage(q)}
                    className="rounded-lg bg-white/95 hover:bg-white px-3 py-2 text-left text-[13px] font-medium text-[#008069] shadow-[0_1px_0.5px_rgba(11,20,26,0.12)] border border-black/[0.04] transition hover:shadow-sm"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              {messages.map((msg) => (
                <ChatMessage
                  key={msg.id}
                  message={msg}
                  onFeedback={handleFeedback}
                />
              ))}

              {/* Contextual WhatsApp Quick-Reply Follow-Up Chips (after latest assistant reply) */}
              {!sending &&
                messages.length > 0 &&
                messages[messages.length - 1]?.role === "assistant" && (
                  <div className="pl-2 pt-0.5 flex flex-wrap gap-1.5 max-w-[85%]">
                    {getContextualFollowUps(messages, Boolean(resumeProfile)).map(
                      (chip) => (
                        <button
                          key={chip.label}
                          type="button"
                          onClick={() =>
                            chip.action === "upload"
                              ? fileInputRef.current?.click()
                              : sendMessage(chip.label)
                          }
                          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12.5px] font-medium shadow-[0_1px_0.5px_rgba(11,20,26,0.1)] border transition ${
                            chip.action === "upload"
                              ? "bg-[#e7fce3] hover:bg-[#d9fdd3] text-[#008069] border-[#00a884]/25 font-semibold"
                              : "bg-white/95 hover:bg-white text-[#008069] border-black/[0.06] hover:border-[#00a884]/35"
                          }`}
                        >
                          {chip.action === "upload" && (
                            <Paperclip className="h-3 w-3" />
                          )}
                          {chip.label}
                        </button>
                      )
                    )}
                  </div>
                )}
            </>
          )}

          {/* Compact WhatsApp Live Activity Status Bubble */}
          {sending && (
            <div className="flex justify-start">
              <div className="relative ml-2 inline-flex items-center gap-2 rounded-lg rounded-tl-none bg-white px-3 py-2 shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]">
                <svg
                  viewBox="0 0 8 13"
                  width="8"
                  height="13"
                  className="absolute top-0 -left-[8px] text-white fill-current"
                >
                  <path d="M1.533 3.568L8 12.193V1H2.812C1.042 1 .474 2.156 1.533 3.568z" />
                </svg>
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#00a884]" />
                <span className="text-[13px] font-medium text-[#54656f]">
                  {sendingStatus || "Thinking..."}
                </span>
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="mx-auto max-w-lg rounded-lg bg-white border border-rose-200 px-3.5 py-2 text-[12.5px] text-rose-700 shadow-xs flex items-center justify-between gap-2">
              <span>{errorMsg}</span>
              <button
                type="button"
                onClick={() => setErrorMsg(null)}
                className="text-rose-500 hover:text-rose-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          <div ref={chatEndRef} />
        </div>

        {/* Staged Resume Preview Strip */}
        {stagedFile && (
          <div className="bg-[#f0f2f5] border-t border-[#d1d7db] px-4 py-2 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-white ${
                  stagedFile.name.toLowerCase().endsWith(".pdf")
                    ? "bg-[#e53935]"
                    : "bg-[#1e88e5]"
                }`}
              >
                <FileText className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <p className="truncate text-[13px] font-medium text-[#111b21]">
                  {stagedFile.name}
                </p>
                <p className="text-[11px] text-[#667781]">
                  {(stagedFile.size / 1024).toFixed(0)} KB ·{" "}
                  {redactPii
                    ? "Email, Phone, PAN & Aadhaar auto-redacted"
                    : "PII scrubbing disabled"}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setStagedFile(null)}
              className="rounded-full p-1 text-[#54656f] hover:bg-[#e9edef]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Authentic WhatsApp Web Composer Bar */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendMessage();
          }}
          className="flex items-center gap-2 bg-[#f0f2f5] px-3 sm:px-4 py-2.5 border-t border-[#e9edef]"
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            className="hidden"
            onChange={handleFileChange}
          />
          <button
            type="button"
            disabled={sending}
            onClick={() => fileInputRef.current?.click()}
            title="Attach PDF or Word (.docx) resume"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#54656f] transition hover:bg-[#e9edef] hover:text-[#111b21] disabled:opacity-40"
          >
            <Paperclip className="h-5 w-5" />
          </button>

          <input
            type="text"
            value={inputText}
            disabled={sending}
            onChange={(e) => setInputText(e.target.value)}
            placeholder={
              stagedFile
                ? "Add a caption or preference (optional)..."
                : "Type a message"
            }
            className="flex-1 min-w-0 rounded-lg bg-white px-3.5 sm:px-4 py-2.5 text-[16px] sm:text-[14.5px] text-[#111b21] placeholder:text-[#667781] focus:outline-none disabled:opacity-60"
          />

          <button
            type="submit"
            disabled={sending || (!inputText.trim() && !stagedFile)}
            aria-label="Send message"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#00a884] text-white transition hover:bg-[#008069] disabled:bg-[#cfd6da] disabled:text-white"
          >
            {sending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4 ml-0.5" />
            )}
          </button>
        </form>
      </section>

      {/* ==================== RIGHT CONTACT / SESSION INFO DRAWER (WHATSAPP STYLE) ==================== */}
      {showInfoDrawer && (
        <>
          <div
            onClick={() => setShowInfoDrawer(false)}
            className="fixed inset-0 z-30 bg-black/30 lg:hidden"
            aria-hidden="true"
          />
          <aside className="fixed inset-y-0 right-0 z-40 w-full max-w-[340px] lg:static lg:z-auto lg:w-[320px] shrink-0 border-l border-[#e9edef] bg-[#f0f2f5] flex flex-col overflow-y-auto shadow-xl lg:shadow-none">
            <div className="flex h-[60px] shrink-0 items-center gap-3 bg-white px-4 border-b border-[#e9edef]">
            <button
              type="button"
              onClick={() => setShowInfoDrawer(false)}
              className="rounded-full p-1 text-[#54656f] hover:bg-[#f0f2f5]"
            >
              <X className="h-5 w-5" />
            </button>
            <span className="text-[15px] font-medium text-[#111b21]">
              Assistant Info
            </span>
          </div>

          <div className="space-y-2.5 p-3">
            {/* Identity Card */}
            <div className="rounded-lg bg-white p-4 text-center shadow-[0_1px_0.5px_rgba(11,20,26,0.08)]">
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-white p-2.5 shadow-xs ring-1 ring-[#d1d7db] overflow-hidden">
                <img
                  src="/alumnx-logo.png"
                  alt="Alumnx AI Labs"
                  className="h-full w-full object-contain"
                />
              </div>
              <h3 className="mt-2.5 text-[16px] font-semibold text-[#111b21]">
                Alumnx AI Labs Assistant
              </h3>
              <p className="text-[12px] text-[#667781]">
                Programs, Career Guidance &amp; Alumnx Jobs
              </p>
            </div>

            {/* Conversation Usage Card */}
            <div className="rounded-lg bg-white p-3.5 shadow-[0_1px_0.5px_rgba(11,20,26,0.08)] space-y-2">
              <p className="text-[12px] font-semibold text-[#008069] uppercase tracking-wide">
                This Conversation
              </p>
              <div className="grid grid-cols-2 gap-2 text-center">
                <div className="rounded-md bg-[#f0f2f5] p-2">
                  <p className="text-[11px] text-[#667781]">Tokens</p>
                  <p className="font-mono text-[14px] font-bold text-[#111b21]">
                    {convTokens.toLocaleString()}
                  </p>
                </div>
                <div className="rounded-md bg-[#f0f2f5] p-2">
                  <p className="text-[11px] text-[#667781]">Est. Cost</p>
                  <p className="font-mono text-[14px] font-bold text-[#008069]">
                    ₹{(convCostUsd * 85).toFixed(2)}
                  </p>
                  <p className="font-mono text-[10px] text-[#667781]">
                    ${convCostUsd.toFixed(5)}
                  </p>
                </div>
              </div>
            </div>

            {/* Privacy & Guardrails Control */}
            <div className="rounded-lg bg-white p-3.5 shadow-[0_1px_0.5px_rgba(11,20,26,0.08)] space-y-2.5">
              <p className="text-[12px] font-semibold text-[#008069] uppercase tracking-wide">
                Privacy &amp; Security
              </p>
              <button
                type="button"
                onClick={() => setRedactPii((v) => !v)}
                className="flex w-full items-center justify-between rounded-md bg-[#f0f2f5] px-3 py-2 text-left text-[12.5px] transition hover:bg-[#e9edef]"
              >
                <span className="inline-flex items-center gap-2 font-medium text-[#111b21]">
                  {redactPii ? (
                    <ShieldCheck className="h-4 w-4 text-[#008069]" />
                  ) : (
                    <ShieldOff className="h-4 w-4 text-amber-600" />
                  )}
                  Resume PII Redaction
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                    redactPii
                      ? "bg-[#e7fce3] text-[#008069]"
                      : "bg-amber-100 text-amber-800"
                  }`}
                >
                  {redactPii ? "ON" : "OFF"}
                </span>
              </button>
              <p className="text-[11.5px] leading-relaxed text-[#667781]">
                When enabled, your email, phone number, PAN, and Aadhaar are
                automatically removed before analysis. Uploaded resume files are
                parsed in memory and never stored.
              </p>
            </div>

            {/* Cross-Session Saved Resume Profile */}
            {resumeProfile && (
              <div className="rounded-lg bg-white p-3.5 shadow-[0_1px_0.5px_rgba(11,20,26,0.08)] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[12px] font-semibold text-[#008069] uppercase tracking-wide">
                    Saved Resume Memory
                  </p>
                  <button
                    type="button"
                    onClick={handleClearResumeMemory}
                    title="Erase saved resume profile from memory"
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-rose-600 hover:bg-rose-50 transition"
                  >
                    <Trash2 className="h-3 w-3" />
                    Clear
                  </button>
                </div>
                <p className="text-[13px] font-semibold text-[#111b21] truncate">
                  {resumeProfile.file_name}
                </p>
                <p className="text-[12px] text-[#667781]">
                  {resumeProfile.primary_domain} · {resumeProfile.seniority_level}
                </p>
                <div className="flex flex-wrap gap-1 pt-1">
                  {resumeProfile.skills.slice(0, 10).map((s) => (
                    <span
                      key={s}
                      className="rounded bg-[#f0f2f5] px-2 py-0.5 text-[11px] text-[#3b4a54]"
                    >
                      {s}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
          </aside>
        </>
      )}

      {/* ==================== DELETE CHAT CONFIRMATION MODAL ==================== */}
      {pendingDeleteConv && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-chat-title"
          onClick={() => !deletingConv && setPendingDeleteConv(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl border border-[#e9edef]"
          >
            <h3
              id="delete-chat-title"
              className="text-[16px] font-semibold text-[#111b21]"
            >
              Delete this chat?
            </h3>
            <p className="mt-2 text-[13.5px] leading-relaxed text-[#54656f]">
              Are you sure you want to permanently delete{" "}
              <span className="font-semibold text-[#111b21]">
                &ldquo;{pendingDeleteConv.title}&rdquo;
              </span>
              ? This will remove its message history and cannot be undone.
            </p>
            <div className="mt-5 flex items-center justify-end gap-2.5">
              <button
                type="button"
                disabled={deletingConv}
                onClick={() => setPendingDeleteConv(null)}
                className="rounded-full border border-[#d1d7db] bg-white px-4 py-2 text-[13px] font-semibold text-[#008069] hover:bg-[#f0f2f5] disabled:opacity-50 transition"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingConv}
                onClick={confirmDeleteChat}
                className="inline-flex items-center gap-1.5 rounded-full bg-rose-600 px-4 py-2 text-[13px] font-semibold text-white hover:bg-rose-700 disabled:opacity-60 transition"
              >
                {deletingConv && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {deletingConv ? "Deleting..." : "Delete chat"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}
