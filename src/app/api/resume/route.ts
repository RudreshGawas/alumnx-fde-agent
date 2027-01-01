import { after, NextResponse } from "next/server";
import { handleResumeTurn } from "@/agent/orchestrator";
import { checkRateLimit, getClientIdentifier } from "@/lib/rate-limit";
import { MAX_RESUME_BYTES, sanitizeErrorMessage } from "@/lib/security";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const clientIp = getClientIdentifier(req);
    const rl = checkRateLimit({
      bucketKey: `resume:${clientIp}`,
      maxRequests: 6,
      windowMs: 60_000,
    });
    if (!rl.allowed) {
      return NextResponse.json(
        {
          error: `Too many resume uploads. Please wait ${rl.retryAfterSec}s before uploading again.`,
        },
        {
          status: 429,
          headers: { "Retry-After": String(rl.retryAfterSec) },
        }
      );
    }

    const formData = await req.formData();
    const file = formData.get("file");

    if (!file || !(file instanceof File)) {
      return NextResponse.json(
        { error: "Please attach a PDF or DOCX resume file." },
        { status: 400 }
      );
    }

    if (file.size > MAX_RESUME_BYTES) {
      return NextResponse.json(
        { error: "Resume exceeds the 5 MB size limit." },
        { status: 400 }
      );
    }

    const userId = (formData.get("userId") as string | null) || null;
    const conversationId =
      (formData.get("conversationId") as string | null) || null;
    const userNote = (formData.get("message") as string | null) || "";
    const redactPiiRaw = formData.get("redactPii");
    const redactPii = redactPiiRaw === null ? true : redactPiiRaw !== "false";
    const displayName =
      (formData.get("displayName") as string | null) || undefined;

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const { runPostTurnSentiment, ...payload } = await handleResumeTurn({
      userId,
      conversationId,
      fileName: file.name,
      fileBuffer: buffer,
      userNote,
      redactPii,
      displayName,
      deferSentiment: true,
    });

    if (runPostTurnSentiment) {
      after(async () => {
        await runPostTurnSentiment();
      });
    }

    return NextResponse.json(payload);
  } catch (err) {
    const msg = sanitizeErrorMessage(err);
    const status =
      /unsupported|exceeds|valid pdf|valid word|scanned|guardrail|main document part|valid \.docx|corrupted zip|end of central directory|invalid pdf|password|encrypted/i.test(
        msg
      )
        ? 400
        : 500;
    return NextResponse.json({ error: msg }, { status });
  }
}
