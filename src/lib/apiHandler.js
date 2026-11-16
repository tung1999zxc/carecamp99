import { NextResponse } from "next/server";

/**
 * Bọc handler của API route để LUÔN trả về JSON.
 *
 * Nếu handler ném exception (lỗi MongoDB, lỗi mạng, lỗi logic…) thì Next.js
 * trả về trang lỗi HTML 500. Client gọi `res.json()` sẽ ném:
 *   Unexpected token '<', "<!DOCTYPE "... is not valid JSON
 * — che mất thông báo lỗi thật và rất khó debug.
 *
 * `withJsonErrors` bắt lỗi và trả `{ ok: false, error }` với status 500.
 */
export function withJsonErrors(handler, { status = 500 } = {}) {
  return async (req, ctx) => {
    try {
      return await handler(req, ctx);
    } catch (e) {
      // Next.js dùng lỗi "Dynamic server usage" để báo route cần render động.
      // Phải ném lại, nếu không route sẽ bị coi là static và hỏng.
      const digest = String(e?.digest || "");
      if (
        digest.startsWith("DYNAMIC_SERVER_USAGE") ||
        /Dynamic server usage/i.test(String(e?.message || ""))
      ) {
        throw e;
      }

      console.error("[api] Lỗi chưa xử lý:", e);
      return NextResponse.json(
        {
          ok: false,
          error: e?.message || "Lỗi máy chủ nội bộ.",
          stack: process.env.NODE_ENV === "development" ? String(e?.stack || "") : undefined,
        },
        { status }
      );
    }
  };
}
