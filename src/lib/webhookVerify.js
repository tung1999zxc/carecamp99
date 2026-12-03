import crypto from "crypto";

/**
 * Xác thực payload webhook của Meta.
 *
 * Meta ký toàn bộ body bằng HMAC-SHA256 với App Secret và gửi kèm header
 * `X-Hub-Signature-256: sha256=<hex>`.
 *
 * ⚠️ Bắt buộc dùng RAW BODY (await req.text()) — không dùng req.json() rồi
 * re-serialize, vì thứ tự key / khoảng trắng sẽ đổi → hash khác → verify fail.
 */

/** Verify token dùng lúc Meta đăng ký callback (GET hub.challenge). */
export function webhookVerifyToken() {
  return String(process.env.META_WEBHOOK_VERIFY_TOKEN || "").trim();
}

/** So sánh token nhận được với token cấu hình (thời gian cố định). */
export function isValidWebhookToken(token) {
  const expected = webhookVerifyToken();
  if (!expected || !token) return false;
  const a = Buffer.from(String(token), "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Verify chữ ký của Meta.
 *
 * Hỗ trợ cả `sha256=` (chuẩn hiện tại) và `sha1=` (legacy) — nếu header
 * không có định dạng hợp lệ thì coi như không hợp lệ.
 *
 * @param {string} rawBody          raw body dạng string
 * @param {string} signatureHeader  giá trị header X-Hub-Signature-256
 * @returns {boolean}
 */
export function verifyMetaSignature(rawBody, signatureHeader) {
  const secret = String(process.env.FB_APP_SECRET || "").trim();
  if (!secret || !rawBody || !signatureHeader) return false;

  const value = String(signatureHeader).trim();
  let algo = "sha256";
  let hex = "";

  if (value.startsWith("sha256=")) {
    hex = value.slice("sha256=".length);
  } else if (value.startsWith("sha1=")) {
    algo = "sha1";
    hex = value.slice("sha1=".length);
  } else {
    return false;
  }

  if (!/^[0-9a-f]+$/i.test(hex)) return false;

  const expected = crypto
    .createHmac(algo, secret)
    .update(rawBody, "utf8")
    .digest("hex");

  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(hex, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * URL callback webhook để hiển thị cho user trong UI (tránh gõ sai).
 *
 * Ưu tiên `WEBHOOK_CALLBACK_URL` (khai báo riêng, chắc chắn đúng domain
 * production) → `NEXT_PUBLIC_APP_URL` → origin của request hiện tại.
 *
 * @param {string} [reqOrigin] origin của request (fallback chính xác nhất)
 * @returns {string}
 */
export function webhookCallbackUrl(reqOrigin = "") {
  const explicit = String(process.env.WEBHOOK_CALLBACK_URL || "").replace(/\/+$/, "");
  if (explicit) return `${explicit}/api/webhook/messenger`;

  const base = String(process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/+$/, "");
  if (base) return `${base}/api/webhook/messenger`;

  if (reqOrigin) return `${reqOrigin.replace(/\/+$/, "")}/api/webhook/messenger`;

  return "/api/webhook/messenger";
}
