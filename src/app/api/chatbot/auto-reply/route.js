import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import { getUserFromRequest } from "@/lib/auth";
import { getOwnerContext } from "@/lib/carecamp";
import { connectDB } from "@/lib/db";
import { InboxConversation } from "@/lib/models";
import { dispatchAutoReply } from "@/lib/autoReply";
import { listRuns } from "@/lib/chatbotService";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * GET /api/chatbot/auto-reply
 *   -> danh sách hội thoại đang bị tắt AI + nhật ký auto-reply
 */
async function __GET(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const ctx = await getOwnerContext(user);
  await connectDB();

  const disabled = await InboxConversation.find({
    ownerKey: ctx.ownerKey,
    aiDisabled: true,
  })
    .select("conversationId customerName pageName aiDisabledReason updatedTime")
    .sort({ updatedTime: -1 })
    .limit(100)
    .lean();

  const runs = await listRuns(ctx.ownerKey, {
    type: "auto_reply",
    limit: 100,
  });

  return NextResponse.json({ ok: true, disabled, runs });
}

/**
 * POST /api/chatbot/auto-reply
 *   { action: "reenable", conversationId } -> bật lại AI cho 1 hội thoại
 *   { action: "test", conversationId }     -> chạy thử pipeline cho 1 hội thoại
 */
async function __POST(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const ctx = await getOwnerContext(user);
  const body = await req.json().catch(() => ({}));
  const action = String(body.action || "");
  const conversationId = String(body.conversationId || "");

  if (!conversationId) {
    return NextResponse.json({ error: "Thiếu conversationId" }, { status: 400 });
  }

  await connectDB();

  if (action === "reenable") {
    await InboxConversation.updateOne(
      { ownerKey: ctx.ownerKey, conversationId },
      { $set: { aiDisabled: false, aiDisabledReason: "" } }
    );
    return NextResponse.json({ ok: true, reenabled: true });
  }

  if (action === "test") {
    const conv = await InboxConversation.findOne({
      ownerKey: ctx.ownerKey,
      conversationId,
    }).lean();
    if (!conv) {
      return NextResponse.json({ error: "Không tìm thấy hội thoại" }, { status: 404 });
    }

    // Lấy msgId khách mới nhất
    const pageId = String(conv.pageId || "");
    const msgs = (conv.messages || [])
      .filter((m) => m && !m.isMine && String(m.from || "") !== pageId)
      .sort((a, b) => new Date(a.createdTime || 0) - new Date(b.createdTime || 0));
    const last = msgs[msgs.length - 1];
    if (!last) {
      return NextResponse.json(
        { error: "Hội thoại chưa có tin nhắn khách hàng nào" },
        { status: 400 }
      );
    }

    // Bỏ dấu "đã xử lý" để chạy lại được
    const { ChatbotProcessed } = await import("@/lib/models");
    await ChatbotProcessed.deleteMany({
      ownerKey: ctx.ownerKey,
      msgId: String(last.id),
    });

    const result = await dispatchAutoReply({
      ownerKey: ctx.ownerKey,
      pageId: conv.pageId,
      conversationId,
      msgId: String(last.id),
    });

    return NextResponse.json({ ok: true, result });
  }

  return NextResponse.json({ error: "Action không hợp lệ" }, { status: 400 });
}

export const GET = withJsonErrors(__GET);
export const POST = withJsonErrors(__POST);
