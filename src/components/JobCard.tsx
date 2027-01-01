"use client";

import React, { useState } from "react";
import {
  Briefcase,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Check,
  AlertTriangle,
} from "lucide-react";
import type { RankedJobRecommendation } from "@/types/agent";

interface JobCardProps {
  job: RankedJobRecommendation;
  rank: number;
}

export function JobCard({ job, rank }: JobCardProps) {
  const [expanded, setExpanded] = useState(rank === 1);
  const isKeywordOnly =
    job.score_breakdown.seniority === 0 && job.missing_skills.length === 0;

  const fitTone =
    job.fit_score >= 80
      ? "text-[#008069] bg-[#e7fce3]"
      : job.fit_score >= 65
      ? "text-amber-800 bg-amber-50"
      : "text-[#54656f] bg-[#f0f2f5]";

  return (
    <div className="rounded-lg border border-[#e9edef] bg-[#f7f8fa] transition hover:bg-white">
      <div className="flex items-center justify-between gap-3 px-3 py-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white border border-[#e9edef] text-[#008069]">
            <Briefcase className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h4 className="truncate text-[13.5px] font-semibold text-[#111b21] leading-snug">
                {job.title}
              </h4>
              <span
                className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10.5px] font-semibold ${fitTone}`}
                title={
                  isKeywordOnly
                    ? `Query Match ${job.score_breakdown.skills}/45 · Role ${job.score_breakdown.role}/25 · Location ${job.score_breakdown.context}/10 (Upload resume for personalized fit)`
                    : `Skills ${job.score_breakdown.skills}/45 · Role ${job.score_breakdown.role}/25 · Seniority ${job.score_breakdown.seniority}/20 · Context ${job.score_breakdown.context}/10`
                }
              >
                {isKeywordOnly ? `${job.fit_score}% match` : `${job.fit_score}%`}
              </span>
            </div>
            <p className="truncate text-[12px] text-[#667781]">
              {job.company} · {job.location}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="rounded-md p-1 text-[#667781] hover:bg-[#e9edef] hover:text-[#111b21] transition"
            title={expanded ? "Hide match details" : "Show match details"}
          >
            {expanded ? (
              <ChevronUp className="h-4 w-4" />
            ) : (
              <ChevronDown className="h-4 w-4" />
            )}
          </button>
          <a
            href={job.job_url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-0.5 text-[12.5px] font-semibold text-[#027eb5] hover:underline"
          >
            View Job
            <ArrowUpRight className="h-3.5 w-3.5" />
          </a>
        </div>
      </div>

      {expanded && (
        <div className="border-t border-[#e9edef] bg-white/80 px-3 py-2 text-[12px] text-[#3b4a54] space-y-1.5 rounded-b-lg">
          {job.rationale && <p className="leading-relaxed">{job.rationale}</p>}

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#667781]">
            {isKeywordOnly ? (
              <>
                <span>Query Match {job.score_breakdown.skills}/45</span>
                <span>Role {job.score_breakdown.role}/25</span>
                <span>Location {job.score_breakdown.context}/10</span>
                <span className="italic text-[#008069]">
                  Upload resume for personalized seniority &amp; gap scoring
                </span>
              </>
            ) : (
              <>
                <span>Skills {job.score_breakdown.skills}/45</span>
                <span>Role {job.score_breakdown.role}/25</span>
                <span>Seniority {job.score_breakdown.seniority}/20</span>
                <span>Context {job.score_breakdown.context}/10</span>
              </>
            )}
          </div>

          {(job.matched_skills.length > 0 || job.missing_skills.length > 0) && (
            <div className="flex flex-wrap gap-1 pt-0.5">
              {job.matched_skills.map((s) => (
                <span
                  key={`m-${s}`}
                  className="inline-flex items-center gap-0.5 rounded bg-[#e7fce3] px-1.5 py-0.5 text-[10.5px] font-medium text-[#008069]"
                >
                  <Check className="h-2.5 w-2.5" />
                  {s}
                </span>
              ))}
              {job.missing_skills.map((s) => (
                <span
                  key={`g-${s}`}
                  className="inline-flex items-center gap-0.5 rounded bg-amber-50 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-800"
                >
                  <AlertTriangle className="h-2.5 w-2.5" />
                  Gap: {s}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
