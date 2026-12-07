/**
 * JOB QUEUE — webhook fast-path + worker xử lý nền
 * ==================================================================
 *
 * VẤN ĐỀ:
 *   Meta webhook có timeout ~20s. Hiện tại webhook làm TOÀN BỘ pipeline
 *   đồng bộ: ghi DB → gọi LLM (2-8s) → gửi tin qua Meta (1-3s) → OCR ảnh.
 *
 *   Khi nhiều tin đến cùng lúc (giờ cao điểm), request vượt 20s → Meta
 *   retry → chạy lại pipeline → TỐN GẤP ĐÔI LLM + gửi tin trùng.
 *   Với 100k user, đây là nguồn lãng phí lớn nhất.
 *
 * GIẢI PHÁP:
 *   1. Webhook: ghi DB + enqueue job + trả 200 cho Meta NGAY (<500ms).
 *   2. Worker: lấy job từ hàng đợi, chạy pipeline auto-reply nền.
 *
 *   Job lưu trong MongoDB (`chatbot_jobs`) — bền vững qua restart, có TTL
 *   tự dọn. Redis hàng đợi dùng cho thông báo tức thì (nếu có).
 *
 *   Worker chạy theo 2 cách:
 *     - Cron Vercel (`/api/chatbot/worker`) — an toàn cho serverless
 *     - Tiến trình node dài hạn (khi tự host) — xử lý tức thì
 */

import { connectDB } from "./db";
import { ChatbotJob } from "./models";
import { enqueueJob, dequeueJob, redisBackend } from "./redis";

/** Tên hàng đợi Redis (nếu có). */
const QUEUE_NAME = "chatbot:jobs";

/**
 * Đẩy 1 job auto-reply vào hàng đợi.
 *
 * @param {object} opt
 * @param {string} opt.ownerKey
 * @param {string} opt.pageId
 * @param {string} opt.conversationId
 * @param {string} opt.msgId
 * @returns {Promise<{ok:boolean, jobId?:string, reason?:string}>}
 */
export async function enqueueAutoReply(opt) {
  const { ownerKey, pageId, conversationId, msgId } = opt;
  if (!ownerKey || !msgId) return { ok: false, reason: "missing_fields" };

  await connectDB();
  try {
    const job = await ChatbotJob.create({
      ownerKey: String(ownerKey),
      type: "auto_reply",
      pageId: String(pageId || ""),
      conversationId: String(conversationId || ""),
      msgId: String(msgId),
      status: "queued",
      runAt: new Date(),
      maxAttempts: 3,
    });

    // Đẩy thêm vào Redis để worker nền lấy được ngay (nếu có Redis).
    if (redisBackend() !== "memory") {
      await enqueueJob(QUEUE_NAME, {
        jobId: String(job._id),
        ownerKey: String(ownerKey),
        pageId: String(pageId || ""),
        conversationId: String(conversationId || ""),
        msgId: String(msgId),
      });
    }

    return { ok: true, jobId: String(job._id) };
  } catch (e) {
    // Trùng msgId (đã enqueue) -> coi như OK, không tạo job mới.
    if (e?.code === 11000) {
      return { ok: true, reason: "duplicate" };
    }
    console.warn("[job] enqueueAutoReply lỗi:", e?.message);
    return { ok: false, reason: e?.message || "enqueue_failed" };
  }
}

/**
 * Lấy N job đến hạn từ MongoDB (fallback khi không có Redis).
 *
 * Dùng `findOneAndUpdate` với trạng thái → chuyển "running" để không
 * worker nào khác lấy trùng (atomic).
 *
 * @param {number} limit
 * @returns {Promise<Array<object>>}
 */
export async function claimJobs(limit = 10) {
  await connectDB();
  const max = Math.min(Number(limit) || 10, 100);
  const jobs = [];
  try {
    for (let i = 0; i < max; i++) {
      const job = await ChatbotJob.findOneAndUpdate(
        {
          status: "queued",
          runAt: { $lte: new Date() },
        },
        {
          $set: { status: "running", startedAt: new Date() },
          $inc: { attempts: 1 },
        },
        { sort: { runAt: 1 }, new: true }
      ).lean();

      if (!job) break;
      jobs.push(job);
    }
  } catch (e) {
    console.warn("[job] claimJobs lỗi:", e?.message);
  }
  return jobs;
}

/**
 * Xử lý 1 job auto-reply.
 *
 * @param {object} job
 * @returns {Promise<{ok:boolean, reason?:string}>}
 */
export async function processAutoReplyJob(job) {
  const { dispatchAutoReply } = await import("./autoReply");

  try {
    const result = await dispatchAutoReply({
      ownerKey: job.ownerKey,
      pageId: job.pageId,
      conversationId: job.conversationId,
      msgId: job.msgId,
    });

    await connectDB();
    await ChatbotJob.updateOne(
      { _id: job._id },
      {
        $set: {
          status: result?.ok ? "done" : "failed",
          finishedAt: new Date(),
          lastError: String(result?.reason || "").slice(0, 500),
        },
      }
    );
    return result;
  } catch (e) {
    console.error("[job] processAutoReplyJob lỗi:", e?.message);

    await connectDB();
    const attempts = Number(job.attempts || 0);
    const maxAttempts = Number(job.maxAttempts || 3);
    const canRetry = attempts < maxAttempts;

    await ChatbotJob.updateOne(
      { _id: job._id },
      {
        $set: {
          status: canRetry ? "queued" : "failed",
          runAt: canRetry ? new Date(Date.now() + 60_000) : new Date(),
          finishedAt: canRetry ? null : new Date(),
          lastError: String(e?.message || e).slice(0, 500),
        },
      }
    );
    return { ok: false, reason: e?.message || "error" };
  }
}

/**
 * Chạy 1 vòng worker: lấy job và xử lý.
 *
 * @param {number} limit
 * @returns {Promise<{processed:number, failed:number}>}
 */
export async function runWorkerOnce(limit = 10) {
  const stats = { processed: 0, failed: 0, claimed: 0 };

  // 1. Ưu tiên job từ Redis (nhanh, realtime).
  if (redisBackend() !== "memory") {
    try {
      for (let i = 0; i < Math.min(limit, 20); i++) {
        const raw = await dequeueJob(QUEUE_NAME);
        if (!raw) break;
        const job = await ChatbotJob.findById(raw.jobId).lean();
        if (!job) continue;
        const r = await processAutoReplyJob(job);
        if (r?.ok) stats.processed += 1;
        else stats.failed += 1;
        stats.claimed += 1;
      }
    } catch (e) {
      console.warn("[job] Redis dequeue lỗi:", e?.message);
    }
  }

  // 2. Lấy thêm job từ MongoDB (đảm bảo không bỏ sót khi Redis lỗi).
  const jobs = await claimJobs(limit);
  for (const job of jobs) {
    const r = await processAutoReplyJob(job);
    if (r?.ok) stats.processed += 1;
    else stats.failed += 1;
    stats.claimed += 1;
  }

  return stats;
}

/**
 * Đẩy lại job đang "running" quá lâu (crash giữa chừng) về "queued".
 *
 * @param {number} olderThanSec
 */
export async function requeueStaleJobs(olderThanSec = 600) {
  await connectDB();
  try {
    const cutoff = new Date(Date.now() - olderThanSec * 1000);
    const res = await ChatbotJob.updateMany(
      { status: "running", startedAt: { $lt: cutoff } },
      { $set: { status: "queued", runAt: new Date() } }
    );
    if (res?.modifiedCount) {
      console.log(`[job] Đã trả lại ${res.modifiedCount} job bị kẹt về queued.`);
    }
    return res?.modifiedCount || 0;
  } catch (e) {
    console.warn("[job] requeueStaleJobs lỗi:", e?.message);
    return 0;
  }
}

/**
 * Thống kê hàng đợi (cho UI debug).
 */
export async function queueStats() {
  await connectDB();
  try {
    const [queued, running, done, failed] = await Promise.all([
      ChatbotJob.countDocuments({ status: "queued" }),
      ChatbotJob.countDocuments({ status: "running" }),
      ChatbotJob.countDocuments({ status: "done" }),
      ChatbotJob.countDocuments({ status: "failed" }),
    ]);
    return { queued, running, done, failed, backend: redisBackend() };
  } catch {
    return { queued: 0, running: 0, done: 0, failed: 0, backend: redisBackend() };
  }
}
