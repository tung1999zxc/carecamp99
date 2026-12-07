import { getUserFromRequest } from "@/lib/auth";
import { getOwnerContext } from "@/lib/carecamp";
import { onInboxEvent } from "@/lib/inboxBus";
import { redisBackend, supportsPubSub } from "@/lib/redis";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Server-Sent Events — đẩy tin nhắn mới xuống trình duyệt.
 *
 * Client: new EventSource("/api/care-camp/inbox/stream")
 *
 * ⚠️ VỀ SAO CẦN REDIS?
 *   Bus cũ là `EventEmitter` in-memory → trên Vercel Serverless mỗi
 *   instance là container riêng, không chia sẻ memory → webhook ghi ở
 *   instance A, client nối ở instance B sẽ KHÔNG nhận event.
 *   Nay dùng Redis pub/sub nên event đi được giữa các instance:
 *     - VPS tự host  → ioredis (pub/sub native)
 *     - Vercel        → @upstash/realtime (WebSocket)
 *
 *   Nếu KHÔNG có Redis thì bus fallback in-memory → chỉ hoạt động khi
 *   deploy 1 instance; client vẫn có polling delta làm dự phòng.
 */
export async function GET(req) {
  const user = await getUserFromRequest(req);
  if (!user) {
    return new Response("Unauthorized", { status: 401 });
  }

  const ctx = await getOwnerContext(user);
  const ownerKey = ctx.ownerKey;

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;

      const write = (chunk) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
        }
      };

      const send = (event, data) => {
        write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      send("hello", {
        ownerKey,
        at: Date.now(),
        backend: redisBackend(),
        distributed: supportsPubSub(),
      });

      const unsubscribe = await onInboxEvent(
        (payload) => {
          send("message", payload);
        },
        ownerKey
      );

      // Ping giữ connection (chống bị proxy đóng idle).
      const ping = setInterval(() => {
        write(": ping\n\n");
      }, 25000);

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(ping);
        try {
          unsubscribe?.();
        } catch {
          /* ignore */
        }
        try {
          controller.close();
        } catch {
          /* ignore */
        }
      };

      req.signal.addEventListener("abort", cleanup);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      // Tắt buffering của nginx (nếu có reverse proxy phía trước).
      "X-Accel-Buffering": "no",
    },
  });
}
