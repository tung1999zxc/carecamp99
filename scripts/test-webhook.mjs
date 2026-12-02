/**
 * Test script: POST webhook payload thật (có ký HMAC đúng) -> kiểm tra
 * verify signature + ghi DB + trả kết quả.
 *
 * Chạy: node scripts/test-webhook.mjs
 */
import crypto from "crypto";
import fs from "fs";
import path from "path";

const ROOT = path.resolve(process.cwd());

// Nạp .env thủ công (không cần dotenv)
const envPath = path.join(ROOT, ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (!m) continue;
    const key = m[1];
    let val = m[2].trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = val;
  }
}

const BASE = process.env.TEST_BASE_URL || "http://localhost:3001";
const SECRET = process.env.FB_APP_SECRET || "";
const VERIFY_TOKEN = process.env.META_WEBHOOK_VERIFY_TOKEN || "";

// Page ID đang theo dõi trong DB (đọc từ DB để test đúng target)
const PAGE_ID = process.env.TEST_PAGE_ID || "";
const PSID = process.env.TEST_PSID || "1234567890123456";

function sign(raw) {
  return "sha256=" + crypto.createHmac("sha256", SECRET).update(raw, "utf8").digest("hex");
}

async function post(bodyObj, { signed = true, sig = null } = {}) {
  const raw = JSON.stringify(bodyObj);
  const headers = { "Content-Type": "application/json" };
  if (signed) headers["x-hub-signature-256"] = sig || sign(raw);

  const res = await fetch(`${BASE}/api/webhook/messenger`, {
    method: "POST",
    headers,
    body: raw,
  });
  const text = await res.text();
  return { status: res.status, text };
}

const payload = {
  object: "page",
  entry: [
    {
      id: PAGE_ID,
      time: Math.floor(Date.now() / 1000),
      messaging: [
        {
          sender: { id: PSID },
          recipient: { id: PAGE_ID },
          timestamp: Math.floor(Date.now() / 1000),
          message: {
            mid: `mid.test.${Date.now()}`,
            text: "Tin test từ webhook ✅",
            is_echo: false,
          },
        },
      ],
    },
  ],
};

console.log("=== TEST A: POST voi chu ky SAI (nen 401) ===");
{
  const r = await post(payload, { signed: true, sig: "sha256=" + "0".repeat(64) });
  console.log("status:", r.status, "| body:", r.text.slice(0, 200));
}

console.log("\n=== TEST B: POST voi chu ky DUNG (nen 200) ===");
{
  const r = await post(payload);
  console.log("status:", r.status, "| body:", r.text.slice(0, 400));
}

console.log("\n=== TEST C: POST LAI cung payload (dedupe -> skipped) ===");
{
  const r = await post(payload);
  console.log("status:", r.status, "| body:", r.text.slice(0, 400));
}

console.log("\n=== TEST D: POST payload rong (nen 200, khong loi) ===");
{
  const r = await post({ object: "page", entry: [] });
  console.log("status:", r.status, "| body:", r.text.slice(0, 200));
}

console.log("\n=== TEST E: Body khong phai JSON (nen 400) ===");
{
  const raw = "not-json-at-all";
  const res = await fetch(`${BASE}/api/webhook/messenger`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-hub-signature-256": sign(raw) },
    body: raw,
  });
  console.log("status:", res.status, "| body:", (await res.text()).slice(0, 200));
}
