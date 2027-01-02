import { NextResponse } from "next/server";
import {
  clearUserResumeMemory,
  createConversation,
  deleteConversation,
  ensureUser,
  getConversation,
  getConversationMessages,
  getLatestResumeProfile,
  listConversations,
} from "@/lib/db";
import { sanitizeErrorMessage } from "@/lib/security";

export const runtime = "nodejs";

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const userId = url.searchParams.get("userId");
    const conversationId = url.searchParams.get("conversationId");
    const includeAll = url.searchParams.get("all") === "true";

    if (conversationId) {
      const [conversation, messages] = await Promise.all([
        getConversation(conversationId),
        getConversationMessages(conversationId),
      ]);
      if (!conversation) {
        return NextResponse.json(
          { error: "Conversation not found." },
          { status: 404 }
        );
      }
      const resumeProfile = await getLatestResumeProfile(
        conversation.user_id,
        conversationId
      );
      return NextResponse.json({ conversation, messages, resumeProfile });
    }

    const user = await ensureUser(userId || undefined);
    const conversations = await listConversations(
      includeAll ? undefined : user.id
    );
    const latestResume = await getLatestResumeProfile(user.id);

    return NextResponse.json({
      user,
      conversations,
      latestResume,
    });
  } catch (err) {
    return NextResponse.json(
      { error: sanitizeErrorMessage(err) },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const user = await ensureUser(body.userId, body.displayName);
    const conversation = await createConversation(
      user.id,
      body.title || "New Chat"
    );
    return NextResponse.json({ user, conversation });
  } catch (err) {
    return NextResponse.json(
      { error: sanitizeErrorMessage(err) },
      { status: 500 }
    );
  }
}

export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url);
    const clearResume = url.searchParams.get("clearResume") === "true";
    const userId = url.searchParams.get("userId");
    const conversationId = url.searchParams.get("conversationId");

    if (clearResume && userId) {
      await clearUserResumeMemory(userId);
      return NextResponse.json({ cleared: true });
    }

    if (!conversationId) {
      return NextResponse.json(
        { error: "conversationId is required" },
        { status: 400 }
      );
    }
    await deleteConversation(conversationId);
    const latestResume = userId ? await getLatestResumeProfile(userId) : null;
    return NextResponse.json({ deleted: true, latestResume });
  } catch (err) {
    return NextResponse.json(
      { error: sanitizeErrorMessage(err) },
      { status: 500 }
    );
  }
}
