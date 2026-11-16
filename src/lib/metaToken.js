/**
 * Tiện ích kiểm tra Access Token của Meta (Facebook).
 *
 * Meta trả rất nhiều kiểu lỗi khó hiểu. Ta chuẩn hoá về thông báo tiếng Việt
 * rõ ràng để UI hiển thị cho người dùng biết chính xác phải làm gì.
 */

/**
 * Định dạng token hợp lệ của Meta: EAA + 0-3 chữ cái (EAAB, EAAW, EAAC...)
 * rồi tới >= 20 ký tự an toàn.
 *
 * LƯU Ý: không được giới hạn cứng danh sách — token `EAAW...` (User token của
 * app cấp qua OAuth) là loại token đọc được tài khoản QC, và nó không nằm
 * trong danh sách EAAB/EAAC/EAAD...
 */
const TOKEN_FORMAT_RE = /^EAA[A-Za-z]{0,3}[A-Za-z0-9_\-]{20,}$/;

/** Token Facebook hợp lệ thường dài >= 100 ký tự. */
const MIN_TOKEN_LENGTH = 40;

/**
 * Token có đúng định dạng token Meta không?
 * Dùng để chặn ngay ở server những giá trị rác (mật khẩu, "123456", ...)
 * trước khi lưu vào DB — nếu không, Meta sẽ trả
 * "Invalid OAuth access token - Cannot parse access token" và rất khó đoán.
 */
export function isLikelyMetaToken(token) {
  const t = String(token || "").trim();
  if (!t || t.length < MIN_TOKEN_LENGTH) return false;
  if (!TOKEN_FORMAT_RE.test(t)) return false;
  // Token Meta chỉ gồm chữ/số/_/- ; nếu có ký tự lạ (dấu ", \, & ...)
  // thì đó là do bị dính escape khi quét HTML.
  return !/[^\w\-]/.test(t);
}

/**
 * Dọn token bị dính ký tự escape/quote khi quét từ HTML:
 * bỏ dấu \ " ' & ở cuối và các ký tự không hợp lệ.
 */
export function sanitizeMetaToken(raw) {
  return String(raw || "")
    .trim()
    .replace(/\\+$/, "")
    .replace(/[^A-Za-z0-9_\-]+$/, "");
}

/**
 * Dịch lỗi Meta sang thông báo tiếng Việt dễ hiểu.
 *
 * @param {string} message  message gốc từ Meta
 * @param {number} code     error code của Meta
 * @param {string} context  "accounts" | "verify" | ...
 */
export function explainMetaError(message, code, context = "generic") {
  const raw = String(message || "");
  const lower = raw.toLowerCase();

  // 190 — token sai định dạng / không tồn tại
  if (code === 190 || lower.includes("cannot parse access token")) {
    return {
      title: "Token không đúng định dạng",
      hint:
        "Giá trị đang lưu không phải là Access Token của Facebook (có thể bạn dán nhầm mật khẩu hoặc chuỗi rác). Hãy bấm 'Lấy token tự động' hoặc dán lại token bắt đầu bằng EAA…",
      raw,
    };
  }

  // 1 — "Invalid request." : token đúng hình dạng nhưng Meta không chấp nhận
  if (code === 1 || lower.includes("invalid request")) {
    return {
      title: "Meta không chấp nhận token này",
      hint:
        "Token tồn tại nhưng Meta từ chối (code 1). Với token EAAB (app1 token) " +
        "điều này thường do THIẾU COOKIE PHIÊN (c_user + xs) — hãy bấm " +
        "'Kết nối Facebook' trên extension để lấy cookie, hoặc dùng token OAuth " +
        "của app bạn.",
      raw,
    };
  }

  // 10 / 190-ish — thiếu quyền
  if (code === 10 || lower.includes("permission")) {
    return {
      title: "Token thiếu quyền",
      hint:
        "Token chưa có quyền ads_read / ads_management hoặc business_management. Hãy cấp quyền lại khi lấy token.",
      raw,
    };
  }

  // 200 — chủ TKQC chưa cấp quyền cho app
  if (code === 200 || lower.includes("has not grant")) {
    return {
      title: "Chủ tài khoản chưa cấp quyền cho app",
      hint:
        "Tài khoản quảng cáo chưa cấp quyền ads_read/ads_management cho ứng dụng. Hãy vào Ads Manager → Quản lý tài khoản → Tài khoản quảng cáo → Tích hợp để cấp quyền.",
      raw,
    };
  }

  // 100 — app id không khớp
  if (code === 100) {
    return {
      title: "App ID không khớp",
      hint:
        "Token thuộc app khác với app đang cấu hình. Kiểm tra lại FB_APP_ID hoặc lấy token từ đúng app.",
      raw,
    };
  }

  return {
    title: "Facebook không nhận token này",
    hint:
      context === "accounts"
        ? "Hãy thử lấy token mới, hoặc kiểm tra lại token đang dùng."
        : "Hãy thử lấy token mới.",
    raw,
  };
}

/** Format thông báo lỗi để hiển thị trong UI. */
export function formatMetaError(message, code, context = "generic") {
  const e = explainMetaError(message, code, context);
  return `${e.title}: ${e.hint}`;
}
