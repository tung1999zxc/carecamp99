/**
 * Bus sự kiện nội bộ — đẩy tin nhắn mới từ webhook xuống client SSE.
 *
 * ⚠️ VỀ SAO CẦN REDIS?
 *   Bus cũ dùng `EventEmitter` in-memory (globalThis) → trên Vercel
 *   Serverless mỗi request là 1 container RIÊNG:
 *     - Webhook ghi tin vào container A → emit event
 *     - Client SSE nối vào container B → KHÔNG nhận được event
 *   => SSE chết, buộc phải polling 5s (tốn 28,8 triệu invocation/ngày
 *      ở 100k user).
 *
 *   Nay bus dùng Redis pub/sub → event đi được giữa các instance:
 *     - VPS tự host  → ioredis pub/sub native (nhanh, ổn định)
 *     - Vercel        → @upstash/realtime (WebSocket)
 *
 * Vẫn giữ fallback in-memory để dev local không cần Redis vẫn chạy được.
 */

import { publishEvent, subscribeEvent, supportsPubSub, redisBackend } from "./redis";
import { emitLocal } from "./redis";

const g = globalThis;

if (!g.__inboxBus) {
  g.__inboxBus = {
    /** true nếu đã dùng backend phân tán (Redis) */
    distributed: false,
    /** handler nội bộ (fallback in-memory) */
    handlers: new Set(),
    /** số lần phát event */
    published: 0,
  };
}

/** Channel pub/sub — gom theo owner để giảm rác. */
const channelOf = (ownerKey) => `inbox:${ownerKey || "global"}`;

/**
 * Phát sự kiện tin nhắn mới.
 *
 * @param {object} payload
 * @returns {Promise<boolean>} true nếu đã phát qua Redis
 */
export async function emitInboxEvent(payload) {
  const bus = g.__inboxBus;
  bus.published += 1;

  // 1. Redis pub/sub (phân tán — hoạt động trên Vercel/VPS)
  if (supportsPubSub()) {
    try {
      const ok = await publishEvent(channelOf(payload?.ownerKey), payload);
      if (ok) {
        bus.distributed = true;
        // Vẫn gọi local để trường hợp cùng instance vẫn nhận ngay
        // (tránh chờ vòng round-trip qua Redis).
        emitLocal(channelOf(payload?.ownerKey), payload);
        for (const h of bus.handlers) {
          try {
            h(payload);
          } catch {
            /* ignore */
          }
        }
        return true;
      }
    } catch (e) {
      console.error("[inboxBus] emit lỗi:", e?.message);
    }
  }

  // 2. Fallback in-memory (chỉ 1 instance — dev local)
  emitLocal(channelOf(payload?.ownerKey), payload);
  for (const h of bus.handlers) {
    try {
      h(payload);
    } catch {
      /* ignore */
    }
  }
  return false;
}

/**
 * Đăng ký lắng nghe.
 *
 * @param {(payload: object) => void} handler
 * @param {string} ownerKey  chỉ nhận event của owner này (rỗng = tất cả)
 * @returns {Promise<() => void>} hàm huỷ đăng ký
 */
export async function onInboxEvent(handler, ownerKey = "") {
  const bus = g.__inboxBus;
  const channel = channelOf(ownerKey);

  const wrapped = (payload) => {
    if (ownerKey && payload?.ownerKey && payload.ownerKey !== ownerKey) return;
    handler(payload);
  };

  bus.handlers.add(wrapped);

  let unsubscribe = null;
  if (supportsPubSub()) {
    try {
      unsubscribe = await subscribeEvent(channel, (payload) => {
        wrapped(payload);
      });
      bus.distributed = true;
    } catch (e) {
      console.error("[inboxBus] subscribe lỗi:", e?.message);
    }
  }

  return () => {
    bus.handlers.delete(wrapped);
    try {
      unsubscribe?.();
    } catch {
      /* ignore */
    }
  };
}

/** Thông tin bus (debug). */
export function inboxBusInfo() {
  const bus = g.__inboxBus;
  return {
    backend: redisBackend(),
    distributed: bus.distributed,
    handlers: bus.handlers.size,
    published: bus.published,
  };
}
