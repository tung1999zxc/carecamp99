import crypto from "crypto";
import { connectDB } from "./db";
import { User } from "./models";
import { verifySession, SESSION_COOKIE } from "./auth";

/**
 * Xác thực cho extension (Chrome).
 *
 * Extension chạy ở origin "chrome-extension://..." nên cookie `cc_session`
 * (SameSite=Lax) của web sẽ KHÔNG được gửi kèm. Vì vậy extension dùng
 * 1 token riêng (Bearer) do API cấp lúc đăng nhập/đăng ký.
 *
 * Token = HMAC(crypto) ký payload { id, role, ext: 1, ts } — dùng chung secret
 * với session cookie nên vẫn quản lý được từ server.
 */

const EXT_TOKEN_TTL = 60 * 60 * 24 * 90; // 90 ngày

function secret() {
  return process.env.AUTH_SECRET || "care-camp-default-secret";
}

export function signExtensionToken(user) {
  const payload = {
    id: user._id.toString(),
    role: user.role,
    ext: 1,
    ts: Date.now(),
    exp: Date.now() + EXT_TOKEN_TTL * 1000,
  };
  const data = JSON.stringify(payload);
  const sig = crypto.createHmac("sha256", secret()).update(data).digest("hex");
  return Buffer.from(`${data}.${sig}`).toString("base64url");
}

export function verifyExtensionToken(token) {
  if (!token) return null;
  try {
    const raw = Buffer.from(token, "base64url").toString();
    const idx = raw.lastIndexOf(".");
    const data = raw.slice(0, idx);
    const sig = raw.slice(idx + 1);
    const expect = crypto.createHmac("sha256", secret()).update(data).digest("hex");
    if (sig !== expect) return null;
    const payload = JSON.parse(data);
    if (!payload?.ext || !payload?.id) return null;
    if (payload.exp && Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

/** Lấy token từ header Authorization: Bearer xxx (hoặc x-cc-extension-token). */
function readToken(req) {
  const auth = req.headers.get("authorization") || "";
  if (/^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, "").trim();
  return (req.headers.get("x-cc-extension-token") || "").trim();
}

/**
 * Trả về user đang đăng nhập từ extension, hoặc null.
 * Chấp nhận cả 2 cách: Bearer token của extension, hoặc cookie session
 * (phục vụ cho việc gọi API từ trang web đã đăng nhập).
 */
export async function getExtensionUser(req) {
  const token = readToken(req);
  let payload = token ? verifyExtensionToken(token) : null;

  if (!payload) {
    // Fallback: cookie `cc_session` (khi gọi API từ trang web đã đăng nhập)
    const cookies = req.cookies?.get?.(SESSION_COOKIE);
    payload = cookies?.value ? verifySession(cookies.value) : null;
  }
  if (!payload?.id) return null;

  await connectDB();
  const user = await User.findById(payload.id);
  if (!user || !user.active) return null;
  return user;
}

/** ownerKey dùng cho bản ghi nhân viên (giống lib/carecamp.js). */
export function ownerKeyOf(user) {
  if (!user) return "";
  return user.role === "admin" ? "global" : user.employeeKey || user.email;
}
