/**
 * Lớp gọi Meta Graph API — TẤT CẢ request đều có header chuẩn + cookie phiên.
 *
 * VÌ SAO CẦN COOKIE?
 * ------------------
 * Meta có 2 loại User Access Token:
 *
 *  1. Token OAuth của app bạn (`EAAW...`, `EAAD...`) — đọc được TKQC bình
 *     thường, không cần cookie.
 *
 *  2. Token "app1 token" (`EAAB...`) — token nội bộ Facebook, nhúng trong HTML
 *     Ads Manager. Meta kiểm tra token này ở TẦNG PHIÊN ĐĂNG NHẬP: nếu
 *     request không đi kèm cookie phiên (`c_user`, `xs`) thì Meta trả về
 *     code 1 "Invalid request." — dù token vẫn còn hạn.
 *
 * Vì vậy mọi request đều gửi kèm:
 *   Cookie: c_user=...; xs=...; datr=...
 *   User-Agent: <UA Chrome>
 *
 * Cookie do extension đọc từ trình duyệt (chrome.cookies) → lưu vào
 * `fbtokens.fbCookies` → được nạp lại ở đây theo ownerKey.
 */

/**
 * Version Graph API dùng cho MỌI lời gọi (đọc adsets, insights, bật/tắt).
 * Mặc định v20.0 — đúng version mà bản extension tham khảo đang chạy ổn.
 * Có thể override bằng biến môi trường META_GRAPH_VERSION.
 */
export const GRAPH_VERSION = process.env.META_GRAPH_VERSION || "v20.0";

/** Base URL Graph API (không có dấu / ở cuối). */
export const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_VERSION}`;

/** User-Agent giống Chrome — Meta đôi khi từ chối UA mặc định của Node.js. */
export const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

/** Header chuẩn cho mọi request tới Meta. */
export function baseHeaders(cookies = "") {
  const headers = {
    Accept: "*/*",
    "Accept-Language": "vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7",
    "User-Agent": CHROME_UA,
  };
  const cookieHeader = buildCookieHeader(cookies);
  if (cookieHeader) headers.Cookie = cookieHeader;
  return headers;
}

/**
 * Ghép cookie thành header Cookie.
 * @param {string|object} cookies  chuỗi "a=1; b=2" hoặc object { c_user, xs, ... }
 */
export function buildCookieHeader(cookies) {
  if (!cookies) return "";
  if (typeof cookies === "string") return cookies.trim();
  if (typeof cookies !== "object") return "";
  return Object.entries(cookies)
    .filter(([k, v]) => k && v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

/* ------------------------------------------------------------------ *
 *  Nạp cookie phiên từ DB (có cache ngắn để không query mỗi request)
 * ------------------------------------------------------------------ */
const COOKIE_CACHE_TTL = 60 * 1000; // 60 giây
const cookieCache = new Map(); // ownerKey -> { cookies, ts }

/** Xoá cache cookie (gọi sau khi extension lưu cookie mới). */
export function clearCookieCache(ownerKey = "") {
  if (ownerKey) cookieCache.delete(ownerKey);
  else cookieCache.clear();
}

/**
 * Lấy cookie phiên Facebook đã lưu của nhân viên.
 *
 * @param {string} ownerKey     "global" | email | employeeKey (rỗng = tìm theo token)
 * @param {string} accessToken  token cụ thể (tuỳ chọn) — nếu có sẽ ưu tiên
 *                              cookie gắn với đúng token đó.
 * @returns {Promise<string>} chuỗi cookie (có thể rỗng)
 */
export async function resolveFbCookies(ownerKey, accessToken = "") {
  if (!ownerKey && !accessToken) return "";
  const key = `${ownerKey || "*"}::${accessToken || "*"}`;
  const hit = cookieCache.get(key);
  if (hit && Date.now() - hit.ts < COOKIE_CACHE_TTL) return hit.cookies;

  try {
    // Import động để tránh vòng import với models.js
    const { connectDB } = await import("./db");
    const { FbToken } = await import("./models");
    await connectDB();

    // Ưu tiên cookie gắn đúng token này.
    if (accessToken) {
      const byToken = await FbToken.findOne({ accessToken })
        .select("fbCookies")
        .lean();
      if (byToken?.fbCookies) {
        cookieCache.set(key, { cookies: byToken.fbCookies, ts: Date.now() });
        return byToken.fbCookies;
      }
    }

    if (!ownerKey) {
      cookieCache.set(key, { cookies: "", ts: Date.now() });
      return "";
    }

    const row = await FbToken.findOne({ ownerKey })
      .sort({ isPrimary: -1, updatedAt: -1 })
      .select("fbCookies")
      .lean();

    const cookies = row?.fbCookies || "";
    cookieCache.set(key, { cookies, ts: Date.now() });
    return cookies;
  } catch {
    return "";
  }
}

/* ------------------------------------------------------------------ *
 *  Gọi Graph API
 * ------------------------------------------------------------------ */

/**
 * Gọi Graph API với token + (tuỳ chọn) cookie phiên.
 *
 * @param {string} path      ví dụ "me/adaccounts"
 * @param {string} token     access token
 * @param {object} opts
 *   - params:    query params
 *   - cookies:   cookie phiên FB (string hoặc object) — ưu tiên cao nhất
 *   - ownerKey:  nếu có, tự nạp cookie từ DB theo nhân viên
 *   - method:    "GET" | "POST" | "DELETE"
 *   - body:      object → application/x-www-form-urlencoded
 *   - headers:   header thêm (ghi đè mặc định)
 *   - version:   version Graph (vd "v20.0") — mặc định lấy từ env
 */
export async function graphFetch(path, token, opts = {}) {
  const {
    params = {},
    cookies = "",
    ownerKey = "",
    method = "GET",
    body = null,
    headers = {},
    version = "",
    absolute = false,
  } = opts;

  const base = version
    ? `https://graph.facebook.com/${version}`
    : GRAPH_BASE;

  const url = absolute
    ? new URL(path)
    : new URL(`${base}/${String(path).replace(/^\//, "")}`);

  if (!absolute) {
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null) url.searchParams.set(k, v);
    });
    if (token) url.searchParams.set("access_token", token);
  }

  // Cookie: ưu tiên truyền vào → nếu không thì nạp từ DB theo ownerKey → nếu
  // vẫn không thì thử tra theo accessToken (cookie lưu cùng token).
  let cookieHeader = buildCookieHeader(cookies);
  if (!cookieHeader && ownerKey) {
    cookieHeader = buildCookieHeader(await resolveFbCookies(ownerKey, token));
  }
  if (!cookieHeader && token) {
    cookieHeader = buildCookieHeader(await resolveFbCookies("", token));
  }

  const finalHeaders = {
    ...baseHeaders(cookieHeader),
    ...headers,
  };

  let payload;
  if (body) {
    finalHeaders["Content-Type"] = "application/x-www-form-urlencoded";
    payload =
      body instanceof URLSearchParams ? body.toString() : new URLSearchParams(body).toString();
  }

  const res = await fetch(url.toString(), {
    method,
    headers: finalHeaders,
    body: payload,
    cache: "no-store",
  });

  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    const err = new Error(
      `Meta trả về nội dung không phải JSON (HTTP ${res.status})`
    );
    err.metaError = { code: null, message: text.slice(0, 200) };
    throw err;
  }

  if (data?.error) {
    const err = new Error(data.error.message || "Lỗi Meta API");
    err.metaError = data.error;
    throw err;
  }
  return data;
}

/**
 * Lấy danh sách tài khoản QC — dùng chung cho mọi nơi cần.
 */
export async function fetchAdAccountsWithCookie(token, cookies = "", ownerKey = "") {
  return graphFetch("me/adaccounts", token, {
    params: { fields: "account_id", limit: "500" },
    cookies,
    ownerKey,
  });
}
