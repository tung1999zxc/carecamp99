import { NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { getOwnerContext } from "@/lib/carecamp";
import { getEmployeeSettings } from "@/lib/careCampService";
import { getCachedAdAccounts, setCachedAdAccounts } from "@/lib/careCampCache";
import { GRAPH_BASE } from "@/lib/meta";
import { buildCookieHeader, CHROME_UA } from "@/lib/metaFetch";
import { formatMetaError, isLikelyMetaToken } from "@/lib/metaToken";
import { connectDB } from "@/lib/db";
import { withJsonErrors } from "@/lib/apiHandler";
import { FbToken } from "@/lib/models";

export const dynamic = "force-dynamic";

/**
 * GET /api/care-camp/facebook/status
 *   -> fbAppConfigured, hasToken, accountsCount, loginUrl
 * GET /api/care-camp/facebook/status?mode=accounts
 *   -> danh sách tài khoản QC mà token của nhân viên có quyền
 */
export const GET = withJsonErrors(async function GET(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const url = new URL(req.url);
  const mode = url.searchParams.get("mode") || "status";
  const configured = !!(process.env.FB_APP_ID && process.env.FB_APP_SECRET);
  const appId = process.env.FB_APP_ID || "";

  const ctx = await getOwnerContext(user);
  const settings = await getEmployeeSettings(ctx.ownerKey);

  if (mode === "accounts") {
    const token = String(settings.token || "").trim();

    if (!token) {
      return NextResponse.json(
        { error: "Chưa có Access Token. Hãy bấm 'Lấy token tự động'." },
        { status: 400 }
      );
    }

    // Chặn sớm giá trị rác (mật khẩu, "123456", ...) để trả lỗi rõ ràng
    // thay vì đẩy lỗi mập mờ "Cannot parse access token" của Meta.
    if (!isLikelyMetaToken(token)) {
      return NextResponse.json(
        {
          error:
            "Token đang lưu không phải là Access Token của Facebook (định dạng không hợp lệ). Hãy bấm 'Lấy token tự động' để lấy token mới.",
        },
        { status: 400 }
      );
    }

    try {
      const cached = getCachedAdAccounts(token);
      let accounts = cached;
      if (!accounts) {
        // Cookie phiên Facebook đã lưu (extension lấy giúp) — cần cho token EAAB.
        const cookies = await getSavedCookies(ctx.ownerKey, token);
        accounts = await fetchAdAccounts(token, cookies);
        setCachedAdAccounts(token, accounts);
      }

      return NextResponse.json({ data: accounts });
    } catch (e) {
      const primaryError = e?.metaError
        ? formatMetaError(e.metaError.message, e.metaError.code, "accounts")
        : e?.message || "Không lấy được danh sách tài khoản QC";

      // Token của nhân viên hỏng → thử các token khác trong bảng `fbtokens`
      // (token chính / token phụ) trước khi báo lỗi.
      const fallback = await tryOtherTokens(ctx.ownerKey, token);
      if (fallback) {
        return NextResponse.json({
          data: fallback.accounts,
          warning: `Token chính không dùng được (${primaryError}). Đã dùng token "${fallback.label}" thay thế.`,
        });
      }

      return NextResponse.json({ error: primaryError }, { status: 400 });
    }
  }

  return NextResponse.json({
    data: {
      fbAppConfigured: configured,
      fbAppId: appId,
      hasToken: !!settings.token,
      tokenLooksValid: isLikelyMetaToken(settings.token),
      accountsCount: settings.accounts?.length || 0,
      loginUrl: configured
        ? `/api/care-camp/facebook/login`
        : null,
    },
  });
});

/**
 * Gọi Meta lấy danh sách tài khoản QC.
 * Lỗi được gắn `metaError` để tầng trên dịch sang thông báo tiếng Việt.
 *
 * `cookies` là cookie phiên Facebook do extension lấy giúp — token app1
 * (EAAB…) của Meta được kiểm tra ở tầng phiên đăng nhập, thiếu cookie thì
 * Meta trả code 1 "Invalid request." dù token vẫn còn hạn.
 */
async function fetchAdAccounts(token, cookies = "") {
  const accUrl = new URL(`${GRAPH_BASE}/me/adaccounts`);
  accUrl.searchParams.set(
    "fields",
    "id,name,account_id,currency,account_status,role,timezone_name"
  );
  accUrl.searchParams.set("limit", "200");
  accUrl.searchParams.set("access_token", token);

  const headers = { Accept: "*/*", "User-Agent": CHROME_UA };
  const cookieHeader = buildCookieHeader(cookies);
  if (cookieHeader) headers.Cookie = cookieHeader;

  const res = await fetch(accUrl.toString(), { headers, cache: "no-store" });
  const data = await res.json();
  if (data?.error) {
    const err = new Error(
      formatMetaError(data.error.message, data.error.code, "accounts")
    );
    err.metaError = data.error;
    throw err;
  }
  return (data.data || []).map((a) => ({
    id: String(a.account_id || a.id || "").replace(/^act_/i, ""),
    name: a.name || a.id,
    currency: a.currency || "",
    status: a.account_status ?? "",
    role: a.role || "",
  }));
}

/**
 * Lấy cookie phiên Facebook đã lưu của nhân viên (theo token chính).
 */
async function getSavedCookies(ownerKey, accessToken) {
  try {
    await connectDB();
    const row = await FbToken.findOne({
      ownerKey,
      ...(accessToken ? { accessToken } : { isPrimary: true }),
    })
      .select("fbCookies")
      .lean();
    return row?.fbCookies || "";
  } catch {
    return "";
  }
}

/**
 * Thử các token khác trong bảng `fbtokens` (token chính / token phụ của nhân viên)
 * khi token chính bị Meta từ chối. Trả về { label, accounts } nếu có token dùng được.
 */
async function tryOtherTokens(ownerKey, currentToken) {
  try {
    await connectDB();
    const rows = await FbToken.find({
      ownerKey,
      accessToken: { $nin: [currentToken, ""] },
    })
      .sort({ isPrimary: -1, updatedAt: -1 })
      .limit(5)
      .lean();

    for (const row of rows) {
      const t = String(row.accessToken || "").trim();
      if (!isLikelyMetaToken(t)) continue;
      try {
        // Dùng cookie phiên đi kèm với chính token này.
        const accounts = await fetchAdAccounts(t, row.fbCookies || "");
        if (accounts.length) {
          setCachedAdAccounts(t, accounts);
          return { label: row.label || "token khác", accounts };
        }
      } catch {
        /* thử token tiếp theo */
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}
