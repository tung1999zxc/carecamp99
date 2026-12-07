/**
 * SCHEDULE SERVICE — mốc "đến hạn" cho cron
 * ==================================================================
 * VẤN ĐỀ GIẢI QUYẾT:
 *
 *   Cron hiện tại quét TOÀN BỘ người dùng mỗi lần chạy:
 *     - `/api/care-camp/check`  (chu kỳ 1 phút = 1.440 lần/ngày)
 *     - `/api/chatbot/marketing` (chu kỳ 5 phút = 288 lần/ngày)
 *
 *   Ở 100.000 user: 1.440 × 100.000 = 144 triệu lượt quét/ngày (check)
 *                     288   × 100.000 = 28,8 triệu lượt quét/ngày (marketing)
 *   → MongoDB bị quét tới mức không scale được, cron vượt maxDuration.
 *
 * GIẢI PHÁP:
 *   Mỗi owner có 1 bản ghi `chatbot_schedules` với `nextRunAt`.
 *   Cron chỉ query: `{ type, nextRunAt: { $lte: now } }` (có index).
 *   → Chi phí = SỐ VIỆC THỰC SỰ CẦN LÀM, không phải số user.
 */

import { connectDB } from "./db";
import { ChatbotSchedule } from "./models";
import { acquireLock, releaseLock, redisBackend } from "./redis";

/** Loại việc được theo dõi. */
export const SCHEDULE_TYPES = ["scan", "marketing"];

/**
 * Đảm bảo có bản ghi schedule cho 1 owner + loại việc.
 */
export async function ensureSchedule(ownerKey, type = "marketing", delayMs = 0) {
  await connectDB();
  const key = String(ownerKey || "");
  if (!key) return null;
  try {
    return await ChatbotSchedule.findOneAndUpdate(
      { ownerKey: key, type },
      {
        $setOnInsert: {
          ownerKey: key,
          type,
          nextRunAt: new Date(Date.now() + delayMs),
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
  } catch (e) {
    console.warn("[schedule] ensureSchedule lỗi:", e?.message);
    return null;
  }
}

/**
 * Đặt lại mốc đến hạn sau khi chạy xong.
 */
export async function markScheduleDone(ownerKey, type, nextDelayMs, result = {}) {
  await connectDB();
  const key = String(ownerKey || "");
  if (!key) return;
  try {
    await ChatbotSchedule.updateOne(
      { ownerKey: key, type },
      {
        $set: {
          nextRunAt: new Date(Date.now() + Math.max(1000, nextDelayMs)),
          lastRunAt: new Date(),
          lastResult: result,
        },
        $setOnInsert: { ownerKey: key, type },
      },
      { upsert: true }
    );
  } catch (e) {
    console.warn("[schedule] markScheduleDone lỗi:", e?.message);
  }
}

/**
 * Lấy danh sách việc ĐẾN HẠN.
 */
export async function listDueSchedules(type = "marketing", limit = 500) {
  await connectDB();
  const now = new Date();
  try {
    return await ChatbotSchedule.find({
      type,
      nextRunAt: { $lte: now },
    })
      .sort({ nextRunAt: 1 })
      .limit(Math.min(Number(limit) || 500, 5000))
      .select("ownerKey type nextRunAt lastRunAt lockUntil")
      .lean();
  } catch (e) {
    console.warn("[schedule] listDueSchedules lỗi:", e?.message);
    return [];
  }
}

/**
 * Lấy danh sách owner ĐANG BẬT tính năng.
 *
 * Dùng cho lần chạy đầu tiên (khi hệ thống vừa deploy, chưa có schedule
 * record cho user nào). Sau đó cron dùng `listDueSchedules`.
 */
export async function listOwnersWithFeature(type = "marketing", limit = 500) {
  await connectDB();
  try {
    if (type === "marketing") {
      const { ChatbotConfig } = await import("./models");
      const rows = await ChatbotConfig.find({ marketingEnabled: true })
        .select("ownerKey")
        .limit(Math.min(Number(limit) || 500, 5000))
        .lean();
      return dedupeOwners(rows);
    }
    if (type === "scan") {
      const { CampSettings } = await import("./models");
      const rows = await CampSettings.find({ isRunning: true })
        .select("ownerKey")
        .limit(Math.min(Number(limit) || 500, 5000))
        .lean();
      return dedupeOwners(rows);
    }
  } catch (e) {
    console.warn("[schedule] listOwnersWithFeature lỗi:", e?.message);
  }
  return [];
}

function dedupeOwners(rows) {
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    const key = String(r.ownerKey || "");
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ ownerKey: key });
  }
  return out;
}

/**
 * Cố gắng khoá 1 owner để không chạy trùng khi cron overlap.
 *
 * Ưu tiên Redis (phân tán, 1 round-trip). Nếu không có Redis →
 * dùng trường `lockUntil` trong MongoDB (atomic findOneAndUpdate).
 */
export async function acquireOwnerLock(ownerKey, type, ttlSec = 300) {
  const key = `sched:${type}:${ownerKey}`;

  if (redisBackend() !== "memory") {
    const token = await acquireLock(key, ttlSec);
    // Redis có nhưng đã bị khoá → đang chạy, không cần thử Mongo.
    return token;
  }

  // Fallback: khoá bằng MongoDB (atomic).
  await connectDB();
  const now = new Date();
  const until = new Date(now.getTime() + ttlSec * 1000);
  try {
    const res = await ChatbotSchedule.findOneAndUpdate(
      {
        ownerKey: String(ownerKey),
        type,
        $or: [
          { lockUntil: null },
          { lockUntil: { $exists: false } },
          { lockUntil: { $lt: now } },
        ],
      },
      { $set: { lockUntil: until } },
      { new: true }
    ).lean();
    return res ? `${ownerKey}-${now.getTime()}` : null;
  } catch {
    return null;
  }
}

/** Nhả khoá owner. */
export async function releaseOwnerLock(ownerKey, type, token) {
  if (!token) return;
  const key = `sched:${type}:${ownerKey}`;
  if (redisBackend() !== "memory") {
    await releaseLock(key, token);
    return;
  }
  await connectDB();
  try {
    await ChatbotSchedule.updateOne(
      { ownerKey: String(ownerKey), type },
      { $set: { lockUntil: null } }
    );
  } catch {
    /* ignore */
  }
}

/**
 * Đặt mốc "đến hạn" cho 1 hội thoại (dùng khi có tin khách mới).
 */
export async function scheduleMarketingFor(ownerKey, conversationId, delayMs) {
  await connectDB();
  const key = String(ownerKey || "");
  const cid = String(conversationId || "");
  if (!key || !cid) return;
  try {
    const { InboxConversation } = await import("./models");
    await InboxConversation.updateOne(
      { ownerKey: key, conversationId: cid },
      { $set: { nextMarketingAt: new Date(Date.now() + delayMs) } }
    );
  } catch (e) {
    console.warn("[schedule] scheduleMarketingFor lỗi:", e?.message);
  }
}

/**
 * Lấy danh sách hội thoại ĐẾN HẠN gửi tiếp thị (cho 1 owner).
 */
export async function listDueConversations(ownerKey, limit = 200) {
  await connectDB();
  try {
    const { InboxConversation } = await import("./models");
    // ⭐ Điều kiện dùng RANGE THUẦN (`$lte: now`) — KHÔNG dùng `$ne: null`
    //   và KHÔNG dùng `$gt: null`.
    //
    //   Lý do 1 — `$gt: null` SAI: MongoDB type-bracketing, toán tử so sánh
    //   ($gt/$lt/$lte) chỉ khớp giá trị CÙNG kiểu BSON. `null` không phải
    //   Date → `$gt: null` loại luôn mọi mốc Date → query KHÔNG BAO GIỜ
    //   trả về hội thoại nào (đã kiểm chứng: nReturned = 0).
    //
    //   Lý do 2 — `$ne: null` không dùng index hiệu quả: MongoDB phải scan
    //   cả 2 phía của giá trị → mất lợi thế của range index.
    //
    //   Lý do 3 — range thuần vẫn tự loại hội thoại legacy: field bị thiếu
    //   hoặc = null KHÔNG khớp `$lte: <Date>` (type bracketing) → không
    //   cần `$ne: null`.
    //
    //   → index `{ownerKey, nextMarketingAt}` được dùng đầy đủ
    //     (equality trên ownerKey + range trên nextMarketingAt).
    return await InboxConversation.find({
      ownerKey: String(ownerKey),
      folder: "inbox",
      optedIn: { $ne: false },
      nextMarketingAt: { $lte: new Date() },
    })
      .sort({ nextMarketingAt: 1 })
      .limit(Math.min(Number(limit) || 200, 1000))
      .lean();
  } catch (e) {
    console.warn("[schedule] listDueConversations lỗi:", e?.message);
    return [];
  }
}

/**
 * Backfill `nextMarketingAt` cho hội thoại legacy chưa có mốc (null).
 *
 * ⚠️ BẮT BUỘC sau khi triển khai due-index: hội thoại tạo trước đó có
 *   `nextMarketingAt = null` → query due-index yêu cầu `$lte: now` nên
 *   KHÔNG BAO GIỜ được cron tiếp thị chạm tới → im lặng mất tiếp thị.
 *
 * Chạy 1 lần sau khi deploy (idempotent):
 *   node scripts/migrate-next-marketing.mjs
 *
 * @param {string} ownerKey  - chủ sở hữu (bỏ trống = mọi owner)
 * @returns {number} số hội thoại đã được gán mốc
 */
export async function backfillDueMarketing(ownerKey = "", now = new Date()) {
  await connectDB();
  try {
    const { InboxConversation } = await import("./models");
    // Gán mốc = hiện tại → duyệt due-index ngay lần cron kế tiếp.
    const res = await InboxConversation.updateMany(
      {
        ...(ownerKey ? { ownerKey: String(ownerKey) } : {}),
        folder: "inbox",
        optedIn: { $ne: false },
        nextMarketingAt: null,
      },
      { $set: { nextMarketingAt: now } }
    );
    const n = res?.modifiedCount || 0;
    if (n > 0) {
      console.log(`[schedule] backfillDueMarketing: đã gán mốc cho ${n} hội thoại`);
    }
    return n;
  } catch (e) {
    console.warn("[schedule] backfillDueMarketing lỗi:", e?.message);
    return 0;
  }
}

/**
 * Backfill thông minh: chỉ chạy khi thực sự còn hội thoại legacy.
 *
 * ⚠️ Vì sao cần (rất quan trọng cho 100k user):
 *   `backfillDueMarketing` gọi `updateMany` với filter `nextMarketingAt: null`.
 *   Đây là EQUALITY match (không phải `$ne`) → index `{nextMarketingAt: 1}`
 *   dùng được bình thường, KHÔNG collection scan. Nhưng nó vẫn là 1 lần
 *   ghi O(N) → chỉ nên chạy 1 lần, không chạy ở mỗi cron tick.
 *
 *   → Chỉ gọi backfill khi có bằng chứng là còn dữ liệu legacy:
 *      1. Chạy 1 lần thủ công sau deploy (npm run migrate:next-marketing).
 *      2. Trong runtime: chỉ backfill khi owner CHƯA có schedule marketing
 *         (dấu hiệu hệ thống vừa triển khai lên owner đó).
 */
export async function backfillDueMarketingIfNeeded(ownerKey, now = new Date()) {
  if (!ownerKey) return 0;
  await connectDB();
  try {
    const { ChatbotSchedule } = await import("./models");
    // Owner chưa từng có schedule → hệ thống mới triển khai → cần backfill.
    const sched = await ChatbotSchedule.findOne({
      ownerKey: String(ownerKey),
      type: "marketing",
    }).lean();
    if (sched) return 0; // đã backfill rồi → bỏ qua, khỏi collection scan

    const n = await backfillDueMarketing(ownerKey, now);
    if (n > 0) {
      console.log(
        `[schedule] backfill lần đầu cho owner ${ownerKey}: ${n} hội thoại`
      );
    }
    return n;
  } catch (e) {
    console.warn("[schedule] backfillDueMarketingIfNeeded lỗi:", e?.message);
    return 0;
  }
}
