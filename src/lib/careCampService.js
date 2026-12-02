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

export const DEFAULTS = {
  maxSpend: 10000,
  maxPrice: 12000,
  maxCpm: 50000,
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
    useCpl: !!s?.useCpl,
    useCpc: !!s?.useCpc,
    pauseCampaignToo: !!s?.pauseCampaignToo,
    running: !!s?.isRunning,
    monitored: Array.isArray(s?.monitored) ? s.monitored : [],
    autoPaused: Array.isArray(s?.autoPaused) ? s.autoPaused : [],
    prevResults: s?.prevResults || {},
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
  ["maxSpend", "maxPrice", "maxCpm"].forEach((k) => {
    if (patch[k] !== undefined && patch[k] !== null && patch[k] !== "")
      sPatch[k] = toNumber(patch[k]);
  });
  ["useCpl", "useCpc", "pauseCampaignToo"].forEach((k) => {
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
    }));
  if (patch.prevResults !== undefined) sPatch.prevResults = patch.prevResults;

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

/** CPC > CPL > CPR (giống extension) */
export function pickResult(metrics, useCpl, useCpc, optimizationGoal = "") {
  if (useCpc && metrics.inlineLinkClicks > 0)
    return { count: metrics.inlineLinkClicks, type: "cpc", label: "CPC (Click Link)" };
  if (useCpl && metrics.conversations > 0)
    return { count: metrics.conversations, type: "cpl", label: "CPL (Hội thoại)" };
  if (metrics.conversations > 0)
    return { count: metrics.conversations, type: "cpr", label: "CPR (Hội thoại)" };
  if (optimizationGoal === "LINK_CLICKS" && metrics.inlineLinkClicks > 0)
    return { count: metrics.inlineLinkClicks, type: "cpc", label: "CPC (Click Link)" };
  return { count: 0, type: "cpr", label: "Hội thoại" };
}

/**
 * Đánh giá nhóm có vượt ngưỡng hay không.
 * Dùng chung cho cả "tắt" và "bật lại" để 2 chiều luôn khớp nhau.
 */
export function evaluateThresholds(metrics, limits, opts = {}) {
  const { useCpl = false, useCpc = false, optimizationGoal = "" } = opts;
  const limitSpend = toNumber(limits.maxSpend);
  const limitPrice = toNumber(limits.maxPrice);
  const limitCpm = toNumber(limits.maxCpm);

  const result = pickResult(metrics, useCpl, useCpc, optimizationGoal);
  const price = result.count > 0 ? Math.round(metrics.spend / result.count) : 0;
  const cpc =
    metrics.inlineLinkClicks > 0
      ? Math.round(metrics.spend / metrics.inlineLinkClicks)
      : 0;

  const priceBreached = result.count === 0 || price > limitPrice;
  const cpcBreached = useCpc
    ? metrics.inlineLinkClicks === 0 || cpc > limitPrice
    : priceBreached;

  const breached =
    metrics.spend > limitSpend &&
    (useCpc ? cpcBreached : priceBreached) &&
    metrics.cpm > limitCpm;

  return { result, price, cpc, breached, limitSpend, limitPrice, limitCpm };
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
      : "id,name,status,effective_status,optimization_goal,daily_budget,lifetime_budget,start_time,stop_time,campaign{id,name},insights.date_preset(today){spend,impressions,reach,cpm,clicks,inline_link_clicks,actions}";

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
          { field: "effective_status", operator: "IN", value: ["ACTIVE"] },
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
          accountId,
          accountName,
          metrics,
          delivering: metrics.spend > 0 || metrics.impressions > 0,
        };
      });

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
function toAdsetView(node) {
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
    },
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
    "name,status,effective_status,optimization_goal,campaign{id,name},insights.date_preset(today){spend,impressions,reach,cpm,clicks,inline_link_clicks,actions}"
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
        "id,name,status,effective_status,optimization_goal,campaign{id,name},insights.date_preset(today){spend,impressions,reach,cpm,clicks,inline_link_clicks,actions}"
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
 * Quét các nhóm đã bị tắt tự động.
 *
 * Facebook cập nhật chỉ số chậm hơn bình thường nên nhiều khi nhóm bị tắt
 * sớm khi chưa thực sự vượt ngưỡng. Lần quét sau, nếu chỉ số đã cập nhật
 * và nhóm KHÔNG còn vượt ngưỡng -> bật lại nhóm.
 */
export async function autoResumeEmployee(settings, { force = false } = {}) {
  const actions = [];
  // Đọc danh sách MỚI NHẤT từ DB vì autoPauseEmployee có thể vừa thêm
  // nhóm mới bị tắt trong cùng lượt quét.
  await connectDB();
  const doc = await CampSettings.findOne({ ownerKey: settings.ownerKey })
    .select("autoPaused prevResults")
    .lean();
  const paused = Array.isArray(doc?.autoPaused)
    ? doc.autoPaused.map((p) => ({ ...p }))
    : [];
  if (!paused.length) return { actions, autoPaused: paused };
  // Số KQ lần quét trước (dùng để nâng ngưỡng khi bật lại).
  const prevResults = doc?.prevResults || settings.prevResults || {};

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

  const useCpl = settings.useCpl;
  const useCpc = settings.useCpc;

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

    const metrics = extractMetrics(adset);
    const limits = {
      maxSpend:
        toNumber(p.maxSpend) > 0 ? toNumber(p.maxSpend) : settings.maxSpend,
      maxPrice:
        toNumber(p.maxPrice) > 0 ? toNumber(p.maxPrice) : settings.maxPrice,
      maxCpm: toNumber(p.maxCpm) > 0 ? toNumber(p.maxCpm) : settings.maxCpm,
    };

    /* ---- Tự nâng ngưỡng tiêu giống lúc nhóm còn chạy ----
     * maxSpend mới = maxSpend cũ + maxPrice × (số KQ mới − số KQ lúc vừa tắt)
     *
     * Mốc so sánh là số KQ tại thời điểm nhóm bị tắt (lưu trong `p.result`),
     * nên nhóm bật lại được nâng ngưỡng đúng như lúc nó còn đang chạy.
     */
    let currentMaxSpend = limits.maxSpend;
    let raiseDiff = 0;
    // Số KQ hiện tại (tính trước để so sánh với mốc lúc tắt).
    const currentResult = pickResult(
      metrics,
      useCpl,
      useCpc,
      adset.optimization_goal
    );
    const baseline =
      p.result !== undefined && p.result !== null
        ? Number(p.result)
        : prevResults[adsetId] !== undefined &&
            prevResults[adsetId] !== null
          ? Number(prevResults[adsetId])
          : null;
    if (baseline !== null && currentResult.count > baseline) {
      raiseDiff = currentResult.count - baseline;
      currentMaxSpend = limits.maxSpend + limits.maxPrice * raiseDiff;
    }

    const { result, price, cpc, breached } = evaluateThresholds(
      metrics,
      { ...limits, maxSpend: currentMaxSpend },
      {
        useCpl,
        useCpc,
        optimizationGoal: adset.optimization_goal || "",
      }
    );

    // Vẫn còn vượt ngưỡng -> giữ nguyên trạng thái tắt.
    if (breached) {
      remaining.push({
        ...p,
        lastSpend: metrics.spend,
        lastPrice: price,
        lastCpm: metrics.cpm,
        lastCheckedAt: new Date().toISOString(),
      });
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

      const label = useCpc ? "CPC" : useCpl ? "CPL" : "CPR";
      const priceDisplay = useCpc ? `${fmtVnd(cpc)}đ` : `${fmtVnd(price)}đ`;
      const raiseLine =
        raiseDiff > 0
          ? ` — nâng ngưỡng tiêu ${fmtVnd(limits.maxSpend)}đ → ${fmtVnd(currentMaxSpend)}đ (+${raiseDiff} KQ, ${result.label})`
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
        resultLabel: result.label,
        message: `ĐÃ BẬT LẠI nhóm "${adset.name || p.name}" — chỉ số đã cập nhật và không còn vượt ngưỡng (${label}: ${priceDisplay}, CPM: ${fmtVnd(metrics.cpm)}đ)${raiseLine}`,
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
            message: `Nâng ngưỡng tiêu ${fmtVnd(limits.maxSpend)}đ → ${fmtVnd(currentMaxSpend)}đ (+${raiseDiff} KQ, ${result.label})`,
          });
        } catch (e) {
          console.error("Lỗi ghi log nâng ngưỡng khi bật lại:", e);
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
              },
            ];
        await CampSettings.updateOne(
          { ownerKey: settings.ownerKey },
          {
            $set: {
              monitored: nextMonitored,
              // Số KQ mới nhất -> lần quét sau nâng tiếp từ đây.
              prevResults: { ...prevResults, [adsetId]: result.count },
            },
          }
        );
      } catch (e) {
        console.error("Lỗi đưa nhóm đã bật lại vào danh sách giám sát:", e);
      }

      try {
        const tk = await accountLabel(tokenFor(p.accountId), p.accountId);
        await notifyTelegram(
          settings,
          `♻️ <b>TỰ ĐỘNG BẬT LẠI NHÓM</b> ♻️\n- TK: ${tk}\n- Nhóm: ${adset.name || p.name}\n- Đã tiêu: ${fmtVnd(metrics.spend)} đ\n- ${label}: ${priceDisplay} (Ngưỡng: ${fmtVnd(limits.maxPrice)} đ)\n- CPM: ${fmtVnd(metrics.cpm)} đ\n- Ngưỡng tiêu: ${fmtVnd(limits.maxSpend)} đ → <b>${fmtVnd(currentMaxSpend)} đ</b>${
            raiseDiff > 0 ? ` (+${raiseDiff} KQ)` : ""
          }\n- Lý do: Chỉ số Facebook đã cập nhật, nhóm không còn vượt ngưỡng`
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

/* ------------------------------------------------------------------ *
 *  Tự động tắt + nâng ngưỡng cho 1 nhân viên
 * ------------------------------------------------------------------ */
export async function autoPauseEmployee(settings) {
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

  const useCpl = settings.useCpl;
  const useCpc = settings.useCpc;
  const pauseCampaignToo = settings.pauseCampaignToo;

  const stillMonitored = [];
  const nextResults = {};
  const live = new Map();
  // Nhóm đã bị tắt tự động -> giữ lại để quét bật lại khi FB cập nhật chỉ số.
  // Đọc từ DB để không mất các nhóm đã lưu từ lượt quét trước.
  let autoPaused = [];
  let basePrevResults = settings.prevResults || {};
  try {
    await connectDB();
    const doc = await CampSettings.findOne({ ownerKey: settings.ownerKey })
      .select("autoPaused prevResults")
      .lean();
    autoPaused = Array.isArray(doc?.autoPaused)
      ? doc.autoPaused.map((p) => ({ ...p }))
      : [];
    // Đọc số KQ lần trước từ DB để không ghi đè bản cập nhật mới nhất.
    if (doc?.prevResults) basePrevResults = doc.prevResults;
  } catch {
    autoPaused = [];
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

  for (const m of monitored) {
    const adsetId = String(m.adsetId || "");
    if (!adsetId) continue;

    const limitSpend = toNumber(m.maxSpend) > 0 ? toNumber(m.maxSpend) : settings.maxSpend;
    const limitPrice = toNumber(m.maxPrice) > 0 ? toNumber(m.maxPrice) : settings.maxPrice;
    const limitCpm = toNumber(m.maxCpm) > 0 ? toNumber(m.maxCpm) : settings.maxCpm;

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

    const metrics = extractMetrics(adset);
    const result = pickResult(metrics, useCpl, useCpc, adset.optimization_goal);
    const price = result.count > 0 ? Math.round(metrics.spend / result.count) : 0;
    const cpc =
      metrics.inlineLinkClicks > 0
        ? Math.round(metrics.spend / metrics.inlineLinkClicks)
        : 0;

    /* ---- Tự nâng ngưỡng tiêu: maxSpend mới = maxSpend cũ + maxPrice × số KQ tăng ---- */
    const prev = basePrevResults?.[adsetId];
    let currentMaxSpend = limitSpend;
    nextResults[adsetId] = result.count;

    if (prev !== undefined && result.count > prev) {
      const diff = result.count - prev;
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
      });

      // Gửi cảnh báo Telegram cho nhân viên (nếu có cấu hình)
      try {
        const tk = await accountLabel(tokenFor(m.accountId), m.accountId);
        await notifyTelegram(
          settings,
          `🚀 <b>NÂNG NGƯỠNG TỰ ĐỘNG (${result.label})</b> 🚀\n- TK: ${tk}\n- Nhóm: ${adset.name || m.name}\n- Số KQ mới: ${result.count} (+${diff})\n- Ngưỡng tiêu cũ: ${fmtVnd(limitSpend)}đ\n- Ngưỡng tiêu MỚI: <b>${fmtVnd(currentMaxSpend)}đ</b>`
        );
      } catch {
        /* bỏ qua lỗi Telegram */
      }
    }

    /* ---- Điều kiện tắt: tiêu > X VÀ giá > Y VÀ CPM > Z ---- */
    const priceBreached = result.count === 0 || price > limitPrice;
    const cpcBreached = useCpc
      ? metrics.inlineLinkClicks === 0 || cpc > limitPrice
      : priceBreached;

    if (
      metrics.spend > currentMaxSpend &&
      (useCpc ? cpcBreached : priceBreached) &&
      metrics.cpm > limitCpm
    ) {
      const reason = useCpc
        ? metrics.inlineLinkClicks === 0
          ? "Không có click link"
          : `CPC ${fmtVnd(cpc)}đ > ${fmtVnd(limitPrice)}đ`
        : result.count === 0
          ? "Không có kết quả (hội thoại/click)"
          : `Giá ${fmtVnd(price)}đ > ${fmtVnd(limitPrice)}đ`;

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
            meta: { spend: metrics.spend, price, cpm: metrics.cpm, reason },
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
            reason,
            pausedAt: new Date().toISOString(),
            spend: metrics.spend,
            price,
            cpm: metrics.cpm,
            result: result.count,
            resultLabel: result.label,
            campaignPaused,
          });

          // Gửi cảnh báo Telegram cho nhân viên (nếu có cấu hình)
          try {
            const priceLabel = useCpc ? "CPC" : useCpl ? "CPL" : "CPR";
            const priceDisplay = useCpc
              ? `${fmtVnd(cpc)}đ`
              : `${fmtVnd(price)}đ`;
            const tk = await accountLabel(tokenFor(m.accountId), m.accountId);
            const campLine = campaignPaused
              ? `\n- Đã tắt luôn chiến dịch: ${adset.campaign?.name || adset.campaign?.id}`
              : "";
            await notifyTelegram(
              settings,
              `✂️ <b>TỰ ĐỘNG TẮT NHÓM (${priceLabel})</b> ✂️\n- TK: ${tk}\n- Nhóm: ${adset.name || m.name}\n- Đã tiêu: ${fmtVnd(metrics.spend)} đ\n- Click Link: ${metrics.inlineLinkClicks}\n- Hội thoại / KQ: ${result.count}\n- Giá: ${priceDisplay} (Ngưỡng ${priceLabel}: ${fmtVnd(limitPrice)} đ)\n- CPM: ${fmtVnd(metrics.cpm)} đ\n- Lý do: ${reason}${campLine}`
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
    });
  }

  // Lưu lại ngưỡng đã nâng + số KQ mới nhất + danh sách nhóm đã tắt tự động
  await CampSettings.updateOne(
    { ownerKey: settings.ownerKey },
    {
      $set: {
        monitored: stillMonitored,
        autoPaused,
        prevResults: { ...basePrevResults, ...nextResults },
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
 */
export async function scanEmployee(settings, { force = false, accountIds = [] } = {}) {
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

export async function syncAdsetConfigs(ownerKey, monitored) {
  await connectDB();
  for (const m of monitored || []) {
    if (!m.adsetId) continue;
    await CampAdsetConfig.findOneAndUpdate(
      { ownerKey, adsetId: m.adsetId },
      {
        $set: {
          adsetName: m.name || "",
          accountId: m.accountId || "",
          maxSpend: toNumber(m.maxSpend),
          maxPrice: toNumber(m.maxPrice),
          maxCpm: toNumber(m.maxCpm),
          updatedAt: new Date(),
        },
        $setOnInsert: { ownerKey, adsetId: m.adsetId },
      },
      { upsert: true }
    );
  }
}
