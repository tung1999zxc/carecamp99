/**
 * Meta (Facebook) Marketing API helpers
 */

import { throttleMutation } from "./metaGuard";
import {
  baseHeaders,
  buildCookieHeader,
  resolveFbCookies,
  GRAPH_VERSION,
  GRAPH_BASE,
} from "./metaFetch";

// Re-export để các file khác import từ "./meta" như trước (không đổi API).
export { GRAPH_VERSION, GRAPH_BASE };
export { baseHeaders, buildCookieHeader, resolveFbCookies };

/**
 * Meta Ads API giới hạn 1 lần MUTATION (bật/tắt/đổi budget) mỗi 30 giây
 * cho mỗi ad account. Nếu gọi vượt sẽ nhận lỗi (#613).
 * => Tự động chờ và thử lại.
 */
const RATE_LIMIT_CODE = 613;
const RATE_LIMIT_WAIT_MS = 31_000;
const MUTATION_MAX_RETRIES = 3;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Lỗi có mã của Meta Graph API (để bắt số error.code). */
export function metaErrorCode(err) {
  return err?.metaError?.code ?? err?.code ?? null;
}

export function normalizeAccountIds(list) {
  if (!list) return [];
  const arr = Array.isArray(list) ? list : String(list).split(/[\n,;\s]+/);
  return [...new Set(arr.map((s) => String(s).trim().replace(/[^\w]/g, "")).filter(Boolean).map((id) => (id.startsWith("act_") ? id : `act_${id}`)))];
}

/**
 * Gọi Graph API — mọi request đều có header chuẩn (User-Agent) và, nếu có,
 * cookie phiên Facebook (bắt buộc với token app1 EAAB…).
 *
 * `opts.cookies` / `opts.ownerKey` cho phép gắn cookie.
 */
async function graphGet(path, token, params = {}, opts = {}) {
  const url = new URL(`${GRAPH_BASE}/${String(path).replace(/^\//, "")}`);
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null) url.searchParams.set(k, v);
  });
  url.searchParams.set("access_token", token);

  let cookieHeader = buildCookieHeader(opts.cookies);
  if (!cookieHeader && opts.ownerKey) {
    cookieHeader = buildCookieHeader(
      await resolveFbCookies(opts.ownerKey, token)
    );
  }

  const res = await fetch(url.toString(), {
    headers: baseHeaders(cookieHeader),
    cache: "no-store",
  });
  const data = await res.json();
  if (data?.error) {
    const err = new Error(data.error.message || "Lỗi Meta API");
    err.metaError = data.error;
    throw err;
  }
  return data;
}

export async function getAccountInfo(accountId, token, opts = {}) {
  const data = await graphGet(
    accountId,
    token,
    {
      fields: "name,balance,currency,account_id",
    },
    opts
  );
  return { id: accountId, name: data.name || accountId, balance: data.balance ?? 0, currency: data.currency };
}

/** Lấy toàn bộ adsets (mặc định đang chạy) kèm insights hôm nay */
export async function fetchAdsets({ accountIds, token, datePreset = "today", status = "ACTIVE", limit = 500, cookies = "", ownerKey = "" }) {
  const results = [];
  const errors = [];

  for (const accountId of accountIds) {
    try {
      const account = await getAccountInfo(accountId, token, { cookies, ownerKey }).catch(() => ({ id: accountId, name: accountId }));

      const filtering = status
        ? JSON.stringify([{ field: "effective_status", operator: "IN", value: [status] }])
        : undefined;

      const fields = [
        "id",
        "name",
        "status",
        "effective_status",
        "optimization_goal",
        "daily_budget",
        "lifetime_budget",
        "campaign{id,name}",
        `insights.date_preset(${datePreset}){spend,actions,clicks,impressions,cpm,cpc,ctr,reach,frequency,inline_link_clicks,link_clicks}`,
      ].join(",");

      let data = await graphGet(
        `${accountId}/adsets`,
        token,
        {
          fields,
          limit,
          filtering,
        },
        { cookies, ownerKey }
      );

      const adsets = data.data || [];
      results.push(...adsets.map((a) => normalizeAdset(a, account)));
    } catch (e) {
      errors.push({ accountId, error: e.message });
    }
  }

  return { adsets: results, errors };
}

export function getResultCount(insights, optimizationGoal) {
  if (!insights?.actions) return 0;
  const mess = insights.actions.find((a) => a.action_type.includes("messaging_conversation_started"));
  if (mess) return parseInt(mess.value, 10) || 0;
  if (optimizationGoal === "LINK_CLICKS") {
    const link = insights.actions.find((a) => a.action_type === "link_click");
    if (link) return parseInt(link.value, 10) || 0;
  }
  const purchase = insights.actions.find(
    (a) => a.action_type === "purchase" || a.action_type === "omni_purchase"
  );
  if (purchase) return parseInt(purchase.value, 10) || 0;
  const lead = insights.actions.find((a) => a.action_type === "lead");
  if (lead) return parseInt(lead.value, 10) || 0;
  const first = insights.actions.find((a) => a.action_type.includes("onsite_conversion"));
  if (first) return parseInt(first.value, 10) || 0;
  return 0;
}

export function normalizeAdset(adset, account) {
  const ins = adset?.insights?.data?.[0] || {};
  const spend = parseFloat(ins.spend) || 0;
  const results = getResultCount(ins, adset.optimization_goal);
  const clicks = parseInt(ins.inline_link_clicks || ins.link_clicks || 0, 10) || 0;
  const impressions = parseInt(ins.impressions || 0, 10) || 0;
  const cpm = parseFloat(ins.cpm) || 0;
  const cpc = clicks > 0 ? spend / clicks : parseFloat(ins.cpc) || 0;

  return {
    adsetId: adset.id,
    adsetName: adset.name || adset.id,
    accountId: account?.id || "",
    accountName: account?.name || "",
    campaignId: adset.campaign?.id || "",
    campaignName: adset.campaign?.name || "",
    status: adset.status || "",
    effectiveStatus: adset.effective_status || "",
    optimizationGoal: adset.optimization_goal || "",
    dailyBudget: adset.daily_budget ? parseInt(adset.daily_budget, 10) : 0,
    lifetimeBudget: adset.lifetime_budget ? parseInt(adset.lifetime_budget, 10) : 0,
    spend,
    results,
    pricePerResult: results > 0 ? Math.round(spend / results) : 0,
    clicks,
    impressions,
    cpm,
    cpc: Math.round(cpc),
    reach: parseInt(ins.reach || 0, 10) || 0,
    frequency: parseFloat(ins.frequency) || 0,
  };
}

/**
 * Gọi Meta API có kiểm tra lỗi + tự retry khi gặp rate limit (#613).
 * Mọi mutation (bật/tắt) đều đi qua đây.
 *
 * `accountId` (tuỳ chọn): dùng để throttle — đảm bảo 2 mutation cùng ad account
 * cách nhau tối thiểu 30s (đúng giới hạn Ads API của Meta).
 *
 * `opts.cookies` / `opts.ownerKey`: gắn cookie phiên Facebook (bắt buộc với
 * token app1 EAAB…).
 */
async function metaPost(url, body, label, accountId, opts = {}) {
  // Chặn mutation chồng nhau trên cùng ad account TRƯỚC khi gửi
  if (accountId) await throttleMutation(accountId);

  let cookieHeader = buildCookieHeader(opts.cookies);
  if (!cookieHeader && opts.ownerKey) {
    cookieHeader = buildCookieHeader(
      await resolveFbCookies(opts.ownerKey, opts.token || "")
    );
  }
  if (!cookieHeader && opts.token) {
    cookieHeader = buildCookieHeader(await resolveFbCookies("", opts.token));
  }

  const headers = {
    ...baseHeaders(cookieHeader),
    "Content-Type": "application/x-www-form-urlencoded",
  };

  let lastErr = null;
  for (let attempt = 0; attempt <= MUTATION_MAX_RETRIES; attempt++) {
    let data;
    try {
      const res = await fetch(url, {
        method: "POST",
        headers,
        body: body.toString(),
        cache: "no-store",
      });
      data = await res.json();
    } catch (e) {
      lastErr = new Error(e?.message || "Lỗi mạng");
      lastErr.metaError = { code: null };
      if (attempt < MUTATION_MAX_RETRIES) {
        await sleep(2000 * (attempt + 1));
        continue;
      }
      throw lastErr;
    }

    if (!data?.error) return data;

    const err = new Error(data.error.message || `Không thực hiện được ${label}`);
    err.metaError = data.error;
    lastErr = err;

    // Rate limit của Ads API -> chờ 31s rồi thử lại
    if (data.error.code === RATE_LIMIT_CODE && attempt < MUTATION_MAX_RETRIES) {
      await sleep(RATE_LIMIT_WAIT_MS);
      continue;
    }
    throw err;
  }
  throw lastErr || new Error(`Không thực hiện được ${label}`);
}

/** Bật / tắt một nhóm quảng cáo */
export async function setAdsetStatus(adsetId, token, status, accountId, opts = {}) {
  const url = `${GRAPH_BASE}/${adsetId}`;
  const body = new URLSearchParams({ status, access_token: token });
  return metaPost(url, body, "thay đổi trạng thái nhóm", accountId, { ...opts, token });
}

/** Bật / tắt toàn bộ nhóm của một chiến dịch */
export async function setCampaignStatus(campaignId, token, status = "PAUSED", accountId, opts = {}) {
  const url = `${GRAPH_BASE}/${campaignId}`;
  const body = new URLSearchParams({ status, access_token: token });
  return metaPost(url, body, "thay đổi trạng thái chiến dịch", accountId, { ...opts, token });
}

/** Tắt toàn bộ nhóm của một chiến dịch (alias giữ tương thích) */
export async function pauseCampaign(campaignId, token, accountId, opts = {}) {
  return setCampaignStatus(campaignId, token, "PAUSED", accountId, opts);
}

/** Đổi ngân sách ngày của nhóm (dùng cho tự nâng ngưỡng) */
export async function updateDailyBudget(adsetId, token, amount, accountId, opts = {}) {
  const url = `${GRAPH_BASE}/${adsetId}`;
  const body = new URLSearchParams({
    daily_budget: String(Math.round(amount)),
    access_token: token,
  });
  return metaPost(url, body, "cập nhật ngân sách", accountId, { ...opts, token });
}
