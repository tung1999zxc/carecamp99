import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import { getUserFromRequest } from "@/lib/auth";
import { getRedirectUri, getScopes } from "@/lib/facebookAuth";

export const dynamic = "force-dynamic";

// Version Graph cho OAuth dialog (v20.0 — giống bản extension đang chạy ổn).
const OAUTH_VERSION = process.env.FB_GRAPH_VERSION || "v20.0";

/**
 * GET /api/care-camp/facebook/login
 *   - Mở popup Facebook Login → Facebook nhận diện nick đang đăng nhập.
 *   - Redirect về /api/care-camp/facebook/callback?code=...&state=...
 *   - state được lưu trong cookie để chống CSRF.
 */
async function __GET(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const appId = process.env.FB_APP_ID;
  const appSecret = process.env.FB_APP_SECRET;
  if (!appId || !appSecret) {
    return NextResponse.json(
      {
        error:
          "Chưa cấu hình Facebook App. Thêm FB_APP_ID và FB_APP_SECRET vào .env",
        needSetup: true,
      },
      { status: 400 }
    );
  }

  const state = Buffer.from(
    JSON.stringify({ uid: user._id.toString(), popup: true, ts: Date.now() })
  ).toString("base64url");

  const loginUrl = new URL(
    `https://www.facebook.com/${OAUTH_VERSION}/dialog/oauth`
  );
  loginUrl.searchParams.set("client_id", appId);
  loginUrl.searchParams.set("redirect_uri", getRedirectUri(req));
  loginUrl.searchParams.set("response_type", "code");
  loginUrl.searchParams.set("scope", getScopes());
  loginUrl.searchParams.set("state", state);

  const res = NextResponse.redirect(loginUrl.toString());
  res.cookies.set("fb_oauth_state", state, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 600,
  });
  return res;
}

export const GET = withJsonErrors(__GET);
