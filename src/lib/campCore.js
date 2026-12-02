/**
 * CAMP CORE — logic thuần (không I/O), giống extension camp_core.js.
 *
 * Gồm:
 *  - Kênh số (channel): inbox / messages / click / unknown
 *  - Chọn chỉ số kết quả (pickResult) + kênh dùng để NÂNG NGƯỠNG
 *  - Điều kiện TẮT (4 điều kiện ở chế độ "Kết hợp CPC")
 *  - Điều kiện BẬT LẠI (quan hệ "OR", KHÔNG xét CPM)
 *  - Tag [N1] trong tên nhóm + index tag của Inbox
 */

/* ------------------------------------------------------------------ *
 *  Kênh số
 * ------------------------------------------------------------------ */
export const CHANNEL_INBOX = "inbox";
export const CHANNEL_MESSAGES = "messages";
export const CHANNEL_CLICK = "click";
/** KHÔNG xác định được số KQ đáng tin cậy → bỏ qua lần nâng ngưỡng. */
export const CHANNEL_UNKNOWN = "unknown";

export const PREV_CHANNELS = [CHANNEL_INBOX, CHANNEL_MESSAGES, CHANNEL_CLICK];

/** Map kênh → field lưu mốc so sánh trong CampSettings. */
export const PREV_FIELDS = {
  [CHANNEL_INBOX]: "prevInbox",
  [CHANNEL_MESSAGES]: "prevMessages",
  [CHANNEL_CLICK]: "prevClick",
};

/** Trạng thái chiến dịch được coi là "đang bật". */
export const ACTIVE_STATES = ["ACTIVE", "WITH_ISSUES", "IN_PROCESS"];

/** Ngưỡng CPC mặc định (chế độ "Kết hợp CPC"). */
export const DEFAULT_MAX_CPC = 800;

/** Khoá chống nâng 2 lần — coi khoá cũ hơn 15s là stale. */
export const RAISE_LOCK_TTL_MS = 15_000;

/** Số nhóm tối đa giữ trong danh sách "đã tắt tự động". */
export const MAX_AUTO_PAUSED = 100;

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** Lấy tag [N1] trong tên nhóm. */
export function extractTag(name) {
  const m = String(name || "").match(/\[([A-Za-z0-9_\-]+)\]/i);
  return m ? m[1].trim().toUpperCase() : "";
}

/**
 * Chiến dịch có đang bật không (ACTIVE / WITH_ISSUES / IN_PROCESS).
 * @param {object} campaign  node.campaign từ Graph
 */
export function isCampaignActive(campaign) {
  const st = String(
    campaign?.effective_status || campaign?.effectiveStatus ||
      campaign?.status || ""
  ).toUpperCase();
  if (!st) return true; // không rõ → không chặn (tránh bỏ sót nhóm)
  return ACTIVE_STATES.includes(st);
}

/**
 * Điều kiện BẬT LẠI nhóm đã bị tắt tự động (giống extension).
 *
 * ⚠️ KHÔNG xét CPM: CPM tụt xuống chỉ vì ngừng chi tiêu, không có nghĩa
 *   nhóm đã chạy lại được tốt hơn.
 *
 * Quan hệ "OR":
 *   - priceOk : đã có KQ MỚI và giá/KQ mới <= ngưỡng giá
 *   - spendOk : tổng chi tiêu <= ngưỡng tiêu (đã nâng theo KQ mới)
 *
 * Ở chế độ "Kết hợp CPC" → phải đạt CẢ 3 (cpcOk && priceOk && spendOk).
 *
 * @param {number} newResults  số KQ MỚI phát sinh kể từ lúc bị tắt
 * @param {number} newPrice    giá/KQ mới (Infinity nếu chưa xác định)
 * @param {number} spend       tổng chi tiêu hiện tại
 * @param {number} cpc         CPC hiện tại
 * @param {object} limits      { maxSpend, maxPrice, maxCpm, maxCpc }
 * @param {boolean} useCpcCombo
 */
export function canResume({
  newResults = 0,
  newPrice = Infinity,
  spend = 0,
  cpc = 0,
  limits = {},
  useCpcCombo = false,
}) {
  const limitSpend = num(limits.maxSpend);
  const limitPrice = num(limits.maxPrice);
  const limitCpc = num(limits.maxCpc);

  const priceOk = newResults > 0 && newPrice <= limitPrice;
  const spendOk = spend <= limitSpend;
  const cpcOk = cpc > 0 && cpc <= limitCpc;

  return useCpcCombo ? cpcOk && priceOk && spendOk : priceOk || spendOk;
}
