import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import { redisBackend, supportsPubSub } from "@/lib/redis";
import { queueStats } from "@/lib/jobQueue";

export const dynamic = "force-dynamic";

/**
 * GET /api/chatbot/health — trạng thái hệ thống (không cần đăng nhập).
 *
 * Dùng để:
 *   - Giám sát: biết Redis đang dùng backend nào, queue còn bao nhiêu job.
 *   - Debug: sau khi nâng cấp, xác nhận phần nào đang chạy đúng.
 */
async function __GET() {
  const q = await queueStats();

  let dbOk = false;
  let dbError = "";
  try {
    const { connectDB } = await import("@/lib/db");
    const mongoose = (await import("mongoose")).default;
    await connectDB();
    await mongoose.connection.db.admin().ping();
    dbOk = true;
  } catch (e) {
    dbError = e?.message || "không kết nối được";
  }

  return NextResponse.json({
    ok: true,
    at: new Date().toISOString(),
    redis: {
      backend: redisBackend(),
      pubsub: supportsPubSub(),
    },
    queue: q,
    mongo: { ok: dbOk, error: dbError },
  });
}

export const GET = withJsonErrors(__GET);
