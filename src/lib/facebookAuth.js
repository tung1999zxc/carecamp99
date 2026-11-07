import { GRAPH_VERSION } from "@/lib/meta";

/**
 * Version Graph dùng cho OAuth dialog + đổi token.
 * Mặc định v20.0 (giống bản extension đang chạy ổn với app này).
 * Có thể override bằng biến môi trường FB_GRAPH_VERSION.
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
 */
export function getRedirectUri(req) {
  const fromEnv = (process.env.FB_REDIRECT_URI || "").trim();
  if (fromEnv) return fromEnv;

  const origin = req?.nextUrl?.origin || req?.url?.origin;
  if (origin) return `${origin}/api/care-camp/facebook/callback`;

  return `${process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000"}/api/care-camp/facebook/callback`;
}

/**
 * Bộ scope đúng với app đang dùng cho extension (bản đang chạy ổn):
 *   ads_read, ads_management, business_management, pages_show_list, pages_messaging
 *
 * KHÔNG dùng "read_insights" / "pages_manage_posts" — Facebook đã gỡ các scope
 * này ở app mới, thêm vào sẽ báo "Permissions error" ngay khi mở dialog.
 *
 * LƯU Ý: KHÔNG thêm `pages_manage_metadata` / `pages_manage_roles` — chúng không
 * cần cho việc quản lý Ads và có thể khiến app chưa duyệt quyền báo lỗi.
 */
const BASE_SCOPES = [
  "ads_read",
  "ads_management",
  "business_management",
  "pages_show_list",
  "pages_messaging",
];

export function getScopes() {
  const extra = (process.env.FB_EXTRA_SCOPES || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return [...new Set([...BASE_SCOPES, ...extra])].join(",");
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

/** Gia hạn token (dùng khi token sắp hết hạn) */
export async function refreshToken(token) {
  const appId = process.env.FB_APP_ID;
  const appSecret = process.env.FB_APP_SECRET;
  const s = await fetch(
    `https://graph.facebook.com/${OAUTH_GRAPH_VERSION}/oauth/access_token?` +
      new URLSearchParams({
        grant_type: "fb_exchange_token",
        client_id: appId,
        client_secret: appSecret,
        fb_exchange_token: token,
      })
  );
  const d = await s.json();
  if (d?.error) throw new Error(d.error.message || "Không gia hạn được token");
  return { accessToken: d.access_token, expiresIn: d.expires_in || 5184000 };
}
