import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import { getUserFromRequest } from "@/lib/auth";
import { getOwnerContext } from "@/lib/carecamp";
import {
  getAppWebhookStatus,
  getConversation,
  getConversationInsights,
  listConversations,
  listSelectedPages,
  listUserPages,
  loadConversationMessages,
  publicPageList,
  saveSelectedPages,
  sendReply,
  setWebhookSubscription,
  subscribeAppToWebhook,
  subscribePageToWebhook,
  syncConversations,
  unsubscribeAppFromWebhook,
  unsubscribePageFromWebhook,
  updateConversationTags,
  WEBHOOK_SUBSCRIBED_FIELDS,
} from "@/lib/inboxService";
import { webhookCallbackUrl } from "@/lib/webhookVerify";

export const dynamic = "force-dynamic";

/**
 * GET /api/care-camp/inbox
 *   ?mode=pages              -> danh sách Page mà token có quyền (để chọn)
 *   ?mode=selected           -> các Page đang chọn (lưu trong DB)
 *   ?mode=conversations      -> hội thoại gộp đã lưu trong DB
 *   ?conversationId=xxx      -> chi tiết 1 hội thoại
 */
async function __GET(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const ctx = await getOwnerContext(user);
  const url = new URL(req.url);
  const mode = url.searchParams.get("mode") || "conversations";

  try {
    if (mode === "pages") {
      const pages = await listUserPages(ctx.token);
      // Không gửi Page Access Token xuống trình duyệt
      return NextResponse.json({ ok: true, pages: publicPageList(pages) });
    }

    if (mode === "selected") {
      const pages = await listSelectedPages(ctx.ownerKey);
      return NextResponse.json({ ok: true, pages });
    }

    // Thông tin cấu hình webhook để UI hiển thị cho user.
    if (mode === "webhook") {
      // Trạng thái đăng ký ở cấp app — bắt buộc để Meta gửi event về
      // callback URL (subscribe từng Page chưa đủ).
      const appStatus = await getAppWebhookStatus();
      return NextResponse.json({
        ok: true,
        callbackUrl: webhookCallbackUrl(req.nextUrl?.origin || ""),
        subscribedFields: WEBHOOK_SUBSCRIBED_FIELDS,
        hasVerifyToken: !!String(
          process.env.META_WEBHOOK_VERIFY_TOKEN || ""
        ).trim(),
        appWebhook: appStatus,
      });
    }

    if (mode === "conversation") {
      const id = url.searchParams.get("conversationId") || "";
      const conv = await getConversation(
        ctx.ownerKey,
        id,
        url.searchParams.get("folder") || ""
      );
      if (!conv) return NextResponse.json({ error: "Không tìm thấy hội thoại" }, { status: 404 });
      return NextResponse.json({ ok: true, conversation: conv });
    }

    // Chi tiết sự kiện bổ sung (nguồn khách, optin/out, handover,
    // trạng thái giao/đọc, cảm xúc, postback) của 1 hội thoại.
    if (mode === "insights") {
      const id = url.searchParams.get("conversationId") || "";
      const data = await getConversationInsights(ctx.ownerKey, id);
      if (!data) {
        return NextResponse.json({ error: "Không tìm thấy hội thoại" }, { status: 404 });
      }
      return NextResponse.json({ ok: true, insights: data });
    }

    // Lazy-load tin nhắn: mỗi lần 10 tin.
    //   ?mode=messages&conversationId=xxx            -> 10 tin mới nhất
    //   ?mode=messages&conversationId=xxx&cursor=xxx -> 10 tin cũ hơn
    if (mode === "messages") {
      const id = url.searchParams.get("conversationId") || "";
      if (!id) {
        return NextResponse.json({ error: "Thiếu conversationId" }, { status: 400 });
      }
      const result = await loadConversationMessages({
        ownerKey: ctx.ownerKey,
        conversationId: id,
        folder: url.searchParams.get("folder") || "",
        userToken: ctx.token,
        cursor: url.searchParams.get("cursor") || "",
      });
      return NextResponse.json({ ok: true, ...result });
    }

    const conversations = await listConversations(ctx.ownerKey, {
      search: url.searchParams.get("search") || "",
      tag: url.searchParams.get("tag") || "",
      folder: url.searchParams.get("folder") || "",
    });
    return NextResponse.json({ ok: true, conversations });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Lỗi tải hộp thư" }, { status: 400 });
  }
}

/**
 * POST /api/care-camp/inbox
 *   { action: "savePages", pages: [...] }        -> lưu Page đã chọn vào DB
 *   { action: "refresh", folder }                 -> đồng bộ hội thoại từ Meta vào DB
 *   { action: "tag", conversationId, tags, mode } -> gắn / bỏ tag
 *   { action: "send", conversationId, text }      -> gửi tin nhắn trả lời
 */
async function __POST(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const ctx = await getOwnerContext(user);
  const body = await req.json().catch(() => ({}));

  try {
    if (body.action === "savePages") {
      // Gửi cả Page đã bỏ chọn (selected=false) để DB nhớ lựa chọn của user.
      const pages = await saveSelectedPages(ctx.ownerKey, body.pages || []);
      return NextResponse.json({ ok: true, pages });
    }

    if (body.action === "refresh") {
      const selected = await listSelectedPages(ctx.ownerKey);
      const active = selected.filter((p) => p.selected !== false);
      if (!active.length) {
        return NextResponse.json(
          { error: "Chưa chọn Page nào. Hãy tải danh sách Page và tick những Page cần theo dõi." },
          { status: 400 }
        );
      }
      const folder = body.folder || "inbox";
      const result = await syncConversations({
        ownerKey: ctx.ownerKey,
        userToken: ctx.token,
        pages: active,
        folder,
      });
      const conversations = await listConversations(ctx.ownerKey, { folder });
      return NextResponse.json({ ok: true, ...result, conversations });
    }

    if (body.action === "subscribeWebhook") {
      const selected = await listSelectedPages(ctx.ownerKey);
      const active = selected.filter((p) => p.selected !== false);
      const result = await setWebhookSubscription({
        ownerKey: ctx.ownerKey,
        userToken: ctx.token,
        pages: active,
      });

      // Đăng ký callback ở CẤP APP — bắt buộc, nếu thiếu thì Meta không
      // gửi event về callback URL dù từng Page đã subscribe thành công.
      const appResult = await subscribeAppToWebhook();
      const errors = [...(result.errors || [])];
      if (!appResult.ok) {
        errors.push("Đăng ký webhook cấp app: " + appResult.error);
      }

      // Phải trả kèm `error` — frontend đọc `data.error` để hiển thị,
      // nếu thiếu thì user chỉ thấy chữ "Lỗi xử lý" vô nghĩa.
      return NextResponse.json({
        ok: errors.length === 0,
        error: errors.length ? errors.join(" · ") : undefined,
        results: result.results || [],
        errors,
        appSubscribed: !!appResult.ok,
      });
    }

    if (body.action === "unsubscribeWebhook") {
      const selected = await listSelectedPages(ctx.ownerKey);
      const active = selected.filter((p) => p.selected !== false);
      const result = await setWebhookSubscription({
        ownerKey: ctx.ownerKey,
        userToken: ctx.token,
        pages: active,
        unsubscribe: true,
      });

      // Gỡ đăng ký callback ở cấp app cho khỏi nhận event thừa.
      const appResult = await unsubscribeAppFromWebhook();
      const errors = [...(result.errors || [])];
      if (!appResult.ok) {
        errors.push("Gỡ webhook cấp app: " + appResult.error);
      }

      return NextResponse.json({
        ok: errors.length === 0,
        error: errors.length ? errors.join(" · ") : undefined,
        results: result.results || [],
        errors,
        appSubscribed: false,
      });
    }

    if (body.action === "tag") {
      const tags = await updateConversationTags(
        ctx.ownerKey,
        body.conversationId,
        body.tags || [],
        body.mode || "add",
        body.folder || ""
      );
      if (!tags) return NextResponse.json({ error: "Không tìm thấy hội thoại" }, { status: 404 });
      return NextResponse.json({ ok: true, tags });
    }

    if (body.action === "send") {
      const text = String(body.text || "").trim();
      if (!text) return NextResponse.json({ error: "Nội dung trống" }, { status: 400 });
      const result = await sendReply({
        ownerKey: ctx.ownerKey,
        conversationId: body.conversationId,
        text,
        userToken: ctx.token,
        folder: body.folder || "",
      });
      return NextResponse.json(result);
    }

    return NextResponse.json({ error: "Action không hợp lệ" }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Lỗi xử lý" }, { status: 400 });
  }
}

export const GET = withJsonErrors(__GET);
export const POST = withJsonErrors(__POST);
