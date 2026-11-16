/**
 * Token User Access Token lấy từ Ads Manager + cookie phiên Facebook.
 *
 * GHI CHÚ (đã kiểm chứng thực tế trên Meta Graph API):
 * - Ads Manager nhúng RẤT NHIỀU token `EAAB...` vào HTML — mỗi token thuộc về
 *   một app khác nhau.
 * - Token `EAAB...` là "app1 token" của Meta: Meta kiểm tra nó ở TẦNG PHIÊN
 *   ĐĂNG NHẬP, không chỉ ở tầng token. Nếu request không đi kèm cookie phiên
 *   (`c_user`, `xs`) thì Meta trả về code 1 "Invalid request." — dù token còn hạn.
 * - Token `EAAW...` (User token của app mình, cấp qua OAuth) không cần cookie.
 *
 * Vì vậy: quét theo regex TỔNG QUÁT, gửi kèm cookie lấy từ trình duyệt,
 * để API server tự thử từng token và giữ lại token Meta chấp nhận.
 */

/** App ID của Power Editor. */
export const POWER_EDITOR_APP_ID = "119211728144504";

/** Tiền tố token User của Power Editor (dùng để ưu tiên, không để chặn). */
export const POWER_EDITOR_TOKEN_PREFIX = "EAABsbCS1iHgB";

/**
 * Regex lấy token EAAB trong HTML.
 *
 * LƯU Ý: phải giữ cả ký tự `-` trong lớp ký tự. Token Meta là base64url và
 * RẤT hay có dấu `-` ở giữa; nếu regex chỉ cho `[a-zA-Z0-9_]` thì token bị
 * CẮT CỤT → Meta không parse được → lỗi #190 "could not be decrypted".
 */
export const POWER_EDITOR_TOKEN_RE = /EAAB[a-zA-Z0-9_\-]+/g;

/**
 * Regex token EAA bất kỳ (EAAB, EAAW, EAAC...).
 *
 * BỔ SUNG: token `EAAW...` (User token của app đang cấu hình, cấp qua OAuth)
 * là loại token đọc được tài khoản QC. Ads Manager cũng nhúng loại này.
 */
export const GENERIC_TOKEN_RE = /EAA[A-Za-z0-9_\-]{40,}/g;

/** Regex không global (dùng để test 1 token). */
export const POWER_EDITOR_TOKEN_RE_ONE = /^EAAB[a-zA-Z0-9_\-]+$/;

/** Token có đúng là của Power Editor không? */
export function isPowerEditorToken(token) {
  return POWER_EDITOR_TOKEN_RE_ONE.test(String(token || "").trim());
}

/**
 * Quét ra danh sách token trong HTML (loại trùng, loại rỗng).
 */
export function extractPowerEditorTokens(html, { minLength = 40 } = {}) {
  if (!html) return [];
  const text = String(html);
  const matches = [
    ...(text.match(POWER_EDITOR_TOKEN_RE) || []),
    ...(text.match(GENERIC_TOKEN_RE) || []),
  ];
  const unique = [];
  const seen = new Set();
  for (const raw of matches) {
    const t = String(raw)
      .trim()
      .replace(/\\+$/, "")
      .replace(/[^A-Za-z0-9_\-]+$/, "");
    if (t.length < minLength) continue;
    if (seen.has(t)) continue;
    seen.add(t);
    unique.push(t);
  }
  return unique;
}

/**
 * Sắp xếp danh sách token ứng viên: token có tiền tố Power Editor lên đầu
 * (vì có thể đúng với app 119211728144504), các token EAAB khác xuống sau.
 */
export function prioritizePowerEditorTokens(tokens) {
  const list = (tokens || []).map((t) => String(t || "").trim()).filter(Boolean);
  const primary = list.filter(isPowerEditorToken);
  const others = list.filter((t) => !isPowerEditorToken(t));
  return [...primary, ...others];
}

/* ------------------------------------------------------------------ *
 *  Cookie phiên Facebook
 * ------------------------------------------------------------------ */

/**
 * Cookie cần cho phiên đăng nhập Facebook.
 * `c_user` và `xs` là BẮT BUỘC (theo yêu cầu kỹ thuật của Meta).
 */
export const REQUIRED_FB_COOKIES = ["c_user", "xs"];

/** Các cookie phụ nên giữ lại (giúp Meta nhận diện phiên đầy đủ hơn). */
export const OPTIONAL_FB_COOKIES = ["datr", "fr", "sb", "wd", "locale"];

/** Tất cả cookie được phép lưu. */
export const ALLOWED_FB_COOKIES = new Set([
  ...REQUIRED_FB_COOKIES,
  ...OPTIONAL_FB_COOKIES,
]);
