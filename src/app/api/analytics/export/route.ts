import ExcelJS from "exceljs";
import { NextResponse } from "next/server";
import { getAnalyticsSummary } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { sanitizeErrorMessage } from "@/lib/security";
import type { FeedbackSource } from "@/types/agent";

export const runtime = "nodejs";

function normalizeBound(raw: string | null, bound: "start" | "end"): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return bound === "start"
      ? `${trimmed}T00:00:00.000Z`
      : `${trimmed}T23:59:59.999Z`;
  }
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed).toISOString();
}

function safeSpreadsheetText(val: string): string {
  return /^[=+\-@\t\r]/.test(val) ? `'${val}` : val;
}

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: "FFE2E8F0" } },
  left: { style: "thin", color: { argb: "FFE2E8F0" } },
  bottom: { style: "thin", color: { argb: "FFE2E8F0" } },
  right: { style: "thin", color: { argb: "FFE2E8F0" } },
};

function styleHeaderRow(row: ExcelJS.Row, colCount: number, fillArgb = "FF1E1B4B") {
  row.height = 24;
  for (let c = 1; c <= colCount; c++) {
    const cell = row.getCell(c);
    cell.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fillArgb } };
    cell.alignment = { vertical: "middle", horizontal: c === 1 ? "left" : "center" };
    cell.border = THIN_BORDER;
  }
}

function styleSectionTitle(ws: ExcelJS.Worksheet, rowIdx: number, title: string, spanCols: number) {
  ws.mergeCells(rowIdx, 1, rowIdx, spanCols);
  const row = ws.getRow(rowIdx);
  row.height = 22;
  const cell = row.getCell(1);
  cell.value = title;
  cell.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FF1E1B4B" } };
  cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE0E7FF" } };
  cell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  for (let c = 1; c <= spanCols; c++) {
    row.getCell(c).border = THIN_BORDER;
  }
}

function formatReadableDate(iso: string, tzOffsetMin: number | null): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const offset = typeof tzOffsetMin === "number" ? tzOffsetMin : 0;
  const local = new Date(ms - offset * 60_000);
  const y = local.getUTCFullYear();
  const m = String(local.getUTCMonth() + 1).padStart(2, "0");
  const d = String(local.getUTCDate()).padStart(2, "0");
  const hh = String(local.getUTCHours()).padStart(2, "0");
  const mm = String(local.getUTCMinutes()).padStart(2, "0");
  return `${y}-${m}-${d} ${hh}:${mm}`;
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const src = url.searchParams.get("source");
    const filter: "ALL" | FeedbackSource =
      src === "HUMAN_PROVIDED" || src === "AI_EVALUATED" ? src : "ALL";

    const fromIso = normalizeBound(
      url.searchParams.get("from") || url.searchParams.get("startDate"),
      "start"
    );
    const toIso = normalizeBound(
      url.searchParams.get("to") || url.searchParams.get("endDate"),
      "end"
    );
    const rangeLabel = (url.searchParams.get("rangeLabel") || "All Time").slice(0, 60);
    const tzRaw = url.searchParams.get("tzOffsetMin");
    const tzParsed = tzRaw !== null ? Number(tzRaw) : null;
    const tzOffsetMin =
      tzParsed !== null && Number.isFinite(tzParsed) && Math.abs(tzParsed) <= 840
        ? tzParsed
        : null;

    const data = await getAnalyticsSummary(filter, { fromIso, toIso, tzOffsetMin });
    const usdToInr = getEnv().USD_TO_INR;

    const wb = new ExcelJS.Workbook();
    wb.creator = "Alumnx AI Labs — FDE Assistant";
    wb.created = new Date();

    // =========================================================================
    // TAB 1: EXECUTIVE SUMMARY
    // =========================================================================
    const summaryWs = wb.addWorksheet("Executive Summary", {
      views: [{ showGridLines: true }],
    });
    summaryWs.columns = [
      { width: 32 },
      { width: 22 },
      { width: 18 },
      { width: 36 },
    ];

    // Branded Banner
    summaryWs.mergeCells("A1:D1");
    const banner = summaryWs.getRow(1);
    banner.height = 34;
    const bCell = banner.getCell(1);
    bCell.value = "ALUMNX AI LABS — AGENT ANALYTICS REPORT";
    bCell.font = { name: "Calibri", size: 15, bold: true, color: { argb: "FFFFFFFF" } };
    bCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E1B4B" } };
    bCell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };

    // Metadata subtitle bar
    summaryWs.mergeCells("A2:D2");
    const metaRow = summaryWs.getRow(2);
    metaRow.height = 20;
    const mCell = metaRow.getCell(1);
    mCell.value = `Date Range: ${rangeLabel}   |   Feedback Filter: ${filter}   |   Storage: ${data.storage_mode === "supabase" ? "Supabase PostgreSQL (RLS)" : "Local Dev"}   |   Generated: ${formatReadableDate(new Date().toISOString(), tzOffsetMin)}`;
    mCell.font = { name: "Calibri", size: 10, italic: true, color: { argb: "FF475569" } };
    mCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F5F9" } };
    mCell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };

    // Section 1: KPIs
    let r = 4;
    styleSectionTitle(summaryWs, r++, "1. Executive KPIs", 4);
    const kpiHeader = summaryWs.getRow(r++);
    kpiHeader.values = ["Metric", "Value", "Unit / Secondary", "Notes"];
    styleHeaderRow(kpiHeader, 4, "FF312E81");

    const kpiRows: Array<[string, number | string, string, string, string?]> = [
      ["Total Conversations", data.kpis.total_conversations, "sessions", "Active conversations in selected range", "#,##0"],
      ["Total User Queries", data.kpis.total_queries, "messages", "End-user messages & resume uploads", "#,##0"],
      ["Input Tokens", data.kpis.total_tokens_in, "tokens", "Exact Gemini usageMetadata input count", "#,##0"],
      ["Output Tokens", data.kpis.total_tokens_out, "tokens", "Exact Gemini usageMetadata output count", "#,##0"],
      ["Total Tokens Consumed", data.kpis.total_tokens, "tokens", "Input + Output across all stages", "#,##0"],
      ["Estimated Cost (USD)", data.kpis.total_cost_usd, "USD", "Measured via stage-level pricing", "$#,##0.00000"],
      ["Estimated Cost (INR)", data.kpis.total_cost_inr, "INR", `Converted at ₹${usdToInr}/USD`, '"₹"#,##0.00'],
      ["Avg Assistant Latency", data.kpis.avg_latency_ms, "ms", "Mean end-to-end turn response time", "#,##0"],
    ];

    kpiRows.forEach(([metric, val, unit, note, numFmt], idx) => {
      const row = summaryWs.getRow(r++);
      row.height = 20;
      row.values = [metric, val, unit, note];
      const bg = idx % 2 === 1 ? "FFF8FAFC" : "FFFFFFFF";
      for (let c = 1; c <= 4; c++) {
        const cell = row.getCell(c);
        cell.font = {
          name: "Calibri",
          size: 10.5,
          bold: c <= 2,
          color: { argb: c === 2 && metric.includes("Cost") ? "FF047857" : "FF0F172A" },
        };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: bg } };
        cell.border = THIN_BORDER;
        cell.alignment = {
          vertical: "middle",
          horizontal: c === 2 ? "right" : c === 3 ? "center" : "left",
        };
        if (c === 2 && numFmt) cell.numFmt = numFmt;
      }
    });

    // Section 2: Feedback Sources
    r += 1;
    styleSectionTitle(summaryWs, r++, "2. Feedback Sources (Human Provided vs AI Evaluated)", 4);
    const fbHeader = summaryWs.getRow(r++);
    fbHeader.values = ["Feedback Source", "Conversations", "Share (%)", "Description"];
    styleHeaderRow(fbHeader, 4, "FF312E81");

    const fbRows: Array<[string, number, number, string, string]> = [
      [
        "Human Provided",
        data.feedback_sources.human_provided,
        data.feedback_sources.human_pct / 100,
        "Explicit Happy / Neutral / Not Happy click by user",
        "FFDBEAFE",
      ],
      [
        "AI Evaluated",
        data.feedback_sources.ai_evaluated,
        data.feedback_sources.ai_pct / 100,
        "Calibrated async context evaluation (overrides absent)",
        "FFF3E8FF",
      ],
    ];
    for (const [srcName, count, pct, desc, tint] of fbRows) {
      const row = summaryWs.getRow(r++);
      row.height = 20;
      row.values = [srcName, count, pct, desc];
      for (let c = 1; c <= 4; c++) {
        const cell = row.getCell(c);
        cell.font = { name: "Calibri", size: 10.5, bold: c <= 2, color: { argb: "FF0F172A" } };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: c === 1 ? tint : "FFFFFFFF" } };
        cell.border = THIN_BORDER;
        cell.alignment = { vertical: "middle", horizontal: c === 2 || c === 3 ? "right" : "left" };
        if (c === 2) cell.numFmt = "#,##0";
        if (c === 3) cell.numFmt = "0%";
      }
    }

    // Section 3: Sentiment Distribution
    r += 1;
    styleSectionTitle(summaryWs, r++, "3. Sentiment Distribution", 4);
    const sentHeader = summaryWs.getRow(r++);
    sentHeader.values = ["Sentiment", "Conversations", "Share (%)", "Filter Scope"];
    styleHeaderRow(sentHeader, 4, "FF312E81");

    const sentTotal = Math.max(1, data.sentiment_distribution.total);
    const sentRows: Array<[string, number, string, string]> = [
      ["Happy", data.sentiment_distribution.happy, "FFDCFCE7", "FF166534"],
      ["Neutral", data.sentiment_distribution.neutral, "FFFEF3C7", "FF92400E"],
      ["Not Happy", data.sentiment_distribution.not_happy, "FFFEE2E2", "FF991B1B"],
    ];
    for (const [label, count, bgArgb, txtArgb] of sentRows) {
      const row = summaryWs.getRow(r++);
      row.height = 20;
      row.values = [label, count, data.sentiment_distribution.total > 0 ? count / sentTotal : 0, filter];
      for (let c = 1; c <= 4; c++) {
        const cell = row.getCell(c);
        cell.font = {
          name: "Calibri",
          size: 10.5,
          bold: c <= 2,
          color: { argb: c === 1 ? txtArgb : "FF0F172A" },
        };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: c === 1 ? bgArgb : "FFFFFFFF" } };
        cell.border = THIN_BORDER;
        cell.alignment = { vertical: "middle", horizontal: c === 2 || c === 3 ? "right" : c === 4 ? "center" : "left" };
        if (c === 2) cell.numFmt = "#,##0";
        if (c === 3) cell.numFmt = "0.0%";
      }
    }

    // Section 4: Question Types
    r += 1;
    styleSectionTitle(summaryWs, r++, "4. Question Categories", 4);
    const qHeader = summaryWs.getRow(r++);
    qHeader.values = ["Question Category", "Queries", "Share (%)", "Classification Source"];
    styleHeaderRow(qHeader, 4, "FF312E81");

    data.question_types.forEach((q, idx) => {
      const row = summaryWs.getRow(r++);
      row.height = 20;
      row.values = [q.category, q.count, q.percentage / 100, "Stage 1 Intent Router"];
      const bg = idx % 2 === 1 ? "FFF8FAFC" : "FFFFFFFF";
      for (let c = 1; c <= 4; c++) {
        const cell = row.getCell(c);
        cell.font = { name: "Calibri", size: 10.5, bold: c === 1, color: { argb: "FF0F172A" } };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: bg } };
        cell.border = THIN_BORDER;
        cell.alignment = { vertical: "middle", horizontal: c === 2 || c === 3 ? "right" : "left" };
        if (c === 2) cell.numFmt = "#,##0";
        if (c === 3) cell.numFmt = "0%";
      }
    });

    // =========================================================================
    // TAB 2: CONVERSATIONS
    // =========================================================================
    const convWs = wb.addWorksheet("Conversations", {
      views: [{ state: "frozen", ySplit: 1 }],
    });
    convWs.columns = [
      { header: "#", key: "idx", width: 5 },
      { header: "Updated At", key: "updated", width: 18 },
      { header: "Conversation Title", key: "title", width: 28 },
      { header: "Sample Question", key: "question", width: 42 },
      { header: "Category", key: "category", width: 20 },
      { header: "Sentiment", key: "sentiment", width: 14 },
      { header: "Feedback Source", key: "source", width: 18 },
      { header: "AI Rationale", key: "rationale", width: 38 },
      { header: "Msgs", key: "msgs", width: 8 },
      { header: "Input Tok", key: "inTok", width: 12 },
      { header: "Output Tok", key: "outTok", width: 12 },
      { header: "Total Tok", key: "totTok", width: 12 },
      { header: "Cost (USD)", key: "usd", width: 13 },
      { header: "Cost (INR)", key: "inr", width: 12 },
    ];
    styleHeaderRow(convWs.getRow(1), 14);
    convWs.autoFilter = "A1:N1";

    let convSumIn = 0;
    let convSumOut = 0;
    let convSumUsd = 0;

    data.recent_conversations.forEach((c, idx) => {
      const totTok = c.tokens_in + c.tokens_out;
      const inr = Number((c.cost_usd * usdToInr).toFixed(2));
      convSumIn += c.tokens_in;
      convSumOut += c.tokens_out;
      convSumUsd += c.cost_usd;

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
          : "—";

      const row = convWs.addRow({
        idx: idx + 1,
        updated: formatReadableDate(c.updated_at, tzOffsetMin),
        title: safeSpreadsheetText(c.title),
        question: safeSpreadsheetText(c.sample_question),
        category: c.question_category,
        sentiment: sentLabel,
        source: srcLabel,
        rationale: safeSpreadsheetText(c.sentiment_rationale || ""),
        msgs: c.message_count,
        inTok: c.tokens_in,
        outTok: c.tokens_out,
        totTok,
        usd: c.cost_usd,
        inr,
      });
      row.height = 24;
      const zebra = idx % 2 === 1 ? "FFF8FAFC" : "FFFFFFFF";

      for (let col = 1; col <= 14; col++) {
        const cell = row.getCell(col);
        cell.font = { name: "Calibri", size: 10, color: { argb: "FF0F172A" } };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: zebra } };
        cell.border = THIN_BORDER;
        cell.alignment = {
          vertical: "middle",
          horizontal: col === 1 || col === 6 || col === 7 ? "center" : col >= 9 ? "right" : "left",
          wrapText: col === 3 || col === 4 || col === 8,
        };
      }

      // Color-code Sentiment cell
      const sCell = row.getCell(6);
      if (c.sentiment === "happy") {
        sCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDCFCE7" } };
        sCell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FF166534" } };
      } else if (c.sentiment === "neutral") {
        sCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFEF3C7" } };
        sCell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FF92400E" } };
      } else if (c.sentiment === "not_happy") {
        sCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFEE2E2" } };
        sCell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FF991B1B" } };
      }

      // Color-code Source cell
      const srcCell = row.getCell(7);
      if (c.sentiment_source === "HUMAN_PROVIDED") {
        srcCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDBEAFE" } };
        srcCell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FF1E40AF" } };
      } else if (c.sentiment_source === "AI_EVALUATED") {
        srcCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF3E8FF" } };
        srcCell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FF6B21A8" } };
      }

      row.getCell(9).numFmt = "#,##0";
      row.getCell(10).numFmt = "#,##0";
      row.getCell(11).numFmt = "#,##0";
      row.getCell(12).numFmt = "#,##0";
      row.getCell(13).numFmt = "$#,##0.00000";
      row.getCell(14).numFmt = '"₹"#,##0.00';
    });

    if (data.recent_conversations.length > 0) {
      const totRow = convWs.addRow({
        idx: "",
        updated: "",
        title: "TOTAL",
        question: `${data.recent_conversations.length} conversations`,
        category: "",
        sentiment: "",
        source: "",
        rationale: "",
        msgs: "",
        inTok: convSumIn,
        outTok: convSumOut,
        totTok: convSumIn + convSumOut,
        usd: Number(convSumUsd.toFixed(6)),
        inr: Number((convSumUsd * usdToInr).toFixed(2)),
      });
      totRow.height = 22;
      for (let col = 1; col <= 14; col++) {
        const cell = totRow.getCell(col);
        cell.font = { name: "Calibri", size: 10.5, bold: true, color: { argb: "FF1E1B4B" } };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE0E7FF" } };
        cell.border = THIN_BORDER;
        cell.alignment = { vertical: "middle", horizontal: col >= 9 ? "right" : "left" };
      }
      totRow.getCell(10).numFmt = "#,##0";
      totRow.getCell(11).numFmt = "#,##0";
      totRow.getCell(12).numFmt = "#,##0";
      totRow.getCell(13).numFmt = "$#,##0.00000";
      totRow.getCell(14).numFmt = '"₹"#,##0.00';
    }

    // =========================================================================
    // TAB 3: STAGE COSTS
    // =========================================================================
    const stageWs = wb.addWorksheet("Stage Costs", {
      views: [{ state: "frozen", ySplit: 1 }],
    });
    stageWs.columns = [
      { header: "Pipeline Stage", key: "stage", width: 26 },
      { header: "LLM Calls", key: "calls", width: 12 },
      { header: "Input Tokens", key: "inTok", width: 15 },
      { header: "Output Tokens", key: "outTok", width: 15 },
      { header: "Total Tokens", key: "totTok", width: 15 },
      { header: "Avg Latency (ms)", key: "lat", width: 18 },
      { header: "Cost (USD)", key: "usd", width: 14 },
      { header: "Cost (INR)", key: "inr", width: 14 },
      { header: "Cost Share", key: "share", width: 13 },
    ];
    styleHeaderRow(stageWs.getRow(1), 9);
    stageWs.autoFilter = "A1:I1";

    const totalStageCost = Math.max(
      1e-9,
      data.stage_costs.reduce((acc, s) => acc + s.cost_usd, 0)
    );
    let stCalls = 0;
    let stIn = 0;
    let stOut = 0;
    let stUsd = 0;

    data.stage_costs.forEach((s, idx) => {
      stCalls += s.calls;
      stIn += s.input_tokens;
      stOut += s.output_tokens;
      stUsd += s.cost_usd;

      const row = stageWs.addRow({
        stage: s.stage,
        calls: s.calls,
        inTok: s.input_tokens,
        outTok: s.output_tokens,
        totTok: s.input_tokens + s.output_tokens,
        lat: s.avg_latency_ms,
        usd: s.cost_usd,
        inr: Number((s.cost_usd * usdToInr).toFixed(2)),
        share: s.cost_usd / totalStageCost,
      });
      row.height = 21;
      const zebra = idx % 2 === 1 ? "FFF8FAFC" : "FFFFFFFF";
      for (let col = 1; col <= 9; col++) {
        const cell = row.getCell(col);
        cell.font = { name: "Calibri", size: 10.5, bold: col === 1, color: { argb: "FF0F172A" } };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: zebra } };
        cell.border = THIN_BORDER;
        cell.alignment = { vertical: "middle", horizontal: col === 1 ? "left" : "right" };
      }
      row.getCell(2).numFmt = "#,##0";
      row.getCell(3).numFmt = "#,##0";
      row.getCell(4).numFmt = "#,##0";
      row.getCell(5).numFmt = "#,##0";
      row.getCell(6).numFmt = "#,##0";
      row.getCell(7).numFmt = "$#,##0.00000";
      row.getCell(8).numFmt = '"₹"#,##0.00';
      row.getCell(9).numFmt = "0.0%";
    });

    if (data.stage_costs.length > 0) {
      const tRow = stageWs.addRow({
        stage: "TOTAL",
        calls: stCalls,
        inTok: stIn,
        outTok: stOut,
        totTok: stIn + stOut,
        lat: "",
        usd: Number(stUsd.toFixed(6)),
        inr: Number((stUsd * usdToInr).toFixed(2)),
        share: 1,
      });
      tRow.height = 22;
      for (let col = 1; col <= 9; col++) {
        const cell = tRow.getCell(col);
        cell.font = { name: "Calibri", size: 10.5, bold: true, color: { argb: "FF1E1B4B" } };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE0E7FF" } };
        cell.border = THIN_BORDER;
        cell.alignment = { vertical: "middle", horizontal: col === 1 ? "left" : "right" };
      }
      tRow.getCell(2).numFmt = "#,##0";
      tRow.getCell(3).numFmt = "#,##0";
      tRow.getCell(4).numFmt = "#,##0";
      tRow.getCell(5).numFmt = "#,##0";
      tRow.getCell(7).numFmt = "$#,##0.00000";
      tRow.getCell(8).numFmt = '"₹"#,##0.00';
      tRow.getCell(9).numFmt = "0.0%";
    }

    // =========================================================================
    // TAB 4: DAILY TREND
    // =========================================================================
    const dailyWs = wb.addWorksheet("Daily Trend", {
      views: [{ state: "frozen", ySplit: 1 }],
    });
    dailyWs.columns = [
      { header: "Date", key: "date", width: 16 },
      { header: "User Queries", key: "queries", width: 16 },
      { header: "Total Tokens", key: "tokens", width: 16 },
      { header: "Cost (USD)", key: "usd", width: 15 },
      { header: "Cost (INR)", key: "inr", width: 15 },
    ];
    styleHeaderRow(dailyWs.getRow(1), 5);
    dailyWs.autoFilter = "A1:E1";

    let dQueries = 0;
    let dTokens = 0;
    let dUsd = 0;

    data.daily_trend.forEach((d, idx) => {
      dQueries += d.queries;
      dTokens += d.tokens;
      dUsd += d.cost_usd;

      const row = dailyWs.addRow({
        date: d.date,
        queries: d.queries,
        tokens: d.tokens,
        usd: d.cost_usd,
        inr: Number((d.cost_usd * usdToInr).toFixed(2)),
      });
      row.height = 20;
      const zebra = idx % 2 === 1 ? "FFF8FAFC" : "FFFFFFFF";
      for (let col = 1; col <= 5; col++) {
        const cell = row.getCell(col);
        cell.font = { name: "Calibri", size: 10.5, bold: col === 1, color: { argb: "FF0F172A" } };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: zebra } };
        cell.border = THIN_BORDER;
        cell.alignment = { vertical: "middle", horizontal: col === 1 ? "center" : "right" };
      }
      row.getCell(2).numFmt = "#,##0";
      row.getCell(3).numFmt = "#,##0";
      row.getCell(4).numFmt = "$#,##0.00000";
      row.getCell(5).numFmt = '"₹"#,##0.00';
    });

    if (data.daily_trend.length > 0) {
      const tRow = dailyWs.addRow({
        date: "TOTAL",
        queries: dQueries,
        tokens: dTokens,
        usd: Number(dUsd.toFixed(6)),
        inr: Number((dUsd * usdToInr).toFixed(2)),
      });
      tRow.height = 22;
      for (let col = 1; col <= 5; col++) {
        const cell = tRow.getCell(col);
        cell.font = { name: "Calibri", size: 10.5, bold: true, color: { argb: "FF1E1B4B" } };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE0E7FF" } };
        cell.border = THIN_BORDER;
        cell.alignment = { vertical: "middle", horizontal: col === 1 ? "center" : "right" };
      }
      tRow.getCell(2).numFmt = "#,##0";
      tRow.getCell(3).numFmt = "#,##0";
      tRow.getCell(4).numFmt = "$#,##0.00000";
      tRow.getCell(5).numFmt = '"₹"#,##0.00';
    }

    const buffer = await wb.xlsx.writeBuffer();
    const stamp = new Date().toISOString().slice(0, 10);
    const filterTag = filter.toLowerCase();
    const fileName = `Alumnx_Analytics_${filterTag}_${stamp}.xlsx`;

    return new NextResponse(Buffer.from(buffer), {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${fileName}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: sanitizeErrorMessage(err) },
      { status: 500 }
    );
  }
}
