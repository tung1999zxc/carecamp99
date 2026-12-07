import crypto from "crypto";
import { cookies } from "next/headers";
import { connectDB } from "./db";
import { User } from "./models";

const COOKIE_NAME = "cc_session";
const MAX_AGE = 60 * 60 * 24 * 30; // 30 ngày

/**
 * Secret dùng để ký HMAC.
 *
 * Dùng chung cho cả session cookie (`signSession`) và OAuth `state`
 * (chống CSRF) — cùng một secret thì chỉ cần quản lý 1 chỗ.
 */
export function authSecret() {
    const value = (process.env.AUTH_SECRET || "").trim();
  if (value) return value;
  // Cảnh báo khi deploy production mà quên set AUTH_SECRET — nếu không,
  // ai cũng đăng nhập được bằng cookie tự ký.
  if (process.env.NODE_ENV === "production") {
    console.error(
      "[auth] Thiếu AUTH_SECRET — phiên đăng nhập không an toàn. Hãy set AUTH_SECRET trong .env / Vercel env.",
    );
  }
  return "care-camp-default-secret";
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.pbkdf2Sync(password, salt, 10000, 64, "sha512").toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  if (!stored || !stored.includes(":")) return false;
  const [salt, hash] = stored.split(":");
  const test = crypto.pbkdf2Sync(password, salt, 10000, 64, "sha512").toString("hex");
  return crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(test, "hex"));
}

export function signSession(payload) {
  const data = JSON.stringify(payload);
  const sig = crypto.createHmac("sha256", authSecret()).update(data).digest("hex");
  return Buffer.from(`${data}.${sig}`).toString("base64url");
}

export function verifySession(token) {
  try {
    const raw = Buffer.from(token, "base64url").toString();
    const idx = raw.lastIndexOf(".");
    const data = raw.slice(0, idx);
    const sig = raw.slice(idx + 1);
    const expect = crypto.createHmac("sha256", authSecret())
      .update(data)
      .digest("hex");
    if (sig !== expect) return null;
    return JSON.parse(data);
  } catch {
    return null;
  }
}

export function createSessionCookie(res, user) {
  const token = signSession({ id: user._id.toString(), role: user.role });
  res.cookies.set(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: MAX_AGE,
  });
}

export function clearSessionCookie(res) {
  res.cookies.set(COOKIE_NAME, "", { httpOnly: true, path: "/", maxAge: 0 });
}

/** Lấy user hiện tại từ cookie (server component) */
export async function getCurrentUser() {
  const token = cookies().get(COOKIE_NAME)?.value;
  if (!token) return null;
  const session = verifySession(token);
  if (!session) return null;
  try {
    await connectDB();
    const user = await User.findById(session.id);
    if (!user || !user.active) return null;
    return user;
  } catch (e) {
    // Lỗi DB (mạng chập chờn, Atlas quá tải) không nên làm sập cả trang —
    // coi như chưa đăng nhập thay vì ném lỗi 500.
    console.error(`[auth] getCurrentUser lỗi: ${e?.message || e}`);
    return null;
  }
}

/** Lấy user hiện tại từ request (route handler) */
export async function getUserFromRequest(req) {
  const token = req.cookies?.get?.(COOKIE_NAME)?.value;
  if (!token) return null;
  const session = verifySession(token);
  if (!session) return null;
  await connectDB();
  const user = await User.findById(session.id);
  if (!user || !user.active) return null;
  return user;
}

export const SESSION_COOKIE = COOKIE_NAME;
