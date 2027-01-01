import { NextResponse } from "next/server";
import { getAnalyticsSummary } from "@/lib/db";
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
    const tzRaw = url.searchParams.get("tzOffsetMin");
    const tzParsed = tzRaw !== null ? Number(tzRaw) : null;
    const tzOffsetMin =
      tzParsed !== null && Number.isFinite(tzParsed) && Math.abs(tzParsed) <= 840
        ? tzParsed
        : null;

    const summary = await getAnalyticsSummary(filter, {
      fromIso,
      toIso,
      tzOffsetMin,
    });
    return NextResponse.json(summary);
  } catch (err) {
    return NextResponse.json(
      { error: sanitizeErrorMessage(err) },
      { status: 500 }
    );
  }
}
