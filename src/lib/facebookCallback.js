import {
  verifySignedState,
  FB_OAUTH_STATE_COOKIE,
} from "@/lib/oauthState";

/**
 * Xử lý callback Facebook OAuth (code -> access token 60 ngày).
 *
 * ⚠️ ĐÂY LÀ LUỒNG LẤY TOKEN DUY NHẤT của hệ thống: OAuth popup.
 * Route: /api/care-camp/facebook/callback
 *
 * Điểm quan trọng: redirect_uri phải khớp CHÍNH XÁC với URI đã đăng ký trong
 * Meta Developers (xem lib/facebookAuth.js → getRedirectUri).
 */
export async function handleFacebookCallback(
  req,
  { redirectUri, exchangeCode, saveToken, extraPayload }
) {
  const { searchParams } = new URL(req.url);
  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const error = searchParams.get("error");
  const errorDesc = searchParams.get("error_description");

  const stateData = verifySignedState(state) || {};

  /**
   * Chống CSRF / login CSRF: state phải (1) có chữ ký HMAC hợp lệ do server
   * tự phát — attacker không thể tự dựng — và (2) nonce trong state phải
   * khớp với cookie httpOnly `fb_oauth_state` mà server set lúc mở dialog.
   *
   * Nếu thiếu bất kỳ điều kiện nào → coi như yêu cầu không hợp lệ và dừng:
   * KHÔNG đổi code, KHÔNG lưu token.
   */
  const cookieNonce = req.cookies?.get?.(FB_OAUTH_STATE_COOKIE)?.value || "";
  const stateValid =
    !!stateData.nonce && !!cookieNonce && stateData.nonce === cookieNonce;
  if (!stateValid) {
    const msg =
      "Phiên OAuth không hợp lệ hoặc đã hết hạn (state không khớp). " +
      "Hãy bấm lại nút lấy token để bắt đầu phiên mới.";
    return popupHtml({ ok: false, message: msg });
  }

  if (error) {
    const msg = [
      `error: ${error}`,
      errorDesc ? `error_description: ${errorDesc}` : null,
      "",
      "Các nguyên nhân thường gặp:",
      "1. OAuth Redirect URI trong Meta Developers chưa khớp:",
      `   ${redirectUri}`,
      "2. App chưa ở chế độ Live (App Settings → Live).",
      "3. Scope yêu cầu chưa được app duyệt (chỉ xin 5 scope chuẩn).",
      "4. Tài khoản đăng nhập không thuộc BM quản lý TKQC.",
    ]
      .filter(Boolean)
      .join("\n");

    return popupHtml({ ok: false, message: msg });
  }
  if (!code) {
    const msg = "Không nhận được `code` từ Facebook.";
    return popupHtml({ ok: false, message: msg });
  }

  if (!process.env.FB_APP_ID || !process.env.FB_APP_SECRET) {
    const msg = "FB_APP_ID hoặc FB_APP_SECRET chưa được đặt trong file .env.";
    return popupHtml({ ok: false, message: msg });
  }

  let tokenData;
  try {
    tokenData = await exchangeCode(code, redirectUri);
  } catch (e) {
    const msg = `${e.message}\n\nThường do OAuth Redirect URI chưa khớp hoặc App Secret sai.\nRedirect URI cần đăng ký: ${redirectUri}`;
    return popupHtml({ ok: false, message: msg });
  }

  // Kiem tra app cua token vua lay co khop voi FB_APP_ID trong .env hay khong.
  // Day la loi hay gap nhat khi chuyen app: token cua app A khong dung duoc
  // cho app B (Meta tra #100 'App_id ... did not match the Viewing App').
  const appCheck = await checkTokenApp(tokenData.accessToken);
  if (appCheck && appCheck.mismatch) {
    const msg =
      "Token vua lay thuoc app ID " +
      appCheck.tokenAppId +
      " nhung server dang cau hinh FB_APP_ID=" +
      appCheck.envAppId +
      ".\n\n" +
      "Token cua app khac khong the dung de quan ly Page cua app nay.\n" +
      "Hay lay lai token tu app " +
      appCheck.envAppId +
      " (nut 'Lay token tu dong'), hoac sua FB_APP_ID/FB_APP_SECRET trong .env cho khop.";
    return popupHtml({ ok: false, message: msg });
  }

  let employeeName = "";
  try {
    employeeName = saveToken
      ? await saveToken(tokenData.accessToken)
      : "";
  } catch (e) {
    const msg = `Đã lấy được token nhưng không lưu được: ${e?.message || e}`;
    return popupHtml({ ok: false, message: msg });
  }

  const extra = extraPayload
    ? await extraPayload(tokenData.accessToken)
    : {};
  return popupHtml({
    ok: true,
    employeeName,
    expiresIn: tokenData.expiresIn,
    // KHÔNG gửi access token về client — client chỉ cần biết thành công
    // và reload cấu hình từ server. Token đã lưu trong DB rồi.
    ...extra,
  });
}

/* ------------------------------------------------------------------ *
 *  HTML helpers
 * ------------------------------------------------------------------ */
/**
 * Kiem tra app cua 1 access token co khop voi FB_APP_ID trong .env hay khong.
 *
 * @returns {Promise<{mismatch:boolean, tokenAppId:string, envAppId:string}>}
 */
async function checkTokenApp(token) {
  const envAppId = String(process.env.FB_APP_ID || "").trim();
  const secret = String(process.env.FB_APP_SECRET || "").trim();
  if (!envAppId || !secret || !token) {
    return { mismatch: false, tokenAppId: "", envAppId };
  }
  try {
    const url =
      "https://graph.facebook.com/v20.0/debug_token?input_token=" +
      encodeURIComponent(token) +
      "&access_token=" +
      encodeURIComponent(envAppId + "|" + secret);
    const res = await fetch(url, { cache: "no-store" });
    const data = await res.json();
    const tokenAppId = String(data?.data?.app_id || "").trim();
    return {
      mismatch: !!tokenAppId && tokenAppId !== envAppId,
      tokenAppId,
      envAppId,
    };
  } catch {
    return { mismatch: false, tokenAppId: "", envAppId };
  }
}

export function popupHtml(payload) {
  const json = JSON.stringify(payload).replace(/</g, "\\u003c");
  return htmlResponse(`<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><title>Care Camp</title><style>body{font-family:'Segoe UI',system-ui;display:flex;align-items:center;justify-content:center;height:100vh;background:#f0f2f5;margin:0}
.box{background:#fff;border-radius:12px;padding:32px;text-align:center;box-shadow:0 4px 20px rgba(0,0,0,.08);max-width:520px}
h1{font-size:20px;margin:0 0 10px}
pre{white-space:pre-wrap;text-align:left;font-size:12px;background:#f5f6f7;padding:12px;border-radius:8px;max-height:50vh;overflow:auto}</style></head>
<body><div class="box">
<h1>${payload.ok ? "✅ Lấy token thành công" : "❌ Không lấy được token"}</h1>
${payload.ok ? "<p>Đang đóng cửa sổ này…</p>" : `<pre>${escapeHtml(payload.message || "")}</pre>`}
</div>
<script>
(function(){
  var data = ${json};
  try { localStorage.setItem("fbTokenResult", JSON.stringify(data)); } catch(e) {}
  try {
    if (window.opener && !window.opener.closed) {
      // Chỉ gửi về chính origin của ứng dụng — không dùng targetOrigin "*".
      window.opener.postMessage({ type: "FB_TOKEN_RESULT", payload: data }, window.location.origin);
    }
  } catch(e) {}
  setTimeout(function(){ try { window.close(); } catch(e) {} }, 900);
})();
</script></body></html>`);
}

export function errorPage(title, detail) {
  return htmlResponse(`<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><title>Lỗi Facebook OAuth</title>
<style>body{font-family:'Segoe UI',system-ui;background:#f0f2f5;padding:40px}
.card{max-width:760px;margin:0 auto;background:#fff;border-radius:12px;padding:28px;box-shadow:0 4px 20px rgba(0,0,0,.08)}
h1{color:#fa383e;font-size:20px;margin:0 0 14px}
pre{background:#f5f6f7;padding:14px;border-radius:8px;white-space:pre-wrap;font-size:13px;word-break:break-all}
a.btn{display:inline-block;margin-top:16px;background:#f97316;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:700}</style>
</head><body><div class="card"><h1>❌ ${escapeHtml(title)}</h1><pre>${escapeHtml(detail)}</pre>
<a class="btn" href="/settings">← Về trang Cấu Hình</a></div></body></html>`);
}

function htmlResponse(content) {
  return new Response(content, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

function escapeHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/* ------------------------------------------------------------------ *
 *  state OAuth
 * ------------------------------------------------------------------ *
 * Hàm tạo/verify state đã chuyển sang lib/oauthState.js:
 *   - createSignedState(payload) → state có chữ ký HMAC + nonce
 *   - verifySignedState(state)   → payload đã xác thực (null nếu sai/hết hạn)
 *   - peekPopupFlag(state)       → đọc cờ popup mà không cần xác thực
 *
 * KHÔNG dùng lại `Buffer.from(JSON.stringify(...)).toString("base64url")`
 * để làm state — không có chữ ký nên không chống được CSRF.
 */
