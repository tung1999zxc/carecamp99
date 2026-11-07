import { NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { getOwnerContext } from "@/lib/carecamp";
import { getEmployeeSettings } from "@/lib/careCampService";
import { getCachedAdAccounts, setCachedAdAccounts } from "@/lib/careCampCache";
import { GRAPH_BASE } from "@/lib/meta";

export const dynamic = "force-dynamic";

/**
 * GET /api/care-camp/facebook/status
 *   -> fbAppConfigured, hasToken, accountsCount, loginUrl
 * GET /api/care-camp/facebook/status?mode=accounts
 *   -> danh sách tài khoản QC mà token của nhân viên có quyền
 */
export async function GET(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const url = new URL(req.url);
  const mode = url.searchParams.get("mode") || "status";
  const configured = !!(process.env.FB_APP_ID && process.env.FB_APP_SECRET);
  const appId = process.env.FB_APP_ID || "";

  const ctx = await getOwnerContext(user);
  const settings = await getEmployeeSettings(ctx.ownerKey);

  if (mode === "accounts") {
    if (!settings.token) {
      return NextResponse.json(
        { error: "Chưa có Access Token. Hãy bấm 'Lấy token tự động'." },
        { status: 400 }
      );
    }
    try {
      const cached = getCachedAdAccounts(settings.token);
      let accounts = cached;
      if (!accounts) {
        const accUrl = new URL(`${GRAPH_BASE}/me/adaccounts`);
        accUrl.searchParams.set(
          "fields",
          "id,name,account_id,currency,account_status,role,timezone_name"
        );
        accUrl.searchParams.set("limit", "200");
        accUrl.searchParams.set("access_token", settings.token);
        const res = await fetch(accUrl.toString(), { cache: "no-store" });
        const data = await res.json();
        if (data?.error) throw new Error(data.error.message);
        accounts = (data.data || []).map((a) => ({
          id: String(a.account_id || a.id || "").replace(/^act_/i, ""),
          name: a.name || a.id,
          currency: a.currency || "",
          status: a.account_status ?? "",
          role: a.role || "",
        }));
        setCachedAdAccounts(settings.token, accounts);
      }

      return NextResponse.json({ data: accounts });
    } catch (e) {
      return NextResponse.json(
        { error: e?.message || "Không lấy được danh sách tài khoản QC" },
        { status: 400 }
      );
    }
  }

  return NextResponse.json({
    data: {
      fbAppConfigured: configured,
      fbAppId: appId,
      hasToken: !!settings.token,
      accountsCount: settings.accounts?.length || 0,
      loginUrl: configured
        ? `/api/care-camp/facebook/login`
        : null,
    },
  });
}
