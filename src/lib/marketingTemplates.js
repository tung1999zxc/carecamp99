/**
 * Logic chuẩn hoá / chọn bộ câu tiếp thị (thuần hàm, không import gì).
 *
 * Tách riêng khỏi `chatbotService.js` để:
 *   - Script Node test import được (ESM không resolve được import không đuôi).
 *   - Không kéo theo mongoose vào phần logic thuần.
 */

import { MARKETING_DEFAULTS } from "./marketingDefaults.js";

export { MARKETING_DEFAULTS };

/**
 * Chuẩn hoá 1 câu tiếp thị về dạng `{ text, images[] }`.
 * Chấp nhận cả string lẫn object (tương thích dữ liệu extension).
 *
 * @param {string|object|null} item
 * @returns {{text:string, images:string[]}}
 */
export function normalizeMarketingItem(item) {
  if (!item) return { text: "", images: [] };
  if (typeof item === "string") return { text: item, images: [] };

  let images = [];
  if (Array.isArray(item.images)) {
    images = item.images.filter((x) => typeof x === "string" && x.trim());
  } else if (typeof item.image === "string" && item.image.trim()) {
    images = [item.image];
  }
  return { text: typeof item.text === "string" ? item.text : "", images };
}

/**
 * Chuẩn hoá cả danh sách câu của 1 ngôn ngữ.
 * @param {Array} list
 * @returns {Array<{text:string, images:string[]}>}
 */
export function normalizeMarketingList(list) {
  const arr = Array.isArray(list) ? list : [];
  return arr.map(normalizeMarketingItem);
}

/**
 * Lấy danh sách câu tiếp thị hợp lệ cho 1 ngôn ngữ.
 *
 * Thứ tự ưu tiên:
 *   1. Câu đã lưu cho đúng ngôn ngữ.
 *   2. Câu đã lưu cho tiếng Việt (fallback).
 *   3. Bộ mặc định của ngôn ngữ.
 *   4. Bộ mặc định tiếng Việt.
 *
 * @param {object} messagesByLang  map lang -> danh sách câu
 * @param {string} lang
 * @returns {Array<{text:string, images:string[]}>}
 */
export function getMarketingTemplates(messagesByLang, lang) {
  const byLang = messagesByLang || {};
  let raw = null;

  if (Array.isArray(byLang[lang]) && byLang[lang].length) {
    raw = byLang[lang];
  } else if (Array.isArray(byLang.vi) && byLang.vi.length) {
    raw = byLang.vi;
  }

  if (!raw) {
    raw = MARKETING_DEFAULTS[lang] || MARKETING_DEFAULTS.vi;
  }

  return normalizeMarketingList(raw).filter(
    (t) => (t.text && t.text.trim()) || t.images.length > 0
  );
}
