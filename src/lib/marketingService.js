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

  // Lấy hội thoại ứng viên: chưa có tag hành động, còn trong cửa sổ 24h
  const filter = {
    ownerKey,
    folder: "inbox",
    optedIn: { $ne: false },
  };
  if (allowedPages.length) filter.pageId = { $in: allowedPages };
  else if (onlyPage) filter.pageId = onlyPage;

  const convs = await InboxConversation.find(filter)
    .sort({ updatedTime: -1 })
    .limit(500)
    .lean();

  const logs = await ChatbotMarketingLog.find({
    ownerKey,
    conversationId: { $in: convs.map((c) => c.conversationId) },
  }).lean();
  const logMap = new Map(logs.map((l) => [String(l.conversationId), l]));

  const limit = Math.min(Number(opt.limit) || 100, 500);

  for (const conv of convs) {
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

  return stats;
}

/**
 * Quét cho TẤT CẢ owner (dùng cho cron).
 *
 * @returns {Promise<object>}
 */
export async function runMarketingForAllOwners() {
  await connectDB();
  const { ChatbotConfig } = await import("./models");

  const owners = await ChatbotConfig.find({
    marketingEnabled: true,
  })
    .select("ownerKey")
    .lean();

  const unique = [];
  const seen = new Set();
  for (const o of owners) {
    const key = String(o.ownerKey || "");
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(key);
  }

  const results = [];
  for (const ownerKey of unique) {
    try {
      const stat = await runMarketingTick(ownerKey);
      results.push({ ownerKey, ...stat });
      console.log(
        `[marketing] ${ownerKey}: quét ${stat.scanned}, gửi ${stat.sent}, bỏ qua ${stat.skipped}`
      );
    } catch (e) {
      console.error(`[marketing] Lỗi cho ${ownerKey}:`, e?.message);
      results.push({ ownerKey, ok: false, error: e?.message });
    }
  }

  return { ok: true, owners: results.length, results };
}
