import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import { getUserFromRequest } from "@/lib/auth";
import { getOwnerContext } from "@/lib/carecamp";
import { listRuns } from "@/lib/chatbotService";
import {
  runMarketingForAllOwners,
  runMarketingTick,
} from "@/lib/marketingService";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * GET /api/chatbot/marketing
 *   ?type=auto_reply|marketing -> lọc loại nhật ký
 *   -> danh sách nhật ký gần đây
 */
async function __GET(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const ctx = await getOwnerContext(user);
  const url = new URL(req.url);
  const type = url.searchParams.get("type") || "";
  const limit = Number(url.searchParams.get("limit")) || 200;

  const runs = await listRuns(ctx.ownerKey, { type, limit });
  return NextResponse.json({ ok: true, runs });
}

/**
 * POST /api/chatbot/marketing
 *   { action: "run", force, pageId, specificIndex } -> chạy 1 lần tiếp thị
 *
 * Được gọi bởi:
 *   - Nút "📣 Gửi ngay" trong UI.
 *   - Cron Vercel (mỗi 5 phút).
 */
async function __POST(req) {
  const url = new URL(req.url);
  const body = await req.json().catch(() => ({}));

  // --- Chế độ CRON: quét cho TẤT CẢ owner ---
  const cronSecret = String(process.env.CRON_SECRET || "").trim();
  const authHeader = (req.headers.get("authorization") || "").replace(
    /^Bearer\s+/i,
    ""
  );
  const isVercelCron = (req.headers.get("x-vercel-cron") || "") !== "";
  const isCron =
    (!!cronSecret && authHeader === cronSecret) ||
    (!cronSecret && isVercelCron);

  if (isCron && !body.ownerKey) {
    const result = await runMarketingForAllOwners({
      limit: Number(body.limit) || 500,
    });
    return NextResponse.json(result);
  }

  // --- Chế độ thủ công: cần đăng nhập ---
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const ctx = await getOwnerContext(user);
  const action = String(body.action || "");

  if (action !== "run") {
    return NextResponse.json({ error: "Action không hợp lệ" }, { status: 400 });
  }

  const stat = await runMarketingTick(ctx.ownerKey, {
    force: body.force === true,
    pageId: String(body.pageId || ""),
    specificIndex:
      body.specificIndex === undefined || body.specificIndex === null
        ? null
        : Number(body.specificIndex),
    limit: Number(body.limit) || 100,
    // Chạy tay → quét TẤT CẢ hội thoại ứng viên (không dùng due-index).
    dueOnly: false,
  });

  return NextResponse.json({ ok: true, ...stat });
}

export const GET = withJsonErrors(__GET);
export const POST = withJsonErrors(__POST);
