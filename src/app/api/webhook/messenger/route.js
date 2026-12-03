import { NextResponse } from "next/server";
import { handleWebhookPayload } from "@/lib/inboxService";
import {
  isValidWebhookToken,
  verifyMetaSignature,
  webhookVerifyToken,
} from "@/lib/webhookVerify";

export const dynamic = "force-dynamic";

/**
 * Webhook của Meta (Messenger Platform).
 *
 * GET  -> Meta gọi để bắt tay (hub.mode / hub.verify_token / hub.challenge)
 * POST -> Meta gửi event tin nhắn mới (có X-Hub-Signature-256)
 *
 * Callback URL đăng ký trong Meta Developers:
 *   https://<domain>/api/webhook/messenger
 */
export async function GET(req) {
  const url = new URL(req.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");

  if (mode === "subscribe" && isValidWebhookToken(token)) {
    // Phải trả về challenge dạng TEXT THUẦN (không JSON).
    return new Response(challenge || "", {
      status: 200,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  // Báo rõ nguyên nhân để debug được ngay (Meta chỉ thấy status code).
  const configured = webhookVerifyToken();
  if (!configured) {
    console.error(
      "[webhook] THIẾU META_WEBHOOK_VERIFY_TOKEN trong biến môi trường (server). " +
        "Hãy thêm vào .env / Vercel env rồi deploy lại."
    );
    return new Response("Forbidden: META_WEBHOOK_VERIFY_TOKEN chưa được cấu hình", {
      status: 403,
    });
  }

  if (mode !== "subscribe") {
    console.warn(`[webhook] hub.mode = "${mode}" (cần "subscribe").`);
  } else {
    console.warn(
      "[webhook] hub.verify_token không khớp META_WEBHOOK_VERIFY_TOKEN đang cấu hình."
    );
  }

  return new Response("Forbidden", { status: 403 });
}

/**
 * Nhận event từ Meta.
 *
 * ⚠️ Phải đọc RAW BODY (`req.text()`) chứ không dùng `req.json()` —
 *   hash HMAC được tính trên đúng byte gốc, re-serialize sẽ làm sai hash.
 */
export async function POST(req) {
  const rawBody = await req.text();
  const signature =
    req.headers.get("x-hub-signature-256") ||
    req.headers.get("x-hub-signature") ||
    "";

  // Chống giả mạo. Nếu chưa cấu hình FB_APP_SECRET thì bỏ qua kiểm tra
  // (chỉ nên xảy ra ở môi trường dev) và ghi cảnh báo.
  const secret = String(process.env.FB_APP_SECRET || "").trim();
  if (secret) {
    if (!verifyMetaSignature(rawBody, signature)) {
      console.warn("[webhook] Chữ ký không hợp lệ -> từ chối.");
      return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
    }
  } else {
    console.warn(
      "[webhook] Thiếu FB_APP_SECRET -> bỏ qua kiểm tra chữ ký (KHÔNG an toàn cho production)."
    );
  }

  let body = null;
  try {
    body = JSON.parse(rawBody || "{}");
  } catch {
    return NextResponse.json({ error: "Body không phải JSON hợp lệ" }, { status: 400 });
  }

  try {
    const result = await handleWebhookPayload(body);
    console.log(
      `[webhook] Đã xử lý ${result.processed} tin, bỏ qua ${result.skipped}` +
        (result.errors.length ? ` | lỗi: ${result.errors.join(" ; ")}` : "")
    );
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    console.error("[webhook] Lỗi xử lý payload:", e);
    // Trả 200 để Meta KHÔNG retry vô ích khi lỗi nằm ở phía ta.
    return NextResponse.json({ ok: false, error: e?.message || "Lỗi" }, { status: 200 });
  }
}
