import { GRAPH_VERSION } from "@/lib/meta";

/**
 * Version Graph dùng cho OAuth dialog + đổi token.
 * Mặc định v20.0. Có thể override bằng biến môi trường FB_GRAPH_VERSION.
 */
const OAUTH_GRAPH_VERSION =
  (process.env.FB_GRAPH_VERSION || "").trim() || "v20.0";

/**
 * Redirect URI phải đăng ký CHÍNH XÁC trong Meta Developers → Settings → Basic.
 *
 * Ưu tiên:
 *   1. FB_REDIRECT_URI (nếu có) — dùng cho cả 2 luồng.
 *   2. Origin của request — đúng cổng đang chạy.
 *   3. NEXT_PUBLIC_APP_URL.
 *
 * LƯU Ý: nếu biến môi trường chỉ chứa domain/origin (không có path),
 * hàm tự thêm `/api/care-camp/facebook/callback` — vì Meta so khớp
 * redirect_uri CHÍNH XÁC (không chấp nhận thiếu/thừa path).
 */
export function getRedirectUri(req) {
  const CALLBACK_PATH = "/api/care-camp/facebook/callback";

  const fromEnv = (process.env.FB_REDIRECT_URI || "").trim();
  if (fromEnv) {
    // Chỉ có origin → tự thêm path callback.
    try {
      const u = new URL(fromEnv);
      if (!u.pathname || u.pathname === "/") {
        u.pathname = CALLBACK_PATH;
        u.search = "";
        u.hash = "";
      }
      return u.toString();
    } catch {
      return `${fromEnv.replace(/\/+$/, "")}${CALLBACK_PATH}`;
    }
  }

  const origin = req?.nextUrl?.origin || req?.url?.origin;
  if (origin) return `${origin}${CALLBACK_PATH}`;

  const base = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(
    /\/+$/,
    ""
  );
  return `${base}${CALLBACK_PATH}`;
}

/**
 * Bộ scope dùng cho app:
 *   ads_read, ads_management, business_management, pages_show_list, pages_messaging
 *   + pages_manage_metadata (BẮT BUỘC cho webhook Messenger)
 *
 * KHÔNG dùng "read_insights" / "pages_manage_posts" — Facebook đã gỡ các scope
 * này ở app mới, thêm vào sẽ báo "Permissions error" ngay khi mở dialog.
 *
 * `pages_manage_metadata` là quyền bắt buộc để gọi
 * `POST /{page-id}/subscribed_apps` (đăng ký Page vào webhook). Thiếu nó thì
 * Meta trả lỗi "(#200) Requires pages_manage_metadata permission to manage
 * the object" và nút "BẬT WEBHOOK" sẽ không bao giờ thành công.
 *
 * LƯU Ý: `pages_manage_roles` vẫn không cần — đừng thêm vào.
 *
 * Nếu app đang ở chế độ Live và scope này chưa được duyệt (App Review),
 * có thể tạm tắt bằng biến môi trường `FB_WEBHOOK_SCOPE=0`.
 */
const BASE_SCOPES = [
  "ads_read",
  "ads_management",
  "business_management",
  "pages_show_list",
  "pages_messaging",
];

/** Scope cần thêm cho webhook (bật/tắt qua env để app Live chưa duyệt vẫn chạy). */
const WEBHOOK_SCOPES =
  String(process.env.FB_WEBHOOK_SCOPE || "1").trim() !== "0"
    ? ["pages_manage_metadata"]
    : [];

export function getScopes() {
  const extra = (process.env.FB_EXTRA_SCOPES || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return [...new Set([...BASE_SCOPES, ...WEBHOOK_SCOPES, ...extra])].join(",");
}

/** Đổi code → short-lived token → long-lived token (60 ngày) */
export async function exchangeCodeForToken(code, redirectUri) {
  const appId = process.env.FB_APP_ID;
  const appSecret = process.env.FB_APP_SECRET;

  const s1 = await fetch(
    `https://graph.facebook.com/${OAUTH_GRAPH_VERSION}/oauth/access_token?` +
      new URLSearchParams({
        client_id: appId,
        client_secret: appSecret,
        redirect_uri: redirectUri,
        code,
      })
  );
  const d1 = await s1.json();
  if (d1?.error) throw new Error(d1.error.message || "Không đổi được code");
  const shortToken = d1.access_token;

  const s2 = await fetch(
    `https://graph.facebook.com/${OAUTH_GRAPH_VERSION}/oauth/access_token?` +
      new URLSearchParams({
        grant_type: "fb_exchange_token",
        client_id: appId,
        client_secret: appSecret,
        fb_exchange_token: shortToken,
      })
  );
  const d2 = await s2.json();
  if (d2?.error) throw new Error(d2.error.message || "Không gia hạn được token");

  return { accessToken: d2.access_token, expiresIn: d2.expires_in || 5184000 };
}
