import { connectDB } from "@/lib/db";
import { withJsonErrors } from "@/lib/apiHandler";
import { User, CareCampEmployee } from "@/lib/models";
import { exchangeCodeForToken, getRedirectUri } from "@/lib/facebookAuth";
import { handleFacebookCallback } from "@/lib/facebookCallback";
import { GRAPH_BASE } from "@/lib/meta";
import { baseHeaders, buildCookieHeader, resolveFbCookies } from "@/lib/metaFetch";

export const dynamic = "force-dynamic";

/** Lấy danh sách tài khoản QC mà token vừa lấy có quyền (best-effort). */
async function fetchAdAccounts(token) {
  try {
    const url = new URL(`${GRAPH_BASE}/me/adaccounts`);
    url.searchParams.set(
      "fields",
      "id,name,account_id,currency,account_status,role,timezone_name"
    );
    url.searchParams.set("limit", "200");
    url.searchParams.set("access_token", token);
    const res = await fetch(url.toString(), {
      headers: baseHeaders(buildCookieHeader(await resolveFbCookies("", token))),
      cache: "no-store",
    });
    const data = await res.json();
    if (data?.error) return [];
    return (data.data || []).map((a) => ({
      id: String(a.account_id || a.id || "").replace(/^act_/i, ""),
      name: a.name || a.id,
      currency: a.currency || "",
      status: a.account_status ?? "",
      role: a.role || "",
    }));
  } catch {
    return [];
  }
}

/**
 * GET /api/care-camp/facebook/callback
 *   Facebook redirect về đây sau khi user đồng ý cấp quyền.
 *   - Đổi `code` → access token 60 ngày.
 *   - Lưu token vào careCampEmployees của nhân viên đang đăng nhập.
 *   - Nếu mở bằng popup → postMessage kết quả về cửa sổ cha rồi tự đóng.
 */
async function __GET(req) {
  const redirectUri = getRedirectUri(req);

  return handleFacebookCallback(req, {
    redirectUri,
    exchangeCode: (code, uri) => exchangeCodeForToken(code, uri),
    extraPayload: async (accessToken) => ({
      accounts: await fetchAdAccounts(accessToken),
    }),
    saveToken: async (accessToken) => {
      await connectDB();

      // Lấy uid từ state để biết lưu token cho ai
      const { searchParams } = new URL(req.url);
      const state = searchParams.get("state") || "";
      let uid = "";
      try {
        uid = JSON.parse(Buffer.from(state, "base64url").toString()).uid || "";
      } catch {
        /* ignore */
      }

      const user = uid ? await User.findById(uid) : null;
      if (!user) return "";

      const ownerKey =
        user.role === "admin" ? "global" : user.employeeKey || user.email;

      await CareCampEmployee.findOneAndUpdate(
        { employeeKey: ownerKey },
        {
          $set: { accessToken, name: user.name },
          $setOnInsert: { employeeKey: ownerKey },
        },
        { upsert: true }
      );

      return user.name || "";
    },
  });
}

export const GET = withJsonErrors(__GET);
