/**
 * Lớp gọi LLM (OpenAI-compatible) — bê từ extension `dashboard.js`.
 *
 *   - `inboxCallLlm()`                    (dashboard.js:5016)
 *   - `inboxExtractAddressAndAmount()`    (dashboard.js:5291)
 *   - `inboxIsPriceInquiry()`             (dashboard.js:4959)
 *   - `inboxAiReplyMentionsPrice()`       (dashboard.js:4996)
 *   - `inboxMessageHasPhone()`            (dashboard.js:5663)
 *
 * Khác biệt so với extension: chạy trên SERVER nên không lộ API key xuống
 * trình duyệt, và không phụ thuộc cookie phiên Facebook.
 */

/* ------------------------------------------------------------------ *
 *  Gọi chat/completions
 * ------------------------------------------------------------------ */

/**
 * Gọi LLM và trả về nội dung trả lời (text thuần).
 *
 * @param {object} opt
 * @param {string} opt.baseUrl   ví dụ https://api.openai.com/v1
 * @param {string} opt.apiKey
 * @param {string} opt.model
 * @param {string} opt.system    prompt hệ thống
 * @param {Array}  opt.messages  [{role, content}]
 * @param {number} [opt.temperature=0.6]
 * @param {number} [opt.maxTokens=400]
 * @param {string|Array} [opt.content]  dùng cho Vision (chuỗi hoặc mảng part)
 * @returns {Promise<string>}
 */
export async function callLlm({
  baseUrl,
  apiKey,
  model,
  system,
  messages,
  temperature = 0.6,
  maxTokens = 400,
  content,
}) {
  if (!apiKey) throw new Error("Chưa nhập API key cho AI.");

  const url = `${String(baseUrl || "https://api.openai.com/v1").replace(/\/$/, "")}/chat/completions`;

  let userContent = content;
  if (userContent === undefined) {
    userContent = (messages || [])
      .filter((m) => m && m.content)
      .map((m) => ({ role: m.role, content: m.content }));
  }

  const body = {
    model: model || "gpt-4o-mini",
    temperature,
    max_tokens: maxTokens,
    messages: [{ role: "system", content: system || "" }, ...userContent],
  };

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
    cache: "no-store",
  });

  const raw = await res.text().catch(() => "");
  let data = {};
  try {
    data = JSON.parse(raw);
  } catch {
    /* giữ raw để báo lỗi */
  }

  if (!res.ok || data?.error) {
    const msg =
      data?.error?.message ||
      raw.slice(0, 300) ||
      `HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }

  return String(data?.choices?.[0]?.message?.content || "").trim();
}

/* ------------------------------------------------------------------ *
 *  Tải ảnh về Base64 (cho Vision)
 * ------------------------------------------------------------------ */

/**
 * Tải 1 ảnh từ URL và trả về data URL để gửi cho Vision.
 *
 * ⚠️ Ảnh CDN của Meta (`lookaside.fbsbx.com`) có thể trả 403 khi tải từ
 * server (extension tải được vì có cookie phiên Facebook trong trình duyệt).
 * Vì vậy hàm này thử nhiều chiến lược và trả về null nếu tất cả thất bại.
 *
 * @param {string} url
 * @returns {Promise<{mimeType:string, base64Data:string, dataUrl:string}|null>}
 */
export async function fetchImageAsBase64(url) {
  if (!url || typeof url !== "string") return null;
  if (!/^https?:\/\//i.test(url)) return null;

  const attempts = [
    // 1. User-Agent trình duyệt (nhiều CDN bỏ qua khi thiếu UA)
    { headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36" } },
    // 2. UA + Referer Facebook
    {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
        Referer: "https://www.facebook.com/",
      },
    },
  ];

  for (const opt of attempts) {
    try {
      const res = await fetch(url, { headers: opt.headers, cache: "no-store" });
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.length) continue;
      const mimeType =
        res.headers.get("content-type")?.split(";")[0]?.trim() ||
        "image/jpeg";
      const base64Data = buf.toString("base64");
      return {
        mimeType,
        base64Data,
        dataUrl: `data:${mimeType};base64,${base64Data}`,
      };
    } catch {
      /* thử chiến lược tiếp theo */
    }
  }
  return null;
}

/* ------------------------------------------------------------------ *
 *  Trích xuất địa chỉ + số tiền (rule-based trước, Vision sau)
 * ------------------------------------------------------------------ */

/** Số ảnh tối đa gửi cho Vision mỗi lần (~85 token/ảnh với detail:"low"). */
const VISION_MAX_IMAGES = 1;

/** Từ khoá chỉ địa chỉ tiếng Việt. */
const VN_ADDRESS_KEYWORDS = [
  "địa chỉ", "đc:", "dc:", "d/c:", "đ/c:", "nhận hàng tại",
  "giao về", "giao đến", "ship về", "ship đến", "gửi về", "gửi đến",
  "nhận ở", "số nhà", "ngõ", "ngách", "hẻm", "đường", "phố",
  "phường", "xã", "quận", "huyện", "thị xã", "thành phố", "tp.",
  "tp ", "tỉnh", "thôn", "ấp", "xóm", "tổ dân phố", "chung cư",
  "tòa nhà", "toà nhà", "kđt", "kdc",
];

/** Pattern địa chỉ tiếng Nhật / quốc tế. */
const JP_POSTAL_REGEX = /(?:〒|\b)\s*\d{3}[-‐]\d{4}\b/;
const JP_ADDRESS_REGEX =
  /(東京都|北海道|(京都|大阪)府|.{2,3}県|tokyo|osaka|kyoto|chiyoda|shinjuku|shibuya|yokohama|nagoya|fukuoka|sapporo|japan|hotel|building|marunouchi|[-a-z0-9]+-(?:ku|shi|cho|machi|gun|ken))\b/i;
const JP_KEYWORDS = [
  "住所", "届け先", "郵便番号", "送り先", "hotel", "station",
  "marunouchi", "chiyoda-ku", "tokyo",
];

/** Regex trích số tiền (VN, JP, TH, RM...). */
const PRICE_REGEX =
  /(\d{1,3}(?:[.,]\d{3})+|\d+)\s*(k|vnđ|vnd|đ|d|đồng|yên|yen|円|baht|฿|rm|₱|peso|won|₩)/i;

/**
 * Phân tích tin nhắn của khách để tìm ĐỊA CHỈ giao hàng + SỐ TIỀN.
 *
 * Chiến lược tiết kiệm token (giữ nguyên như extension):
 *   1. Rule-based (từ khoá) → nếu đủ thì trả về luôn, KHÔNG gọi LLM.
 *   2. Tin quá ngắn, không ảnh → coi như không có địa chỉ, không gọi LLM.
 *   3. Có ảnh → gọi Vision OCR.
 *
 * @param {object} opt
 * @param {string} opt.text          nội dung tin nhắn
 * @param {string[]} opt.imageUrls   url ảnh đính kèm
 * @param {string[]} opt.recentTexts nội dung các tin gần nhất (để tìm số tiền)
 * @param {object} opt.llm           { baseUrl, apiKey, model }
 * @returns {Promise<{hasAddress:boolean, address?:string, amount?:string}>}
 */
export async function extractAddressAndAmount({
  text = "",
  imageUrls = [],
  recentTexts = [],
  llm,
} = {}) {
  const cleanText = String(text || "").trim();
  const urls = (imageUrls || []).filter(Boolean);
  const hasImages = urls.length > 0;

  // --- 1. Rule-based ---
  const lower = cleanText.toLowerCase();
  let ruleBased = false;
  if (VN_ADDRESS_KEYWORDS.some((kw) => lower.includes(kw))) {
    ruleBased = true;
  } else if (
    JP_POSTAL_REGEX.test(cleanText) ||
    JP_ADDRESS_REGEX.test(cleanText) ||
    JP_KEYWORDS.some((kw) => lower.includes(kw))
  ) {
    ruleBased = true;
  } else if (
    /(số\s*\d+|đường|phường|quận|tỉnh|thành\s*phố)/i.test(cleanText) &&
    /\d{9,11}/.test(cleanText)
  ) {
    ruleBased = true;
  }

  // --- 2. Trích số tiền (quét tin hiện tại rồi ngược các tin gần nhất) ---
  let amount = "Chưa xác định";
  const msgMatch = cleanText.match(PRICE_REGEX);
  if (msgMatch) {
    amount = msgMatch[0];
  } else {
    const pool = recentTexts || [];
    for (let i = pool.length - 1; i >= 0; i--) {
      const m = String(pool[i] || "").match(PRICE_REGEX);
      if (m) {
        amount = m[0];
        break;
      }
    }
  }

  // Rule-based đủ thì trả về luôn — tiết kiệm 100% token.
  if (ruleBased && !hasImages) {
    return { hasAddress: true, address: cleanText, amount };
  }

  // Tin quá ngắn, không ảnh, không từ khoá địa chỉ → không đáng gọi LLM.
  const looksLikeAddress =
    cleanText.length >= 18 || /\d{3,}/.test(cleanText) || cleanText.includes(",");
  if (!hasImages && !ruleBased && !looksLikeAddress) {
    return { hasAddress: false, amount };
  }

  // --- 3. Vision OCR ---
  if (llm?.apiKey) {
    const base64Images = [];
    for (const imgUrl of urls.slice(0, VISION_MAX_IMAGES)) {
      const b64 = await fetchImageAsBase64(imgUrl);
      if (b64) base64Images.push(b64);
      if (base64Images.length >= VISION_MAX_IMAGES) break;
    }

    const systemPrompt = `Bạn là chuyên gia trích xuất đơn hàng từ tin nhắn chat và hình ảnh của khách hàng.
Nhiệm vụ:
1. Xác định xem tin nhắn hoặc HÌNH ẢNH của khách hàng có chứa ĐỊA CHỈ GIAO HÀNG / ĐỊA CHỈ NHẬN HÀNG hay không (is_address: true/false).
   (QUAN TRỌNG: Hãy đọc chữ (OCR) trên ảnh chụp màn hình, ảnh bill/hóa đơn, tem nhãn giao hàng, ảnh viết tay địa chỉ... bằng tiếng Việt, tiếng Nhật, tiếng Anh... để tìm địa chỉ).
2. Nếu có, trích xuất ĐỊA CHỈ cụ thể và đầy đủ (address).
3. Trích xuất SỐ TIỀN / GIÁ TRỊ ĐƠN HÀNG (amount) nếu có đề cập trong tin nhắn hoặc trên hình ảnh (VD: 500k, 350.000đ, 3000円, 1000 yen...; nếu không có thì ghi "Chưa xác định").

Trả về CHỈ một chuỗi JSON hợp lệ theo định dạng:
{"is_address": true, "address": "Địa chỉ cụ thể trích xuất được", "amount": "Số tiền đơn hàng"}`;

    try {
      let content;
      if (base64Images.length > 0) {
        content = [
          {
            type: "text",
            text: cleanText
              ? `Tin nhắn của khách: "${cleanText}". Kèm theo ${base64Images.length} hình ảnh dưới đây. Hãy đọc chữ trên ảnh để trích xuất địa chỉ giao hàng và số tiền:`
              : `Khách hàng đã gửi ${base64Images.length} hình ảnh dưới đây. Hãy đọc chữ trên ảnh để trích xuất địa chỉ giao hàng và số tiền:`,
          },
        ];
        for (const img of base64Images) {
          content.push({
            type: "image_url",
            image_url: { url: img.dataUrl, detail: "low" },
          });
        }
      } else {
        content = cleanText;
      }

      const reply = await callLlm({
        baseUrl: llm.baseUrl,
        apiKey: llm.apiKey,
        model: llm.model,
        system: systemPrompt,
        messages: [],
        content,
        temperature: 0,
        maxTokens: 300,
      });

      if (reply) {
        try {
          const parsed = JSON.parse(reply.replace(/```json|```/gi, "").trim());
          if (parsed.is_address === true) {
            return {
              hasAddress: true,
              address:
                parsed.address ||
                (hasImages ? "[Địa chỉ trích xuất từ ảnh]" : cleanText),
              amount:
                parsed.amount && parsed.amount !== "Chưa xác định"
                  ? parsed.amount
                  : amount,
            };
          }
        } catch {
          if (reply.toLowerCase().includes('"is_address": true')) {
            return {
              hasAddress: true,
              address: hasImages ? "[Địa chỉ trích xuất từ ảnh]" : cleanText,
              amount,
            };
          }
        }
      }
    } catch (e) {
      console.warn("[llm] Vision address extraction failed:", e?.message);
    }
  }

  // --- 4. Fallback rule-based ---
  if (ruleBased) {
    return {
      hasAddress: true,
      address: cleanText || (hasImages ? "[Ảnh đính kèm]" : ""),
      amount,
    };
  }

  return { hasAddress: false, amount };
}

/* ------------------------------------------------------------------ *
 *  Helpers: hỏi giá / báo giá / có số điện thoại
 * ------------------------------------------------------------------ */

/** Khách có đang HỎI GIÁ không? (đa ngôn ngữ) */
export function isPriceInquiry(text) {
  if (!text || typeof text !== "string") return false;
  const str = text.toLowerCase().trim();

  // Tiếng Anh / quốc tế
  if (
    /(?:how\s*m[ui]ch|howm[ui]ch|price|pricing|cost|how\s*many|rate|quotation)/i.test(
      str
    )
  ) {
    return true;
  }
  // Tiếng Việt
  if (
    /(?:gi[aá]|bao\s*nhi[eê]u|bnhieu|bnh|bnhiu|nhi[eê]u|bn\s*ti[eề]n|bao\s*ti[eề]n|xin\s*gi[aá]|b[aá]o\s*gi[aá]|ib\s*gi[aá]|inbox\s*gi[aá]|gi[aá]\s*s[iỉ]|gi[aá]\s*l[eẻ]|t[oổ]ng\s*ti[eề]n|chi\s*ph[ií]|t[ií]nh\s*ti[eề]n|b[aá]n\s*sao|gi[aá]\s*sao|m[aấ]y\s*ti[eề]n|gi[aá]\s*[aạ]|bn\s*[aạ]|nhi[eê]u\s*[aạ])/i.test(
      str
    )
  ) {
    return true;
  }
  // Tiếng Thái
  if (
    /(?:ราคา|เท่าไหร่|เท่าไร|กี่บาท|กี่\s*rm|มีราคา|โปรโมชั่น|แพ็คเกจ|ขายยังไง|กี่ตัง)/i.test(
      str
    )
  ) {
    return true;
  }
  // Tiếng Mã Lai / Indonesia
  if (/(?:harga|berapa|brp|hrg|berapakah)/i.test(str)) return true;
  // Tiếng Nhật
  if (/(?:いくら|いくらですか|価格|値段)/.test(str)) return true;
  // Tiếng Hàn
  if (/(?:얼마|가격|多少钱)/.test(str)) return true;

  return false;
}

/** Câu trả lời AI có ĐANG BÁO GIÁ / KHUYẾN MÃI không? */
export function aiReplyMentionsPrice(text) {
  if (!text || typeof text !== "string") return false;
  const str = text.toLowerCase();
  if (
    /\d+[\s.,\d]*(?:rm|k|đ|vnd|baht|฿|yen|円|peso|₱|usd|\$|won|₩|ringgit)/i.test(
      str
    )
  ) {
    return true;
  }
  if (
    /(?:giá là|bảng giá|giá ưu đãi|mua \d+ tặng \d+|buy \d+ get \d+|ซื้อ \d+ แถม \d+|ราคาโปรโมชั่น|มีราคา)/i.test(
      str
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Trích số điện thoại trong text (VN + quốc tế).
 * @returns {string|null}
 */
export function extractPhoneNumber(text) {
  if (!text || typeof text !== "string") return null;
  const cleaned = text.replace(/[\u00A0\u200B\u200C\u200D\uFEFF]/g, " ");
  const patterns = [
    /(?:\+?84|0)[\s\-\.]?([0-9]{1,2}[\s\-\.]?){2,4}[0-9]{2,4}/g,
    /\b[0-9]{3,4}[\s\-\.]?[0-9]{3,4}[\s\-\.]?[0-9]{2,4}(?:[\s\-\.]?[0-9]{2,4})?\b/g,
  ];

  const found = new Set();
  for (const re of patterns) {
    let m;
    while ((m = re.exec(cleaned)) !== null) {
      const raw = m[0];
      const digits = raw.replace(/[^0-9]/g, "");
      if (digits.length < 8 || digits.length > 15) continue;
      found.add(raw.trim());
    }
  }
  if (!found.size) return null;
  return Array.from(found)[0];
}

/** Tin nhắn có chứa số điện thoại không? */
export function messageHasPhone(text) {
  if (!text) return false;
  return extractPhoneNumber(String(text)) !== null;
}
