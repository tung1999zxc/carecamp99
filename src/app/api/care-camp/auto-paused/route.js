import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import { getUserFromRequest } from "@/lib/auth";
import { getOwnerContext } from "@/lib/carecamp";
import {
  autoResumeEmployee,
  getEmployeeSettings,
} from "@/lib/careCampService";
import { connectDB } from "@/lib/db";
import { CampLog } from "@/lib/models";
import { acquireScanLock, releaseScanLock } from "@/lib/metaGuard";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * GET /api/care-camp/auto-paused
 *   - Danh sách nhóm đã bị hệ thống tắt tự động.
 *
 * POST /api/care-camp/auto-paused
 *   - Quét lại các nhóm đã tắt tự động. Nếu chỉ số Facebook đã cập nhật
 *     và nhóm không còn vượt ngưỡng -> bật lại nhóm.
 */
async function __GET(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const ctx = await getOwnerContext(user);
  const settings = await getEmployeeSettings(ctx.ownerKey);

  await connectDB();
  const logs = await CampLog.find({
    ownerKey: ctx.ownerKey,
    type: "auto_pause",
  })
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();

  return NextResponse.json({
    data: {
      autoPaused: settings.autoPaused || [],
      recentPauses: logs.map((l) => ({
        adsetId: l.adsetId,
        adsetName: l.adsetName,
        campaignName: l.campaignName,
        accountId: l.accountId,
        message: l.message,
        createdAt: l.createdAt,
      })),
    },
  });
}

async function __POST(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const ctx = await getOwnerContext(user);
  if (!acquireScanLock(ctx.ownerKey)) {
    return NextResponse.json({
      ok: true,
      skipped: true,
      actions: [],
      message: "Đang có tiến trình quét khác chạy — bỏ qua lượt này.",
    });
  }

  try {
    const settings = await getEmployeeSettings(ctx.ownerKey);
    const { actions } = await autoResumeEmployee(settings, { force: true });
    return NextResponse.json({
      ok: true,
      skipped: false,
      actions,
      autoPaused: settings.autoPaused || [],
    });
  } catch (e) {
    console.error("Lỗi quét bật lại nhóm đã tắt tự động:", e);
    return NextResponse.json(
      { error: e?.message || "Lỗi khi quét bật lại nhóm." },
      { status: 400 }
    );
  } finally {
    releaseScanLock(ctx.ownerKey);
  }
}

export const GET = withJsonErrors(__GET);
export const POST = withJsonErrors(__POST);
