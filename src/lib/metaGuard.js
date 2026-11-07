/**
 * Chống gọi trùng / vượt rate limit Meta Ads API.
 *
 * Meta Ads API giới hạn:
 *   - MUTATION: 1 lần / 30 giây / ad account  -> lỗi #613
 *   - READ:    theo bậc thang, dễ vượt khi nhiều request song song
 *
 * Ở đây ta dùng 2 khoá in-process:
 *   1. throttleMutation(accountId): đảm bảo giữa 2 mutation cùng ad account
 *      có ít nhất 30s khoảng cách (đúng giới hạn Meta).
 *   2. acquireScanLock(ownerKey): đảm bảo cùng 1 nhân viên không bị quét
 *      song song bởi cron server + tab trình duyệt.
 */

/** Khoá mutation theo ad account (dùng chung cho cả app web). */
const mutationLastAt = new Map();

/** Khoá quét theo ownerKey. */
const scanLocks = new Set();

/** Lưu vào global để không bị mất khi Next.js hot-reload module. */
const g = globalThis;
if (!g.__careCampMutationLastAt) g.__careCampMutationLastAt = mutationLastAt;
if (!g.__careCampScanLocks) g.__careCampScanLocks = scanLocks;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Meta cho phép 1 mutation / 30s. Dùng 31s cho chắc. */
export const MUTATION_INTERVAL_MS = 31_000;

/**
 * Chờ cho tới khi đủ khoảng cách giữa 2 mutation cùng ad account.
 * @param {string} accountId  ID tài khoản QC (bỏ trống -> "global")
 */
export async function throttleMutation(accountId) {
  const key = String(accountId || "global");
  const last = g.__careCampMutationLastAt.get(key) || 0;
  const wait = last + MUTATION_INTERVAL_MS - Date.now();
  if (wait > 0) {
    await sleep(wait);
  }
  g.__careCampMutationLastAt.set(key, Date.now());
}

/** Xem thời điểm mutation gần nhất (debug). */
export function getLastMutationAt(accountId) {
  return g.__careCampMutationLastAt.get(String(accountId || "global")) || 0;
}

/**
 * Thử giành khoá quét cho 1 nhân viên.
 * @returns {boolean} true nếu giành được (người gọi phải release), false nếu đang có người khác quét
 */
export function acquireScanLock(ownerKey) {
  const key = String(ownerKey || "global");
  if (g.__careCampScanLocks.has(key)) return false;
  g.__careCampScanLocks.add(key);
  return true;
}

/** Nhả khoá quét. */
export function releaseScanLock(ownerKey) {
  g.__careCampScanLocks.delete(String(ownerKey || "global"));
}
