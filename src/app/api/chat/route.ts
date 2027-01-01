import { after, NextResponse } from "next/server";
import { z } from "zod";
import { handleTextTurn } from "@/agent/orchestrator";
import { checkRateLimit, getClientIdentifier } from "@/lib/rate-limit";
import { sanitizeErrorMessage } from "@/lib/security";

export const runtime = "nodejs";
export const maxDuration = 60;

const ChatBodySchema = z.object({
  userId: z.string().uuid().optional().nullable(),
  conversationId: z.string().uuid().optional().nullable(),
  message: z.string().min(1, "Message is required").max(4000),
  displayName: z.string().max(80).optional(),
});

export async function POST(req: Request) {
  try {
    const clientIp = getClientIdentifier(req);
    const rl = checkRateLimit({
      bucketKey: `chat:${clientIp}`,
      maxRequests: 15,
      windowMs: 60_000,
    });
    if (!rl.allowed) {
      return NextResponse.json(
        {
          error: `Rate limit exceeded. Please wait ${rl.retryAfterSec}s before sending another message.`,
        },
        {
          status: 429,
          headers: { "Retry-After": String(rl.retryAfterSec) },
        }
      );
    }

    const json = await req.json();
    const parsed = ChatBodySchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Invalid request payload." },
        { status: 400 }
      );
    }

    const { runPostTurnSentiment, ...payload } = await handleTextTurn({
      userId: parsed.data.userId,
      conversationId: parsed.data.conversationId,
      message: parsed.data.message,
      displayName: parsed.data.displayName,
      deferSentiment: true,
    });

    // Next.js 15 after(): guarantees Stage 4 AI sentiment completes cleanly on Vercel Serverless after response is sent
    if (runPostTurnSentiment) {
      after(async () => {
        await runPostTurnSentiment();
      });
    }

    return NextResponse.json(payload);
  } catch (err) {
    return NextResponse.json(
      { error: sanitizeErrorMessage(err) },
      { status: 500 }
    );
  }
}
