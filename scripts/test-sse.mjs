/**
 * Test SSE stream: đăng nhập -> mở EventSource -> POST webhook -> nhận event.
 * Chạy: node scripts/test-sse.mjs
 */
import crypto from "crypto";
import path from "path";
import fs from "fs";

const ROOT = path.resolve(process.cwd());
for (const line of fs.readFileSync(path.join(ROOT, ".env"), "utf8").split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
  if (!m) continue;
  let val = m[2].trim();
  if (
    (val.startsWith('"') && val.endsWith('"')) ||
    (val.startsWith("'") && val.endsWith("'"))
  ) {
    val = val.slice(1, -1);
  }
  if (!process.env[m[1]]) process.env[m[1]] = val;
}

const BASE = process.env.TEST_BASE_URL || "http://localhost:3001";
const SECRET = process.env.FB_APP_SECRET || "";
const PAGE_ID = process.env.TEST_PAGE_ID || "999999999999";

const EMAIL = process.env.TEST_EMAIL || process.env.ADMIN_EMAIL || "admin@gmail.com";
const PASSWORD = process.env.TEST_PASSWORD || process.env.ADMIN_PASSWORD || "admin123";

// ---- 1. Login ----
console.log(`=== 1. Login ${EMAIL} ===`);
const loginRes = await fetch(`${BASE}/api/auth/login`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
});
const loginBody = await loginRes.text();
console.log("status:", loginRes.status, "| body:", loginBody.slice(0, 200));

const setCookie = loginRes.headers.getSetCookie?.() || [];
const cookie = setCookie.map((c) => c.split(";")[0]).join("; ");
if (!cookie) {
  console.error("!! Không lấy được cookie -> dừng.");
  process.exit(1);
}
console.log("cookie OK");

// ---- 2. Mở SSE ----
console.log("\n=== 2. Mở SSE stream ===");
const controller = new AbortController();
const sseRes = await fetch(`${BASE}/api/care-camp/inbox/stream`, {
  headers: { Cookie: cookie, Accept: "text/event-stream" },
  signal: controller.signal,
});
console.log("status:", sseRes.status, "| content-type:", sseRes.headers.get("content-type"));

const received = [];
const reader = sseRes.body.getReader();
const decoder = new TextDecoder();

const readLoop = (async () => {
  let buf = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const parts = buf.split("\n\n");
      buf = parts.pop() || "";
      for (const p of parts) {
        const evMatch = p.match(/^event: (.+)$/m);
        const dataMatch = p.match(/^data: (.+)$/m);
        if (evMatch && dataMatch) {
          received.push({ event: evMatch[1], data: dataMatch[1] });
          console.log(`  <- event: ${evMatch[1]} | data: ${dataMatch[1].slice(0, 160)}`);
        }
      }
    }
  } catch {
    /* aborted */
  }
})();

await new Promise((r) => setTimeout(r, 1500));

// ---- 3. POST webhook ----
console.log("\n=== 3. POST webhook (giả lập khách nhắn tin) ===");
const raw = JSON.stringify({
  object: "page",
  entry: [
    {
      id: PAGE_ID,
      time: Math.floor(Date.now() / 1000),
      messaging: [
        {
          sender: { id: "999888777666555" },
          recipient: { id: PAGE_ID },
          timestamp: Math.floor(Date.now() / 1000),
          message: {
            mid: `mid.sse.${Date.now()}`,
            text: "Test SSE realtime 🔥",
            is_echo: false,
          },
        },
      ],
    },
  ],
});
const sig =
  "sha256=" + crypto.createHmac("sha256", SECRET).update(raw, "utf8").digest("hex");

const hookRes = await fetch(`${BASE}/api/webhook/messenger`, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "x-hub-signature-256": sig,
  },
  body: raw,
});
console.log("webhook status:", hookRes.status, "| body:", (await hookRes.text()).slice(0, 200));

// ---- 4. Đợi event ----
console.log("\n=== 4. Đợi event SSE (5s) ===");
await new Promise((r) => setTimeout(r, 5000));
controller.abort();

const gotMessage = received.find((r) => r.event === "message");
console.log("\n=== KẾT QUẢ ===");
console.log("hello event:", received.some((r) => r.event === "hello") ? "✅ có" : "❌ không");
console.log(
  "message event:",
  gotMessage ? `✅ có -> ${gotMessage.data.slice(0, 200)}` : "❌ không nhận được"
);

process.exit(gotMessage ? 0 : 1);
