import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import {
  queueStats,
  requeueStaleJobs,
  runWorkerOnce,
} from "@/lib/jobQueue";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/chatbot/worker — chạy worker xử lý job auto-reply nền.
 *
 * ⚠️ VÌ SAO CẦN?
 *   Meta webhook có timeout ~20s. Nếu chạy pipeline auto-reply đồng bộ
 *   trong webhook (gọi LLM + OCR + gửi tin) thì khi nhiều tin đến cùng
 *   lúc sẽ timeout → Meta retry → chạy lại → TỐN GẤP ĐÔI LLM + gửi
 *   tin trùng.
 *
 *   Nay webhook chỉ enqueue job (<10ms) và trả 200 cho Meta ngay.
 *   Worker này lấy job ra xử lý nền.
 *
 *   CÁCH CHẠY:
 *     - Vercel: thêm cron `* * * * *` vào vercel.json
 *     - VPS tự host: gọi endpoint này mỗi 5-10 giây, HOẶC chạy
 *       `npm run worker` (tiến trình node dài hạn — xử lý tức thì).
 */
async function __POST(req) {
  // ⚠️ PHẢI xác thực: endpoint này kích hoạt LLM + gửi tin qua Meta.
  //   Nếu ai cũng POST được → kẻ xấu gọi liên tục = đốt tiền LLM.
  //
  //   Vercel Cron tự gửi header `Authorization: Bearer $CRON_SECRET` khi
  //   biến môi trường CRON_SECRET được đặt → dùng chung secret với các
  //   cron khác trong dự án.
  const cronSecret = String(process.env.CRON_SECRET || "").trim();
  const authHeader = (req.headers.get("authorization") || "").replace(
    /^Bearer\s+/i,
    ""
  );
  const isVercelCron = (req.headers.get("x-vercel-cron") || "") !== "";
  const isCron =
    (!!cronSecret && authHeader === cronSecret) ||
    (!cronSecret && isVercelCron);

  if (!isCron) {
    return NextResponse.json(
      { error: "Không được phép gọi worker trực tiếp" },
      { status: 401 }
    );
  }

  const url = new URL(req.url);
  const limit = Number(url.searchParams.get("limit")) || 10;

  // Trả job bị kẹt (worker crash giữa chừng) về hàng đợi.
  await requeueStaleJobs(600);

  const stats = await runWorkerOnce(limit);
  return NextResponse.json({ ok: true, ...stats });
}

/**
 * GET /api/chatbot/worker — thống kê hàng đợi (debug).
 */
async function __GET(req) {
  const stats = await queueStats();
  return NextResponse.json({ ok: true, ...stats });
}

export const GET = withJsonErrors(__GET);
export const POST = withJsonErrors(__POST);
