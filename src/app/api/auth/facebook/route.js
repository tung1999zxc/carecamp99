import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import { getUserFromRequest } from "@/lib/auth";
import { getRedirectUri, getScopes } from "@/lib/facebookAuth";

const OAUTH_VERSION = process.env.FB_GRAPH_VERSION || "v20.0";

/** Bắt đầu luồng OAuth Facebook để lấy Access Token (dùng FB_APP_ID / FB_APP_SECRET) */
async function __GET(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const appId = process.env.FB_APP_ID;
  if (!appId)
    return NextResponse.json({ error: "Chưa cấu hình FB_APP_ID trong .env" }, { status: 500 });

  const url = new URL(`https://www.facebook.com/${OAUTH_VERSION}/dialog/oauth`);
  url.searchParams.set("client_id", appId);
  url.searchParams.set("redirect_uri", getRedirectUri(req));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", getScopes());
  url.searchParams.set(
    "state",
    Buffer.from(JSON.stringify({ uid: user._id.toString() })).toString("base64url")
  );

  return NextResponse.redirect(url.toString());
}

export const GET = withJsonErrors(__GET);
