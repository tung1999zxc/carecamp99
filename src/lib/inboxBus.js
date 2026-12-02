import { EventEmitter } from "events";

/**
 * Bus sự kiện nội bộ — dùng để đẩy tin nhắn mới từ webhook xuống
 * các client đang mở SSE.
 *
 * ⚠️ Phải nằm trên `globalThis` vì mỗi request của Next.js có thể chạy ở
 * module scope riêng (dev HMR / serverless). Dùng biến module-level sẽ tạo
 * nhiều EventEmitter khác nhau → sự kiện không tới nơi.
 *
 * ⚠️ Giới hạn: trên Vercel Serverless, mỗi instance là container riêng,
 * không chia sẻ memory → webhook ghi vào instance A thì client SSE nối vào
 * instance B sẽ KHÔNG nhận được event. Vì vậy client luôn có sẵn polling
 * fallback (xem InboxMerged.js).
 */
const g = globalThis;

if (!g.__inboxBus) {
  g.__inboxBus = new EventEmitter();
  // Nhiều tab trình duyệt có thể cùng mở stream.
  g.__inboxBus.setMaxListeners(1000);
}

/** Phát sự kiện tin nhắn mới. */
export function emitInboxEvent(payload) {
  try {
    g.__inboxBus.emit("message", payload);
  } catch (e) {
    console.error("[inboxBus] emit lỗi:", e?.message);
  }
}

/**
 * Đăng ký lắng nghe. Trả về hàm để hủy đăng ký.
 * @param {(payload: object) => void} handler
 * @returns {() => void}
 */
export function onInboxEvent(handler) {
  g.__inboxBus.on("message", handler);
  return () => {
    try {
      g.__inboxBus.off("message", handler);
    } catch {
      /* ignore */
    }
  };
}
