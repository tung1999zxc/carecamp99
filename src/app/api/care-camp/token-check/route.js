import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import { getUserFromRequest } from "@/lib/auth";
import { getOwnerContext } from "@/lib/carecamp";
import { GRAPH_BASE } from "@/lib/meta";
import { baseHeaders, buildCookieHeader, resolveFbCookies } from "@/lib/metaFetch";
import { getCachedAdAccounts, setCachedAdAccounts } from "@/lib/careCampCache";
import { getRedirectUri } from "@/lib/facebookAuth";

export const dynamic = "force-dynamic";

/**
 * Kiểm tra Access Token: quyền, hạn dùng, và các TKQC user truy cập được.
 * GET /api/care-camp/token-check?token=EAAB...   (kiểm tra 1 token cụ thể)
 * GET /api/care-camp/token-check                 (kiểm tra token đang lưu của nhân viên)
 */
async function __GET(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const url = new URL(req.url);
  const token = url.searchParams.get("token") || "";
  const probe = token === "probe";

  const appId = process.env.FB_APP_ID || "";
  const appSecret = process.env.FB_APP_SECRET || "";
  // debug_token với app|secret cho phép debug mọi token (kể cả token của app khác)
  const appToken = appId && appSecret ? `${appId}|${appSecret}` : token;

  // Chỉ dòng Redirect URI (không cần token thật)
  if (probe) {
    return NextResponse.json({
      ok: true,
      redirectUri: getRedirectUri(req),
      appId,
      scopes: [],
      missingScopes: [],
    });
  }

  // Không truyền token -> dùng token đang lưu của nhân viên
  let targetToken = token;
  let ownerKey = "";
  if (!targetToken) {
    const ctx = await getOwnerContext(user);
    targetToken = ctx.token || "";
    ownerKey = ctx.ownerKey || "";
  } else {
    ownerKey = (await getOwnerContext(user))?.ownerKey || "";
  }
  if (!targetToken)
    return NextResponse.json({ error: "Thiếu token" }, { status: 400 });

  const cookieHeader = buildCookieHeader(
    await resolveFbCookies(ownerKey, targetToken)
  );
  const graphHeaders = baseHeaders(cookieHeader);

  const info = await fetch(
    `${GRAPH_BASE}/debug_token?input_token=${encodeURIComponent(
      targetToken
    )}&access_token=${encodeURIComponent(appToken)}`,
    { headers: graphHeaders, cache: "no-store" }
  ).then((r) => r.json());

  const data = info?.data || {};
  // FB trả về scopes dạng chuỗi phân tách bởi dấu phẩy (đôi khi là mảng)
  const scopes = Array.isArray(data.scopes)
    ? data.scopes.map(String)
    : String(data.scopes || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

  // Các tài khoản quảng cáo user có quyền (cache 60s — dùng chung với
  // /facebook/status?mode=accounts để không gọi trùng me/adaccounts)
  let accounts = [];
  try {
    const cached = getCachedAdAccounts(targetToken);
    if (cached) {
      accounts = cached.map((a) => ({
        id: a.id,
        name: a.name,
        currency: a.currency,
        balance: a.balance,
      }));
    } else {
      const accRes = await fetch(
        `${GRAPH_BASE}/me/adaccounts?fields=id,name,account_id,currency,balance&limit=100&access_token=${encodeURIComponent(targetToken)}`,
        { headers: graphHeaders, cache: "no-store" }
      ).then((r) => r.json());
      if (accRes?.error) {
        accounts = [{ error: accRes.error.message }];
      } else {
        accounts = (accRes?.data || []).map((a) => ({
          id: a.account_id || a.id,
          name: a.name,
          currency: a.currency,
          balance: a.balance,
        }));
        setCachedAdAccounts(targetToken, accounts);
      }
    }
  } catch (e) {
    accounts = [{ error: e.message }];
  }

  const missingScopes = [
    "ads_read",
    "ads_management",
    "business_management",
    "pages_show_list",
    "pages_messaging",
  ].filter((s) => !scopes.includes(s));

  return NextResponse.json({
    ok: !info?.error,
    error: info?.error?.message || null,
    appId: data.app_id,
    type: data.type,
    isValid: data.is_valid,
    expiresAt: data.expires_at ? new Date(data.expires_at * 1000).toISOString() : null,
    scopes,
    missingScopes,
    redirectUri: getRedirectUri(req),
    accounts: accounts.map((a) => ({
      id: a.id || a.account_id,
      name: a.name,
      currency: a.currency,
      balance: a.balance,
      error: a.error,
    })),
  });
}

export const GET = withJsonErrors(__GET);
