import { addStageLog, getConversationMessages, recordFeedback } from "@/lib/db";
import { callGemini, safeParseJson } from "@/lib/gemini";
import { SENTIMENT_EVAL_SYSTEM_PROMPT } from "./prompts";
import type { SentimentValue } from "@/types/agent";

interface SentimentResponse {
  sentiment?: SentimentValue;
  rationale?: string;
}

/**
 * Stage 4: Async AI-Evaluated Sentiment Classifier.
 * Evaluates full conversation context independently and stores result tagged strictly as AI_EVALUATED.
 * Never blocks user chat response latency.
 */
export async function evaluateConversationSentimentAsync(params: {
  conversationId: string;
  assistantMessageId: string;
}): Promise<void> {
  try {
    const messages = await getConversationMessages(params.conversationId);
    const recent = messages.slice(-8);
    if (recent.length === 0) return;

    const transcript = recent
      .map(
        (m) =>
          `${m.role === "user" ? "USER" : "ASSISTANT"}: ${m.content.slice(0, 400)}`
      )
      .join("\n");

    const res = await callGemini({
      stage: "sentiment_evaluator",
      systemInstruction: SENTIMENT_EVAL_SYSTEM_PROMPT,
      prompt: `Conversation Transcript:\n${transcript}`,
      temperature: 0.1,
      maxOutputTokens: 160,
      jsonMode: true,
    });

    const parsed = safeParseJson<SentimentResponse>(res.text, {
      sentiment: "neutral",
      rationale: "Standard informational conversation.",
    });

    const validSentiment: SentimentValue =
      parsed.sentiment === "happy" ||
      parsed.sentiment === "neutral" ||
      parsed.sentiment === "not_happy"
        ? parsed.sentiment
        : "neutral";

    await Promise.all([
      recordFeedback({
        conversationId: params.conversationId,
        messageId: params.assistantMessageId,
        sentiment: validSentiment,
        source: "AI_EVALUATED",
        rationale:
          parsed.rationale ||
          "Inferred from conversation tone and query resolution.",
      }),
      addStageLog(
        params.assistantMessageId,
        params.conversationId,
        res.telemetry
      ),
    ]);
  } catch {
    // Non-blocking background stage — never crash main chat flow
  }
}
