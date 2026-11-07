/**
 * Cache in-memory cho dữ liệu adsets của Meta.
 *
 * Nhịp quét là 60 giây (tab Care Camp và Vercel Cron). TTL 50 giây nên hai
 * lượt đó, nếu rơi cùng một process, dùng chung một lần đọc Graph.
 * Bản ghi trong Mongo (metaReads / adsetSnapshot) mới là khoá xuyên process.
 */

export const ADSETS_CACHE_TTL_MS = Number(
  process.env.CARECAMP_ADSETS_CACHE_TTL_MS || 50_000
);

const TTL_MS = ADSETS_CACHE_TTL_MS;

const g = globalThis;
if (!g.__careCampAdsetsCache) g.__careCampAdsetsCache = new Map();

/** key = `${type}|${accountId}` — mỗi tài khoản 1 entry */
function key(type, accountId) {
  return `${type}|${String(accountId).replace(/^act_/i, "")}`;
}

/**
 * @returns {{nodes: Array, accountName: string, currency: string}|null}
 */
export function getCachedAdsets(type, accountId) {
  const k = key(type, accountId);
  const hit = g.__careCampAdsetsCache.get(k);
  if (!hit) return null;
  if (Date.now() - hit.at > TTL_MS) {
    g.__careCampAdsetsCache.delete(k);
    return null;
  }
  return hit.data;
}

export function setCachedAdsets(type, accountId, data) {
  const k = key(type, accountId);
  g.__careCampAdsetsCache.set(k, { at: Date.now(), data });
  if (g.__careCampAdsetsCache.size > 60) {
    const now = Date.now();
    for (const [kk, v] of g.__careCampAdsetsCache) {
      if (now - v.at > TTL_MS) g.__careCampAdsetsCache.delete(kk);
    }
  }
}

/**
 * Xoá cache của 1 tài khoản (dùng sau khi bật/tắt nhóm để lấy trạng thái mới).
 */
export function invalidateAccount(type, accountId) {
  g.__careCampAdsetsCache.delete(key(type, accountId));
}

/**
 * Tìm 1 adset trong cache (đã chuẩn hoá sang shape của fetchAdItems).
 * @returns {object|null}
 */
export function getAdsetFromCache(type, accountId, adsetId) {
  const data = getCachedAdsets(type, accountId);
  if (!data || !data.items) return null;
  const found = data.items.find((it) => String(it.id) === String(adsetId));
  return found ? found : null;
}

export function clearAdsetsCache() {
  g.__careCampAdsetsCache.clear();
}

/* ------------------------------------------------------------------ *
 *  Cache danh sách tài khoản QC (me/adaccounts)
 * ------------------------------------------------------------------ */

const ACCOUNTS_TTL_MS = Number(
  process.env.CARECAMP_ACCOUNTS_CACHE_TTL_MS || 60_000
);

if (!g.__careCampAccountsCache) g.__careCampAccountsCache = new Map();

/**
 * Lấy danh sách tài khoản QC mà token có quyền (cache 60s).
 * `me/adaccounts` bị gọi ở cả /facebook/status?mode=accounts và /token-check
 * -> cache giúp không gọi trùng.
 */
export function getCachedAdAccounts(token) {
  const key = `adaccounts|${String(token).slice(-12)}`;
  const hit = g.__careCampAccountsCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > ACCOUNTS_TTL_MS) {
    g.__careCampAccountsCache.delete(key);
    return null;
  }
  return hit.data;
}

export function setCachedAdAccounts(token, data) {
  const key = `adaccounts|${String(token).slice(-12)}`;
  g.__careCampAccountsCache.set(key, { at: Date.now(), data });
  if (g.__careCampAccountsCache.size > 30) {
    const now = Date.now();
    for (const [k, v] of g.__careCampAccountsCache) {
      if (now - v.at > ACCOUNTS_TTL_MS) g.__careCampAccountsCache.delete(k);
    }
  }
}
