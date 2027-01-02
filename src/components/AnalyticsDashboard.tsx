"use client";

import React, { useEffect, useState } from "react";
import {
  MessageSquare,
  MessageCircle,
  Cpu,
  DollarSign,
  RefreshCw,
  Smile,
  Meh,
  Frown,
  UserCheck,
  Bot,
  X,
  Eye,
  Clock,
  Layers,
  Database,
  ShieldCheck,
  Download,
  Calendar,
  Briefcase,
  FileText,
  TrendingUp,
} from "lucide-react";
import {
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Tooltip,
  ComposedChart,
  Line,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
} from "recharts";
import type {
  AnalyticsSummary,
  ChatMessageRecord,
  FeedbackSource,
} from "@/types/agent";

interface HealthInfo {
  model: string;
  storage_mode: "supabase" | "local_fallback";
  gemini_configured: boolean;
  mcp_configured: boolean;
  kb_chunks_loaded: number;
  kb_chunks_vectorized: number;
}

interface AnalyticsDashboardProps {
  refreshSignal: number;
  health?: HealthInfo | null;
}

const SENTIMENT_COLORS = {
  happy: "#22c55e",
  neutral: "#f59e0b",
  not_happy: "#ef4444",
};

type DatePreset = "all" | "today" | "yesterday" | "7d" | "30d" | "custom";

function formatLocalYmd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function localYmdToIsoBound(ymd: string, endOfDay: boolean): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!match) return null;
  const [, y, m, d] = match;
  const dt = endOfDay
    ? new Date(Number(y), Number(m) - 1, Number(d), 23, 59, 59, 999)
    : new Date(Number(y), Number(m) - 1, Number(d), 0, 0, 0, 0);
  return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
}

export function AnalyticsDashboard({
  refreshSignal,
  health,
}: AnalyticsDashboardProps) {
  const [data, setData] = useState<AnalyticsSummary | null>(null);
  const [sourceFilter, setSourceFilter] = useState<"ALL" | FeedbackSource>(
    "ALL"
  );
  const [datePreset, setDatePreset] = useState<DatePreset>("all");
  const [startDate, setStartDate] = useState<string>("");
  const [endDate, setEndDate] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [drillConvId, setDrillConvId] = useState<string | null>(null);
  const [drillMessages, setDrillMessages] = useState<ChatMessageRecord[]>([]);
  const [drillLoading, setDrillLoading] = useState(false);
  const [exportingXlsx, setExportingXlsx] = useState(false);

  const activeRangeLabel =
    datePreset === "all" && !startDate && !endDate
      ? "All Time"
      : startDate && endDate
      ? startDate === endDate
        ? startDate
        : `${startDate} to ${endDate}`
      : startDate
      ? `From ${startDate}`
      : `Up to ${endDate}`;

  const applyDatePreset = (preset: DatePreset) => {
    setDatePreset(preset);
    if (preset === "all") {
      setStartDate("");
      setEndDate("");
      return;
    }
    const now = new Date();
    const today = formatLocalYmd(now);
    if (preset === "today") {
      setStartDate(today);
      setEndDate(today);
    } else if (preset === "yesterday") {
      const yest = new Date(now);
      yest.setDate(yest.getDate() - 1);
      const yStr = formatLocalYmd(yest);
      setStartDate(yStr);
      setEndDate(yStr);
    } else if (preset === "7d") {
      const d7 = new Date(now);
      d7.setDate(d7.getDate() - 6);
      setStartDate(formatLocalYmd(d7));
      setEndDate(today);
    } else if (preset === "30d") {
      const d30 = new Date(now);
      d30.setDate(d30.getDate() - 29);
      setStartDate(formatLocalYmd(d30));
      setEndDate(today);
    }
  };

  const loadAnalytics = async (
    filter: "ALL" | FeedbackSource,
    fromYmd: string,
    toYmd: string
  ) => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        source: filter,
        tzOffsetMin: String(new Date().getTimezoneOffset()),
      });
      const fromIso = fromYmd ? localYmdToIsoBound(fromYmd, false) : null;
      const toIso = toYmd ? localYmdToIsoBound(toYmd, true) : null;
      if (fromIso) params.set("from", fromIso);
      if (toIso) params.set("to", toIso);

      const res = await fetch(`/api/analytics?${params.toString()}`);
      if (res.ok) {
        const json = await res.json();
        setData(json);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAnalytics(sourceFilter, startDate, endDate);
  }, [sourceFilter, startDate, endDate, refreshSignal]);

  const openDrillDown = async (convId: string) => {
    setDrillConvId(convId);
    setDrillLoading(true);
    try {
      const res = await fetch(
        `/api/sessions?conversationId=${encodeURIComponent(convId)}`
      );
      if (res.ok) {
        const json = await res.json();
        setDrillMessages(json.messages || []);
      }
    } finally {
      setDrillLoading(false);
    }
  };

  const triggerDownload = (content: string, mimeType: string, filename: string) => {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const csvCell = (val: string | number | null | undefined): string => {
    let str = val === null || val === undefined ? "" : String(val);
    // Prevent CSV spreadsheet formula injection
    if (/^[=+\-@\t\r]/.test(str)) {
      str = `'${str}`;
    }
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const exportAnalyticsExcel = async () => {
    if (!data || exportingXlsx) return;
    setExportingXlsx(true);
    try {
      const params = new URLSearchParams({
        source: sourceFilter,
        rangeLabel: activeRangeLabel,
        tzOffsetMin: String(new Date().getTimezoneOffset()),
      });
      const fromIso = startDate ? localYmdToIsoBound(startDate, false) : null;
      const toIso = endDate ? localYmdToIsoBound(endDate, true) : null;
      if (fromIso) params.set("from", fromIso);
      if (toIso) params.set("to", toIso);

      const res = await fetch(`/api/analytics/export?${params.toString()}`);
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const stamp = new Date().toISOString().slice(0, 10);
      const a = document.createElement("a");
      a.href = url;
      a.download = `Alumnx_Analytics_${sourceFilter.toLowerCase()}_${stamp}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } finally {
      setExportingXlsx(false);
    }
  };

  // Clean flat tabular CSV (1 tidy table — no messy stacked sections in Excel/Sheets)
  const exportAnalyticsCsv = () => {
    if (!data) return;
    const stamp = new Date().toISOString().slice(0, 10);
    const filterTag = sourceFilter.toLowerCase();
    const lines: string[] = [];
    const row = (cells: Array<string | number | null | undefined>) =>
      lines.push(cells.map(csvCell).join(","));

    row([
      "Date & Time",
      "Conversation Title",
      "Sample Question",
      "Question Category",
      "Sentiment",
      "Feedback Source",
      "AI Rationale",
      "Messages",
      "Input Tokens",
      "Output Tokens",
      "Total Tokens",
      "Cost (USD)",
      "Cost (INR)",
      "Date Range Filter",
    ]);

    for (const c of data.recent_conversations) {
      const sentLabel =
        c.sentiment === "happy"
          ? "Happy"
          : c.sentiment === "neutral"
          ? "Neutral"
          : c.sentiment === "not_happy"
          ? "Not Happy"
          : "Pending";
      const srcLabel =
        c.sentiment_source === "HUMAN_PROVIDED"
          ? "Human Provided"
          : c.sentiment_source === "AI_EVALUATED"
          ? "AI Evaluated"
          : "";
      row([
        new Date(c.updated_at).toLocaleString("en-IN"),
        c.title,
        c.sample_question,
        c.question_category,
        sentLabel,
        srcLabel,
        c.sentiment_rationale || "",
        c.message_count,
        c.tokens_in,
        c.tokens_out,
        c.tokens_in + c.tokens_out,
        c.cost_usd.toFixed(6),
        (c.cost_usd * 85).toFixed(2),
        activeRangeLabel,
      ]);
    }

    triggerDownload(
      "\uFEFF" + lines.join("\r\n"),
      "text/csv;charset=utf-8",
      `Alumnx_Conversations_${filterTag}_${stamp}.csv`
    );
  };

  const exportAnalyticsJson = () => {
    if (!data) return;
    const stamp = new Date().toISOString().slice(0, 10);
    const filterTag = sourceFilter.toLowerCase();
    const payload = {
      exported_at: new Date().toISOString(),
      date_range: {
        preset: datePreset,
        label: activeRangeLabel,
        start_date: startDate || null,
        end_date: endDate || null,
      },
      source_filter: sourceFilter,
      system_health: health || null,
      analytics: data,
    };
    triggerDownload(
      JSON.stringify(payload, null, 2),
      "application/json;charset=utf-8",
      `alumnx-analytics-${filterTag}-${stamp}.json`
    );
  };

  const donutData = data
    ? [
        {
          name: "Happy",
          value: data.sentiment_distribution.happy,
          color: SENTIMENT_COLORS.happy,
        },
        {
          name: "Neutral",
          value: data.sentiment_distribution.neutral,
          color: SENTIMENT_COLORS.neutral,
        },
        {
          name: "Not Happy",
          value: data.sentiment_distribution.not_happy,
          color: SENTIMENT_COLORS.not_happy,
        },
      ].filter((d) => d.value > 0)
    : [];

  return (
    <div className="h-full overflow-y-auto bg-slate-100 p-4 sm:p-6">
      <div className="mx-auto max-w-7xl space-y-5">
        {/* Executive Banner (Inspired by Participant Guide Page 7) */}
        <div className="rounded-2xl bg-gradient-to-r from-indigo-950 via-indigo-800 to-violet-700 p-5 text-white shadow-md flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white p-1.5 shadow-xs overflow-hidden">
                <img
                  src="/alumnx-logo.png"
                  alt="Alumnx AI Labs"
                  className="h-full w-full object-contain"
                />
              </div>
              <div>
                <h1 className="text-lg font-extrabold tracking-tight">
                  Alumnx AI Labs — Agent Analytics Dashboard
                </h1>
                <p className="text-xs text-indigo-200">
                  Live user interactions, Human Provided vs AI Evaluated
                  sentiment, stage-wise token consumption &amp; estimated cost
                </p>
              </div>
            </div>
          </div>

          {/* Feedback Source Filter Toggle */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-xl bg-white/10 p-1 border border-white/15 text-xs">
              {(["ALL", "HUMAN_PROVIDED", "AI_EVALUATED"] as const).map(
                (opt) => (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => setSourceFilter(opt)}
                    className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                      sourceFilter === opt
                        ? "bg-white text-indigo-900 shadow-xs"
                        : "text-indigo-100 hover:bg-white/10"
                    }`}
                  >
                    {opt === "ALL"
                      ? "All Sources"
                      : opt === "HUMAN_PROVIDED"
                      ? "Human Provided"
                      : "AI Evaluated"}
                  </button>
                )
              )}
            </div>
            <button
              type="button"
              onClick={exportAnalyticsExcel}
              disabled={!data || loading || exportingXlsx}
              title="Download formatted 4-sheet Excel report (.xlsx)"
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-white disabled:opacity-40 px-3 py-1.5 text-xs font-bold shadow-xs transition"
            >
              <Download className="h-3.5 w-3.5" />
              {exportingXlsx ? "Exporting..." : "Export Excel"}
            </button>
            <button
              type="button"
              onClick={exportAnalyticsCsv}
              disabled={!data || loading}
              title="Download clean flat Conversations CSV table"
              className="inline-flex items-center gap-1.5 rounded-xl bg-white/15 hover:bg-white/25 disabled:opacity-40 px-2.5 py-1.5 text-xs font-semibold transition"
            >
              CSV
            </button>
            <button
              type="button"
              onClick={exportAnalyticsJson}
              disabled={!data || loading}
              title="Download raw analytics snapshot as JSON"
              className="inline-flex items-center gap-1.5 rounded-xl bg-white/15 hover:bg-white/25 disabled:opacity-40 px-2.5 py-1.5 text-xs font-semibold transition"
            >
              JSON
            </button>
            <button
              type="button"
              onClick={() => loadAnalytics(sourceFilter, startDate, endDate)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white/15 hover:bg-white/25 px-3 py-1.5 text-xs font-semibold transition"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              />
              Refresh
            </button>
          </div>
        </div>

        {/* Date Range Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-2.5 shadow-2xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1.5 mr-1 text-xs font-semibold text-slate-700">
              <Calendar className="h-3.5 w-3.5 text-indigo-600" />
              Date Range:
            </span>
            {(
              [
                { id: "all", label: "All Time" },
                { id: "today", label: "Today" },
                { id: "yesterday", label: "Yesterday" },
                { id: "7d", label: "Last 7 Days" },
                { id: "30d", label: "Last 30 Days" },
              ] as const
            ).map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyDatePreset(p.id)}
                className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                  datePreset === p.id
                    ? "bg-indigo-600 text-white shadow-2xs"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="inline-flex items-center gap-1.5 text-slate-600 font-medium">
              From
              <input
                type="date"
                value={startDate}
                max={endDate || undefined}
                onChange={(e) => {
                  const val = e.target.value;
                  setDatePreset("custom");
                  setStartDate(val);
                  if (val && !endDate) setEndDate(val);
                }}
                className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-medium text-slate-800 focus:border-indigo-400 focus:bg-white focus:outline-none"
              />
            </label>
            <label className="inline-flex items-center gap-1.5 text-slate-600 font-medium">
              To
              <input
                type="date"
                value={endDate}
                min={startDate || undefined}
                onChange={(e) => {
                  const val = e.target.value;
                  setDatePreset("custom");
                  setEndDate(val);
                  if (val && !startDate) setStartDate(val);
                }}
                className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-medium text-slate-800 focus:border-indigo-400 focus:bg-white focus:outline-none"
              />
            </label>
            {(startDate || endDate) && (
              <button
                type="button"
                onClick={() => applyDatePreset("all")}
                className="rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-500 hover:bg-slate-100 hover:text-slate-800"
              >
                Reset
              </button>
            )}
          </div>
        </div>

        {/* System Runtime & Guardrails Strip (Admin View) */}
        {health && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-[11.5px] text-slate-600 shadow-2xs">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-800">
                <Database className="h-3.5 w-3.5 text-emerald-600" />
                {health.storage_mode === "supabase"
                  ? "Supabase PostgreSQL (RLS)"
                  : "Local Dev Store"}
              </span>
              <span>
                Model:{" "}
                <strong className="font-mono text-slate-800">
                  {health.model}
                </strong>
              </span>
              <span>
                KB Index:{" "}
                <strong className="text-slate-800">
                  {health.kb_chunks_loaded} chunks ({health.kb_chunks_vectorized}{" "}
                  vectorized)
                </strong>
              </span>
            </div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800">
              <ShieldCheck className="h-3.5 w-3.5" />
              MCP Search-Only Policy (post_job blocked)
            </span>
          </div>
        )}

        {/* 4 KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-2xl bg-white p-4 shadow-xs border border-slate-200/80 flex items-center gap-3.5">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
              <MessageSquare className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs font-medium text-slate-500">
                Total Conversations
              </p>
              <p className="text-2xl font-extrabold text-slate-900">
                {(data?.kpis.total_conversations ?? 0).toLocaleString()}
              </p>
            </div>
          </div>

          <div className="rounded-2xl bg-white p-4 shadow-xs border border-slate-200/80 flex items-center gap-3.5">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-sky-50 text-sky-600">
              <MessageCircle className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs font-medium text-slate-500">Total Queries</p>
              <div className="flex items-baseline gap-2">
                <p className="text-2xl font-extrabold text-slate-900">
                  {(data?.kpis.total_queries ?? 0).toLocaleString()}
                </p>
                <span className="text-[11px] text-slate-400">
                  avg {data?.kpis.avg_latency_ms ?? 0}ms
                </span>
              </div>
            </div>
          </div>

          <div className="rounded-2xl bg-white p-4 shadow-xs border border-slate-200/80 flex items-center gap-3.5">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-violet-50 text-violet-600">
              <Cpu className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs font-medium text-slate-500">Total Tokens</p>
              <p className="text-2xl font-extrabold text-slate-900">
                {(data?.kpis.total_tokens ?? 0).toLocaleString()}
              </p>
              <p className="text-[10.5px] text-slate-400">
                In: {(data?.kpis.total_tokens_in ?? 0).toLocaleString()} · Out:{" "}
                {(data?.kpis.total_tokens_out ?? 0).toLocaleString()}
              </p>
            </div>
          </div>

          <div className="rounded-2xl bg-white p-4 shadow-xs border border-slate-200/80 flex items-center gap-3.5">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
              <DollarSign className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs font-medium text-slate-500">
                Estimated Cost
              </p>
              <p className="text-2xl font-extrabold text-slate-900">
                ${(data?.kpis.total_cost_usd ?? 0).toFixed(4)}
              </p>
              <p className="text-[11px] font-semibold text-emerald-700">
                ≈ ₹{(data?.kpis.total_cost_inr ?? 0).toFixed(2)} INR
              </p>
            </div>
          </div>
        </div>

        {/* Row 2: Question Types | Sentiment Distribution | Feedback Source Split */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* Question Types */}
          <div className="rounded-2xl bg-white p-5 shadow-xs border border-slate-200/80">
            <h3 className="text-sm font-bold text-slate-900 mb-3">
              Question Types
            </h3>
            {!data || data.question_types.length === 0 ? (
              <p className="text-xs text-slate-400 py-8 text-center">
                Send a few queries in WhatsApp Chat to populate topic
                categories.
              </p>
            ) : (
              <div className="space-y-3">
                {data.question_types.map((qt) => (
                  <div key={qt.category}>
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="font-medium text-slate-700">
                        {qt.category}
                      </span>
                      <span className="font-bold text-slate-900">
                        {qt.percentage}%{" "}
                        <span className="font-normal text-slate-400">
                          ({qt.count})
                        </span>
                      </span>
                    </div>
                    <div className="h-2.5 w-full rounded-full bg-slate-100 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-indigo-600 to-violet-500 transition-all"
                        style={{ width: `${Math.max(4, qt.percentage)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Sentiment Distribution Donut */}
          <div className="rounded-2xl bg-white p-5 shadow-xs border border-slate-200/80">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-sm font-bold text-slate-900">
                Sentiment Distribution
              </h3>
              <span className="text-[10.5px] font-semibold text-slate-400">
                {sourceFilter === "ALL"
                  ? "All Sources"
                  : sourceFilter === "HUMAN_PROVIDED"
                  ? "Human Only"
                  : "AI Only"}
              </span>
            </div>
            {donutData.length === 0 ? (
              <p className="text-xs text-slate-400 py-10 text-center">
                No sentiment records for the selected filter yet.
              </p>
            ) : (
              <div className="flex items-center gap-3">
                <div className="h-44 w-44 shrink-0 relative">
                  <div className="pointer-events-none absolute inset-0 z-0 flex flex-col items-center justify-center">
                    <span className="text-xl font-extrabold text-slate-900">
                      {data?.sentiment_distribution.total ?? 0}
                    </span>
                    <span className="text-[10px] text-slate-500">Rated</span>
                  </div>
                  <div className="relative z-10 h-full w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={donutData}
                          dataKey="value"
                          nameKey="name"
                          innerRadius={48}
                          outerRadius={72}
                          paddingAngle={3}
                        >
                          {donutData.map((entry) => (
                            <Cell key={entry.name} fill={entry.color} />
                          ))}
                        </Pie>
                        <Tooltip
                          wrapperStyle={{ zIndex: 50, outline: "none" }}
                          contentStyle={{
                            borderRadius: "10px",
                            border: "1px solid #e2e8f0",
                            boxShadow: "0 4px 12px rgba(15,23,42,0.12)",
                            fontSize: "12px",
                            padding: "6px 10px",
                          }}
                        />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                <div className="flex-1 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
                      <Smile className="h-4 w-4 text-emerald-500" />
                      Happy
                    </span>
                    <span className="font-bold text-slate-900">
                      {data?.sentiment_distribution.happy ?? 0}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
                      <Meh className="h-4 w-4 text-amber-500" />
                      Neutral
                    </span>
                    <span className="font-bold text-slate-900">
                      {data?.sentiment_distribution.neutral ?? 0}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
                      <Frown className="h-4 w-4 text-rose-500" />
                      Not Happy
                    </span>
                    <span className="font-bold text-slate-900">
                      {data?.sentiment_distribution.not_happy ?? 0}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Feedback Source Separation (CRITICAL REQUIREMENT) */}
          <div className="rounded-2xl bg-white p-5 shadow-xs border border-slate-200/80 flex flex-col justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Feedback Source Breakdown
              </h3>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Strictly separates explicit user clicks from context-inferred AI
                evaluation.
              </p>

              <div className="mt-4 space-y-4">
                {/* Human Provided */}
                <div className="rounded-xl bg-blue-50/70 border border-blue-200 p-3">
                  <div className="flex items-center justify-between text-xs mb-1.5">
                    <span className="inline-flex items-center gap-1.5 font-bold text-blue-800">
                      <UserCheck className="h-4 w-4" />
                      Human Provided
                    </span>
                    <span className="font-extrabold text-blue-900">
                      {data?.feedback_sources.human_pct ?? 0}% (
                      {data?.feedback_sources.human_provided ?? 0})
                    </span>
                  </div>
                  <div className="h-2.5 w-full rounded-full bg-blue-100 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-blue-600 transition-all"
                      style={{
                        width: `${data?.feedback_sources.human_pct ?? 0}%`,
                      }}
                    />
                  </div>
                </div>

                {/* AI Evaluated */}
                <div className="rounded-xl bg-purple-50/70 border border-purple-200 p-3">
                  <div className="flex items-center justify-between text-xs mb-1.5">
                    <span className="inline-flex items-center gap-1.5 font-bold text-purple-800">
                      <Bot className="h-4 w-4" />
                      AI Evaluated
                    </span>
                    <span className="font-extrabold text-purple-900">
                      {data?.feedback_sources.ai_pct ?? 0}% (
                      {data?.feedback_sources.ai_evaluated ?? 0})
                    </span>
                  </div>
                  <div className="h-2.5 w-full rounded-full bg-purple-100 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-purple-600 transition-all"
                      style={{
                        width: `${data?.feedback_sources.ai_pct ?? 0}%`,
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Row 3: Dual-Axis Token & Cost Trend + Stage-Wise Breakdown */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-2xl bg-white p-5 shadow-xs border border-slate-200/80">
            <h3 className="text-sm font-bold text-slate-900 mb-3">
              Token Usage &amp; Cost Trend
            </h3>
            {!data || data.daily_trend.length === 0 ? (
              <p className="text-xs text-slate-400 py-14 text-center">
                Token and cost trend chart will populate after your first query.
              </p>
            ) : (
              <div className="h-56 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={data.daily_trend}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                    <YAxis
                      yAxisId="left"
                      tick={{ fontSize: 11 }}
                      stroke="#4f46e5"
                    />
                    <YAxis
                      yAxisId="right"
                      orientation="right"
                      tick={{ fontSize: 11 }}
                      stroke="#059669"
                    />
                    <Tooltip />
                    <Bar
                      yAxisId="left"
                      dataKey="tokens"
                      name="Tokens"
                      fill="#818cf8"
                      radius={[6, 6, 0, 0]}
                    />
                    <Line
                      yAxisId="right"
                      type="monotone"
                      dataKey="cost_usd"
                      name="Cost (USD)"
                      stroke="#059669"
                      strokeWidth={2.5}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>

          <div className="rounded-2xl bg-white p-5 shadow-xs border border-slate-200/80">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                <Layers className="h-4 w-4 text-indigo-600" />
                Stage-Wise Token &amp; Cost Breakdown
              </h3>
              <span className="text-[11px] text-slate-400">
                Gemini 3.1 Flash-Lite
              </span>
            </div>
            {!data || data.stage_costs.length === 0 ? (
              <p className="text-xs text-slate-400 py-14 text-center">
                No stage telemetry logged yet.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 pr-2">Stage</th>
                      <th className="py-2 pr-2 text-right">Calls</th>
                      <th className="py-2 pr-2 text-right">In / Out</th>
                      <th className="py-2 pr-2 text-right">Avg ms</th>
                      <th className="py-2 text-right">Cost ($)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.stage_costs.map((s) => (
                      <tr
                        key={s.stage}
                        className="border-b border-slate-100 hover:bg-slate-50"
                      >
                        <td className="py-2 pr-2 font-mono font-semibold text-indigo-700">
                          {s.stage}
                        </td>
                        <td className="py-2 pr-2 text-right">{s.calls}</td>
                        <td className="py-2 pr-2 text-right font-mono text-slate-600">
                          {s.input_tokens.toLocaleString()} /{" "}
                          {s.output_tokens.toLocaleString()}
                        </td>
                        <td className="py-2 pr-2 text-right text-slate-500">
                          {s.avg_latency_ms}ms
                        </td>
                        <td className="py-2 text-right font-mono font-bold text-emerald-700">
                          ${s.cost_usd.toFixed(6)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* Row 3B: Candidate Skill-Gap & Resume Discovery Funnel (Scope 2 Business Intelligence) */}
        <div className="rounded-2xl bg-white p-5 shadow-xs border border-slate-200/80">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div>
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                <Briefcase className="h-4 w-4 text-indigo-600" />
                Candidate Skill-Gap &amp; Resume Discovery Funnel
              </h3>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Aggregated career intelligence from uploaded resumes &amp; Alumnx
                Jobs MCP matches (highlights top skill gaps for AI FDE Accelerator
                demand).
              </p>
            </div>
            {data?.resume_funnel && data.resume_funnel.resumes_analyzed > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                <ShieldCheck className="h-3.5 w-3.5" />
                {data.resume_funnel.pii_redacted_pct}% PII Redacted
              </span>
            )}
          </div>

          {/* 4 Funnel Mini-Metrics */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
            <div className="rounded-xl bg-slate-50 border border-slate-200/70 p-3">
              <p className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
                <FileText className="h-3.5 w-3.5 text-indigo-500" />
                Resumes Analyzed
              </p>
              <p className="mt-1 text-xl font-extrabold text-slate-900">
                {data?.resume_funnel?.resumes_analyzed ?? 0}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 border border-slate-200/70 p-3">
              <p className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                PII Protected
              </p>
              <p className="mt-1 text-xl font-extrabold text-emerald-700">
                {data?.resume_funnel?.resumes_analyzed
                  ? `${data.resume_funnel.pii_redacted_pct}%`
                  : "—"}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 border border-slate-200/70 p-3">
              <p className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
                <Briefcase className="h-3.5 w-3.5 text-violet-600" />
                Jobs Matched (MCP)
              </p>
              <p className="mt-1 text-xl font-extrabold text-slate-900">
                {data?.resume_funnel?.jobs_recommended ?? 0}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 border border-slate-200/70 p-3">
              <p className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
                <TrendingUp className="h-3.5 w-3.5 text-amber-600" />
                Avg Job Fit Score
              </p>
              <p className="mt-1 text-xl font-extrabold text-indigo-700">
                {data?.resume_funnel?.jobs_recommended
                  ? `${data.resume_funnel.avg_fit_score}%`
                  : "—"}
              </p>
            </div>
          </div>

          {!data?.resume_funnel || data.resume_funnel.resumes_analyzed === 0 ? (
            <p className="text-xs text-slate-400 py-5 text-center border border-dashed border-slate-200 rounded-xl">
              Upload a PDF or Word resume in the WhatsApp tab to populate
              candidate skill-gap and seniority insights.
            </p>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {/* Left: Top Missing Skill Gaps */}
              <div>
                <p className="text-xs font-bold text-slate-800 mb-2.5">
                  Most Common Missing Skill Gaps (Canonical FDE Rubric)
                </p>
                <div className="space-y-2.5">
                  {data.resume_funnel.top_skill_gaps.map((g) => (
                    <div key={g.skill}>
                      <div className="flex items-center justify-between text-xs mb-1">
                        <span className="font-medium text-slate-700">
                          {g.skill}
                        </span>
                        <span className="font-semibold text-amber-700">
                          {g.percentage}% ({g.count}/{data.resume_funnel.resumes_analyzed})
                        </span>
                      </div>
                      <div className="h-2 w-full rounded-full bg-amber-50 overflow-hidden border border-amber-100">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-amber-500 to-orange-500"
                          style={{ width: `${Math.max(8, g.percentage)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Right: Seniority Mix & Top Existing Skills */}
              <div className="space-y-4">
                <div>
                  <p className="text-xs font-bold text-slate-800 mb-2">
                    Candidate Seniority Mix
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {data.resume_funnel.seniority_breakdown.map((s) => (
                      <span
                        key={s.level}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-50 border border-indigo-200 px-2.5 py-1 text-xs font-semibold text-indigo-800"
                      >
                        {s.level}
                        <span className="rounded-full bg-indigo-600 text-white px-1.5 py-0.2 text-[10px]">
                          {s.count}
                        </span>
                      </span>
                    ))}
                  </div>
                </div>

                <div>
                  <p className="text-xs font-bold text-slate-800 mb-2">
                    Top Skills Seen Across Candidates
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {data.resume_funnel.top_candidate_skills.map((sk) => (
                      <span
                        key={sk.skill}
                        className="inline-flex items-center gap-1 rounded-md bg-slate-100 border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-700"
                      >
                        {sk.skill}
                        <span className="text-[10px] font-bold text-slate-500">
                          ×{sk.count}
                        </span>
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Row 4: Conversation-Level Analytics Table */}
        <div className="rounded-2xl bg-white p-5 shadow-xs border border-slate-200/80">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Recent Conversations (Conversation-Level Analytics)
              </h3>
              <p className="text-[11px] text-slate-500">
                Click any row to inspect query-level tokens, stage traces, and
                sentiment source.
              </p>
            </div>
            <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-600">
              Storage:{" "}
              {data?.storage_mode === "supabase"
                ? "Supabase PostgreSQL"
                : "Local Dev Fallback"}
            </span>
          </div>

          {!data || data.recent_conversations.length === 0 ? (
            <p className="text-xs text-slate-400 py-8 text-center">
              No conversations recorded yet. Try chatting in the WhatsApp tab!
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3">#</th>
                    <th className="py-2 pr-3">User Question (Sample)</th>
                    <th className="py-2 pr-3">Category</th>
                    <th className="py-2 pr-3">Feedback</th>
                    <th className="py-2 pr-3">Sentiment Source</th>
                    <th className="py-2 pr-3 text-right">Tokens (In / Out)</th>
                    <th className="py-2 pr-3 text-right">Cost</th>
                    <th className="py-2 text-right">Trace</th>
                  </tr>
                </thead>
                <tbody>
                  {data.recent_conversations.map((row, idx) => (
                    <tr
                      key={row.id}
                      onClick={() => openDrillDown(row.id)}
                      className="cursor-pointer border-b border-slate-100 hover:bg-indigo-50/40 transition"
                    >
                      <td className="py-2.5 pr-3 text-slate-400 font-semibold">
                        {idx + 1}
                      </td>
                      <td className="py-2.5 pr-3 max-w-[280px] truncate font-medium text-slate-800">
                        {row.sample_question}
                      </td>
                      <td className="py-2.5 pr-3">
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                          {row.question_category}
                        </span>
                      </td>
                      <td className="py-2.5 pr-3">
                        {row.sentiment ? (
                          <span
                            className={`inline-flex items-center gap-1 font-semibold ${
                              row.sentiment === "happy"
                                ? "text-emerald-700"
                                : row.sentiment === "neutral"
                                ? "text-amber-600"
                                : "text-rose-600"
                            }`}
                          >
                            {row.sentiment === "happy"
                              ? "😊 Happy"
                              : row.sentiment === "neutral"
                              ? "😐 Neutral"
                              : "😞 Not Happy"}
                          </span>
                        ) : (
                          <span className="text-slate-400">Pending</span>
                        )}
                      </td>
                      <td className="py-2.5 pr-3">
                        {row.sentiment_source === "HUMAN_PROVIDED" ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-blue-100 border border-blue-200 px-2.5 py-0.5 text-[10.5px] font-bold text-blue-800">
                            <UserCheck className="h-3 w-3" />
                            Human Provided
                          </span>
                        ) : row.sentiment_source === "AI_EVALUATED" ? (
                          <div className="space-y-0.5">
                            <span
                              title={row.sentiment_rationale || "Inferred from user tone & conversation context"}
                              className="inline-flex items-center gap-1 rounded-full bg-purple-100 border border-purple-200 px-2.5 py-0.5 text-[10.5px] font-bold text-purple-800"
                            >
                              <Bot className="h-3 w-3" />
                              AI Evaluated
                            </span>
                            {row.sentiment_rationale && (
                              <p className="max-w-[210px] truncate text-[10px] text-slate-500" title={row.sentiment_rationale}>
                                {row.sentiment_rationale}
                              </p>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 text-right font-mono text-slate-700">
                        {row.tokens_in.toLocaleString()} /{" "}
                        {row.tokens_out.toLocaleString()}
                      </td>
                      <td className="py-2.5 pr-3 text-right font-mono font-bold text-emerald-700">
                        ${row.cost_usd.toFixed(5)}
                      </td>
                      <td className="py-2.5 text-right">
                        <span className="inline-flex items-center gap-1 text-indigo-600 font-semibold">
                          <Eye className="h-3.5 w-3.5" />
                          Inspect
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Conversation Drill-Down Drawer */}
      {drillConvId && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/40 backdrop-blur-[1px]">
          <div className="flex h-full w-full max-w-xl flex-col bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 bg-slate-50">
              <div>
                <h4 className="text-sm font-bold text-slate-900">
                  Conversation Drill-Down Trace
                </h4>
                <p className="text-[11px] font-mono text-slate-500">
                  ID: {drillConvId}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDrillConvId(null)}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {drillLoading ? (
                <p className="text-xs text-slate-500">Loading turns...</p>
              ) : (
                drillMessages.map((m) => (
                  <div
                    key={m.id}
                    className={`rounded-xl border p-3.5 text-xs ${
                      m.role === "user"
                        ? "bg-emerald-50/70 border-emerald-200"
                        : "bg-slate-50 border-slate-200"
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="font-bold uppercase tracking-wide text-[10px] text-slate-500">
                        {m.role} {m.intent ? `· ${m.intent}` : ""}
                      </span>
                      {m.role === "assistant" && (
                        <span className="inline-flex items-center gap-1 font-mono text-[10.5px] text-slate-600">
                          <Clock className="h-3 w-3" />
                          {m.latency_ms}ms · ${m.query_cost_usd.toFixed(6)}
                        </span>
                      )}
                    </div>
                    <p className="whitespace-pre-wrap text-slate-800 leading-relaxed">
                      {m.content}
                    </p>
                    {m.stages && m.stages.length > 0 && (
                      <div className="mt-2.5 pt-2 border-t border-slate-200/80 space-y-1">
                        {m.stages.map((s, i) => (
                          <div
                            key={i}
                            className="flex items-center justify-between font-mono text-[10.5px] text-slate-600"
                          >
                            <span className="text-indigo-700 font-semibold">
                              {s.stage} ({s.model_name})
                            </span>
                            <span>
                              {s.input_tokens}/{s.output_tokens} tok · $
                              {s.cost_usd.toFixed(6)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
