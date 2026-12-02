import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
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
async function __GET(req) {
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
  // ⭐ readOnly=1 → chỉ đọc chỉ số (KHÔNG nâng ngưỡng, KHÔNG tắt/bật nhóm).
  const readOnly = url.searchParams.get("readOnly") === "1";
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
        readOnly,
      });
      return NextResponse.json({
        ok: true,
        skipped: !!skipped,
        readOnly,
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
      const result = await scanEmployee(settings, { force });
      if (!result.skipped) checked += 1;
      actions.push(...(result.actions || []));
    } catch (e) {
      // Cron chạy vô hạn — nếu nhân viên hết hạn token/cookie thì mỗi phút
      // lại lỗi im lặng. Ghi log rõ để admin thấy và xử lý.
      console.error(
        `[cron] Quét lỗi cho ${settings.ownerKey}: ${e?.message || e}`,
      );
      actions.push({
        ownerKey: settings.ownerKey,
        employeeName: settings.employeeName,
        type: "error",
        message:
          `Cron không quét được nhân viên "${settings.ownerName || settings.ownerKey}": ` +
          `${e?.message || "Lỗi không xác định"}. ` +
          `Kiểm tra lại token + cookie phiên Facebook (token EAAB cần cookie c_user/xs).`,
      });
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

export const GET = withJsonErrors(__GET);
