import { connectDB } from "@/lib/db";
import { withJsonErrors } from "@/lib/apiHandler";
import { CareCampEmployee, FbToken } from "@/lib/models";
import { getUserFromRequest } from "@/lib/auth";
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

      // Lấy user từ SESSION cookie — KHÔNG lấy uid từ `state`.
      // `state` là dữ liệu do client gửi lên; dù nó đã được ký HMAC thì
      // việc quyết định "lưu token cho ai" vẫn phải dựa trên phiên đăng nhập
      // đã xác thực của chính request này.
      const user = await getUserFromRequest(req);
      if (!user) {
        throw new Error(
          "Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại rồi lấy token."
        );
      }

      const ownerKey =
        user.role === "admin" ? "global" : user.employeeKey || user.email;

      // 1) Token chính trong bản ghi nhân viên.
      await CareCampEmployee.findOneAndUpdate(
        { employeeKey: ownerKey },
        {
          $set: { accessToken, name: user.name },
          $setOnInsert: { employeeKey: ownerKey },
        },
        { upsert: true }
      );

      // 2) Ghi vào `fb_tokens` (kho token) + đặt làm token chính, để token
      //    xuất hiện ở trang "Tài Khoản QC" và được quản lý như các token khác.
      let row = await FbToken.findOne({ ownerKey, accessToken });
      if (!row) {
        row = await FbToken.create({
          ownerKey,
          label: `Facebook OAuth · ${user.name || ownerKey}`,
          accessToken,
          isPrimary: false,
        });
      }
      // Token mới lấy luôn là token chính.
      await FbToken.updateMany({ ownerKey }, { $set: { isPrimary: false } });
      row.isPrimary = true;
      row.lastError = "";
      await row.save();

      return user.name || "";
    },
  });
}

export const GET = withJsonErrors(__GET);
