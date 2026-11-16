import { connectDB } from "@/lib/db";
import { withJsonErrors } from "@/lib/apiHandler";
import { CareCampEmployee, FbToken, AdAccountProfile } from "@/lib/models";
import { getExtensionUser, ownerKeyOf } from "@/lib/extensionAuth";
import { extensionJson, extensionPreflight } from "@/lib/extensionCors";
import { markPrimary, syncToken } from "@/lib/adAccountAdmin";
import { GRAPH_BASE } from "@/lib/meta";
import { buildCookieHeader, CHROME_UA, clearCookieCache } from "@/lib/metaFetch";
import {
  POWER_EDITOR_APP_ID,
  isPowerEditorToken,
  prioritizePowerEditorTokens,
} from "@/lib/powerEditorToken";
import { formatMetaError, isLikelyMetaToken } from "@/lib/metaToken";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function OPTIONS(req) {
  return extensionPreflight(req);
}

/**
 * Dọn token: bỏ ký tự escape/quote dính ở cuối (\\, \", ', &, ...)
 * vì chúng làm Meta trả về "Invalid request" dù token gốc đúng.
 * Token Facebook hợp lệ chỉ gồm chữ, số, `_` và `-`.
 *
 * LƯU Ý: KHÔNG cắt ký tự `-` ở giữa token (token Meta là base64url).
 */
function cleanToken(t) {
  return String(t || "")
    .trim()
    .replace(/\\+$/, "")
    .replace(/[^A-Za-z0-9_\-]+$/, "");
}

/**
 * Dọn cookie phiên Facebook trước khi lưu.
 *
 * Chỉ giữ lại các cookie cần cho phiên đăng nhập:
 *   c_user  — id người dùng (bắt buộc)
 *   xs      — session token (bắt buộc, HttpOnly)
 *   datr    — csrf token
 *   fr     — phụ
 *   sb     — phụ
 *
 * Bỏ mọi cookie khác (đặc biệt là cookie khác tài khoản) và chuẩn hoá
 * định dạng "k=v; k2=v2" để gắn thẳng vào header Cookie.
 */
function sanitizeFbCookies(input) {
  if (!input) return "";
  const raw = typeof input === "string" ? input : JSON.stringify(input);
  const allowed = new Set(["c_user", "xs", "datr", "fr", "sb", "wd", "locale"]);
  const out = [];

  for (const part of String(raw).split(";")) {
    const chunk = part.trim();
    if (!chunk) continue;
    const eq = chunk.indexOf("=");
    if (eq <= 0) continue;
    const name = chunk.slice(0, eq).trim();
    const value = chunk.slice(eq + 1).trim();
    if (!allowed.has(name) || !value) continue;
    if (out.some((c) => c.startsWith(`${name}=`))) continue;
    out.push(`${name}=${value}`);
  }
  return out.join("; ");
}

/**
 * Hỏi Meta xem token có dùng được không (và tên nick nếu OK).
 * Nếu có cookie phiên thì gửi kèm — token app1 (EAAB…) cần cookie.
 */
async function verifyWithMeta(token, cookies = "") {
  try {
    const url = new URL(`${GRAPH_BASE}/me`);
    url.searchParams.set("fields", "id,name");
    url.searchParams.set("access_token", token);
    const headers = { Accept: "*/*", "User-Agent": CHROME_UA };
    const cookieHeader = buildCookieHeader(cookies);
    if (cookieHeader) headers.Cookie = cookieHeader;
    const res = await fetch(url.toString(), { headers, cache: "no-store" });
    const data = await res.json();
    if (data?.error) {
      return {
        ok: false,
        error: formatMetaError(data.error.message, data.error.code, "verify"),
        code: data.error.code,
      };
    }
    return { ok: true, me: data || {} };
  } catch (e) {
    return { ok: false, error: e?.message || "Không gọi được Meta Graph." };
  }
}

/**
 * Hỏi Meta token này thuộc app nào (debug_token).
 * Giúp chắc chắn ta lấy đúng token của Power Editor (119211728144504),
 * không phải app1 token của app khác nhúng trong Ads Manager.
 */
async function checkTokenApp(token, cookies = "") {
  try {
    const url = new URL(`${GRAPH_BASE}/debug_token`);
    url.searchParams.set("input_token", token);
    url.searchParams.set("access_token", token);
    const headers = { Accept: "*/*", "User-Agent": CHROME_UA };
    const cookieHeader = buildCookieHeader(cookies);
    if (cookieHeader) headers.Cookie = cookieHeader;
    const res = await fetch(url.toString(), { headers, cache: "no-store" });
    const data = await res.json();
    if (data?.error) {
      return { ok: false, appId: "", error: data.error.message || "" };
    }
    return {
      ok: true,
      appId: String(data?.app_id || ""),
      scopes: data?.scopes || [],
      userId: data?.user_id || "",
    };
  } catch (e) {
    return { ok: false, appId: "", error: e?.message || "" };
  }
}

/**
 * POST /api/extension/token
 *
 * Nhận access token do extension quét được trong Ads Manager và lưu vào
 * đúng bản ghi nhân viên trong MongoDB:
 *
 *   carecampemployees.accessToken   -> token của nhân viên (dùng cho Care Camp)
 *   carecampemployees.accountIds    -> danh sách tài khoản QC kéo được
 *   fb_tokens                       -> token chi tiết (nhiều nick / BM)
 *   adaccountprofiles               -> snapshot tài khoản QC
 *
 * Nhận được cả:
 *   - { token: "EAAB..." }              -> 1 token
 *   - { tokens: ["EAAB...", "EAAB..."] } -> danh sách ứng viên
 *
 * Ads Manager chứa RẤT NHIỀU token EAAB (token của các app khác trong trang),
 * nên ta thử lần lượt từng token cho tới khi Meta chấp nhận.
 *
 * Nguyên tắc: LƯU TRƯỚC, XÁC THỰC SAU — token hợp lệ luôn được ghi vào DB
 * của nhân viên ngay. Lỗi Meta chỉ được ghi nhận, không chặn việc lưu.
 */
async function __POST(req) {
  const user = await getExtensionUser(req);
  if (!user) {
    return extensionJson({ error: "Chưa đăng nhập." }, { status: 401 }, req);
  }

  let body = {};
  try {
    body = await req.json();
  } catch {
    return extensionJson(
      { error: "Dữ liệu không hợp lệ." },
      { status: 400 },
      req
    );
  }

  // Gom mọi ứng viên token (loại trùng, loại rỗng)
  const rawList = []
    .concat(body.tokens || [])
    .concat(body.token ? [body.token] : [])
    .map((t) => String(t || "").trim())
    .filter(Boolean);

  // Cookie phiên Facebook do extension lấy từ trình duyệt (chrome.cookies).
  // Token app1 (EAAB…) của Meta được kiểm tra ở tầng phiên đăng nhập →
  // không có cookie thì Meta trả code 1 "Invalid request.".
  const fbCookies = sanitizeFbCookies(body.cookies || body.fbCookies || "");

  // Token có đúng tiền tố Power Editor (EAABsbCS1iHgB) được ưu tiên lên đầu
  const candidates = [];
  const seen = new Set();
  for (const raw of prioritizePowerEditorTokens(rawList)) {
    for (const value of [raw, cleanToken(raw)]) {
      if (!value || value.length < 20 || seen.has(value)) continue;
      seen.add(value);
      candidates.push(value);
    }
  }

  // Cho phép gửi cookie đi kèm mà không có token (chỉ cập nhật cookie).
  if (!candidates.length && !fbCookies) {
    return extensionJson(
      { error: "Không có token nào để lưu." },
      { status: 400 },
      req
    );
  }

  // Chặn giá trị rác (mật khẩu, "123456", ...) khi nhập tay — nếu lưu, Meta sẽ
  // trả "Invalid OAuth access token - Cannot parse access token".
  if (body.token && !body.tokens?.length && !isLikelyMetaToken(body.token)) {
    return extensionJson(
      {
        error:
          "Token nhập tay không hợp lệ: phải bắt đầu bằng EAA… và dài >= 40 ký tự.",
      },
      { status: 400 },
      req
    );
  }

  const ownerKey = ownerKeyOf(user);
  await connectDB();

  // 1) Thử từng token cho tới khi Meta chấp nhận
  //    Token app1 (EAAB…) cần cookie phiên → gửi kèm `fbCookies` nếu có.
  let me = {};
  let chosenToken = candidates[0] || "";
  let verifyError = "";
  let tokenApp = null;
  const checked = [];

  for (const candidate of candidates.slice(0, 30)) {
    const check = await verifyWithMeta(candidate, fbCookies);
    const appInfo = check.ok ? await checkTokenApp(candidate, fbCookies) : { ok: false, appId: "" };
    const isPowerEditor =
      isPowerEditorToken(candidate) || appInfo.appId === POWER_EDITOR_APP_ID;
    checked.push({
      token: `${candidate.slice(0, 14)}…${candidate.slice(-4)}`,
      ok: check.ok,
      powerEditor: isPowerEditor,
      appId: appInfo.appId || "",
      error: check.ok ? "" : check.error,
    });
    if (check.ok) {
      me = check.me || {};
      chosenToken = candidate;
      verifyError = "";
      tokenApp = appInfo;
      break;
    }
    verifyError = check.error;
  }

  const verified = !!me.id;
  const matchedApp =
    tokenApp?.appId === POWER_EDITOR_APP_ID ||
    isPowerEditorToken(chosenToken);

  // 1b) Nếu KHÔNG token nào Meta chấp nhận → KHÔNG được ghi đè token đang
  //     chạy. Ads Manager nhúng rất nhiều token EAAB của các app khác; phần
  //     lớn bị Meta từ chối với code 1. Trước đây ta vẫn lưu token đầu
  //     tiên → ghi đè token tốt đang dùng bằng token chết → mất toàn bộ TKQC.
  if (!verified) {
    const notes = [];
    if (!fbCookies) {
      notes.push(
        "Chưa có cookie phiên Facebook — token EAAB (app1 token) cần cookie " +
          "c_user + xs để Meta chấp nhận."
      );
    } else {
      notes.push(
        "Đã gửi cookie phiên Facebook nhưng Meta vẫn từ chối token."
      );
    }
    notes.push(`Lý do: ${verifyError || "không rõ"}`);

    if (chosenToken) {
      const count = await FbToken.countDocuments({ ownerKey });
      const candidate = await FbToken.create({
        ownerKey,
        label: `Token chưa dùng được ${count + 1}`,
        accessToken: chosenToken,
        fbUserId: "",
        fbUserName: "",
        isPrimary: false,
        fbCookies,
        fbCookieAt: new Date(),
        lastError: verifyError || "Meta không chấp nhận token này.",
      });

      return extensionJson(
        {
          ok: false,
          error:
            `Đã quét được ${candidates.length} token nhưng Meta không chấp nhận token nào. ` +
            notes.join(" ") +
            " Token cũ của bạn vẫn được giữ nguyên.",
          ownerKey,
          verified: false,
          matchedApp: false,
          hasCookies: !!fbCookies,
          checkedCount: checked.length,
          checked,
          savedCandidateId: String(candidate._id || ""),
          warning: notes.join(" "),
        },
        { status: 400 },
        req
      );
    }

    return extensionJson(
      {
        ok: false,
        error: notes.join(" "),
        ownerKey,
        verified: false,
        hasCookies: !!fbCookies,
        warning: notes.join(" "),
      },
      { status: 400 },
      req
    );
  }

  // 2) LƯU NGAY vào fb_tokens (tạo mới hoặc dùng lại), đặt làm token chính
  let row = await FbToken.findOne({ ownerKey, accessToken: chosenToken });
  if (!row) {
    const count = await FbToken.countDocuments({ ownerKey });
    row = await FbToken.create({
      ownerKey,
      label:
        (me.name ? `Power Editor · ${me.name}` : "Power Editor") +
        (count > 0 ? ` ${count + 1}` : ""),
      accessToken: chosenToken,
      fbUserId: me.id || "",
      fbUserName: me.name || "",
      isPrimary: false,
      fbCookies,
      fbCookieAt: fbCookies ? new Date() : null,
    });
  } else {
    if (me.name) {
      row.label = row.label?.startsWith("Power Editor")
        ? `Power Editor · ${me.name}`
        : row.label;
      row.fbUserId = me.id || row.fbUserId;
      row.fbUserName = me.name || row.fbUserName;
    }
    if (fbCookies) {
      row.fbCookies = fbCookies;
      row.fbCookieAt = new Date();
    }
    row.lastError = "";
    await row.save();
  }
  // Token từ extension luôn là token chính của nhân viên
  await markPrimary(row);

  // Cookie vừa cập nhật → xoá cache để các request sau dùng cookie mới ngay.
  if (fbCookies) clearCookieCache(ownerKey);

  // 3) Best-effort: đồng bộ tài khoản QC (lỗi cũng không chặn việc lưu)
  let syncCount = 0;
  let syncError = "";
  try {
    const result = await syncToken(row);
    syncCount = result.count || 0;
    if (result.warnings?.length) {
      syncError = result.warnings.slice(0, 2).join(" · ");
    }
  } catch (e) {
    syncError = e?.message || "Không đồng bộ được tài khoản QC.";
    try {
      row.lastError = syncError;
      await row.save();
    } catch {
      /* ignore */
    }
  }

  // Đọc lại row (syncToken có thể đã cập nhật tên nick)
  const fresh = await FbToken.findById(row._id).lean();

  // 4) LƯU NGAY vào bản ghi nhân viên (kể cả khi Meta báo lỗi)
  const profiles = await AdAccountProfile.find({
    ownerKey,
    missing: { $ne: true },
  })
    .select("accountId")
    .lean();

  const accountIds = [
    ...new Set(
      profiles
        .map((p) => String(p.accountId || "").replace(/^act_/i, "").trim())
        .filter(Boolean)
        .map((id) => `act_${id}`)
    ),
  ];

  await CareCampEmployee.findOneAndUpdate(
    { employeeKey: ownerKey },
    {
      $set: {
        name: user.name,
        accessToken: chosenToken,
        accountIds,
        lastSyncAt: new Date(),
      },
      $setOnInsert: { employeeKey: ownerKey },
    },
    { upsert: true }
  );

  const notes = [];
  if (fbCookies) {
    notes.push(`Đã lưu cookie phiên Facebook (${fbCookies.split("; ").length} cookie)`);
  }
  if (!matchedApp) {
    notes.push(
      `Token thuộc app ${tokenApp?.appId || "không rõ"}, không phải app Power Editor (${POWER_EDITOR_APP_ID}).`
    );
  }
  if (syncError) notes.push(syncError);

  return extensionJson(
    {
      ok: true,
      message:
        syncCount > 0
          ? `Đã lưu token${fresh?.fbUserName ? ` của ${fresh.fbUserName}` : ""} vào DB, kéo được ${syncCount} tài khoản QC.`
          : `Đã lưu token vào DB của nhân viên.${notes.length ? ` (${notes.join(" · ")})` : ""}`,
      ownerKey,
      employeeName: user.name,
      fbUserId: me.id || fresh?.fbUserId || "",
      fbUserName: me.name || fresh?.fbUserName || "",
      verified,
      matchedApp,
      appId: tokenApp?.appId || "",
      expectedAppId: POWER_EDITOR_APP_ID,
      hasCookies: !!fbCookies,
      checkedCount: checked.length,
      checked,
      accountsCount: accountIds.length,
      accountIds,
      warning: notes.join(" · "),
    },
    {},
    req
  );
}

export const POST = withJsonErrors(__POST);
