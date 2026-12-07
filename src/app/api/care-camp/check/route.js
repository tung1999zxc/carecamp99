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

  // ⚠️ ĐÃ TỐI ƯU CHO 100.000 USER:
  //   Bản cũ: `CareCampEmployee.find({})` → quét TOÀN BỘ nhân viên mỗi
  //   phút (1.440 lần/ngày) → 144 triệu lượt quét/ngày, mỗi lượt còn
  //   kéo theo Graph API. MongoDB không scale nổi.
  //
  //   Bản mới dùng mô hình DUE-INDEX (`chatbot_schedules`):
  //     - Mỗi owner có 1 bản ghi với `nextRunAt`.
  //     - Cron chỉ lấy owner ĐẾN HẠN → có index `{ type, nextRunAt }`.
  //     - Sau khi quét xong, đặt `nextRunAt` = lần sau.
  //   → Chi phí = SỐ VIỆC THỰC SỰ CẦN LÀM.
  const {
    listDueSchedules,
    listOwnersWithFeature,
    ensureSchedule,
    markScheduleDone,
    acquireOwnerLock,
    releaseOwnerLock,
  } = await import("@/lib/scheduleService");

  let due = await listDueSchedules("scan", 500);

  // Fallback: hệ thống vừa deploy, chưa có schedule record nào.
  if (!due.length) {
    const owners = await listOwnersWithFeature("scan", 500);
    for (const o of owners) {
      await ensureSchedule(o.ownerKey, "scan", 0);
    }
    due = await listDueSchedules("scan", 500);
  }

  const actions = [];
  let checked = 0;

  for (const sched of due) {
    const ownerKey = String(sched.ownerKey || "");
    if (!ownerKey) continue;

    // Khoá chống chạy trùng khi cron overlap.
    const lock = await acquireOwnerLock(ownerKey, "scan", 280);
    if (!lock) continue;

    let settings = null;
    try {
      settings = await getEmployeeSettings(ownerKey);
      if (!settings.running || !settings.monitored?.length) {
        // Không còn bật → đặt mốc xa để khỏi quét lại.
        await markScheduleDone(ownerKey, "scan", 30 * 60 * 1000, {
          skipped: true,
        });
        continue;
      }

      const result = await scanEmployee(settings, { force });
      if (!result.skipped) checked += 1;
      actions.push(...(result.actions || []));

      await markScheduleDone(ownerKey, "scan", 60 * 1000, {
        checked: !result.skipped,
      });
    } catch (e) {
      // Cron chạy vô hạn — nếu nhân viên hết hạn token/cookie thì mỗi phút
      // lại lỗi im lặng. Ghi log rõ để admin thấy và xử lý.
      console.error(
        `[cron] Quét lỗi cho ${ownerKey}: ${e?.message || e}`
      );
      actions.push({
        ownerKey,
        employeeName: settings?.employeeName,
        type: "error",
        message:
          `Cron không quét được nhân viên "${settings?.ownerName || ownerKey}": ` +
          `${e?.message || "Lỗi không xác định"}. ` +
          `Kiểm tra lại token + cookie phiên Facebook (token EAAB cần cookie c_user/xs).`,
      });
      // Lỗi -> thử lại sau 5 phút thay vì 1 phút (giảm spam log).
      await markScheduleDone(ownerKey, "scan", 5 * 60 * 1000, {
        error: e?.message,
      });
    } finally {
      await releaseOwnerLock(ownerKey, "scan", lock);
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
