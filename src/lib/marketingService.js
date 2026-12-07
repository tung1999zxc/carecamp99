/**
 * Tiếp thị lại (Re-marketing) — gửi 1 câu mỗi 2 tiếng cho khách chưa "chốt".
 *
 * Bê từ extension `dashboard.js`:
 *   - `inboxMarketingAutoTick()`            (dashboard.js:8929) → vòng quét
 *   - `inboxSendMarketingForConversation()` (dashboard.js:8815) → điều kiện + gửi
 *   - `inboxMarketingPickMessage()`         (dashboard.js:8740) → chọn câu
 *   - `inboxSendMarketingMessage()`         (dashboard.js:8592) → gửi ảnh/text
 *   - `inboxMarketingRecordSent()`          (dashboard.js:8794) → ghi log
 *
 * Khác biệt: chạy bằng cron trên server (không cần mở trình duyệt), state
 * lưu trong MongoDB.
 */

import { connectDB } from "./db";
import { ChatbotMarketingLog, InboxConversation } from "./models";
import {
  getChatbotConfig,
  logRun,
  pickMarketingMessage,
  recordMarketingSent,
} from "./chatbotService";
import {
  listDueConversations,
  backfillDueMarketingIfNeeded,
} from "./scheduleService";
import { sendViaPageToken } from "./inboxService";
import { resolveConversationLang } from "./languageDetect";
import {
  checkMarketingEligibility,
  getActionTags,
  lastCustomerMessageTime,
} from "./marketingRules";

export {
  checkMarketingEligibility,
  getActionTags,
  lastCustomerMessageTime,
};

/** Nghỉ giữa 2 khách (ms) — giống extension, tránh spam rate limit Meta. */
const SLEEP_BETWEEN_MS = 2000;

/** Ngủ an toàn (không block event loop quá lâu). */
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Gửi 1 tin tiếp thị cho 1 hội thoại.
 *
 * @param {object} opt
 * @returns {Promise<{ok:boolean, reason?:string, content?:string}>}
 */
export async function sendMarketingForConversation({
  ownerKey,
  conv,
  config,
  log,
  lang,
  specificIndex = null,
  isAuto = true,
}) {
  // Chọn câu (no-repeat, theo ngôn ngữ)
  const pick = await pickMarketingMessage({
    ownerKey,
    conversationId: conv.conversationId,
    lang,
    messagesByLang: config.marketingMessagesByLang,
    specificIndex,
  });
  if (!pick) return { ok: false, reason: "no_template" };

  // Gửi
  const sent = await sendViaPageToken({
    ownerKey,
    conversationId: conv.conversationId,
    text: pick.text || "",
    images: pick.images || [],
  });

  if (!sent.ok) {
    // Opt-out thì chặn vĩnh viễn
    if (sent.optedOut) {
      await connectDB();
      await InboxConversation.updateOne(
        { ownerKey, conversationId: String(conv.conversationId) },
        { $set: { optedIn: false } }
      );
    }
    return { ok: false, reason: sent.error || "send_failed" };
  }

  // Ghi log
  await recordMarketingSent({
    ownerKey,
    conversationId: conv.conversationId,
    pageId: conv.pageId,
    customerName: conv.customerName,
    language: lang,
    msgIndex: pick.index,
  });

  await logRun({
    ownerKey,
    type: "marketing",
    conversationId: conv.conversationId,
    pageId: conv.pageId,
    customerName: conv.customerName,
    status: "sent",
    reason: isAuto ? "auto" : "manual",
    content: pick.text || "[Hình ảnh]",
    language: lang,
  });

  return { ok: true, content: pick.text || "[Hình ảnh]" };
}

/**
 * Vòng quét tiếp thị cho 1 owner.
 *
 * @param {string} ownerKey
 * @param {object} opt
 * @param {boolean} [opt.force=false]  bỏ qua kiểm tra khoảng cách 2 tiếng
 * @param {string} [opt.pageId=""]     chỉ chạy cho 1 Page
 * @param {number} [opt.limit=100]     giới hạn số khách xử lý/lượt
 * @returns {Promise<object>} thống kê
 */
export async function runMarketingTick(ownerKey, opt = {}) {
  await connectDB();

  const config = await getChatbotConfig(ownerKey, "");
  const stats = {
    ok: true,
    scanned: 0,
    sent: 0,
    skipped: 0,
    errors: 0,
    details: [],
  };

  // Chưa bật tiếp thị
  if (!config.marketingEnabled) {
    return { ...stats, reason: "marketing_disabled" };
  }

  // Lọc Page áp dụng
  const allowedPages = Array.isArray(config.marketingPageIds)
    ? config.marketingPageIds.map(String)
    : [];
  const onlyPage = String(opt.pageId || "");

  // ⭐ ĐÃ TỐI ƯU: ưu tiên danh sách hội thoại ĐẾN HẠN (có index).
  //   `nextMarketingAt <= now` → chỉ những hội thoại thực sự cần gửi.
  //   Bản cũ quét `sort(updatedTime) limit(500)` cho MỌI owner mỗi lần
  //   cron → ở 100k user là 28,8 triệu doc read/ngày.
  //
  //   `opt.dueOnly = true` (cron) → dùng index.
  //   `opt.dueOnly = false` (nút "Gửi ngay" / chạy tay) → quét tất cả.
  const convs = opt.dueOnly
    ? await listDueConversations(ownerKey, 500)
    : await InboxConversation.find({
        ownerKey,
        folder: "inbox",
        optedIn: { $ne: false },
        ...(allowedPages.length
          ? { pageId: { $in: allowedPages } }
          : onlyPage
            ? { pageId: onlyPage }
            : {}),
      })
        .sort({ updatedTime: -1 })
        .limit(500)
        .lean();

  // ⚠️ BACKFILL: hội thoại tạo trước khi có `nextMarketingAt` (dữ liệu
  //   cũ) sẽ có giá trị `null` → KHÔNG BAO GIỜ được cron chạm tới
  //   (query due-index yêu cầu `nextMarketingAt <= now`).
  //   → `backfillDueMarketingIfNeeded` chỉ quét 1 lần cho owner mới
  //     triển khai (có guard theo ChatbotSchedule) → không tốn scan
  //     ở mỗi cron tick.
  let convsToProcess = convs;
  if (opt.dueOnly && convs.length === 0) {
    const backfilled = await backfillDueMarketingIfNeeded(ownerKey);
    if (backfilled > 0) {
      convsToProcess = await listDueConversations(ownerKey, 500);
    }
  }

  // Lọc theo Page sau khi lấy từ due-index (due-index không gắn Page).
  const scopedConvs = (convsToProcess.length ? convsToProcess : convs)
    .filter((c) => allowedPages.length
      ? allowedPages.includes(String(c.pageId))
      : onlyPage
        ? String(c.pageId) === onlyPage
        : true);

  const logs = await ChatbotMarketingLog.find({
    ownerKey,
    conversationId: { $in: scopedConvs.map((c) => c.conversationId) },
  }).lean();
  const logMap = new Map(logs.map((l) => [String(l.conversationId), l]));

  const limit = Math.min(Number(opt.limit) || 100, 500);

  for (const conv of scopedConvs) {
    if (stats.sent >= limit) break;
    stats.scanned += 1;

    const log = logMap.get(String(conv.conversationId));
    const check = checkMarketingEligibility({ conv, config, log });

    if (!check.ok) {
      stats.skipped += 1;
      // Chỉ ghi log những lý do đáng quan tâm (bỏ qua interval & no_template)
      if (
        check.reason &&
        !check.reason.startsWith("interval_not_elapsed") &&
        check.reason !== "no_customer_message"
      ) {
        stats.details.push({
          conversationId: conv.conversationId,
          customerName: conv.customerName,
          reason: check.reason,
        });
      }
      continue;
    }

    // Tôn trọng khoảng cách 2 tiếng (trừ khi force)
    if (!opt.force && log?.lastSentAt) {
      const intervalMs =
        Number(config.marketingIntervalMs) || 2 * 60 * 60 * 1000;
      if (Date.now() - new Date(log.lastSentAt).getTime() < intervalMs) {
        stats.skipped += 1;
        continue;
      }
    }

    const res = await sendMarketingForConversation({
      ownerKey,
      conv,
      config,
      log,
      lang: resolveConversationLang(conv),
      specificIndex: opt.specificIndex ?? null,
      isAuto: true,
    });

    if (res.ok) {
      stats.sent += 1;
      stats.details.push({
        conversationId: conv.conversationId,
        customerName: conv.customerName,
        reason: "sent",
        content: res.content,
      });
    } else {
      stats.skipped += 1;
      stats.details.push({
        conversationId: conv.conversationId,
        customerName: conv.customerName,
        reason: res.reason,
      });
    }

    // Nghỉ giữa các khách (tránh rate limit Meta)
    await sleep(SLEEP_BETWEEN_MS);
  }

  // ⭐ Đặt lại mốc đến hạn cho các hội thoại đã xử lý.
  //   Hội thoại nào KHÔNG đủ điều kiện (vd: còn tag hành động, khách
  //   ngoài cửa sổ 24h) → đặt mốc = 1 giờ nữa để xét lại, tránh phải
  //   quét lại mỗi 5 phút.
  const intervalMs = Number(config.marketingIntervalMs) || 2 * 60 * 60 * 1000;
  const notEligibleAt = new Date(Date.now() + 60 * 60 * 1000);
  try {
    const { InboxConversation: IC } = await import("./models");
    for (const conv of scopedConvs) {
      const cid = String(conv.conversationId);
      const wasSent = stats.details.some(
        (d) => d.conversationId === cid && d.reason === "sent"
      );
      await IC.updateOne(
        { ownerKey, conversationId: cid },
        {
          $set: {
            nextMarketingAt: wasSent
              ? new Date(Date.now() + intervalMs)
              : notEligibleAt,
          },
        }
      );
    }
  } catch (e) {
    console.warn("[marketing] Không cập nhật được nextMarketingAt:", e?.message);
  }

  return stats;
}

/**
 * Quét cho TẤT CẢ owner (dùng cho cron).
 *
 * ⚠️ ĐÃ TỐI ƯU CHO 100.000 USER:
 *   Bản cũ lặp qua TOÀN BỘ owner mỗi lần cron (288 lần/ngày) →
 *   28,8 triệu lượt quét/ngày → MongoDB không scale nổi.
 *
 *   Bản mới dùng mô hình DUE-INDEX:
 *     - Mỗi owner có 1 bản ghi `chatbot_schedules` với `nextRunAt`.
 *     - Cron chỉ lấy owner ĐẾN HẠN (`nextRunAt <= now`) → có index.
 *     - Sau khi xử lý xong, đặt `nextRunAt` = lần sau.
 *   → Chi phí = SỐ VIỆC THỰC SỰ PHÁT SINH, không phải số user.
 *
 *   Vẫn có đường fallback: nếu chưa có schedule record nào (hệ thống vừa
 *   deploy), tự lấy danh sách owner có bật tính năng để tạo record.
 *
 * @returns {Promise<object>}
 */
export async function runMarketingForAllOwners(opt = {}) {
  await connectDB();
  const {
    listDueSchedules,
    listOwnersWithFeature,
    ensureSchedule,
    markScheduleDone,
    acquireOwnerLock,
    releaseOwnerLock,
  } = await import("./scheduleService");

  const limit = Number(opt.limit) || 500;

  // 1. Lấy danh sách owner ĐẾN HẠN (đường chính).
  let due = await listDueSchedules("marketing", limit);

  // 2. Fallback: hệ thống vừa deploy, chưa có schedule nào.
  if (!due.length) {
    const owners = await listOwnersWithFeature("marketing", limit);
    for (const o of owners) {
      await ensureSchedule(o.ownerKey, "marketing", 0);
    }
    due = await listDueSchedules("marketing", limit);
  }

  const results = [];
  for (const sched of due) {
    const ownerKey = String(sched.ownerKey || "");
    if (!ownerKey) continue;

    // Khoá để 2 cron chạy song song không xử lý trùng 1 owner.
    const lock = await acquireOwnerLock(ownerKey, "marketing", 280);
    if (!lock) continue;

    try {
      const stat = await runMarketingTick(ownerKey, { dueOnly: true });
      results.push({ ownerKey, ...stat });
      console.log(
        `[marketing] ${ownerKey}: quét ${stat.scanned}, gửi ${stat.sent}, bỏ qua ${stat.skipped}`
      );
      // Đặt lại mốc: lần sau sau 5 phút.
      await markScheduleDone(ownerKey, "marketing", 5 * 60 * 1000, {
        scanned: stat.scanned,
        sent: stat.sent,
        skipped: stat.skipped,
      });
    } catch (e) {
      console.error(`[marketing] Lỗi cho ${ownerKey}:`, e?.message);
      results.push({ ownerKey, ok: false, error: e?.message });
      // Vẫn đặt lại mốc để không quay lại ô nghiện lỗi liên tục.
      await markScheduleDone(ownerKey, "marketing", 10 * 60 * 1000, {
        error: e?.message,
      });
    } finally {
      await releaseOwnerLock(ownerKey, "marketing", lock);
    }
  }

  return { ok: true, owners: results.length, results };
}
