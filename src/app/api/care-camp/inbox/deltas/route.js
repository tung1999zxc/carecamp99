import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import { getUserFromRequest } from "@/lib/auth";
import { getOwnerContext } from "@/lib/carecamp";
import { listDeltas } from "@/lib/deltaService";

export const dynamic = "force-dynamic";

/**
 * GET /api/care-camp/inbox?mode=deltas&since=<ISO timestamp>
 *
 * API DELTA — chỉ trả phần THAY ĐỔI (thay vì toàn bộ danh sách).
 *
 * ⚠️ VÌ SAO CẦN (cho quy mô 100.000 user):
 *   API cũ `?mode=conversations` trả TOÀN BỘ danh sách (~80KB) mỗi 5
 *   giây, dù không có gì thay đổi:
 *     - Băng thông: 12 × 80KB × 100k user = ~1,4 TB/tháng
 *     - Vercel invocation: 28,8 triệu/ngày (vượt quota Hobby 100k/ngày)
 *
 *   API delta chỉ trả conversation có `updatedTime > since`, kèm luôn nội
 *   dung tin nhắn mới (đọc từ bảng `inbox_messages` do webhook ghi sẵn):
 *     - Payload: ~1-3KB thay vì ~80KB  (−97%)
 *     - KHÔNG cần gọi Meta Graph API ở tầng trình duyệt nữa
 *
 * Client lưu `serverTime` của lần gọi trước và dùng làm `since` cho
 * lần sau → không trùng, không sót tin.
 */
async function __GET(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const ctx = await getOwnerContext(user);
  const url = new URL(req.url);
  const since = url.searchParams.get("since") || "";
  const folder = url.searchParams.get("folder") || "inbox";
  const limit = Number(url.searchParams.get("limit")) || 200;

  const result = await listDeltas({
    ownerKey: ctx.ownerKey,
    folder,
    since,
    limit,
  });

  return NextResponse.json({ ok: true, ...result });
}

export const GET = withJsonErrors(__GET);
