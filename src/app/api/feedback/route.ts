import { NextResponse } from "next/server";
import { z } from "zod";
import { recordFeedback } from "@/lib/db";
import { sanitizeErrorMessage } from "@/lib/security";

export const runtime = "nodejs";

const FeedbackSchema = z.object({
  conversationId: z.string().uuid(),
  messageId: z.string().uuid().optional().nullable(),
  sentiment: z.enum(["happy", "neutral", "not_happy"]),
  note: z.string().max(300).optional(),
});

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const parsed = FeedbackSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Invalid feedback payload." },
        { status: 400 }
      );
    }

    const event = await recordFeedback({
      conversationId: parsed.data.conversationId,
      messageId: parsed.data.messageId ?? null,
      sentiment: parsed.data.sentiment,
      source: "HUMAN_PROVIDED",
      rationale: parsed.data.note || "Explicitly rated by user in chat UI.",
    });

    return NextResponse.json({ feedback: event });
  } catch (err) {
    return NextResponse.json(
      { error: sanitizeErrorMessage(err) },
      { status: 500 }
    );
  }
}
