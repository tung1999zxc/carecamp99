import { connectDB } from "./db";
import {
  AdAccountProfile,
  CampAdsetConfig,
  CampDailyStat,
  CampLog,
  CampSettings,
  CareCampEmployee,
  FbToken,
  User,
} from "./models";
import {
  fetchAdsets,
  setAdsetStatus,
  setCampaignStatus,
  pauseCampaign,
  GRAPH_BASE,
} from "./meta";
import { baseHeaders, buildCookieHeader, resolveFbCookies } from "./metaFetch";
import { accountTokenMap, bucketAccountTokens } from "./adAccountAdmin";
import {
  ADSETS_CACHE_TTL_MS,
  getCachedAdsets,
  setCachedAdsets,
  getAdsetFromCache,
  invalidateAccount,
} from "./careCampCache";
import { sendTelegram } from "./telegram";
import { todayKey } from "./utils";
import {
  ACTIVE_STATES,
  CHANNEL_CLICK,
  CHANNEL_INBOX,
  CHANNEL_MESSAGES,
  CHANNEL_UNKNOWN,
  DEFAULT_MAX_CPC,
  MAX_AUTO_PAUSED,
  canResume,
  isCampaignActive,
} from "./campCore";
import { countInboxConversationsByTag, getInboxTagIndex } from "./campInbox";
import {
  acquireRaiseLock,
  applyGlobalThresholdsToGroups,
  migrateLegacyPrevMap,
  purgeStaleAutoPaused,
  releaseRaiseLock,
  rolloverDayIfNeeded,
  setAdsetConfig,
  setPrevForAdset,
} from "./campState";

export const DEFAULTS = {
  maxSpend: 10000,
  maxPrice: 12000,
  maxCpm: 50000,
  maxCpc: DEFAULT_MAX_CPC,
};

function toNumber(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

export function fmtVnd(n) {
  return toNumber(n).toLocaleString("vi-VN");
}

export function maskToken(token) {
  if (!token) return "";
  const s = String(token);
  return s.length <= 8 ? "••••" : `••••••${s.slice(-6)}`;
}

export function cleanIds(raw) {
  return String(raw || "")
    .split(/[\s,;]+/)
    .map((s) => String(s).trim().replace(/^act_/i, "").replace(/[^\w]/g, ""))
    .filter(Boolean);
}

/* ------------------------------------------------------------------ *
 *  Cấu hình của 1 nhân viên (token + tài khoản + ngưỡng + nhóm đang giám sát)
 * ------------------------------------------------------------------ */
export async function getEmployeeSettings(ownerKey) {
  await connectDB();
  const emp = await CareCampEmployee.findOne({ employeeKey: ownerKey }).lean();
  const s = await CampSettings.findOne({ ownerKey }).lean();

  const accounts = (emp?.accountIds || []).map((id) => {
    const clean = String(id).replace(/^act_/i, "");
    return { id: clean, name: clean };
  });

  return {
    ownerKey,
    employeeName: emp?.name || ownerKey,
    token: emp?.accessToken || "",
    accounts,
    maxSpend: s?.maxSpend ?? DEFAULTS.maxSpend,
    maxPrice: s?.maxPrice ?? DEFAULTS.maxPrice,
    maxCpm: s?.maxCpm ?? DEFAULTS.maxCpm,
    maxCpc: s?.maxCpc ?? DEFAULTS.maxCpc,
    useCpl: !!s?.useCpl,
    useCpc: !!s?.useCpc,
    useCpcCombo: !!s?.useCpcCombo,
    useCpmCombo: !!s?.useCpmCombo,
    pauseCampaignToo: !!s?.pauseCampaignToo,
    running: !!s?.isRunning,
    monitored: Array.isArray(s?.monitored) ? s.monitored : [],
    autoPaused: Array.isArray(s?.autoPaused) ? s.autoPaused : [],
    prevResults: s?.prevResults || {},
    prevInbox: s?.prevInbox || {},
    prevMessages: s?.prevMessages || {},
    prevClick: s?.prevClick || {},
    dayKey: s?.dayKey || "",
    lastRunAt: s?.lastRunAt || null,
  };
}

export async function saveEmployeeSettings(ownerKey, patch) {
  await connectDB();

  // KHÔNG xử lý `patch.token` ở đây — token chỉ được ghi bởi OAuth callback
  // (/api/care-camp/facebook/callback) sau khi đổi code thành công.
  if (patch.accounts !== undefined) {
    const empPatch = {};
    empPatch.accountIds = (patch.accounts || []).map((a) => {
      const id = String(a.id || "").replace(/^act_/i, "").trim();
      return `act_${id}`;
    });
    await CareCampEmployee.findOneAndUpdate(
      { employeeKey: ownerKey },
      { $set: empPatch, $setOnInsert: { employeeKey: ownerKey } },
      { upsert: true }
    );
  }

  const sPatch = {};
  ["maxSpend", "maxPrice", "maxCpm", "maxCpc"].forEach((k) => {
    if (patch[k] !== undefined && patch[k] !== null && patch[k] !== "")
      sPatch[k] = toNumber(patch[k]);
  });
  ["useCpl", "useCpc", "useCpcCombo", "useCpmCombo", "pauseCampaignToo"].forEach((k) => {
    if (typeof patch[k] === "boolean") sPatch[k] = patch[k];
  });
  if (patch.running !== undefined) sPatch.isRunning = !!patch.running;
  if (patch.monitored !== undefined)
    sPatch.monitored = (patch.monitored || []).map((m) => ({
      adsetId: String(m.adsetId || "").trim(),
      accountId: String(m.accountId || "").trim(),
      accountName: String(m.accountName || "").trim(),
      name: String(m.name || "").trim(),
      campaignName: String(m.campaignName || "").trim(),
      campaignId: String(m.campaignId || "").trim(),
      maxSpend: toNumber(m.maxSpend),
      maxPrice: toNumber(m.maxPrice),
      maxCpm: toNumber(m.maxCpm),
      maxCpc: toNumber(m.maxCpc),
    }));
  if (patch.prevResults !== undefined) sPatch.prevResults = patch.prevResults;

  // ⭐ (K) LAN NGƯỠNG CHUNG xuống các nhóm CHƯA TỰ ĐẶT ngưỡng riêng.
  //   Nhóm có cờ `__custom` (user đã TAY đặt) → GIỮ NGUYÊN.
  //   maxSpend KHÔNG ghi đè (nó được hệ thống nâng theo số KQ mới).
  const globalChanged =
    sPatch.maxSpend !== undefined ||
    sPatch.maxPrice !== undefined ||
    sPatch.maxCpm !== undefined ||
    sPatch.maxCpc !== undefined;
  if (globalChanged) {
    try {
      const cur = await CampSettings.findOne({ ownerKey })
        .select("maxSpend maxPrice maxCpm maxCpc")
        .lean();
      await applyGlobalThresholdsToGroups(ownerKey, {
        maxSpend: sPatch.maxSpend ?? cur?.maxSpend ?? DEFAULTS.maxSpend,
        maxPrice: sPatch.maxPrice ?? cur?.maxPrice ?? DEFAULTS.maxPrice,
        maxCpm: sPatch.maxCpm ?? cur?.maxCpm ?? DEFAULTS.maxCpm,
        maxCpc: sPatch.maxCpc ?? cur?.maxCpc ?? DEFAULTS.maxCpc,
      });
    } catch (e) {
      console.error("Lỗi lan ngưỡng chung xuống các nhóm:", e);
    }
  }

  await CampSettings.findOneAndUpdate(
    { ownerKey },
    { $set: sPatch, $setOnInsert: { ownerKey } },
    { upsert: true }
  );

  return getEmployeeSettings(ownerKey);
}
const ZERO_DECIMAL = new Set([
  "VND", "JPY", "KRW", "CLP", "PYG", "VUV",
  "XAF", "XOF", "XPF", "BIF", "DJF", "GNF", "KMF", "MGA", "RWF", "UGX",
]);

function majorUnits(raw, currency) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0;
  return ZERO_DECIMAL.has(String(currency || "").toUpperCase()) ? n : n / 100;
}

const accountNameCache =
  globalThis.__ccAccNames || (globalThis.__ccAccNames = new Map());

async function accountLabel(token, accountId) {
  const id = String(accountId || "").replace(/^act_/i, "");
  if (!id) return "";
  if (accountNameCache.has(id)) return accountNameCache.get(id);
  const cachedName = getCachedAdsets("adsets", id)?.accountName;
  if (cachedName && cachedName !== id) {
    accountNameCache.set(id, cachedName);
    return cachedName;
  }
  if (!token) return id;
  try {
    const url = new URL(`${GRAPH_BASE}/act_${id}`);
    url.searchParams.set("fields", "name");
    url.searchParams.set("access_token", token);
    const cookieHeader = buildCookieHeader(await resolveFbCookies("", token));
    const data = await (
      await fetch(url.toString(), {
        headers: baseHeaders(cookieHeader),
        cache: "no-store",
      })
    ).json();
    const name = data?.name || id;
    accountNameCache.set(id, name);
    return name;
  } catch {
    return id;
  }
}

/**
 * Gửi Telegram cho người gắn với ownerKey.
 * Admin dùng ownerKey "global" nên không khớp email/employeeKey —
 * khi đó gửi cho user role admin và bot/chat trong .env.
 */
export async function notifyTelegram(settings, text, extraUser) {
  try {
    await connectDB();
    const key = settings?.ownerKey || "";
    const or = [{ email: key }, { employeeKey: key }];
    if (key === "global") or.push({ role: "admin" });
    const linked = key ? await User.find({ $or: or }).lean() : [];
    const targets = extraUser ? [extraUser, ...linked] : linked;
    const seen = new Set();
    let delivered = false;

    for (const u of targets) {
      const token = u?.telegramBotToken || process.env.TELEGRAM_BOT_TOKEN || "";
      const chat = u?.telegramChatId || process.env.TELEGRAM_CHAT_ID || "";
      if (!token || !chat) continue;
      const sig = `${token}|${chat}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      const res = await sendTelegram(u, text);
      if (res?.ok) delivered = true;
    }

    if (!seen.size) {
      const res = await sendTelegram(null, text);
      return !!res?.ok;
    }
    return delivered;
  } catch (e) {
    console.error("Lỗi gửi Telegram:", e);
    return false;
  }
}

/** Nhắc lại tối đa 30 phút / tài khoản khi vẫn dưới ngưỡng (cron quét mỗi phút). */
const LOW_BALANCE_COOLDOWN_MS = 30 * 60 * 1000;
const lowBalCache =
  globalThis.__ccLowBal || (globalThis.__ccLowBal = new Map());

/**
 * Tài khoản trả trước hoặc có trần chi tiêu còn dưới 10.000đ
 * thì báo Telegram, cùng kiểu tin của extension.
 */
async function warnLowBalances(settings, liveByAdset, tokenFor) {
  const tokenOf =
    typeof tokenFor === "function" ? tokenFor : () => settings?.token || "";
  if (!settings?.token && typeof tokenFor !== "function") return;
  const ids = new Set();
  for (const a of settings.accounts || []) {
    const id = String(a.id || "").replace(/^act_/i, "");
    if (id) ids.add(id);
  }
  for (const m of settings.monitored || []) {
    const id = String(m.accountId || "").replace(/^act_/i, "");
    if (id) ids.add(id);
  }
  if (!ids.size) return;

  const groupsOf = (accountId) => {
    const cached = getCachedAdsets("adsets", accountId);
    if (cached?.items?.length) {
      return cached.items
        .filter(
          (it) =>
            (it.effectiveStatus || it.status || "ACTIVE") === "ACTIVE" &&
            (it.metrics?.spend || 0) > 0
        )
        .map((it) => ({
          name: it.name || it.id,
          spend: it.metrics?.spend || 0,
          cpa:
            (it.metrics?.conversations || 0) > 0
              ? Math.round(it.metrics.spend / it.metrics.conversations)
              : 0,
          slmess: it.metrics?.conversations || 0,
        }));
    }
    const out = [];
    for (const g of liveByAdset?.values?.() || []) {
      if (String(g.accountId || "").replace(/^act_/i, "") !== accountId) continue;
      if ((g.spend || 0) <= 0) continue;
      out.push(g);
    }
    return out;
  };

  for (const id of ids) {
    try {
      const token = tokenOf(id);
      if (!token) continue;
      // Số dư đã lấy cùng lúc tải danh sách nhóm — không gọi Graph lần nữa.
      let acc = getCachedAdsets("adsets", id)?.finance || null;
      if (!acc) {
        const url = new URL(`${GRAPH_BASE}/act_${id}`);
        url.searchParams.set(
          "fields",
          "name,currency,balance,is_prepay_account,spend_cap,amount_spent"
        );
        url.searchParams.set("access_token", token);
        const cookieHeader = buildCookieHeader(await resolveFbCookies("", token));
        acc = await (
          await fetch(url.toString(), {
            headers: baseHeaders(cookieHeader),
            cache: "no-store",
          })
        ).json();
      }
      if (acc?.error || !acc) continue;

      const currency = acc.currency || "VND";
      const cap = majorUnits(acc.spend_cap, currency);
      const spent = majorUnits(acc.amount_spent, currency);
      // Trần chi tiêu = 0 nghĩa là không giới hạn — không đoán số dư từ số nợ.
      if (!(cap > 0)) continue;
      const remaining = cap - spent;

      const threshold = currency === "VND" ? 10000 : 10;
      if (remaining >= threshold) continue;

      const cacheKey = `${settings.ownerKey}|${id}`;
      const last = lowBalCache.get(cacheKey) || 0;
      if (Date.now() - last < LOW_BALANCE_COOLDOWN_MS) continue;

      const accountName = acc.name || id;
      accountNameCache.set(id, accountName);
      const groups = groupsOf(id);
      const groupText = groups.length
        ? groups
            .map(
              (g) =>
                `🔹 <b>${g.name}</b>\n` +
                `- Đã tiêu: ${fmtVnd(g.spend)} đ\n` +
                `- Giá KQ: ${fmtVnd(g.cpa)} đ\n` +
                `- SL mess: ${Math.round(g.slmess || 0).toLocaleString("vi-VN")}`
            )
            .join("\n----------------------\n")
        : "Không có nhóm đang tiêu tiền";

      const ok = await notifyTelegram(
        settings,
        `⚠️ <b>SẾP ƠI, TÀI KHOẢN SẮP HẾT TIỀN!</b> ⚠️\n` +
          `- TK: ${accountName}\n` +
          `- ID: <code>${id}</code>\n` +
          `- Dư hiện tại: ${fmtVnd(Math.round(remaining))} đ\n\n` +
          `📊 <b>Nhóm đang tiêu tiền:</b>\n${groupText}`
      );
      if (ok) lowBalCache.set(cacheKey, Date.now());
    } catch {
      /* một tài khoản lỗi không chặn các tài khoản khác */
    }
  }
}

/* ------------------------------------------------------------------ *
 *  Chỉ số chuẩn hoá (giống extension)
 * ------------------------------------------------------------------ */
export function extractMetrics(adset) {
  const insights = adset?.insights?.data?.[0] || null;
  let conversations = 0;
  const messAction = (insights?.actions || []).find((a) =>
    String(a.action_type || "").includes("messaging_conversation_started")
  );
  if (messAction) conversations = toNumber(messAction.value);

  return {
    spend: toNumber(insights?.spend),
    impressions: toNumber(insights?.impressions),
    reach: toNumber(insights?.reach),
    cpm: toNumber(insights?.cpm),
    clicks: toNumber(insights?.clicks),
    inlineLinkClicks: toNumber(insights?.inline_link_clicks),
    conversations,
    results: conversations,
  };
}

/**
 * Chọn chỉ số kết quả + kênh số dùng để NÂNG NGƯỡNG.
 *
 * `count`/`label` — dùng cho HIỂN THỊ và tính giá (giữ nguyên hành vi bảng).
 * `raiseCount`/`channel` — số & kênh dùng để NÂNG NGƯỠNG:
 *   - "inbox"    : số hội thoại Inbox thật (chế độ CPL)
 *   - "messages" : số Tin nhắn của Meta insights (chế độ CPR/mặc định)
 *   - "click"    : số Click Link (chế độ CPC)
 *   - "unknown"  : KHÔNG xác định được số KQ đáng tin cậy (VD bật CPL nhưng
 *                  nhóm không có tag [N1] hoặc cache inbox chưa sẵn sàng)
 *                  → KHÔNG nâng ngưỡng, KHÔNG ghi mốc (chờ lần sau).
 *
 * @param {object} metrics
 * @param {boolean} useCpl
 * @param {boolean} useCpc
 * @param {string} optimizationGoal
 * @param {number|null} inboxCount  số hội thoại Inbox theo tag (null = chưa xác định)
 * @param {boolean} useCpcCombo
 */
export function pickResult(
  metrics,
  useCpl = false,
  useCpc = false,
  optimizationGoal = "",
  inboxCount = null,
  useCpcCombo = false
) {
  let count = 0;
  let label = "Tin nhắn";

  if (metrics?.conversations > 0) {
    count = metrics.conversations;
    label = "Tin nhắn";
  }

  if (count === 0 && optimizationGoal === "LINK_CLICKS") {
    if (metrics?.inlineLinkClicks > 0) {
      count = metrics.inlineLinkClicks;
      label = "Click Link";
    }
  }

  // Kênh số mặc định (không ở chế độ CPL) — suy ra từ nhãn đã chọn.
  let channel =
    label === "Click Link" ? CHANNEL_CLICK : CHANNEL_MESSAGES;

  if (useCpcCombo) {
    if (useCpl && inboxCount != null) {
      count = inboxCount;
      label = "Hội thoại (Inbox)";
      channel = CHANNEL_INBOX;
    }
  } else if (useCpc) {
    if (metrics?.inlineLinkClicks > 0) {
      count = metrics.inlineLinkClicks;
      label = "Click Link";
      channel = CHANNEL_CLICK;
    } else if (useCpl && inboxCount != null && inboxCount > 0) {
      count = inboxCount;
      label = "Hội thoại (Inbox)";
      channel = CHANNEL_INBOX;
    }
  } else if (useCpl && inboxCount != null) {
    count = inboxCount;
    label = "Hội thoại (Inbox)";
    channel = CHANNEL_INBOX;
  }

  // Số dùng để NÂNG NGƯỠNG.
  // Bật CPL (đơn hoặc kết hợp CPC) → nguồn DUY NHẤT là Inbox.
  // Không xác định được → channel = "unknown" → bỏ qua lần nâng ngưỡng.
  let raiseCount = count;
  if (useCpl) {
    if (inboxCount != null) {
      raiseCount = inboxCount;
      channel = CHANNEL_INBOX;
    } else {
      raiseCount = 0;
      channel = CHANNEL_UNKNOWN;
    }
  }

  return { count, label, raiseCount, channel };
}

/**
 * Đánh giá nhóm có vượt ngưỡng để TẮT hay không.
 *
 * ⚠️ Chỉ dùng cho bước TẮT. Bước BẬT LẠI dùng `canResume` (quan hệ "OR",
 *    không xét CPM) — giống extension.
 *
 * Điều kiện tắt:
 *   - Mặc định (KHÔNG xét CPM):
 *       spend > maxSpend && price > maxPrice
 *       (chế độ CPC:  spend > maxSpend && cpc > maxCpc)
 *   - Kết hợp CPM (bật `useCpmCombo`): thêm điều kiện cpm > maxCpm
 *   - Kết hợp CPC (bật `useCpcCombo`): thêm điều kiện cpc > maxCpc
 *     (và nếu bật cả `useCpmCombo` → thêm cả cpm > maxCpm)
 */
export function evaluateThresholds(metrics, limits, opts = {}) {
  const {
    useCpl = false,
    useCpc = false,
    useCpcCombo = false,
    useCpmCombo = false,
    optimizationGoal = "",
    inboxCount = null,
  } = opts;
  const limitSpend = toNumber(limits.maxSpend);
  const limitPrice = toNumber(limits.maxPrice);
  const limitCpm = toNumber(limits.maxCpm);
  const limitCpc = toNumber(limits.maxCpc);

  const result = pickResult(
    metrics,
    useCpl,
    useCpc,
    optimizationGoal,
    inboxCount,
    useCpcCombo
  );
  const price = result.count > 0 ? Math.round(metrics.spend / result.count) : 0;
  const cpc =
    metrics.inlineLinkClicks > 0
      ? Math.round(metrics.spend / metrics.inlineLinkClicks)
      : 0;

  const priceBreached = result.count === 0 || price > limitPrice;
  // CPC là điều kiện RIÊNG (so với maxCpc), KHÔNG dùng chung maxPrice.
  const cpcBreached = metrics.inlineLinkClicks === 0 || cpc > limitCpc;

  const spendOk = metrics.spend > limitSpend;
  const cpmOk = metrics.cpm > limitCpm;

  // ⭐ CPM CHỈ là điều kiện khi bật chế độ "Kết hợp CPM".
  //    Mặc định KHÔNG xét CPM khi tắt nhóm.
  const cpmRequired = !!useCpmCombo;
  const cpmCondition = cpmRequired ? cpmOk : true;

  const breached = useCpcCombo
    ? spendOk && priceBreached && cpcBreached && cpmCondition
    : useCpc
      ? spendOk && cpcBreached && cpmCondition
      : spendOk && priceBreached && cpmCondition;

  return {
    result,
    price,
    cpc,
    breached,
    spendOk,
    cpmOk,
    priceBreached,
    cpcBreached,
    cpmRequired,
    limitSpend,
    limitPrice,
    limitCpm,
    limitCpc,
  };
}


/* ------------------------------------------------------------------ *
 *  Lấy nhóm quảng cáo theo danh sách ID tài khoản (nhóm ĐANG PHÂN PHỐI)
 * ------------------------------------------------------------------ */
/**
 * Thử một token khác cho account khi token chính bị Meta từ chối.
 *
 * Bối cảnh: token app1 (EAAB…) của Meta chết khi user đổi mật khẩu Facebook
 * → code 190. Token OAuth (EAAW…) lấy qua popup vẫn sống. Nếu không có cơ chế
 * fallback, mọi tài khoản gắn với token chết đều báo lỗi dù nhân viên đã
 * lấy token mới.
 *
 * @returns {Promise<string|null>} token thay thế dùng được, hoặc null.
 */
async function findWorkingFallbackToken(ownerKey, accountId, badToken) {
  if (!ownerKey) return null;
  try {
    await connectDB();
    const rows = await FbToken.find({
      ownerKey,
      accessToken: { $nin: [badToken, ""] },
    })
      .sort({ isPrimary: -1, updatedAt: -1 })
      .limit(8)
      .lean();

    for (const row of rows) {
      const t = String(row.accessToken || "").trim();
      if (!t || t === badToken) continue;
      const url = new URL(`${GRAPH_BASE}/act_${accountId}`);
      url.searchParams.set("fields", "id,name");
      url.searchParams.set("access_token", t);
      try {
        const res = await fetch(url.toString(), {
          headers: baseHeaders(buildCookieHeader(row.fbCookies || "")),
          cache: "no-store",
        });
        const data = await res.json();
        if (!data?.error) return t;
      } catch {
        /* thử token tiếp theo */
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

/* ------------------------------------------------------------------ *
 *  Lấy nhóm quảng cáo theo danh sách ID tài khoản (nhóm ĐANG PHÂN PHỐI)
 * ------------------------------------------------------------------ */
export async function fetchAdItems(ids, token, type = "adsets", options = {}) {
  const isCampaign = type === "campaigns";
  const bypassCache = !!options.bypassCache;
  const out = [];

  // Cookie phiên FB — bắt buộc với token app1 (EAAB…).
  // Ưu tiên cookie truyền vào → theo ownerKey → tra theo accessToken.
  const cookieHeader =
    buildCookieHeader(options.cookies) ||
    buildCookieHeader(
      await resolveFbCookies(options.ownerKey || "", token)
    );

  for (const rawId of ids) {
    const accountId = String(rawId).replace(/^act_/i, "");
    if (!accountId) continue;
    const actId = `act_${accountId}`;

    // ---- DÙNG CACHE nếu có (tránh gọi trùng Meta trong cùng một nhịp quét) ----
    if (!bypassCache) {
      const cached = getCachedAdsets(type, accountId);
      if (cached) {
        out.push(cached);
        continue;
      }
    }

    // Một request lấy tên + số dư. warnLowBalances dùng lại `finance`, không gọi thêm.
    let accountName = accountId;
    let currency = "";
    let finance = null;
    try {
      const accUrl = new URL(`${GRAPH_BASE}/${actId}`);
      accUrl.searchParams.set(
        "fields",
        "name,currency,balance,is_prepay_account,spend_cap,amount_spent"
      );
      accUrl.searchParams.set("access_token", token);
      const accRes = await fetch(accUrl.toString(), {
        headers: baseHeaders(cookieHeader),
        cache: "no-store",
      });
      const accData = await accRes.json();
      if (!accData?.error) {
        if (accData?.name) accountName = accData.name;
        currency = accData?.currency || "";
        finance = {
          name: accData?.name || accountId,
          currency: accData?.currency || "VND",
          balance: accData?.balance,
          is_prepay_account: accData?.is_prepay_account,
          spend_cap: accData?.spend_cap,
          amount_spent: accData?.amount_spent,
        };
        if (accData?.name) accountNameCache.set(accountId, accData.name);
      }
    } catch {
      /* bỏ qua */
    }

    const fields = isCampaign
      ? "id,name,status,effective_status,daily_budget,lifetime_budget,insights.date_preset(today){spend,impressions,reach,cpm,clicks,inline_link_clicks,actions}"
      : "id,name,status,effective_status,optimization_goal,daily_budget,lifetime_budget,start_time,stop_time,campaign{id,name,effective_status,status},insights.date_preset(today){spend,impressions,reach,cpm,clicks,inline_link_clicks,actions}";

    // Thử lần lượt: token gốc → token thay thế (nếu token gốc đã chết).
    // Token EAAB (app1) chết khi user đổi mật khẩu FB; token OAuth EAAW
    // lấy qua popup vẫn sống → nhờ vậy nhân viên không phải gán lại tài khoản.
    const candidates = [token];
    if (options.fallbackToken && options.fallbackToken !== token)
      candidates.push(options.fallbackToken);

    let listData = null;
    let usedToken = token;
    let listError = null;

    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[i];
      const listUrl = new URL(
        `${GRAPH_BASE}/${actId}/${isCampaign ? "campaigns" : "adsets"}`
      );
      listUrl.searchParams.set("fields", fields);
      listUrl.searchParams.set("limit", "500");
      listUrl.searchParams.set(
        "filtering",
        JSON.stringify([
          {
            field: "effective_status",
            operator: "IN",
            // ⚠️ Phải khớp ACTIVE_STATES (ACTIVE / WITH_ISSUES / IN_PROCESS)
            //    nếu không nhóm đang chạy nhưng có cảnh báo sẽ bị loại oan
            //    → bỏ sót nhóm.
            value: ACTIVE_STATES,
          },
        ])
      );
      listUrl.searchParams.set("access_token", cand);

      let data;
      try {
        const listRes = await fetch(listUrl.toString(), {
          headers: baseHeaders(cookieHeader),
          cache: "no-store",
        });
        data = await listRes.json();
      } catch (e) {
        listError = e?.message || "Lỗi mạng";
        continue;
      }

      if (!data?.error) {
        listData = data;
        usedToken = cand;
        break;
      }

      listError = data.error.message;
      const code = Number(data.error.code);
      // Chỉ thử token khác khi lỗi là "token chết" (190) hoặc không đủ quyền
      // (10) — các lỗi khác (100, 200...) sẽ không giải quyết được bằng token khác.
      const recoverable = code === 190 || code === 10 || code === 1;
      if (!recoverable) break;

      // Thử token khác đã lưu của nhân viên (nếu có).
      if (i === candidates.length - 1 && options.ownerKey) {
        const alt = await findWorkingFallbackToken(
          options.ownerKey,
          accountId,
          cand
        );
        if (alt) {
          candidates.push(alt);
        }
      }
    }

    if (!listData) {
      console.error(
        `Meta lỗi khi đọc adsets [${accountId}]: ${listError || "không rõ"} ` +
          `| cookie=${cookieHeader ? "có" : "KHÔNG"} ` +
          `ownerKey=${options.ownerKey || "-"}`
      );
      out.push({
        accountId,
        accountName,
        currency,
        error: listError || "Không đọc được dữ liệu Meta",
        items: [],
      });
      continue;
    }

    // Token thay thế đã dùng được → ghi nhớ để lần sau ưu tiên token này.
    if (usedToken !== token && options.ownerKey) {
      try {
        await CareCampEmployee.findOneAndUpdate(
          { employeeKey: options.ownerKey },
          { $set: { accessToken: usedToken } }
        );
        // Trỏ profile của tài khoản này sang token mới để lần đọc sau
        // không bị lặp lại lỗi "token chết".
        const altRow = await FbToken.findOne({
          ownerKey: options.ownerKey,
          accessToken: usedToken,
        }).lean();
        if (altRow) {
          await AdAccountProfile.updateMany(
            { ownerKey: options.ownerKey, accountId },
            { $set: { tokenId: String(altRow._id) } }
          );
        }
      } catch {
        /* ignore */
      }
    }

    // Giữ TẤT CẢ nhóm ACTIVE (kể cả nhóm mới chưa tiêu tiền).
    // `delivering` = đã có tiêu tiền HOẶC đã có hiển thị hôm nay.
    // UI dùng `delivering` để lọc, nhưng vẫn cần thấy nhóm mới để chọn giám sát.
    const items = (listData.data || [])
      .map((node) => {
        const metrics = extractMetrics(node);
        return {
          id: node.id,
          name: node.name,
          status: node.effective_status || node.status,
          effectiveStatus: node.effective_status || "",
          optimizationGoal: node.optimization_goal || "",
          dailyBudget: toNumber(node.daily_budget),
          lifetimeBudget: toNumber(node.lifetime_budget),
          startTime: node.start_time || null,
          stopTime: node.stop_time || null,
          campaignId: node.campaign?.id || "",
          campaignName: node.campaign?.name || "",
          campaignStatus:
            node.campaign?.effective_status || node.campaign?.status || "",
          accountId,
          accountName,
          metrics,
          delivering: metrics.spend > 0 || metrics.impressions > 0,
        };
      })
      // ⭐ Lọc theo trạng thái CHIẾN DỊCH: chỉ giữ nhóm thuộc chiến dịch
      //    đang bật (ACTIVE / WITH_ISSUES / IN_PROCESS) → không thao tác nhóm
      //    của chiến dịch đã dừng.
      .filter(
        (it) =>
          isCampaign ||
          isCampaignActive({
            effective_status: it.campaignStatus,
            status: it.campaignStatus,
          })
      );

    const entry = {
      accountId,
      accountName,
      currency,
      finance,
      error: null,
      items,
    };
    // Lưu cache để các request sau trong 25s tới không gọi lại Meta
    setCachedAdsets(type, accountId, entry);
    out.push(entry);
  }

  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cleanAccountId(raw) {
  return String(raw || "").replace(/^act_/i, "").trim();
}

/**
 * Giành quyền đọc Graph cho 1 tài khoản.
 * Trả về true nếu request này được gọi Meta. Request khác trong 50 giây
 * phải dùng snapshot (kể cả khi đang ở process Node khác).
 */
async function claimAccountRead(ownerKey, accountId, force) {
  await connectDB();
  const now = new Date();
  if (force) {
    await CampSettings.updateOne(
      { ownerKey },
      { $set: { [`metaReads.${accountId}`]: now }, $setOnInsert: { ownerKey } },
      { upsert: true, strict: false }
    );
    return true;
  }

  const cutoff = new Date(Date.now() - ADSETS_CACHE_TTL_MS);
  const claimed = await CampSettings.updateOne(
    {
      ownerKey,
      $or: [
        { [`metaReads.${accountId}`]: { $exists: false } },
        { [`metaReads.${accountId}`]: null },
        { [`metaReads.${accountId}`]: { $lt: cutoff } },
      ],
    },
    { $set: { [`metaReads.${accountId}`]: now } },
    { strict: false }
  );
  if (claimed.modifiedCount > 0) return true;

  const exists = await CampSettings.exists({ ownerKey });
  if (!exists) {
    try {
      await CampSettings.create({
        ownerKey,
        metaReads: { [accountId]: now },
      });
      return true;
    } catch (e) {
      if (e?.code !== 11000) throw e;
    }
  }
  return false;
}

async function releaseAccountRead(ownerKey, accountId) {
  await CampSettings.updateOne(
    { ownerKey },
    { $unset: { [`metaReads.${accountId}`]: "" } },
    { strict: false }
  );
}

/**
 * Đọc adset cho danh sách tài khoản.
 * Cùng một tài khoản chỉ chạm Graph một lần mỗi 50 giây, dù /adsets, /check,
 * cron và tab khác cùng chạy.
 */
export async function getSharedAdItems(ownerKey, ids, token, options = {}) {
  const type = options.type || "adsets";
  const force = !!options.force;
  if (type !== "adsets")
    return fetchAdItems(ids, token, type, { ...options, ownerKey });

  const clean = [...new Set((ids || []).map(cleanAccountId).filter(Boolean))];
  if (!clean.length) return [];

  const out = new Map();
  if (force) {
    for (const id of clean) invalidateAccount(type, id);
  } else {
    for (const id of clean) {
      const hit = getCachedAdsets(type, id);
      if (hit) out.set(id, hit);
    }
  }

  let missing = clean.filter((id) => !out.has(id));
  if (!missing.length) return clean.map((id) => out.get(id));

  await connectDB();
  const doc = await CampSettings.findOne({ ownerKey })
    .select("metaReads adsetSnapshot")
    .lean();
  const reads = doc?.metaReads || {};
  const snap = doc?.adsetSnapshot || {};
  const now = Date.now();

  if (!force) {
    const still = [];
    for (const id of missing) {
      const at = reads[id] ? new Date(reads[id]).getTime() : 0;
      const entry = snap[id];
      if (entry && !entry.error && at && now - at < ADSETS_CACHE_TTL_MS) {
        setCachedAdsets(type, id, entry);
        out.set(id, entry);
      } else {
        still.push(id);
      }
    }
    missing = still;
  }

  if (!missing.length) return clean.map((id) => out.get(id));

  const claimed = [];
  for (const id of missing) {
    if (await claimAccountRead(ownerKey, id, force)) claimed.push(id);
  }

  if (claimed.length) {
    let fetched = [];
    try {
      fetched = await fetchAdItems(claimed, token, type, {
        bypassCache: true,
        ownerKey,
        fallbackToken: options.fallbackToken,
      });
    } catch (e) {
      await Promise.all(claimed.map((id) => releaseAccountRead(ownerKey, id)));
      throw e;
    }
    const ok = new Set();
    for (const entry of fetched) {
      if (!entry?.accountId) continue;
      if (entry.error) {
        out.set(entry.accountId, entry);
        continue;
      }
      ok.add(entry.accountId);
      entry.fetchedAt = Date.now();
      out.set(entry.accountId, entry);
      await CampSettings.updateOne(
        { ownerKey },
        {
          $set: {
            [`adsetSnapshot.${entry.accountId}`]: entry,
            [`metaReads.${entry.accountId}`]: new Date(),
          },
          $setOnInsert: { ownerKey },
        },
        { upsert: true, strict: false }
      );
    }
    for (const id of claimed) {
      if (!ok.has(id)) await releaseAccountRead(ownerKey, id);
    }
  }

  const waiting = missing.filter((id) => !out.has(id));
  for (let attempt = 0; attempt < 8 && waiting.some((id) => !out.has(id)); attempt++) {
    await sleep(400);
    const again = await CampSettings.findOne({ ownerKey })
      .select("adsetSnapshot")
      .lean();
    const bag = again?.adsetSnapshot || {};
    for (const id of waiting) {
      const entry = bag[id];
      if (entry && !entry.error && entry.fetchedAt && Date.now() - entry.fetchedAt < 15_000 && !out.has(id)) {
        setCachedAdsets(type, id, entry);
        out.set(id, entry);
      }
    }
  }

  return clean.map((id) => out.get(id)).filter(Boolean);
}

/** Xoá cache sau khi bật/tắt nhóm để lần đọc sau lấy trạng thái mới. */
export async function invalidateAccountSnapshot(ownerKey, accountId) {
  const id = cleanAccountId(accountId);
  invalidateAccount("adsets", id);
  if (!ownerKey || !id) return;
  await connectDB();
  await CampSettings.updateOne(
    { ownerKey },
    { $unset: { [`metaReads.${id}`]: "", [`adsetSnapshot.${id}`]: "" } },
    { strict: false }
  );
}

/* ------------------------------------------------------------------ *
 *  Lấy chỉ số hàng loạt cho các nhóm đang giám sát (1 request / tài khoản)
 * ------------------------------------------------------------------ */

/**
 * Chuẩn hoá 1 node adsets từ Graph API về shape dùng chung.
 * (tương thích với shape đã lưu trong cache của fetchAdItems)
 */
export function toAdsetView(node) {
  if (!node) return null;
  const metrics = node.metrics || extractMetrics(node);
  return {
    name: node.name || "",
    // cache dùng camelCase, Graph API dùng snake_case -> hỗ trợ cả 2
    effective_status:
      node.effective_status || node.effectiveStatus || node.status || "",
    optimization_goal:
      node.optimization_goal || node.optimizationGoal || "",
    campaign: {
      id: node.campaign?.id || node.campaignId || "",
      name: node.campaign?.name || node.campaignName || "",
      effective_status:
        node.campaign?.effective_status ||
        node.campaign?.effectiveStatus ||
        node.campaign?.status ||
        node.campaignStatus ||
        "",
    },
    // ⭐ Trạng thái chiến dịch (dùng để lọc: chỉ thao tác nhóm thuộc
    //   chiến dịch đang bật).
    isCampaignActive: isCampaignActive(node.campaign || {}),
    metrics,
    insights: {
      data: [
        {
          spend: metrics.spend,
          impressions: metrics.impressions,
          reach: metrics.reach,
          cpm: metrics.cpm,
          clicks: metrics.clicks,
          inline_link_clicks: metrics.inlineLinkClicks,
          actions: metrics.conversations
            ? [
                {
                  action_type: "messaging_conversation_started",
                  value: metrics.conversations,
                },
              ]
            : [],
        },
      ],
    },
  };
}

/**
 * Chỉ số nhóm đang giám sát, lấy từ snapshot dùng chung.
 * Không gọi Graph lần thứ hai và không gọi riêng từng nhóm.
 */
async function fetchMonitoredAdsets(monitored, tokenOrFn, ownerKey, fallbackToken = "") {
  const tokenFor =
    typeof tokenOrFn === "function" ? tokenOrFn : () => tokenOrFn || "";
  const map = new Map();
  const byToken = new Map();

  for (const m of monitored) {
    const acc = cleanAccountId(m.accountId);
    if (!acc) continue;
    const token = tokenFor(acc);
    if (!token) continue;
    if (!byToken.has(token)) byToken.set(token, []);
    byToken.get(token).push(acc);
  }

  // Đi qua snapshot dùng chung. Không gọi Graph nếu lượt quét kia vừa tải.
  for (const [token, accIds] of byToken) {
    try {
      await getSharedAdItems(ownerKey, accIds, token, {
        type: "adsets",
        fallbackToken,
      });
    } catch {
      /* account lỗi không chặn các account còn lại */
    }
  }

  for (const m of monitored) {
    const adsetId = String(m.adsetId || "");
    if (!adsetId) continue;
    const acc = cleanAccountId(m.accountId);
    if (!acc) continue;
    const cached = getAdsetFromCache("adsets", acc, adsetId);
    if (cached) {
      map.set(adsetId, toAdsetView(cached));
      continue;
    }
    const account = getCachedAdsets("adsets", acc);
    // Danh sách ACTIVE đã có mà không thấy nhóm này: nhóm không còn chạy.
    // Không gọi Graph riêng từng nhóm (đây là nguồn vượt rate limit).
    if (account && !account.error) {
      map.set(
        adsetId,
        toAdsetView({
          name: m.name || adsetId,
          effectiveStatus: "PAUSED",
          campaignId: m.campaignId || "",
          campaignName: m.campaignName || "",
          metrics: {
            spend: 0,
            impressions: 0,
            reach: 0,
            cpm: 0,
            clicks: 0,
            inlineLinkClicks: 0,
            conversations: 0,
            results: 0,
          },
        })
      );
    }
  }

  return map;
}

/** Gọi riêng 1 nhóm (fallback khi không lấy được theo batch/cache). */
async function fetchAdsetById(adsetId, token) {
  const url = new URL(`${GRAPH_BASE}/${adsetId}`);
  url.searchParams.set(
    "fields",
    // ⚠️ Phải lấy effective_status + status của CAMPAIGN → để biết nhóm có
    //    thuộc chiến dịch đang bật hay không (không thao tác nhóm của CD đã dừng).
    "name,status,effective_status,optimization_goal,campaign{id,name,effective_status,status},insights.date_preset(today){spend,impressions,reach,cpm,clicks,inline_link_clicks,actions}"
  );
  url.searchParams.set("access_token", token);
  const res = await fetch(url.toString(), {
    headers: baseHeaders(buildCookieHeader(await resolveFbCookies("", token))),
    cache: "no-store",
  });
  const adset = await res.json();
  if (adset?.error) throw new Error(adset.error.message);
  return adset;
}

/**
 * Lấy chỉ số của các nhóm đã bị TẮT (PAUSED) theo batch.
 *
 * fetchAdItems chỉ lấy nhóm ACTIVE, còn nhóm đã tắt tự động không nằm trong
 * danh sách đó. Gọi Graph riêng từng nhóm sẽ rất nhanh chạm rate limit,
 * nên ở đây 1 request / tài khoản, lấy TẤT CẢ nhóm (kể cả PAUSED) rồi lọc.
 *
 * Kết quả được cache trong memory (TTL mặc định 5 phút) vì cron quét mỗi
 * phút — không thể gọi Graph liên tục. `force` (bấm tay) sẽ bỏ qua cache.
 */
const PAUSED_CACHE_TTL_MS = 5 * 60 * 1000;
const pausedCache =
  globalThis.__ccPausedCache || (globalThis.__ccPausedCache = new Map());

async function fetchPausedAdsets(pausedList, tokenFor, { force = false } = {}) {
  const byAccount = new Map();
  for (const p of pausedList) {
    const acc = cleanAccountId(p.accountId);
    if (!acc) continue;
    if (!byAccount.has(acc)) byAccount.set(acc, []);
    byAccount.get(acc).push(String(p.adsetId));
  }

  const map = new Map();
  for (const [acc, ids] of byAccount) {
    const token = tokenFor(acc);
    if (!token) continue;
    const wanted = new Set(ids);

    // Cache theo tài khoản: dùng lại kết quả lần gần nhất nếu còn hạn.
    const cached = pausedCache.get(acc);
    if (!force && cached && Date.now() - cached.at < PAUSED_CACHE_TTL_MS) {
      for (const [id, view] of cached.map) {
        if (wanted.has(id)) map.set(id, view);
      }
      continue;
    }

    const found = new Map();
    try {
      const url = new URL(`${GRAPH_BASE}/act_${acc}/adsets`);
      url.searchParams.set(
        "fields",
        "id,name,status,effective_status,optimization_goal,campaign{id,name,effective_status,status},insights.date_preset(today){spend,impressions,reach,cpm,clicks,inline_link_clicks,actions}"
      );
      url.searchParams.set("limit", "500");
      url.searchParams.set("access_token", token);
      const res = await fetch(url.toString(), {
        headers: baseHeaders(buildCookieHeader(await resolveFbCookies("", token))),
        cache: "no-store",
      });
      const data = await res.json();
      if (data?.error) continue;
      for (const node of data.data || []) {
        const view = toAdsetView(node);
        found.set(String(node.id), view);
        if (wanted.has(String(node.id))) map.set(String(node.id), view);
      }
      pausedCache.set(acc, { at: Date.now(), map: found });
    } catch {
      /* tài khoản lỗi không chặn các tài khoản khác */
    }
  }
  return map;
}

/** Thêm / cập nhật 1 nhóm vào danh sách "đã tắt tự động". */
function upsertAutoPaused(list, entry) {
  const id = String(entry.adsetId || "");
  const idx = list.findIndex((p) => String(p.adsetId) === id);
  if (idx >= 0) list[idx] = { ...list[idx], ...entry };
  else list.push(entry);
  return list;
}

/**
 * Đọc 1 ngưỡng riêng của nhóm từ CampAdsetConfig (fallback ngưỡng chung).
 * Dùng khi bật lại nhóm để so ngưỡng tiêu chung với ngưỡng đã nâng.
 */
async function sharedLimitOf(ownerKey, adsetId, field, fallback) {
  try {
    const cfg = await CampAdsetConfig.findOne({
      ownerKey,
      adsetId: String(adsetId),
    })
      .select(field)
      .lean();
    const v = toNumber(cfg?.[field]);
    return v > 0 ? v : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Quét các nhóm đã bị tắt tự động.
 *
 * ⭐ ĐIỀU KIỆN BẬT LẠI (giống extension):
 *   - KHÔNG xét CPM (CPM tụt chỉ vì ngừng chi tiêu).
 *   - Quan hệ "OR": priceOk || spendOk
 *       priceOk = đã có KQ MỚI và giá/KQ mới <= ngưỡng giá
 *       spendOk = tổng chi tiêu <= ngưỡng tiêu (đã nâng theo KQ mới)
 *   - Chế độ "Kết hợp CPC" → phải đạt CẢ cpcOk && priceOk && spendOk.
 *
 * @param {object} settings
 * @param {object} opts { force, readOnly }
 */
export async function autoResumeEmployee(
  settings,
  { force = false, readOnly = false } = {}
) {
  const actions = [];
  // Đọc danh sách MỚI NHẤT từ DB vì autoPauseEmployee có thể vừa thêm
  // nhóm mới bị tắt trong cùng lượt quét.
  await connectDB();
  const doc = await CampSettings.findOne({ ownerKey: settings.ownerKey })
    .select("autoPaused prevInbox prevMessages prevClick")
    .lean();
  const today = todayKey();
  // ⭐ Sang ngày mới → nhóm đã tắt tự động của HÔM QUA không được bật lại
  //   (chỉ số ngày mới đã reset về 0 → "spendOk" luôn true → bật nhầm).
  const { kept, removed } = purgeStaleAutoPaused(doc?.autoPaused, today);
  if (removed > 0) {
    await CampSettings.updateOne(
      { ownerKey: settings.ownerKey },
      { $set: { autoPaused: kept } }
    );
  }
  const paused = kept.map((p) => ({ ...p }));
  if (!paused.length) return { actions, autoPaused: paused };

  const useCpl = !!settings.useCpl;
  const useCpc = !!settings.useCpc;
  const useCpcCombo = !!settings.useCpcCombo;
  const globalMaxSpend = toNumber(settings.maxSpend) || DEFAULTS.maxSpend;
  const globalMaxPrice = toNumber(settings.maxPrice) || DEFAULTS.maxPrice;
  const globalMaxCpm = toNumber(settings.maxCpm) || DEFAULTS.maxCpm;
  const globalMaxCpc =
    toNumber(settings.maxCpc) > 0 ? toNumber(settings.maxCpc) : DEFAULTS.maxCpc;

  let tokenMap = new Map();
  try {
    tokenMap = await accountTokenMap(settings.ownerKey);
  } catch {
    tokenMap = new Map();
  }
  const tokenFor = (accountId) => {
    const id = String(accountId || "").replace(/^act_/i, "");
    return tokenMap.get(id) || settings.token || "";
  };
  if (!settings.token && tokenMap.size === 0) return { actions, autoPaused: paused };

  // ⭐ Index tag Inbox (chỉ khi cần đo CPL) — nạp 1 lần cho cả vòng quét.
  let inboxIndex = null;
  if (useCpl || useCpcCombo) {
    try {
      inboxIndex = await getInboxTagIndex(settings.ownerKey);
    } catch {
      inboxIndex = null;
    }
  }

  // Lấy chỉ số mới nhất của các nhóm đã tắt (batch 1 request / tài khoản).
  const accounts = [
    ...new Set(paused.map((p) => cleanAccountId(p.accountId)).filter(Boolean)),
  ];
  for (const acc of accounts) {
    try {
      await getSharedAdItems(settings.ownerKey, [acc], tokenFor(acc), {
        force: false,
        type: "adsets",
        fallbackToken: settings.token || "",
      });
    } catch {
      /* tài khoản lỗi không chặn các tài khoản khác */
    }
  }

  // Batch đọc cả nhóm đang PAUSED (snapshot ACTIVE không có nhóm đã tắt).
  let bulk = new Map();
  try {
    bulk = await fetchPausedAdsets(paused, tokenFor, { force });
  } catch {
    bulk = new Map();
  }

  const remaining = [];

  for (const p of paused) {
    const adsetId = String(p.adsetId || "");
    if (!adsetId) continue;

    let adset = null;
    try {
      adset = bulk.get(adsetId) || null;
      if (!adset) {
        const acc = cleanAccountId(p.accountId);
        const cached = acc ? getAdsetFromCache("adsets", acc, adsetId) : null;
        adset = cached ? toAdsetView(cached) : null;
      }
      if (!adset) adset = await fetchAdsetById(adsetId, tokenFor(p.accountId));
    } catch (err) {
      const msg = err?.message || "Lỗi mạng";
      const notFound =
        /does not exist/i.test(msg) ||
        /\(#100\)/.test(msg) ||
        /Unsupported get request/i.test(msg);
      if (notFound) {
        // Nhóm không còn tồn tại -> bỏ khỏi danh sách, không cần bật lại.
        actions.push({
          employeeName: settings.employeeName,
          adsetId,
          name: p.name,
          type: "removed",
          message: `Nhóm "${p.name || adsetId}" không còn tồn tại — đã xoá khỏi danh sách tắt tự động`,
        });
        continue;
      }
      // Lỗi mạng / token -> giữ nguyên nhóm để thử lại lượt sau.
      remaining.push(p);
      continue;
    }

    // ⭐ Không thao tác nhóm thuộc chiến dịch đã dừng.
    if (adset.isCampaignActive === false) {
      remaining.push(p);
      continue;
    }

    const metrics = extractMetrics(adset);
    const limits = {
      maxSpend:
        toNumber(p.maxSpend) > 0 ? toNumber(p.maxSpend) : globalMaxSpend,
      maxPrice:
        toNumber(p.maxPrice) > 0 ? toNumber(p.maxPrice) : globalMaxPrice,
      maxCpm: toNumber(p.maxCpm) > 0 ? toNumber(p.maxCpm) : globalMaxCpm,
      maxCpc:
        toNumber(p.maxCpc) > 0 ? toNumber(p.maxCpc) : globalMaxCpc,
    };

    // ⭐ Số KQ theo ĐÚNG kênh số đang dùng.
    const inboxCount =
      useCpl || useCpcCombo
        ? countInboxConversationsByTag(adset.name, inboxIndex)
        : null;
    const result = pickResult(
      metrics,
      useCpl,
      useCpc,
      adset.optimization_goal,
      inboxCount,
      useCpcCombo
    );
    const channel = result.channel || CHANNEL_MESSAGES;
    const unknownChannel = channel === CHANNEL_UNKNOWN;

    const currentCount =
      channel === CHANNEL_INBOX ? result.raiseCount : result.count;
    // Mốc KQ lúc nhóm bị tắt (lưu theo cùng kênh).
    const baseline =
      channel === CHANNEL_INBOX
        ? toNumber(p.raiseResult ?? p.result)
        : toNumber(p.result);
    const newResults = unknownChannel
      ? 0
      : Math.max(0, currentCount - baseline);
    const newPrice =
      !unknownChannel && currentCount > 0
        ? Math.round(metrics.spend / currentCount)
        : Infinity;

    /* ---- Tự nâng ngưỡng tiêu giống lúc nhóm còn chạy ----
     * maxSpend mới = maxSpend cũ + maxPrice × (số KQ mới − số KQ lúc vừa tắt)
     */
    let currentMaxSpend = limits.maxSpend;
    let raiseDiff = 0;
    if (newResults > 0) {
      raiseDiff = newResults;
      currentMaxSpend = limits.maxSpend + limits.maxPrice * raiseDiff;
    }
    // Ngưỡng chung mới có thể cao hơn → lấy max (giống extension).
    const sharedMaxSpend = await sharedLimitOf(
      settings.ownerKey,
      adsetId,
      "maxSpend",
      globalMaxSpend
    );
    currentMaxSpend = Math.max(currentMaxSpend, sharedMaxSpend || 0);

    const cpc =
      metrics.inlineLinkClicks > 0
        ? Math.round(metrics.spend / metrics.inlineLinkClicks)
        : 0;

    // ⭐ ĐIỀU KIỆN BẬT LẠI — quan hệ "OR", KHÔNG xét CPM.
    const resumeOk = canResume({
      newResults,
      newPrice,
      spend: metrics.spend,
      cpc,
      limits: { ...limits, maxSpend: currentMaxSpend },
      useCpcCombo,
    });

    if (!resumeOk) {
      // Vẫn còn vượt ngưỡng -> giữ nguyên trạng thái tắt.
      remaining.push({
        ...p,
        lastSpend: metrics.spend,
        lastPrice: result.count > 0 ? Math.round(metrics.spend / result.count) : 0,
        lastCpm: metrics.cpm,
        lastCheckedAt: new Date().toISOString(),
      });
      continue;
    }

    if (readOnly) {
      // Chế độ chỉ đọc -> KHÔNG đụng trạng thái Facebook.
      remaining.push(p);
      continue;
    }

    // Đã trở lại trong ngưỡng -> bật lại.
    try {
      const res = await setAdsetStatus(
        adsetId,
        tokenFor(p.accountId),
        "ACTIVE",
        p.accountId,
        { ownerKey: settings.ownerKey }
      );
      if (!res?.success) {
        remaining.push(p);
        actions.push({
          employeeName: settings.employeeName,
          adsetId,
          name: p.name,
          type: "error",
          message: res?.error?.message || "Không bật lại được nhóm",
        });
        continue;
      }

      const label = result.label;
      const price = result.count > 0 ? Math.round(metrics.spend / result.count) : 0;
      const priceDisplay = useCpc ? `${fmtVnd(cpc)}đ` : `${fmtVnd(price)}đ`;
      const raiseLine =
        raiseDiff > 0
          ? ` — nâng ngưỡng tiêu ${fmtVnd(limits.maxSpend)}đ → ${fmtVnd(currentMaxSpend)}đ (+${raiseDiff} KQ, ${label})`
          : "";
      actions.push({
        employeeName: settings.employeeName,
        adsetId,
        name: adset.name || p.name,
        campaignName: adset.campaign?.name,
        type: "resume",
        spend: metrics.spend,
        price,
        cpm: metrics.cpm,
        result: result.count,
        resultLabel: label,
        message: `ĐÃ BẬT LẠI nhóm "${adset.name || p.name}" — đã có KQ mới trong ngưỡng cho phép (${label}: ${priceDisplay}, CPM tham khảo: ${fmtVnd(metrics.cpm)}đ)${raiseLine}`,
      });
      await CampLog.create({
        ownerKey: settings.ownerKey,
        employeeName: settings.employeeName,
        type: "auto_enable",
        adsetId,
        adsetName: adset.name || p.name,
        campaignName: adset.campaign?.name || "",
        accountId: p.accountId || "",
        message: actions[actions.length - 1].message,
        meta: {
          spend: metrics.spend,
          price,
          cpm: metrics.cpm,
          raised: raiseDiff,
          maxSpend: currentMaxSpend,
          channel,
        },
      });
      await CampDailyStat.updateOne(
        { ownerKey: settings.ownerKey, date: todayKey(), adsetId },
        { $set: { endedAt: null, status: "ACTIVE" } }
      );

      // Ghi log nâng ngưỡng riêng (giống lúc nhóm còn chạy) để tra cứu.
      if (raiseDiff > 0) {
        try {
          await CampLog.create({
            ownerKey: settings.ownerKey,
            employeeName: settings.employeeName,
            type: "raise_threshold",
            adsetId,
            adsetName: adset.name || p.name,
            campaignName: adset.campaign?.name || "",
            accountId: p.accountId || "",
            message: `Nâng ngưỡng tiêu ${fmtVnd(limits.maxSpend)}đ → ${fmtVnd(currentMaxSpend)}đ (+${raiseDiff} KQ, ${label})`,
          });
        } catch (e) {
          console.error("Lỗi ghi log nâng ngưỡng khi bật lại:", e);
        }
      }

      // Nhóm đã bật lại -> đưa lại vào danh sách giám sát để tiếp tục theo dõi.
      // Ngưỡng lưu vào là ngưỡng ĐÃ NÂNG (currentMaxSpend) và số KQ mới nhất,
      // để lần quét sau tính tiếp từ mốc mới — y hệt lúc nhóm chưa bị tắt.
      try {
        const cur = await CampSettings.findOne({ ownerKey: settings.ownerKey })
          .select("monitored")
          .lean();
        const list = Array.isArray(cur?.monitored) ? cur.monitored : [];
        const exists = list.some((m) => String(m.adsetId) === adsetId);
        const nextMonitored = exists
          ? list.map((m) =>
              String(m.adsetId) === adsetId
                ? {
                    ...m,
                    name: adset.name || m.name || "",
                    campaignName: adset.campaign?.name || m.campaignName,
                    maxSpend: currentMaxSpend,
                    maxPrice: limits.maxPrice,
                    maxCpm: limits.maxCpm,
                    maxCpc: limits.maxCpc,
                  }
                : m,
            )
          : [
              ...list,
              {
                adsetId,
                accountId: p.accountId || "",
                accountName: p.accountName || "",
                name: adset.name || p.name || "",
                campaignName: adset.campaign?.name || p.campaignName || "",
                campaignId: adset.campaign?.id || p.campaignId || "",
                maxSpend: currentMaxSpend,
                maxPrice: limits.maxPrice,
                maxCpm: limits.maxCpm,
                maxCpc: limits.maxCpc,
              },
            ];
        await CampSettings.updateOne(
          { ownerKey: settings.ownerKey },
          { $set: { monitored: nextMonitored } }
        );
      } catch (e) {
        console.error("Lỗi đưa nhóm đã bật lại vào danh sách giám sát:", e);
      }

      // ⭐ Đồng bộ mốc đếm KQ vào map của ĐÚNG kênh số đang dùng
      //    → lần sau không nâng ngưỡng 2 lần cho KQ này.
      if (!unknownChannel) {
        try {
          await setPrevForAdset(settings.ownerKey, channel, adsetId, currentCount);
        } catch (e) {
          console.error("Lỗi ghi mốc đếm KQ sau khi bật lại:", e);
        }
      }

      // Nếu lúc tắt cả chiến dịch cũng bị tắt -> bật lại chiến dịch.
      if (p.campaignPaused && adset.campaign?.id) {
        try {
          await setCampaignStatus(
            adset.campaign.id,
            tokenFor(p.accountId),
            "ACTIVE",
            p.accountId,
            { ownerKey: settings.ownerKey }
          );
        } catch {
          /* bỏ qua lỗi bật lại chiến dịch */
        }
      }

      try {
        const tk = await accountLabel(tokenFor(p.accountId), p.accountId);
        await notifyTelegram(
          settings,
          `♻️ <b>TỰ ĐỘNG BẬT LẠI NHÓM</b> ♻️\n- TK: ${tk}\n- Nhóm: ${adset.name || p.name}\n- Đã tiêu: ${fmtVnd(metrics.spend)} đ\n- ${label}: ${priceDisplay} (Ngưỡng: ${fmtVnd(limits.maxPrice)} đ)\n- CPM (tham khảo): ${fmtVnd(metrics.cpm)} đ\n- Ngưỡng tiêu: ${fmtVnd(limits.maxSpend)} đ → <b>${fmtVnd(currentMaxSpend)} đ</b>${
            raiseDiff > 0 ? ` (+${raiseDiff} KQ)` : ""
          }\n- Lý do: Đã có kết quả mới trong ngưỡng cho phép`
        );
      } catch {
        /* bỏ qua lỗi Telegram */
      }
    } catch (e) {
      remaining.push(p);
      actions.push({
        employeeName: settings.employeeName,
        adsetId,
        name: p.name,
        type: "error",
        message: e?.message || "Lỗi khi bật lại nhóm",
      });
    }
  }

  await CampSettings.updateOne(
    { ownerKey: settings.ownerKey },
    { $set: { autoPaused: remaining } }
  );

  return { actions, autoPaused: remaining };
}

/**
 * Tự động tắt + nâng ngưỡng cho 1 nhân viên.
 *
 * ⭐ NÂNG NGƯỠNG (giống extension):
 *   - Dùng mốc so sánh TÁCH THEO KÊNH SỐ (inbox / messages / click).
 *   - maxSpend mới = maxSpend cũ + maxPrice × (số KQ tăng thêm theo kênh).
 *   - Kênh "unknown" (chế độ CPL mà chưa xác định được số hội thoại Inbox)
 *     → BỎ QUA lần nâng, KHÔNG ghi mốc (chờ lần sau).
 *   - Khoá chống nâng 2 lần (dùng chung cron + tab trình duyệt).
 *
 * @param {object} settings
 * @param {object} opts { readOnly }
 */
export async function autoPauseEmployee(settings, { readOnly = false } = {}) {
  const actions = [];
  const monitored = settings.monitored || [];
  let tokenMap = new Map();
  try {
    tokenMap = await accountTokenMap(settings.ownerKey);
  } catch {
    tokenMap = new Map();
  }
  const tokenFor = (accountId) => {
    const id = String(accountId || "").replace(/^act_/i, "");
    return tokenMap.get(id) || settings.token || "";
  };
  if (!settings.token && tokenMap.size === 0) return { actions, monitored };
  if (!monitored.length) {
    await warnLowBalances(settings, new Map(), tokenFor);
    return { actions, monitored };
  }

  const useCpl = !!settings.useCpl;
  const useCpc = !!settings.useCpc;
  const useCpcCombo = !!settings.useCpcCombo;
  const useCpmCombo = !!settings.useCpmCombo;
  const pauseCampaignToo = settings.pauseCampaignToo;
  const globalMaxSpend = toNumber(settings.maxSpend) || DEFAULTS.maxSpend;
  const globalMaxPrice = toNumber(settings.maxPrice) || DEFAULTS.maxPrice;
  const globalMaxCpm = toNumber(settings.maxCpm) || DEFAULTS.maxCpm;
  const globalMaxCpc =
    toNumber(settings.maxCpc) > 0 ? toNumber(settings.maxCpc) : DEFAULTS.maxCpc;

  const stillMonitored = [];
  const live = new Map();
  // Nhóm đã bị tắt tự động -> giữ lại để quét bật lại khi FB cập nhật chỉ số.
  let autoPaused = [];
  let basePrev = { inbox: {}, messages: {}, click: {} };
  try {
    await connectDB();
    const doc = await CampSettings.findOne({ ownerKey: settings.ownerKey })
      .select("autoPaused prevInbox prevMessages prevClick prevResults")
      .lean();
    autoPaused = Array.isArray(doc?.autoPaused)
      ? doc.autoPaused.map((p) => ({ ...p }))
      : [];
    basePrev = {
      inbox: doc?.prevInbox || {},
      messages: doc?.prevMessages || {},
      click: doc?.prevClick || {},
    };
  } catch {
    autoPaused = [];
  }

  // ⭐ Migrate mốc legacy (1 map chung) sang map của kênh — CHỈ 1 LẦN.
  //    (không migrate sang kênh "inbox" vì mốc legacy là số "Tin nhắn")
  try {
    if (useCpl) await migrateLegacyPrevMap(settings.ownerKey, CHANNEL_INBOX);
    else if (useCpc) await migrateLegacyPrevMap(settings.ownerKey, CHANNEL_CLICK);
    else await migrateLegacyPrevMap(settings.ownerKey, CHANNEL_MESSAGES);

    // Đọc lại map sau khi migrate (mốc vừa được copy sang kênh).
    const after = await CampSettings.findOne({ ownerKey: settings.ownerKey })
      .select("prevInbox prevMessages prevClick")
      .lean();
    basePrev = {
      inbox: after?.prevInbox || {},
      messages: after?.prevMessages || {},
      click: after?.prevClick || {},
    };
  } catch {
    /* bỏ qua */
  }

  // ⭐ Index tag Inbox (chỉ khi cần đo CPL) — nạp 1 lần cho cả vòng quét.
  let inboxIndex = null;
  if (useCpl || useCpcCombo) {
    try {
      inboxIndex = await getInboxTagIndex(settings.ownerKey);
    } catch {
      inboxIndex = null;
    }
  }

  // Tải sẵn chỉ số của TẤT CẢ nhóm đang giám sát (1 request / tài khoản)
  let bulkAdsets = new Map();
  try {
    bulkAdsets = await fetchMonitoredAdsets(
      monitored,
      tokenFor,
      settings.ownerKey,
      settings.token || ""
    );
  } catch {
    bulkAdsets = new Map();
  }

  // Mốc so sánh sẽ cập nhật dần (ghi theo kênh khi xử lý xong từng nhóm).
  const nextPrev = {
    inbox: { ...basePrev.inbox },
    messages: { ...basePrev.messages },
    click: { ...basePrev.click },
  };

  for (const m of monitored) {
    const adsetId = String(m.adsetId || "");
    if (!adsetId) continue;

    const limitSpend = toNumber(m.maxSpend) > 0 ? toNumber(m.maxSpend) : globalMaxSpend;
    const limitPrice = toNumber(m.maxPrice) > 0 ? toNumber(m.maxPrice) : globalMaxPrice;
    const limitCpm = toNumber(m.maxCpm) > 0 ? toNumber(m.maxCpm) : globalMaxCpm;
    const limitCpc =
      toNumber(m.maxCpc) > 0 ? toNumber(m.maxCpc) : globalMaxCpc;

    let adset;
    try {
      adset = bulkAdsets.get(adsetId);
      if (!adset) adset = await fetchAdsetById(adsetId, tokenFor(m.accountId));
    } catch (err) {
      const msg = err?.message || "Lỗi mạng";
      // Nhóm đã bị xoá / không còn tồn tại -> bỏ khỏi danh sách giám sát
      // để không spam log mỗi lần quét.
      const notFound =
        /does not exist/i.test(msg) ||
        /\(#100\)/.test(msg) ||
        /Unsupported get request/i.test(msg);
      actions.push({
        employeeName: settings.employeeName,
        adsetId,
        name: m.name,
        type: notFound ? "removed" : "error",
        message: notFound
          ? `Nhóm "${m.name || adsetId}" không còn tồn tại — đã bỏ khỏi danh sách giám sát`
          : msg,
      });
      if (!notFound) stillMonitored.push(m);
      continue;
    }

    // ⭐ Không thao tác nhóm thuộc chiến dịch đã dừng.
    if (adset.isCampaignActive === false) {
      stillMonitored.push(m);
      continue;
    }

    const metrics = extractMetrics(adset);

    // ⭐ Số hội thoại Inbox thật theo tag [N1] (null = chưa xác định được).
    const inboxCount =
      useCpl || useCpcCombo
        ? countInboxConversationsByTag(adset.name, inboxIndex)
        : null;

    const result = pickResult(
      metrics,
      useCpl,
      useCpc,
      adset.optimization_goal,
      inboxCount,
      useCpcCombo
    );
    const price = result.count > 0 ? Math.round(metrics.spend / result.count) : 0;
    const cpc =
      metrics.inlineLinkClicks > 0
        ? Math.round(metrics.spend / metrics.inlineLinkClicks)
        : 0;

    const channel = result.channel || CHANNEL_MESSAGES;
    const unknownChannel = channel === CHANNEL_UNKNOWN;
    // Số KQ dùng để so sánh mốc (theo kênh).
    const effectiveCount = unknownChannel ? 0 : result.raiseCount;
    const prevMap = nextPrev[channel] || nextPrev.messages;
    const hasPrev = prevMap[adsetId] !== undefined;
    const prev = hasPrev ? toNumber(prevMap[adsetId]) : 0;

    /* ---- Tự nâng ngưỡng tiêu: maxSpend mới = maxSpend cũ + maxPrice × số KQ tăng ---- */
    let currentMaxSpend = limitSpend;

    if (unknownChannel) {
      // ⭐ KHÔNG xác định được KQ → BỎ QUA lần nâng, KHÔNG ghi mốc.
      actions.push({
        employeeName: settings.employeeName,
        adsetId,
        name: adset.name || m.name,
        campaignName: adset.campaign?.name,
        type: "skip",
        message:
          `Bỏ qua nâng ngưỡng "${adset.name || m.name}" — chế độ CPL nhưng chưa xác định được số hội thoại Inbox (thiếu tag [N1] hoặc cache inbox chưa sẵn sàng).`,
      });
    } else if (!readOnly && effectiveCount > prev) {
      const diff = effectiveCount - prev;
      // ☐ Khoá chống nâng 2 lần (cron + tab trình duyệt).
      const gotLock = await acquireRaiseLock(settings.ownerKey, channel, adsetId);
      if (!gotLock) {
        // Người khác đang nâng cho nhóm này → BỎ QUA (không ghi mốc).
        actions.push({
          employeeName: settings.employeeName,
          adsetId,
          name: adset.name || m.name,
          type: "skip",
          message: `Bỏ qua nâng ngưỡng "${adset.name || m.name}" — có tiến trình khác đang nâng ngưỡng cho nhóm này.`,
        });
      } else {
        currentMaxSpend = limitSpend + limitPrice * diff;
        actions.push({
          employeeName: settings.employeeName,
          adsetId,
          name: adset.name || m.name,
          campaignName: adset.campaign?.name,
          type: "raise",
          message: `Nâng ngưỡng tiêu ${fmtVnd(limitSpend)}đ → ${fmtVnd(currentMaxSpend)}đ (+${diff} KQ, ${result.label})`,
        });
        await CampLog.create({
          ownerKey: settings.ownerKey,
          employeeName: settings.employeeName,
          type: "raise_threshold",
          adsetId,
          adsetName: adset.name || m.name,
          campaignName: adset.campaign?.name || "",
          accountId: m.accountId || "",
          message: actions[actions.length - 1].message,
          meta: { diff, channel, oldMaxSpend: limitSpend, newMaxSpend: currentMaxSpend },
        });

        // Lưu ngưỡng riêng của nhóm (đã nâng) vào DB.
        try {
          await setAdsetConfig(settings.ownerKey, adsetId, {
            adsetName: adset.name || m.name || "",
            accountId: m.accountId || "",
            maxSpend: currentMaxSpend,
            maxPrice: limitPrice,
            maxCpm: limitCpm,
            maxCpc: limitCpc,
          });
        } catch {
          /* bỏ qua */
        }

        // Gửi cảnh báo Telegram cho nhân viên (nếu có cấu hình)
        try {
          const tk = await accountLabel(tokenFor(m.accountId), m.accountId);
          await notifyTelegram(
            settings,
            `🚀 <b>NÂNG NGƯỠNG TỰ ĐỘNG (${result.label})</b> 🚀\n- TK: ${tk}\n- Nhóm: ${adset.name || m.name}\n- Số KQ mới: ${effectiveCount} (+${diff})\n- Ngưỡng tiêu cũ: ${fmtVnd(limitSpend)}đ\n- Ngưỡng tiêu MỚI: <b>${fmtVnd(currentMaxSpend)}đ</b>`
          );
        } catch {
          /* bỏ qua lỗi Telegram */
        }
      }
    }

    // Ghi mốc so sánh (sau khi đã nâng xong) vào map của ĐÚNG kênh.
    if (!unknownChannel && !readOnly) {
      nextPrev[channel] = { ...nextPrev[channel], [adsetId]: effectiveCount };
      // ⭐ Nhả khoá chống nâng 2 lần (đã ghi mốc xong → lần sau thấy mốc
      //   = cur → không nâng lại).
      try {
        await releaseRaiseLock(settings.ownerKey, channel, adsetId);
      } catch {
        /* bỏ qua */
      }
    } else if (readOnly && !unknownChannel && !hasPrev) {
      // ⭐ Chế độ chỉ đọc + nhóm CHƯA có mốc → ghi "mốc nền" = 0
      //   (để lần quét thật sau coi mốc cũ = 0 và nâng theo toàn bộ KQ).
      nextPrev[channel] = { ...nextPrev[channel], [adsetId]: 0 };
    }

    /* ---- Điều kiện TẮT ----
     * Mặc định:      spend > maxSpend && price > maxPrice   (KHÔNG xét CPM)
     * Kết hợp CPC:  + cpc > maxCpc
     * Kết hợp CPM:  + cpm > maxCpm
     */
    const evalRes = evaluateThresholds(
      metrics,
      { maxSpend: currentMaxSpend, maxPrice: limitPrice, maxCpm: limitCpm, maxCpc: limitCpc },
      {
        useCpl,
        useCpc,
        useCpcCombo,
        useCpmCombo,
        optimizationGoal: adset.optimization_goal || "",
        inboxCount,
      }
    );

    if (!readOnly && evalRes.breached) {
      const cpmPart = useCpmCombo
        ? ` · CPM ${fmtVnd(metrics.cpm)}đ > ${fmtVnd(limitCpm)}đ`
        : "";
      const cpcPart = useCpcCombo
        ? ` · CPC ${fmtVnd(cpc)}đ > ${fmtVnd(limitCpc)}đ`
        : "";
      const reason = useCpcCombo
        ? `Giá ${fmtVnd(price)}đ > ${fmtVnd(limitPrice)}đ${cpcPart}${cpmPart}`
        : useCpc
          ? metrics.inlineLinkClicks === 0
            ? "Không có click link"
            : `CPC ${fmtVnd(cpc)}đ > ${fmtVnd(limitCpc)}đ${cpmPart}`
          : result.count === 0
            ? "Không có kết quả (hội thoại/click)"
            : `Giá ${fmtVnd(price)}đ > ${fmtVnd(limitPrice)}đ${cpmPart}`;

      try {
        const pauseRes = await setAdsetStatus(
          adsetId,
          tokenFor(m.accountId),
          "PAUSED",
          m.accountId,
          { ownerKey: settings.ownerKey }
        );
        if (pauseRes?.success) {
          let campaignPaused = false;
          if (pauseCampaignToo && adset.campaign?.id) {
            try {
              await pauseCampaign(
                adset.campaign.id,
                tokenFor(m.accountId),
                m.accountId,
                { ownerKey: settings.ownerKey }
              );
              campaignPaused = true;
            } catch {
              campaignPaused = false;
            }
          }
          actions.push({
            employeeName: settings.employeeName,
            adsetId,
            name: adset.name || m.name,
            campaignName: adset.campaign?.name,
            type: "pause",
            spend: metrics.spend,
            price,
            cpm: metrics.cpm,
            result: result.count,
            resultLabel: result.label,
            reason,
            campaignPaused,
            message: `ĐÃ TẮT nhóm "${adset.name || m.name}"${
              campaignPaused ? ` + chiến dịch "${adset.campaign?.name}"` : ""
            } — ${reason}`,
          });
          await CampLog.create({
            ownerKey: settings.ownerKey,
            employeeName: settings.employeeName,
            type: "auto_pause",
            adsetId,
            adsetName: adset.name || m.name,
            campaignName: adset.campaign?.name || "",
            accountId: m.accountId || "",
            message: actions[actions.length - 1].message,
            meta: { spend: metrics.spend, price, cpm: metrics.cpm, reason, channel },
          });
          await CampDailyStat.updateOne(
            { ownerKey: settings.ownerKey, date: todayKey(), adsetId },
            { $set: { endedAt: new Date(), status: "PAUSED" } }
          );

          // Ghi nhớ nhóm đã tắt tự động (kèm ngưỡng lúc tắt) để sau này
          // quét lại: nếu FB cập nhật chỉ số và nhóm đã trở lại trong ngưỡng
          // thì bật lại. Lưu thêm `result` = số KQ lúc tắt để khi bật lại
          // nâng ngưỡng tiếp từ đúng mốc đó.
          upsertAutoPaused(autoPaused, {
            adsetId,
            accountId: m.accountId || "",
            accountName: m.accountName || "",
            name: adset.name || m.name,
            campaignName: adset.campaign?.name || m.campaignName || "",
            campaignId: adset.campaign?.id || m.campaignId || "",
            maxSpend: currentMaxSpend,
            maxPrice: limitPrice,
            maxCpm: limitCpm,
            maxCpc: limitCpc,
            reason,
            pausedAt: new Date().toISOString(),
            dayStamp: todayKey(),
            spend: metrics.spend,
            price,
            cpm: metrics.cpm,
            result: result.count,
            // Số KQ theo kênh Inbox (để nâng ngưỡng đúng kênh khi bật lại).
            raiseResult: unknownChannel ? 0 : result.raiseCount,
            resultLabel: result.label,
            channel,
            campaignPaused,
          });

          // Giới hạn độ dài danh sách "đã tắt tự động".
          if (autoPaused.length > MAX_AUTO_PAUSED)
            autoPaused = autoPaused.slice(0, MAX_AUTO_PAUSED);

          // Gửi cảnh báo Telegram cho nhân viên (nếu có cấu hình)
          try {
            const priceLabel = useCpcCombo
              ? "Kết hợp CPC"
              : useCpc
                ? "CPC"
                : useCpl
                  ? "CPL"
                  : "CPR";
            const priceDisplay = useCpc ? `${fmtVnd(cpc)}đ` : `${fmtVnd(price)}đ`;
            const tk = await accountLabel(tokenFor(m.accountId), m.accountId);
            const campLine = campaignPaused
              ? `\n- Đã tắt luôn chiến dịch: ${adset.campaign?.name || adset.campaign?.id}`
              : "";
            // ⭐ CPM chỉ là ĐIỀU KIỆN khi bật chế độ "Kết hợp CPM" → đánh dấu
            //   rõ, còn lại chỉ hiển thị cho tham khảo.
            const cpmLine = useCpmCombo
              ? `- CPM: ${fmtVnd(metrics.cpm)} đ (điều kiện, ngưỡng ${fmtVnd(limitCpm)} đ)\n`
              : `- CPM: ${fmtVnd(metrics.cpm)} đ (chỉ tham khảo)\n`;
            await notifyTelegram(
              settings,
              `✂️ <b>TỰ ĐỘNG TẮT NHÓM (${priceLabel})</b> ✂️\n- TK: ${tk}\n- Nhóm: ${adset.name || m.name}\n- Đã tiêu: ${fmtVnd(metrics.spend)} đ\n- Click Link: ${metrics.inlineLinkClicks}\n- Hội thoại / KQ: ${result.count}\n- Giá: ${priceDisplay} (Ngưỡng ${priceLabel}: ${fmtVnd(limitPrice)} đ)\n${cpmLine}- Lý do: ${reason}${campLine}`
            );
          } catch {
            /* bỏ qua lỗi Telegram */
          }

          continue; // không giám sát lại nhóm vừa tắt
        }
        actions.push({
          employeeName: settings.employeeName,
          adsetId,
          name: adset.name || m.name,
          type: "error",
          message: pauseRes?.error?.message || "Không tắt được nhóm",
        });
      } catch (e) {
        actions.push({
          employeeName: settings.employeeName,
          adsetId,
          name: adset.name || m.name,
          type: "error",
          message: e?.message || "Lỗi khi tắt nhóm",
        });
      }
    }

    live.set(adsetId, {
      accountId: m.accountId || "",
      name: adset.name || m.name,
      spend: metrics.spend,
      cpa: price,
      slmess: result.count,
    });
    stillMonitored.push({
      ...m,
      name: adset.name || m.name,
      campaignName: adset.campaign?.name || m.campaignName,
      maxSpend: currentMaxSpend,
      maxPrice: limitPrice,
      maxCpm: limitCpm,
      maxCpc: limitCpc,
    });
  }

  // Lưu lại ngưỡng đã nâng + mốc so sánh theo kênh + danh sách nhóm đã tắt tự động
  // ⚠️ Giữ lại mốc cũ của các nhóm không còn trong danh sách giám sát (để
  //   khi user bật lại giám sát, không bị coi là "KQ mới" và nâng ngưỡng oan).
  await CampSettings.updateOne(
    { ownerKey: settings.ownerKey },
    {
      $set: {
        monitored: stillMonitored,
        autoPaused,
        prevInbox: nextPrev.inbox,
        prevMessages: nextPrev.messages,
        prevClick: nextPrev.click,
      },
    }
  );

  await warnLowBalances(settings, live, tokenFor);

  return { actions, monitored: stillMonitored };
}

/** Một nhân viên chỉ được quét (tắt nhóm) một lần mỗi nhịp, kể cả khi cron và tab cùng gọi. */
async function claimPause(ownerKey, force) {
  await connectDB();
  const now = new Date();
  if (force) {
    await CampSettings.updateOne(
      { ownerKey },
      { $set: { lastRunAt: now }, $setOnInsert: { ownerKey } },
      { upsert: true }
    );
    return true;
  }
  const cutoff = new Date(Date.now() - ADSETS_CACHE_TTL_MS);
  const claimed = await CampSettings.updateOne(
    {
      ownerKey,
      $or: [{ lastRunAt: null }, { lastRunAt: { $exists: false } }, { lastRunAt: { $lt: cutoff } }],
    },
    { $set: { lastRunAt: now } }
  );
  if (claimed.modifiedCount > 0) return true;
  const exists = await CampSettings.exists({ ownerKey });
  if (!exists) {
    try {
      await CampSettings.create({ ownerKey, lastRunAt: now });
      return true;
    } catch (e) {
      if (e?.code !== 11000) throw e;
    }
  }
  return false;
}

/**
 * Một lượt quét: đọc nhóm (dùng chung snapshot) rồi mới xét tắt.
 * `force` dành cho nút bấm tay, bỏ qua khoảng cách 50 giây.
 * `readOnly` = chỉ đọc chỉ số (KHÔNG nâng ngưỡng, KHÔNG tắt/bật nhóm).
 */
export async function scanEmployee(
  settings,
  { force = false, accountIds = [], readOnly = false } = {}
) {
  const wanted = [
    ...new Set(
      (accountIds.length
        ? accountIds
        : [
            ...(settings.accounts || []).map((a) => a.id),
            ...(settings.monitored || []).map((m) => m.accountId),
          ]
      )
        .map(cleanAccountId)
        .filter(Boolean)
    ),
  ];

  const buckets = await bucketAccountTokens(settings.ownerKey, wanted, settings.token || "");
  const data = [];
  for (const bucket of buckets) {
    const part = await getSharedAdItems(settings.ownerKey, bucket.ids, bucket.token, {
      force,
      type: "adsets",
      fallbackToken: bucket.fallbackToken || settings.token || "",
    });
    data.push(...part);
  }

  /* ================================================================== *
   *  ⭐ SANG NGÀY MỚI (giống extension)
   *  - reset mốc so sánh (mốc cũ = 0)
   *  - đưa ngưỡng riêng từng nhóm về ngưỡng chung
   *  - xoá khoá chống nâng 2 lần
   *  - xoá danh sách "đã tắt tự động" của HÔM QUA (KHÔNG bật lại)
   * ================================================================== */
  let rollover = { dayChanged: false, resetConfigs: 0 };
  try {
    rollover = await rolloverDayIfNeeded(settings.ownerKey, {
      maxSpend: settings.maxSpend,
      maxPrice: settings.maxPrice,
      maxCpm: settings.maxCpm,
      maxCpc: settings.maxCpc,
    });

    if (rollover.dayChanged) {
      // Xoá danh sách "đã tắt tự động" của hôm trước — KHÔNG bật lại
      // (chỉ số ngày mới đã reset về 0 → bật lại sẽ bật nhầm nhóm vốn đã
      // vượt ngưỡng hôm qua).
      const today = todayKey();
      const cur = await CampSettings.findOne({ ownerKey: settings.ownerKey })
        .select("autoPaused")
        .lean();
      const { kept, removed } = purgeStaleAutoPaused(cur?.autoPaused, today);
      if (removed > 0) {
        await CampSettings.updateOne(
          { ownerKey: settings.ownerKey },
          { $set: { autoPaused: kept } }
        );
      }
      await CampLog.create({
        ownerKey: settings.ownerKey,
        employeeName: settings.employeeName,
        type: "info",
        adsetName: "",
        message:
          `Sang ngày mới (${today}) — reset mốc so sánh (mốc cũ = 0), đưa ` +
          `${rollover.resetConfigs} ngưỡng riêng về ngưỡng chung, xoá ${removed} ` +
          `nhóm đã tắt tự động của hôm qua (không bật lại).`,
      });
      try {
        await notifyTelegram(
          settings,
          `📅 <b>SANG NGÀY MỚI</b> 📅\n` +
            `- Đã reset mốc đếm KQ (mốc cũ = 0)\n` +
            `- Đã đưa ${rollover.resetConfigs} ngưỡng riêng của nhóm về ngưỡng chung\n` +
            `- Đã xoá ${removed} nhóm đã tắt tự động của hôm qua (không bật lại)\n` +
            `- Ngày mới sẽ nâng ngưỡng theo toàn bộ KQ phát sinh trong ngày`
        );
      } catch {
        /* bỏ qua lỗi Telegram */
      }
    }
  } catch (e) {
    console.error("Lỗi xử lý sang ngày mới:", e);
  }

  if (readOnly) {
    // ⭐ Chế độ CHỈ ĐỌC:
    //   - KHÔNG nâng ngưỡng, KHÔNG tắt nhóm, KHÔNG bật lại nhóm.
    //   - Nhóm CHƯA có mốc → ghi "mốc nền" = 0 (để lần quét thật sau coi
    //     mốc cũ = 0 và nâng theo toàn bộ KQ, giống "sang ngày mới").
    try {
      await autoPauseEmployee(settings, { readOnly: true });
    } catch (e) {
      console.error("Lỗi quét chỉ đọc:", e);
    }
    return { actions: [], skipped: false, data, readOnly: true };
  }

  const claimed = await claimPause(settings.ownerKey, force);
  if (!claimed) return { actions: [], skipped: true, data };

  try {
    const { actions } = await autoPauseEmployee(settings);
    // Quét nhóm đã tắt tự động: nếu FB đã cập nhật chỉ số và nhóm không còn
    // vượt ngưỡng -> bật lại.
    let resumeActions = [];
    try {
      const res = await autoResumeEmployee(settings, { force });
      resumeActions = res.actions || [];
    } catch (e) {
      console.error("Lỗi quét bật lại nhóm đã tắt tự động:", e);
    }
    const allItems = data.flatMap((acc) =>
      (acc.items || [])
        .filter((it) => it.delivering !== false)
        .map((it) => ({
          ...it,
          accountId: acc.accountId,
          accountName: acc.accountName,
        }))
    );
    if (allItems.length) {
      await recordEmployeeSamples(settings.ownerKey, settings.employeeName, allItems);
    }
    return { actions: [...actions, ...resumeActions], skipped: false, data };
  } catch (e) {
    await CampSettings.updateOne(
      { ownerKey: settings.ownerKey },
      { $set: { lastRunAt: new Date(0) } }
    );
    throw e;
  }
}

/* ------------------------------------------------------------------ *
 *  Snapshot + báo cáo ngày (tự động khi nhân viên mở trang)
 * ------------------------------------------------------------------ */
export async function recordEmployeeSamples(ownerKey, employeeName, items) {
  await connectDB();
  const date = todayKey();

  for (const it of items) {
    const m = it.metrics || {};
    const existing = await CampDailyStat.findOne({
      ownerKey,
      date,
      adsetId: it.id,
    });
    const isActive = (it.effectiveStatus || "ACTIVE") === "ACTIVE";
    await CampDailyStat.findOneAndUpdate(
      { ownerKey, date, adsetId: it.id },
      {
        $set: {
          ownerKey,
          employeeName,
          date,
          accountId: it.accountId || "",
          accountName: it.accountName || "",
          adsetId: it.id,
          adsetName: it.name || "",
          campaignName: it.campaignName || "",
          spend: m.spend || 0,
          results: m.results || 0,
          pricePerResult: m.results > 0 ? Math.round(m.spend / m.results) : 0,
          cpm: m.cpm || 0,
          cpc: m.inlineLinkClicks > 0 ? Math.round(m.spend / m.inlineLinkClicks) : 0,
          clicks: m.inlineLinkClicks || 0,
          status: isActive ? "ACTIVE" : "PAUSED",
          startedAt: existing?.startedAt || new Date(),
          endedAt: isActive ? null : existing?.endedAt || new Date(),
        },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true }
    );
  }
}

/**
 * Đồng bộ cấu hình ngưỡng riêng từng nhóm (dùng cho trang Cấu hình).
 *
 * ⭐ Cờ `__custom`: đánh dấu nhóm mà USER đã TAY đặt ngưỡng riêng
 *   (maxPrice/maxCpm/maxCpc khác ngưỡng chung) → cơ chế "lan ngưỡng chung"
 *   sẽ KHÔNG ghi đè nhóm này.
 *
 * @param {string} ownerKey
 * @param {Array} monitored
 * @param {object} globalCfg { maxPrice, maxCpm, maxCpc } — ngưỡng chung hiện tại
 */
export async function syncAdsetConfigs(ownerKey, monitored, globalCfg = {}) {
  await connectDB();
  const gPrice = toNumber(globalCfg.maxPrice);
  const gCpm = toNumber(globalCfg.maxCpm);
  const gCpc = toNumber(globalCfg.maxCpc);

  for (const m of monitored || []) {
    if (!m.adsetId) continue;

    const maxPrice = toNumber(m.maxPrice);
    const maxCpm = toNumber(m.maxCpm);
    const maxCpc = toNumber(m.maxCpc);

    // Nhóm có ngưỡng riêng khác ngưỡng chung → user đã tự đặt.
    const isCustom =
      (gPrice > 0 && maxPrice > 0 && maxPrice !== gPrice) ||
      (gCpm > 0 && maxCpm > 0 && maxCpm !== gCpm) ||
      (gCpc > 0 && maxCpc > 0 && maxCpc !== gCpc);

    const patch = {
      adsetName: m.name || "",
      accountId: m.accountId || "",
      maxSpend: toNumber(m.maxSpend),
      maxPrice,
      maxCpm,
      maxCpc,
      updatedAt: new Date(),
    };
    if (isCustom) patch.__custom = true;
    else patch.__custom = false;

    await CampAdsetConfig.findOneAndUpdate(
      { ownerKey, adsetId: m.adsetId },
      {
        $set: patch,
        $setOnInsert: { ownerKey, adsetId: m.adsetId },
      },
      { upsert: true, strict: false }
    );
  }
}
