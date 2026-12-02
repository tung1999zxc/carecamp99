import { getUserFromRequest } from "@/lib/auth";
import { getOwnerContext } from "@/lib/carecamp";
import { onInboxEvent } from "@/lib/inboxBus";

export const dynamic = "force-dynamic";

/**
 * Server-Sent Events — đẩy tin nhắn mới xuống trình duyệt.
 *
 * Client: new EventSource("/api/care-camp/inbox/stream")
 *
 * ⚠️ Trên Vercel Serverless mỗi instance là container riêng, không chia sẻ
 *   memory → webhook ghi ở instance A, client nối ở instance B sẽ KHÔNG
 *   nhận event. Vì vậy client luôn có polling fallback (InboxMerged.js).
 *   Muốn SSE thật sự ổn định trên Vercel thì cần Redis/Upstash làm pub/sub.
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
    start(controller) {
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

      send("hello", { ownerKey, at: Date.now() });

      const unsubscribe = onInboxEvent((payload) => {
        if (payload?.ownerKey !== ownerKey) return;
        send("message", payload);
      });

      // Ping giữ connection (chống bị proxy đóng idle).
      const ping = setInterval(() => {
        write(": ping\n\n");
      }, 25000);

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(ping);
        unsubscribe();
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
