import { NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { getOwnerContext } from "@/lib/carecamp";
import {
  cleanIds,
  getEmployeeSettings,
  scanEmployee,
} from "@/lib/careCampService";
import { connectDB } from "@/lib/db";
import { acquireScanLock, releaseScanLock } from "@/lib/metaGuard";
import { CareCampEmployee } from "@/lib/models";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * GET /api/care-camp/check
 *  - Đăng nhập: quét cho nhân viên đang đăng nhập.
 *  - ?fresh=1: bấm tay, bỏ qua khoảng cách 50 giây.
 *  - Cron: quét nhân viên đang bật giám sát.
 *
 * scanEmployee giữ một lần đọc Graph và một lần tắt nhóm mỗi 50 giây
 * cho mỗi tài khoản, dùng chung giữa cron và mọi tab.
 */
export async function GET(req) {
  const url = new URL(req.url);
  const cronSecret = (process.env.CRON_SECRET || "").trim();
  const authHeader = (req.headers.get("authorization") || "").replace(
    /^Bearer\s+/i,
    ""
  );
  const isVercelCron = (req.headers.get("x-vercel-cron") || "") !== "";
  const isCron =
    (!!cronSecret && authHeader === cronSecret) ||
    (!cronSecret && isVercelCron);
  const force = url.searchParams.get("fresh") === "1";
  const accountIds = cleanIds(url.searchParams.get("ids"));

  if (!isCron) {
    const user = await getUserFromRequest(req);
    if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

    const ctx = await getOwnerContext(user);
    if (!acquireScanLock(ctx.ownerKey)) {
      return NextResponse.json({
        ok: true,
        skipped: true,
        checkedAt: new Date().toISOString(),
        employeesChecked: 0,
        actions: [],
        data: [],
        message: "Đang có tiến trình quét khác chạy — bỏ qua lượt này.",
      });
    }
    try {
      const settings = await getEmployeeSettings(ctx.ownerKey);
      const { actions, skipped, data } = await scanEmployee(settings, {
        force,
        accountIds,
      });
      return NextResponse.json({
        ok: true,
        skipped: !!skipped,
        checkedAt: new Date().toISOString(),
        employeesChecked: skipped ? 0 : 1,
        actions,
        data,
      });
    } finally {
      releaseScanLock(ctx.ownerKey);
    }
  }

  await connectDB();
  const configs = await CareCampEmployee.find({}).lean();
  const actions = [];
  let checked = 0;

  for (const cfg of configs) {
    const settings = await getEmployeeSettings(cfg.employeeKey);
    if (!settings.running) continue;
    if (!settings.monitored?.length) continue;
    if (!acquireScanLock(settings.ownerKey)) continue;

    try {
      const result = await scanEmployee(settings, { force: false });
      if (!result.skipped) checked += 1;
      actions.push(...(result.actions || []));
    } finally {
      releaseScanLock(settings.ownerKey);
    }
  }

  return NextResponse.json({
    ok: true,
    checkedAt: new Date().toISOString(),
    employeesChecked: checked,
    actions,
  });
}
