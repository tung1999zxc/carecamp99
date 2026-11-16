/**
 * Chống gọi trùng / vượt rate limit Meta Ads API.
 *
 * Meta Ads API giới hạn:
 *   - MUTATION: 1 lần / 30 giây / ad account  -> lỗi #613
 *   - READ:    theo bậc thang, dễ vượt khi nhiều request song song
 *
 * Ở đây ta dùng 2 khoá:
 *   1. throttleMutation(accountId): đảm bảo giữa 2 mutation cùng ad account
 *      có ít nhất 30s khoảng cách (đúng giới hạn Meta).
 *      -> Lưu trong MongoDB (không phải RAM) vì trên Vercel mỗi lần cron
 *         là 1 instance riêng, RAM không dùng chung được. Lưu RAM chỉ làm
 *         tốc khi chạy local.
 *   2. acquireScanLock(ownerKey): đảm bảo cùng 1 nhân viên không bị quét
 *      song song bởi cron server + tab trình duyệt.
 */

/** Khoá mutation theo ad account (cache RAM để chặn nhanh trong 1 instance). */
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
 * Lấy thời điểm mutation gần nhất của 1 ad account từ MongoDB.
 * Nếu DB không có bảng/không lỗi -> trả 0 (không chặn).
 */
async function lastMutationFromDb(accountId) {
  try {
    const { connectDB } = await import("./db");
    const mongoose = (await import("mongoose")).default;
    await connectDB();
    const col = mongoose.connection.collection("mutation_locks");
    const doc = await col.findOne({ _id: `act_${accountId}` });
    const at = doc?.at ? new Date(doc.at).getTime() : 0;
    return Number.isFinite(at) ? at : 0;
  } catch {
    return 0;
  }
}

/**
 * Ghi lại thời điểm mutation của 1 ad account vào MongoDB.
 */
async function saveMutationToDb(accountId, at) {
  try {
    const { connectDB } = await import("./db");
    const mongoose = (await import("mongoose")).default;
    await connectDB();
    const col = mongoose.connection.collection("mutation_locks");
    await col.updateOne(
      { _id: `act_${accountId}` },
      { $set: { at: new Date(at), accountId: String(accountId) } },
      { upsert: true }
    );
  } catch {
    /* không ghi được thì vẫn dùng khoá RAM */
  }
}

/**
 * Chờ cho tới khi đủ khoảng cách giữa 2 mutation cùng ad account.
 *
 * Dùng khoá RAM trước (nhanh, chặn 2 request song song trong cùng instance),
 * sau đó kiểm tra DB để không vượt rate limit khi chạy trên Vercel (nhiều
 * instance khác nhau).
 *
 * @param {string} accountId  ID tài khoản QC (bỏ trống -> "global")
 */
export async function throttleMutation(accountId) {
  const key = String(accountId || "global");
  const now = Date.now();

  // 1) Khoá RAM — chặn ngay các request song song trong cùng instance.
  const lastRam = g.__careCampMutationLastAt.get(key) || 0;
  const waitRam = lastRam + MUTATION_INTERVAL_MS - now;
  if (waitRam > 0) await sleep(waitRam);

  // 2) Khoá DB — chặn giữa các instance khác nhau (Vercel cron + tab web).
  const lastDb = await lastMutationFromDb(key);
  const waitDb = lastDb + MUTATION_INTERVAL_MS - Date.now();
  if (waitDb > 0) await sleep(waitDb);

  const at = Date.now();
  g.__careCampMutationLastAt.set(key, at);
  await saveMutationToDb(key, at);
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
