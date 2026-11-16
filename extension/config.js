/**
 * Cấu hình runtime của extension.
 * Có thể ghi đè từ giao diện popup (được lưu trong chrome.storage.local).
 */

// App Facebook mà extension này đại diện (Power Editor)
export const FB_APP_ID = "119211728144504";

/**
 * Tiền tố token User của app Power Editor.
 *
 * GHI CHÚ (đã kiểm chứng bằng thực tế):
 * - Mọi token EAAB mà Ads Manager nhúng vào HTML đều thuộc về các app khác nhau.
 * - Token `EAAB...` là "app1 token" của Meta: Meta kiểm tra nó ở TẦNG PHIÊN
 *   ĐĂNG NHẬP. Nếu request không đi kèm cookie phiên (`c_user`, `xs`) thì
 *   Meta trả code 1 "Invalid request." — dù token còn hạn.
 * - Token `EAAW...` (User token của app mình, cấp qua OAuth) không cần cookie.
 */
export const POWER_EDITOR_TOKEN_PREFIX = "EAABsbCS1iHgB";

/**
 * Regex lấy token User Access Token từ HTML Ads Manager.
 *
 * ĐÚNG LOGIC extension tham khảo (`dashboard.js` → nút autoTokenBtn):
 *   html.match(/(EAAB[a-zA-Z0-9_]+)/)
 *
 * LƯU Ý: giữ ký tự `-` trong lớp ký tự. Token Meta là base64url và RẤT hay
 * có dấu `-` ở giữa; nếu regex chỉ cho `[a-zA-Z0-9_]` thì token bị CẮT CỤT
 * → Meta trả #190 "could not be decrypted".
 */
export const POWER_EDITOR_TOKEN_RE = /EAAB[a-zA-Z0-9_\-]+/g;

/**
 * Regex token EAA bất kỳ (EAAB, EAAW, EAAC...).
 * Token EAAW (loại đọc được TKQC không cần cookie) cũng được quét thêm.
 */
export const GENERIC_TOKEN_RE = /EAA[A-Za-z0-9_\-]{40,}/g;

// API base của web Care Camp (nơi lưu nhân viên + token vào MongoDB)
export const DEFAULT_API_BASE = "http://localhost:3001";

// Trang quản lý (mở sau khi kết nối)
export const DEFAULT_WEB_URL = "http://localhost:3001";

/**
 * URL dùng để quét token — ĐÚNG URL trong snippet của bạn:
 *   "https://adsmanager.facebook.com/adsmanager/manage/campaigns"
 * Đây là nguồn chính; các URL còn lại chỉ là dự phòng.
 */
export const TOKEN_SOURCES = [
  "https://adsmanager.facebook.com/adsmanager/manage/campaigns",
  "https://business.facebook.com/adsmanager/manage/campaigns",
  "https://www.facebook.com/ads/manager/",
];

/**
 * Cookie phiên Facebook cần lấy từ trình duyệt.
 * `c_user` và `xs` là BẮT BUỘC — token app1 (EAAB…) chỉ được Meta chấp nhận
 * khi request đi kèm cookie phiên đăng nhập.
 */
export const REQUIRED_COOKIES = ["c_user", "xs"];

/** Cookie phụ (giúp Meta nhận diện phiên đầy đủ hơn). */
export const OPTIONAL_COOKIES = ["datr", "fr", "sb", "wd", "locale"];

export const API_KEY = "cc_api_base";
export const WEB_KEY = "cc_web_url";
export const AUTH_KEY = "cc_auth";
