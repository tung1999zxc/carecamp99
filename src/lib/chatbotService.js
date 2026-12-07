/**
 * Chatbot Service — cấu hình Auto-reply AI + Tiếp thị lại (Re-marketing).
 *
 * Bê từ extension:
 *   - `inboxGetAiConfig()` / `inboxSaveAiConfig()`  (dashboard.js:4743 / 4758)
 *   - `inboxMarketingLoad()` / `inboxMarketingRecordSent()` (dashboard.js:8263 / 8794)
 *
 * Khác biệt: extension lưu trong `chrome.storage.local`, bản web lưu trong
 * MongoDB (`chatbot_configs`) nên bền vững và nhiều người dùng độc lập.
 */

import { connectDB } from "./db";
import { ChatbotConfig, ChatbotMarketingLog, ChatbotRun } from "./models";
import { cached, cacheDelPattern } from "./redis";
import {
  MARKETING_DEFAULTS,
  getMarketingTemplates,
  normalizeMarketingItem,
  normalizeMarketingList,
} from "./marketingTemplates";

export { MARKETING_DEFAULTS, getMarketingTemplates, normalizeMarketingItem, normalizeMarketingList };

/**
 * TTL cache cấu hình chatbot.
 *
 * Ở 100k user, `getChatbotConfig()` được gọi rất nhiều lần:
 *   - mỗi tin nhắn đến (auto-reply)
 *   - mỗi vòng cron marketing
 *   - mỗi lần mở UI
 * Mỗi lần = 2 query MongoDB (`findOne` global + `findOne` per-Page).
 *
 * Cache 60s giảm ~95% số query (config hầu như không đổi).
 * Khi lưu config → xoá cache ngay (xem `saveChatbotConfig`).
 */
const CONFIG_CACHE_TTL_SEC = 60;
const CONFIG_CACHE_STALE_SEC = 300;

/** Cấu hình AI mặc định (giống `INBOX_AI_DEFAULTS` của extension). */
export const AI_DEFAULTS = {
  enabled: false,
  autoOffOnAddress: true,
  autoOffOnPhone: true,
  system:
    "Bạn là nhân viên tư vấn bán hàng đa ngôn ngữ chuyên nghiệp, trả lời ngắn gọn, thân thiện theo ngôn ngữ khách hàng",
  baseUrl: "https://api.openai.com/v1",
  model: "gpt-4o-mini",
  apiKey: "",
  priceImages: [],
  replyStyle: "",
};

/** Khoảng cách gửi mặc định: 2 tiếng. */
export const DEFAULT_MARKETING_INTERVAL_MS = 2 * 60 * 60 * 1000;

/* ------------------------------------------------------------------ *
 *  Đọc / ghi cấu hình
 * ------------------------------------------------------------------ */

/**
 * Lấy cấu hình hiệu lực cho 1 Page.
 *
 * Cấu hình per-Page (`pageId` khớp) ghi đè cấu hình global (`pageId = ""`).
 * Các field "global" (`globalSystem`, `globalReplyStyle`, `globalApiKey`) luôn
 * lấy từ bản ghi global.
 *
 * @returns {Promise<object>} config đã merge
 */
export async function getChatbotConfig(ownerKey, pageId = "") {
  const pid = String(pageId || "");

  // ⭐ Đọc từ cache (giảm ~95% query MongoDB ở quy mô lớn).
  const cacheKey = `chatbot:cfg:${ownerKey}:${pid}`;
  return cached(cacheKey, CONFIG_CACHE_TTL_SEC, CONFIG_CACHE_STALE_SEC, async () => {
    await connectDB();

    const [globalRow, pageRow] = await Promise.all([
      ChatbotConfig.findOne({ ownerKey, pageId: "" }).lean(),
      pid
        ? ChatbotConfig.findOne({ ownerKey, pageId: pid }).lean()
        : Promise.resolve(null),
    ]);

    const merged = {
      ...AI_DEFAULTS,
      ...(globalRow || {}),
      ...(pageRow || {}),
      // Field global luôn đến từ bản ghi global
      globalSystem: globalRow?.globalSystem || "",
      globalReplyStyle: globalRow?.globalReplyStyle || "",
      globalApiKey: globalRow?.globalApiKey || "",
      marketingMessagesByLang:
        Object.keys(pageRow?.marketingMessagesByLang || {}).length > 0
          ? pageRow.marketingMessagesByLang
          : globalRow?.marketingMessagesByLang || {},
      pageId: pid,
    };

    // API key: ưu tiên per-Page, fallback global, cuối cùng là biến môi trường.
    if (!merged.apiKey) merged.apiKey = merged.globalApiKey || "";
    if (!merged.apiKey && String(process.env.OPENAI_ALLOW_ENV_KEY || "1") !== "0") {
      merged.apiKey = String(process.env.OPENAI_API_KEY || "").trim();
    }
    if (!merged.baseUrl) {
      merged.baseUrl =
        String(process.env.OPENAI_BASE_URL || "").trim() ||
        "https://api.openai.com/v1";
    }
    if (!merged.model) {
      merged.model = String(process.env.OPENAI_MODEL || "").trim() || "gpt-4o-mini";
    }

    return merged;
  });
}

/**
 * Lưu cấu hình.
 *
 * @param {string} ownerKey
 * @param {string} pageId  "" = cấu hình global
 * @param {object} patch
 * @param {object} opt { pageName }
 */
export async function saveChatbotConfig(ownerKey, pageId, patch, opt = {}) {
  await connectDB();
  const pid = String(pageId || "");

  const update = { $set: { ...patch } };
  if (opt.pageName) update.$set.pageName = String(opt.pageName);
  update.$setOnInsert = { ownerKey, pageId: pid };

  const doc = await ChatbotConfig.findOneAndUpdate(
    { ownerKey, pageId: pid },
    update,
    { upsert: true, new: true }
  ).lean();

  // ⭐ Xoá cache để cấu hình mới có hiệu lực ngay (không đợi TTL).
  try {
    await cacheDelPattern(`chatbot:cfg:${ownerKey}:*`);
  } catch {
    /* ignore */
  }

  return doc;
}

/** Danh sách cấu hình đã lưu (dùng cho UI). */
export async function listChatbotConfigs(ownerKey) {
  await connectDB();
  const rows = await ChatbotConfig.find({ ownerKey }).sort({ pageId: 1 }).lean();

  // Luôn trả về dòng global (pageId = "") để UI có chỗ cấu hình chung,
  // kể cả khi người dùng chưa lưu gì.
  const hasGlobal = rows.some((r) => !r.pageId);
  const source = hasGlobal
    ? rows
    : [{ pageId: "", pageName: "Cấu hình chung" }, ...rows];

  return source.map((r) => ({
    pageId: r.pageId || "",
    pageName: r.pageName || "",
    enabled: !!r.enabled,
    marketingEnabled: !!r.marketingEnabled,
    model: r.model || AI_DEFAULTS.model,
    hasApiKey: !!r.apiKey || !!r.globalApiKey,
    system: r.system || "",
    baseUrl: r.baseUrl || AI_DEFAULTS.baseUrl,
    autoOffOnAddress: r.autoOffOnAddress !== false,
    autoOffOnPhone: r.autoOffOnPhone !== false,
    priceImages: r.priceImages || [],
    replyStyle: r.replyStyle || "",
    globalSystem: r.globalSystem || "",
    globalReplyStyle: r.globalReplyStyle || "",
    marketingIntervalMs:
      Number(r.marketingIntervalMs) || DEFAULT_MARKETING_INTERVAL_MS,
    marketingWindowHours: Number(r.marketingWindowHours) || 24,
    marketingPageIds: r.marketingPageIds || [],
    marketingTotalSent: Number(r.marketingTotalSent) || 0,
    marketingDailyCap: Number(r.marketingDailyCap) || 0,
    // Bộ câu tiếp thị (đã merge fallback về bộ mặc định nếu chưa cấu hình)
    marketingMessagesByLang: (() => {
      const saved = r.marketingMessagesByLang || {};
      const out = {};
      for (const lang of Object.keys(MARKETING_DEFAULTS)) {
        const list = saved[lang];
        if (Array.isArray(list) && list.length) {
          out[lang] = list.map((it) =>
            typeof it === "string"
              ? { text: it, images: [] }
              : {
                  text: String(it?.text || ""),
                  images: Array.isArray(it?.images) ? it.images : [],
                }
          );
        } else {
          out[lang] = MARKETING_DEFAULTS[lang].map((t) => ({
            text: t,
            images: [],
          }));
        }
      }
      return out;
    })(),
  }));
}


/* ------------------------------------------------------------------ *
 *  Log gửi tiếp thị (thay `inboxState.marketing.sentLog`)
 * ------------------------------------------------------------------ */

/**
 * Đọc trạng thái gửi của 1 hội thoại.
 * @returns {Promise<object|null>}
 */
export async function getMarketingLog(ownerKey, conversationId) {
  await connectDB();
  return ChatbotMarketingLog.findOne({
    ownerKey,
    conversationId: String(conversationId),
  }).lean();
}

/**
 * Ghi nhận 1 lần gửi tiếp thị thành công.
 *
 * @param {object} opt
 * @param {string} opt.ownerKey
 * @param {string} opt.conversationId
 * @param {string} opt.pageId
 * @param {string} opt.customerName
 * @param {string} opt.language
 * @param {number} opt.msgIndex  index câu đã dùng
 */
export async function recordMarketingSent(opt) {
  await connectDB();
  const { ownerKey, conversationId } = opt;
  const now = new Date();
  const idx = Number(opt.msgIndex);

  const row = await ChatbotMarketingLog.findOneAndUpdate(
    { ownerKey, conversationId: String(conversationId) },
    {
      $set: {
        pageId: String(opt.pageId || ""),
        customerName: String(opt.customerName || ""),
        language: String(opt.language || "vi"),
        lastSentAt: now,
      },
      $inc: { sentCount: 1 },
      $addToSet: { usedIndexes: idx },
      $setOnInsert: { ownerKey, conversationId: String(conversationId) },
    },
    { upsert: true, new: true }
  ).lean();

  // Cắt bớt danh sách recentSends (chỉ giữ 24h gần nhất)
  const cutoff = now.getTime() - 24 * 60 * 60 * 1000;
  const recent = (row?.recentSends || []).filter(
    (t) => new Date(t).getTime() >= cutoff
  );
  recent.push(now);
  await ChatbotMarketingLog.updateOne(
    { ownerKey, conversationId: String(conversationId) },
    { $set: { recentSends: recent.slice(-50) } }
  );

  // Tăng tổng số tin đã gửi ở cấu hình global
  await ChatbotConfig.updateOne(
    { ownerKey, pageId: "" },
    { $inc: { marketingTotalSent: 1 } }
  );

  return row;
}

/**
 * Chọn 1 câu tiếp thị "no-repeat" theo ngôn ngữ của khách.
 *
 * Logic (giữ nguyên extension `inboxMarketingPickMessage`):
 *   - Lấy danh sách câu của ngôn ngữ (fallback về `vi`).
 *   - Loại các index đã dùng cho hội thoại này.
 *   - Hết câu → reset vòng (dùng lại từ đầu).
 *
 * @returns {Promise<{text,images,index}|null>}
 */
export async function pickMarketingMessage({
  ownerKey,
  conversationId,
  lang,
  messagesByLang,
  specificIndex = null,
}) {
  const list = getMarketingTemplates(messagesByLang, lang);
  if (!list.length) return null;

  // Chỉ định câu cụ thể (nút "Gửi ngay" chọn 1 câu)
  if (specificIndex !== null && specificIndex !== "") {
    const i = Number(specificIndex);
    if (Number.isInteger(i) && i >= 0 && i < list.length) {
      return { ...list[i], index: i, lang };
    }
  }

  const log = await getMarketingLog(ownerKey, conversationId);
  const used = new Set((log?.usedIndexes || []).map(Number));

  let available = list
    .map((m, i) => ({ m, i }))
    .filter((x) => !used.has(x.i));

  // Đã dùng hết câu → bắt đầu vòng mới
  if (!available.length) {
    available = list.map((m, i) => ({ m, i }));
  }

  // Chọn ngẫu nhiên trong những câu còn dùng được
  const pick = available[Math.floor(Math.random() * available.length)];
  return { ...pick.m, index: pick.i, lang };
}

/* ------------------------------------------------------------------ *
 *  Nhật ký chạy (chatbot_runs)
 * ------------------------------------------------------------------ */

/**
 * Ghi 1 dòng nhật ký.
 * @param {object} opt
 * @returns {Promise<object>}
 */
export async function logRun(opt) {
  await connectDB();
  try {
    return await ChatbotRun.create({
      ownerKey: String(opt.ownerKey || ""),
      type: String(opt.type || ""),
      conversationId: String(opt.conversationId || ""),
      pageId: String(opt.pageId || ""),
      customerName: String(opt.customerName || ""),
      status: String(opt.status || ""),
      reason: String(opt.reason || ""),
      content: String(opt.content || "").slice(0, 2000),
      language: String(opt.language || ""),
    });
  } catch (e) {
    console.warn("[chatbot] Không ghi được log:", e?.message);
    return null;
  }
}

/** Đọc nhật ký gần đây. */
export async function listRuns(ownerKey, { type = "", limit = 200 } = {}) {
  await connectDB();
  const filter = { ownerKey };
  if (type) filter.type = type;
  return ChatbotRun.find(filter)
    .sort({ createdAt: -1 })
    .limit(Math.min(Number(limit) || 200, 1000))
    .lean();
}
