"use client";

import React, { useState } from "react";
import {
  CheckCheck,
  FileText,
  BookOpen,
  ShieldCheck,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import { JobCard } from "./JobCard";
import type { ChatMessageRecord, KBCitation, SentimentValue } from "@/types/agent";

interface ChatMessageProps {
  message: ChatMessageRecord;
  usdToInr?: number;
  onFeedback: (messageId: string, sentiment: SentimentValue) => Promise<void>;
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

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function renderWhatsAppText(content: string) {
  const lines = content.split("\n");
  return lines.map((line, idx) => {
    const trimmed = line.trim();
    if (!trimmed) return <div key={idx} className="h-1.5" />;

    // Clean Markdown headings (# / ## / ###) -> bold WhatsApp section header
    const headingMatch = trimmed.match(/^#{1,4}\s+(.+)$/);
    if (headingMatch) {
      return (
        <p
          key={idx}
          className="mt-2 mb-0.5 text-[14.2px] font-bold text-[#111b21] leading-snug"
        >
          {headingMatch[1].replace(/\*\*/g, "")}
        </p>
      );
    }

    const isBullet = /^[-•*]\s+/.test(trimmed);
    const body = isBullet ? trimmed.replace(/^[-•*]\s+/, "") : line;

    const parts = body.split(
      /(\*\*\[[^\]]+\]\(https?:\/\/[^\s)]+\)\*\*|\[[^\]]+\]\(https?:\/\/[^\s)]+\)|\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`]+`|https?:\/\/[^\s)]+)/g
    );
    const rendered = parts.map((part, pIdx) => {
      const boldMdLink = part.match(/^\*\*\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)\*\*$/);
      if (boldMdLink) {
        return (
          <a
            key={pIdx}
            href={boldMdLink[2]}
            target="_blank"
            rel="noopener noreferrer"
            className="font-semibold text-[#027eb5] hover:underline"
          >
            {boldMdLink[1]}
          </a>
        );
      }
      const mdLink = part.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/);
      if (mdLink) {
        return (
          <a
            key={pIdx}
            href={mdLink[2]}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-[#027eb5] hover:underline"
          >
            {mdLink[1]}
          </a>
        );
      }
      if (part.startsWith("**") && part.endsWith("**")) {
        return (
          <strong key={pIdx} className="font-semibold text-[#111b21]">
            {part.slice(2, -2)}
          </strong>
        );
      }
      if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
        return (
          <em key={pIdx} className="italic text-[#3b4a54]">
            {part.slice(1, -1)}
          </em>
        );
      }
      if (part.startsWith("`") && part.endsWith("`")) {
        return (
          <code
            key={pIdx}
            className="rounded bg-black/[0.06] px-1 py-0.5 font-mono text-[12px] text-[#111b21]"
          >
            {part.slice(1, -1)}
          </code>
        );
      }
      if (/^https?:\/\//.test(part)) {
        return (
          <a
            key={pIdx}
            href={part}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[#027eb5] hover:underline break-all"
          >
            {part}
          </a>
        );
      }
      return <React.Fragment key={pIdx}>{part}</React.Fragment>;
    });

    if (isBullet) {
      return (
        <div key={idx} className="flex items-start gap-2 pl-0.5 my-0.5">
          <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-[#3b4a54]" />
          <span className="leading-[1.45]">{rendered}</span>
        </div>
      );
    }

    return (
      <p key={idx} className="leading-[1.45] my-0.5">
        {rendered}
      </p>
    );
  });
}

const REACTIONS: Array<{ value: SentimentValue; emoji: string; label: string }> = [
  { value: "happy", emoji: "😊", label: "Happy" },
  { value: "neutral", emoji: "😐", label: "Neutral" },
  { value: "not_happy", emoji: "😞", label: "Not happy" },
];

export function ChatMessage({
  message,
  usdToInr = 85,
  onFeedback,
}: ChatMessageProps) {
  const [showTrace, setShowTrace] = useState(false);
  const [showSources, setShowSources] = useState(false);
  const [selectedCitation, setSelectedCitation] = useState<KBCitation | null>(
    null
  );
  const [submittingFb, setSubmittingFb] = useState(false);

  const isUser = message.role === "user";
  const totalTokens =
    (message.query_tokens_in || 0) + (message.query_tokens_out || 0);
  const costInr = (message.query_cost_usd || 0) * usdToInr;
  const activeSentiment =
    message.feedback?.source === "HUMAN_PROVIDED"
      ? message.feedback.sentiment
      : null;

  const handleFbClick = async (sentiment: SentimentValue) => {
    setSubmittingFb(true);
    try {
      await onFeedback(message.id, sentiment);
    } finally {
      setSubmittingFb(false);
    }
  };

  return (
    <div
      className={`group flex w-full flex-col ${
        isUser ? "items-end" : "items-start"
      }`}
    >
      {/* Bubble wrapper with authentic WhatsApp corner tail */}
      <div
        className={`relative max-w-[86%] md:max-w-[70%] rounded-lg px-3 pt-2 pb-1.5 shadow-[0_1px_0.5px_rgba(11,20,26,0.13)] ${
          isUser
            ? "bg-[#d9fdd3] text-[#111b21] rounded-tr-none mr-2"
            : "bg-white text-[#111b21] rounded-tl-none ml-2"
        }`}
      >
        {/* Authentic SVG Speech Bubble Tail */}
        {isUser ? (
          <svg
            viewBox="0 0 8 13"
            width="8"
            height="13"
            className="absolute top-0 -right-[8px] text-[#d9fdd3] fill-current"
          >
            <path d="M5.188 1H0v11.193l6.467-8.625C7.526 2.156 6.958 1 5.188 1z" />
          </svg>
        ) : (
          <svg
            viewBox="0 0 8 13"
            width="8"
            height="13"
            className="absolute top-0 -left-[8px] text-white fill-current"
          >
            <path d="M1.533 3.568L8 12.193V1H2.812C1.042 1 .474 2.156 1.533 3.568z" />
          </svg>
        )}

        {/* Authentic WhatsApp Document Attachment Card (PDF / DOCX) */}
        {isUser && message.attachment_meta && (
          <div className="mb-1.5 flex items-center gap-2.5 rounded-md bg-black/[0.045] px-2.5 py-2">
            <div
              className={`flex h-9 w-8 shrink-0 items-center justify-center rounded font-bold text-[10px] uppercase text-white ${
                message.attachment_meta.file_type === "pdf"
                  ? "bg-[#e53935]"
                  : "bg-[#1e88e5]"
              }`}
            >
              <FileText className="h-4 w-4" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-medium text-[#111b21]">
                {message.attachment_meta.file_name}
              </p>
              <div className="flex items-center gap-1.5 text-[11px] text-[#667781]">
                <span className="uppercase">
                  {message.attachment_meta.file_type}
                </span>
                <span>·</span>
                <span>{formatBytes(message.attachment_meta.file_size_bytes)}</span>
                {message.attachment_meta.pii_redacted && (
                  <>
                    <span>·</span>
                    <span className="inline-flex items-center gap-0.5 text-[#008069] font-medium">
                      <ShieldCheck className="h-3 w-3" />
                      PII scrubbed
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Text Body */}
        <div className="text-[14.2px] text-[#111b21]">
          {renderWhatsAppText(message.content)}
        </div>

        {/* Ranked Job Cards (WhatsApp Business Interactive List Style) */}
        {!isUser && message.jobs && message.jobs.length > 0 && (
          <div className="mt-2.5 space-y-2">
            {message.jobs.map((job, idx) => (
              <JobCard key={`${job.job_url}-${idx}`} job={job} rank={idx + 1} />
            ))}
          </div>
        )}

        {/* Expandable KB Sources Panel (Only shown when clicked) */}
        {!isUser &&
          showSources &&
          message.citations &&
          message.citations.length > 0 && (
            <div className="mt-2 rounded-md border border-[#e9edef] bg-[#f7f8fa] p-2.5 text-[12px]">
              <div className="flex flex-wrap gap-1.5 mb-2">
                {message.citations.slice(0, 4).map((cit) => {
                  const active =
                    (selectedCitation?.chunk_id ||
                      message.citations[0].chunk_id) === cit.chunk_id;
                  return (
                    <button
                      key={cit.chunk_id}
                      type="button"
                      onClick={() => setSelectedCitation(cit)}
                      className={`rounded-full px-2 py-0.5 text-[11px] font-medium transition ${
                        active
                          ? "bg-[#008069] text-white"
                          : "bg-white border border-[#d1d7db] text-[#3b4a54] hover:bg-[#f0f2f5]"
                      }`}
                    >
                      {cit.title}
                    </button>
                  );
                })}
              </div>
              <div className="text-[11px] font-semibold text-[#008069] mb-0.5">
                {(selectedCitation || message.citations[0]).section_path}
              </div>
              <p className="whitespace-pre-wrap text-[11.5px] text-[#54656f] leading-relaxed">
                {(selectedCitation || message.citations[0]).snippet}
              </p>
            </div>
          )}

        {/* Expandable Stage-Wise Cost & Token Receipt (Only shown when clicked) */}
        {!isUser && showTrace && message.stages && message.stages.length > 0 && (
          <div className="mt-2 rounded-md border border-[#e9edef] bg-[#f7f8fa] p-2.5 text-[11.5px] text-[#3b4a54]">
            <div className="flex items-center justify-between mb-1.5">
              <span className="font-semibold text-[#111b21]">
                Stage-Wise Token &amp; Cost Breakdown
              </span>
              <span className="font-mono text-[11px] text-[#008069] font-semibold">
                ${message.query_cost_usd.toFixed(6)} · ₹{costInr.toFixed(3)} ·{" "}
                {message.latency_ms}ms
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#d1d7db] text-[10.5px] text-[#667781]">
                    <th className="py-1 pr-2 font-medium">Stage</th>
                    <th className="py-1 pr-2 font-medium">Model</th>
                    <th className="py-1 pr-2 text-right font-medium">In / Out</th>
                    <th className="py-1 pr-2 text-right font-medium">Time</th>
                    <th className="py-1 text-right font-medium">USD</th>
                  </tr>
                </thead>
                <tbody>
                  {message.stages.map((s, idx) => (
                    <tr key={idx} className="border-b border-[#e9edef]/80 last:border-0">
                      <td className="py-1 pr-2 font-mono text-[11px] text-[#111b21]">
                        {s.stage}
                      </td>
                      <td className="py-1 pr-2 text-[11px] text-[#667781]">
                        {s.model_name}
                      </td>
                      <td className="py-1 pr-2 text-right font-mono text-[11px]">
                        {s.input_tokens}/{s.output_tokens}
                      </td>
                      <td className="py-1 pr-2 text-right text-[11px] text-[#667781]">
                        {s.latency_ms}ms
                      </td>
                      <td className="py-1 text-right font-mono text-[11px] text-[#008069]">
                        ${s.cost_usd.toFixed(6)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Authentic Inline Bottom-Right Timestamp (+ Blue Ticks for User) */}
        <div className="mt-1 flex items-center justify-end gap-1 text-[11px] text-[#667781] select-none">
          <span>{formatTime(message.created_at)}</span>
          {isUser && <CheckCheck className="h-3.5 w-3.5 text-[#53bdeb]" />}
        </div>
      </div>

      {/* Subtle WhatsApp-Reaction Style Footer Under Assistant Bubbles (Clean, Zero Clutter) */}
      {!isUser && (
        <div className="ml-2 mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[#667781]">
          {/* WhatsApp Reaction Pill */}
          <div className="inline-flex items-center gap-0.5 rounded-full bg-white/90 border border-[#e9edef] px-1.5 py-0.5 shadow-[0_1px_1px_rgba(0,0,0,0.06)]">
            {REACTIONS.map((r) => {
              const selected = activeSentiment === r.value;
              return (
                <button
                  key={r.value}
                  type="button"
                  disabled={submittingFb}
                  onClick={() => handleFbClick(r.value)}
                  title={`Rate response: ${r.label} (Human Provided)`}
                  className={`rounded-full px-1.5 py-0.5 text-[12px] leading-none transition ${
                    selected
                      ? "bg-[#e7fce3] ring-1 ring-[#00a884] scale-105"
                      : "opacity-65 hover:opacity-100 hover:bg-[#f0f2f5]"
                  }`}
                >
                  {r.emoji}
                </button>
              );
            })}
            {activeSentiment && (
              <span className="pl-1 pr-1 text-[10px] font-medium text-[#008069]">
                Rated
              </span>
            )}
          </div>

          {/* Quiet KB Sources Trigger */}
          {message.citations && message.citations.length > 0 && (
            <button
              type="button"
              onClick={() => setShowSources((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] transition ${
                showSources
                  ? "bg-[#008069] text-white"
                  : "bg-white/80 text-[#54656f] border border-[#e9edef] hover:bg-white"
              }`}
            >
              <BookOpen className="h-3 w-3" />
              {message.citations.length} KB{" "}
              {message.citations.length === 1 ? "source" : "sources"}
            </button>
          )}

          {/* Quiet Token/Cost Trace Trigger */}
          {totalTokens > 0 && (
            <button
              type="button"
              onClick={() => setShowTrace((v) => !v)}
              className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 font-mono text-[10.5px] transition ${
                showTrace
                  ? "bg-[#111b21] text-white"
                  : "bg-white/80 text-[#54656f] border border-[#e9edef] hover:bg-white"
              }`}
              title="Inspect stage-wise token & cost breakdown"
            >
              {totalTokens.toLocaleString()} tok · ₹{costInr.toFixed(3)}
              {showTrace ? (
                <ChevronUp className="h-3 w-3 ml-0.5" />
              ) : (
                <ChevronDown className="h-3 w-3 ml-0.5" />
              )}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
