/**
 * Nhận diện ngôn ngữ khách hàng + quy ước tag ngôn ngữ.
 *
 * Bê từ extension `dashboard.js`:
 *   - `inboxDetectLanguage()`   (dashboard.js:5746)
 *   - `inboxIsLanguageTag()`    (dashboard.js:8071)
 *   - `inboxGetMarketingLanguageForConv()` (dashboard.js:8094)
 *
 * 7 ngôn ngữ: vi | ja | en | ko | th | id | ms
 */

/** Danh sách ngôn ngữ mà hệ thống hỗ trợ. */
export const SUPPORTED_LANGS = ["vi", "ja", "en", "ko", "th", "id", "ms"];

/** Nhãn hiển thị (kèm cờ) cho từng ngôn ngữ. */
export const LANG_LABELS = {
  vi: "🇻🇳 Tiếng Việt",
  ja: "🇯🇵 Tiếng Nhật",
  en: "🇺🇸 Tiếng Anh",
  ko: "🇰🇷 Tiếng Hàn",
  th: "🇹🇭 Tiếng Thái",
  id: "🇮🇩 Tiếng Indonesia",
  ms: "🇲🇾 Tiếng Malaysia",
};

/** Tag chuẩn của từng ngôn ngữ (khớp với extension). */
export const LANG_TAGS = {
  vi: "🇻🇳 Tiếng Việt",
  ja: "🇯🇵 Tiếng Nhật",
  en: "🇺🇸 Tiếng Anh",
  ko: "🇰🇷 Tiếng Hàn",
  th: "🇹🇭 Tiếng Thái",
  id: "🇮🇩 Tiếng Indonesia",
  ms: "🇲🇾 Tiếng Malaysia",
};

/**
 * Nhận diện ngôn ngữ từ text.
 *
 * @param {string} text
 * @returns {string|null} mã ngôn ngữ ("vi"|"ja"|"en"|"ko"|"th"|"id"|"ms") hoặc null
 */
export function detectLanguage(text) {
  if (!text || typeof text !== "string") return null;
  const str = text.trim();
  if (!str) return null;

  // 1. Tiếng Thái: ký tự chữ Thái
  if (/[\u0E00-\u0E7F]/.test(str)) return "th";

  // 2. Tiếng Nhật: Hiragana / Katakana / từ vựng Nhật
  if (
    /[\u3040-\u309F\u30A0-\u30FF]/.test(str) ||
    /(?:〒|東京都|大阪府|京都府|北海道|.{2,3}県|ホテル|円|こんにちは|ありがとう|よろしく|サイズ|発送|注文|送り先|届け先)/i.test(
      str
    )
  ) {
    return "ja";
  }

  // 3. Tiếng Hàn: Hangul
  if (/[\uAC00-\uD7AF\u1100-\u11FF]/.test(str)) return "ko";

  // 4. Tiếng Việt: có dấu hoặc từ khoá tiếng Việt
  if (
    /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(
      str
    ) ||
    /\b(?:chào|shop|giá|bao nhiêu|bạn ơi|inbox|size|địa chỉ|giao hàng|ship|vận chuyển|đặt hàng|mua|tư vấn|mẫu)\b/i.test(
      str
    )
  ) {
    return "vi";
  }

  // 5. Tiếng Indonesia
  if (
    /\b(?:halo|hai|selamat|terima kasih|bisa|mau|beli|harga|produk|banyak|diskon|ongkir|kirim|alamat|pesanan|toko|agustus|apa)\b/i.test(
      str
    )
  ) {
    return "id";
  }

  // 6. Tiếng Malaysia
  if (
    /\b(?:salam|terima kasih|boleh|mahu|beli|harga|produk|banyak|diskon|ongkos|hantar|alamat|pesanan|toko|apa|yang|dengan|tidak)\b/i.test(
      str
    )
  ) {
    return "ms";
  }

  // 7. Tiếng Anh
  if (
    /\b(?:hello|hi|hey|thanks|thank you|please|price|cost|how much|buy|order|shipping|address|product|discount|available|do you have)\b/i.test(
      str
    )
  ) {
    return "en";
  }

  return null;
}

/**
 * Tag này có phải tag NGÔN NGỮ không?
 * Tag ngôn ngữ KHÔNG được tính là "tag hành động" → khách vẫn nhận
 * được tin tiếp thị lại (giống extension).
 *
 * Nguồn thật: `marketingRules.js` (dùng chung với engine tiếp thị lại để
 * hai nơi không lệch logic).
 */
export { isLanguageTag, getActionTags } from "./marketingRules.js";

/**
 * Suy ra ngôn ngữ của hội thoại để chọn đúng bộ câu tiếp thị.
 *
 * Thứ tự ưu tiên:
 *   1. Field `language` đã lưu trong DB (đã nhận diện tự động trước đó).
 *   2. Tag ngôn ngữ trong `tags`.
 *   3. Nhận diện lại từ nội dung tin nhắn/snippet.
 *
 * @param {object} conv  { language, tags, messages, snippet }
 * @returns {string} mã ngôn ngữ (mặc định "vi")
 */
export function resolveConversationLang(conv) {
  if (!conv) return "vi";

  // 1. Đã lưu sẵn
  const saved = String(conv.language || "").trim().toLowerCase();
  if (saved && SUPPORTED_LANGS.includes(saved)) return saved;

  const tags = Array.isArray(conv.tags) ? conv.tags : [];

  // 2. Từ tag
  const tagLang = langFromTags(tags);
  if (tagLang) return tagLang;

  // 3. Nhận diện lại từ tin nhắn
  const messages = Array.isArray(conv.messages) ? conv.messages : [];
  const pageId = String(conv.pageId || "");
  const customerMsgs = messages
    .filter((m) => m && !m.isMine && String(m.from || "") !== pageId)
    .map((m) => m.message || "")
    .filter(Boolean)
    .join(" ");
  const text = customerMsgs || conv.snippet || "";
  const detected = detectLanguage(text);
  return detected || "vi";
}

/** Suy ra mã ngôn ngữ từ danh sách tag. */
export function langFromTags(tags = []) {
  const list = Array.isArray(tags) ? tags : [];
  const has = (fn) => list.some((t) => fn(String(t || "")));

  if (has((t) => t.includes("Thái") || t.toLowerCase().includes("thai") || t === "th")) return "th";
  if (has((t) => t.includes("Indonesia") || t.toLowerCase().includes("indo") || t === "id")) return "id";
  if (has((t) => t.includes("Malaysia") || t.toLowerCase().includes("malay") || t === "ms")) return "ms";
  if (has((t) => t.includes("Nhật") || t.toLowerCase().includes("japan") || t === "ja")) return "ja";
  if (has((t) => t.includes("Hàn") || t.toLowerCase().includes("korea") || t === "ko")) return "ko";
  if (has((t) => t.includes("Anh") || t.toLowerCase().includes("english") || t === "en")) return "en";
  if (has((t) => t.includes("Việt") || t.toLowerCase().includes("vietnam") || t === "vi")) return "vi";
  return "";
}
