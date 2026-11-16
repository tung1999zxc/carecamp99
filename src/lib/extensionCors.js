import { NextResponse } from "next/server";

/**
 * CORS cho các API dành riêng cho extension.
 *
 * Extension (origin `chrome-extension://<id>` hoặc `moz-extension://<id>`) gọi
 * API của web. MV3 đã cấp `host_permissions` nên request từ service worker /
 * popup vốn đã được phép cross-origin, nhưng vẫn thêm header CORS để chắc
 * chắn (và để chạy được cả khi gọi từ content script).
 *
 * Vì extension gửi kèm `credentials: "include"`, ta echo lại đúng Origin
 * của extension (không dùng `*` — trình duyệt sẽ chặn).
 */
function corsHeaders(req) {
  const origin = req?.headers?.get("origin") || "";
  const isExtension = /^(chrome|moz|safari-web)-extension:\/\//i.test(origin);

  const headers = {
    "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,Authorization,X-CC-Extension-Token",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };

  if (isExtension) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Credentials"] = "true";
  } else {
    headers["Access-Control-Allow-Origin"] = origin || "*";
  }

  return headers;
}

export function extensionJson(data, init = {}, req = null) {
  const res = NextResponse.json(data, init);
  for (const [key, value] of Object.entries(corsHeaders(req))) {
    res.headers.set(key, value);
  }
  return res;
}

export function extensionPreflight(req = null) {
  return new NextResponse(null, { status: 204, headers: corsHeaders(req) });
}
