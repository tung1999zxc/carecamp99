/**
 * Script kiểm thử pipeline Chatbot (Auto-reply + Tiếp thị lại).
 *
 * Chạy:  node scripts/test-chatbot.mjs
 *
 * Yêu cầu: dev server đang chạy ở http://localhost:3001
 *         (hoặc đổi BASE_URL bên dưới)
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// ------------------------------------------------------------------
//  Load .env (script chạy bằng Node thuần, không có dotenv)
// ------------------------------------------------------------------
const ROOT = path.resolve(process.cwd());
const envPath = path.join(ROOT, ".env");
if (fs.existsSync(envPath)) {
  for (const rawLine of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const idx = line.indexOf("=");
    if (idx === -1) continue;
    const k = line.slice(0, idx).trim();
    let v = line.slice(idx + 1).trim();
    // Bỏ dấu nháy ngoài
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1);
    }
    if (!process.env[k]) process.env[k] = v;
  }
}

const BASE_URL = process.env.BASE_URL || "http://localhost:3001";
const FB_APP_SECRET = process.env.FB_APP_SECRET || "";

// ------------------------------------------------------------------
//  Helpers
// ------------------------------------------------------------------
function sign(body) {
  if (!FB_APP_SECRET) return "";
  return "sha256=" + crypto.createHmac("sha256", FB_APP_SECRET).update(body).digest("hex");
}

async function post(path, payload, headers = {}) {
  return postRaw(path, JSON.stringify(payload), headers);
}

/** Gửi body RAW (bắt buộc cho webhook: hash tính trên đúng byte gốc). */
async function postRaw(path, rawBody, headers = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: rawBody,
  });
  const text = await res.text();
  try {
    return { status: res.status, data: JSON.parse(text) };
  } catch {
    return { status: res.status, data: { raw: text.slice(0, 500) } };
  }
}

async function get(path) {
  const res = await fetch(`${BASE_URL}${path}`, { cache: "no-store" });
  const text = await res.text();
  try {
    return { status: res.status, data: JSON.parse(text) };
  } catch {
    return { status: res.status, data: { raw: text.slice(0, 500) } };
  }
}

function line(title) {
  console.log("\n" + "=".repeat(70));
  console.log("  " + title);
  console.log("=".repeat(70));
}

let pass = 0;
let fail = 0;
let skip = 0;
function check(label, cond, extra = "") {
  if (cond) {
    pass += 1;
    console.log(`  ✅ ${label}${extra ? " — " + extra : ""}`);
  } else {
    fail += 1;
    console.log(`  ❌ ${label}${extra ? " — " + extra : ""}`);
  }
}
function skipTest(label, why) {
  skip += 1;
  console.log(`  ⏭  BỎ QUA: ${label} — ${why}`);
}

/**
 * MongoDB có thể bị chặn bởi IP whitelist (Atlas) khi chạy local.
 * Kiểm tra trước để không báo FAIL oan cho những test cần DB.
 */
async function isDbReachable() {
  try {
    const res = await fetch(`${BASE_URL}/api/chatbot/config`, {
      method: "GET",
      cache: "no-store",
    });
    const data = await readJson(res);
    // 401 = server OK, chỉ cần đăng nhập → DB chắc chắn kết nối được
    return res.status === 401 || data?.ok === true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------
//  1. Webhook với event `messages`
// ------------------------------------------------------------------
line("1. Webhook — tin nhắn khách hàng (messages)");

const dbOk = await isDbReachable();
if (!dbOk) {
  skipTest(
    "Toàn bộ test cần MongoDB",
    "không kết nối được MongoDB (IP chưa có trong Atlas IP Access List)"
  );
}

const pageId = process.env.TEST_PAGE_ID || "1606406581282048";
const psid = process.env.TEST_PSID || "test_psid_001";
const mid = `mid.test.${Date.now()}`;

const webhookBody = {
  object: "page",
  entry: [
    {
      id: pageId,
      time: Date.now(),
      messaging: [
        {
          sender: { id: psid },
          recipient: { id: pageId },
          timestamp: Date.now(),
          message: {
            mid,
            text: "Chào shop, sản phẩm này giá bao nhiêu ạ?",
          },
        },
      ],
    },
  ],
};

const rawBody = JSON.stringify(webhookBody);

if (dbOk) {
  const wh = await postRaw("/api/webhook/messenger", rawBody, {
    "X-Hub-Signature-256": sign(rawBody),
  });
  check("Webhook nhận event", wh.status === 200, `status=${wh.status}`);
  check(
    "Webhook trả về ok",
    wh.data?.ok === true,
    JSON.stringify(wh.data).slice(0, 200)
  );
  console.log("   Kết quả:", JSON.stringify(wh.data));
} else {
  // Vẫn kiểm tra chữ ký HMAC (không cần DB)
  const bad = await postRaw("/api/webhook/messenger", rawBody, {
    "X-Hub-Signature-256": "sha256=deadbeef",
  });
  check("Chữ ký sai bị từ chối (401)", bad.status === 401, `status=${bad.status}`);
}

// ------------------------------------------------------------------
//  2. Webhook — event optout (messaging_optouts)
// ------------------------------------------------------------------
line("2. Webhook — khách từ chối nhận tin (messaging_optouts)");

const optoutBody = {
  object: "page",
  entry: [
    {
      id: pageId,
      time: Date.now(),
      messaging: [
        {
          sender: { id: psid },
          recipient: { id: pageId },
          timestamp: Date.now(),
          optout: { ref: "ref_optout_test" },
        },
      ],
    },
  ],
};

const optoutRaw = JSON.stringify(optoutBody);

if (dbOk) {
  const wh2 = await postRaw("/api/webhook/messenger", optoutRaw, {
    "X-Hub-Signature-256": sign(optoutRaw),
  });
  check("Webhook optout nhận event", wh2.status === 200, `status=${wh2.status}`);
  console.log("   Kết quả:", JSON.stringify(wh2.data));
}

// ------------------------------------------------------------------
//  3. API chatbot
// ------------------------------------------------------------------
line("3. API /api/chatbot/config");

const cfg = await get("/api/chatbot/config");
check(
  "GET config trả về cấu hình",
  cfg.data?.ok === true || cfg.status === 401,
  `status=${cfg.status} ${cfg.data?.error || ""}`
);
if (cfg.data?.ok) {
  console.log(
    "   Cấu hình đã lưu:",
    JSON.stringify(cfg.data.configs || []).slice(0, 300)
  );
}

// ------------------------------------------------------------------
//  4. Webhook — event đã xử lý (dedupe)
// ------------------------------------------------------------------
line("4. Webhook — gửi lại cùng event (kiểm tra dedupe)");

if (dbOk) {
  const wh3 = await postRaw("/api/webhook/messenger", rawBody, {
    "X-Hub-Signature-256": sign(rawBody),
  });
  check(
    "Event trùng bị bỏ qua",
    (wh3.data?.skipped || 0) > 0 || wh3.data?.processed === 0,
    `processed=${wh3.data?.processed} skipped=${wh3.data?.skipped}`
  );
}

// ------------------------------------------------------------------
//  5. Kiểm tra module server-side
// ------------------------------------------------------------------
line("5. Kiểm tra logic lọc ngôn ngữ (languageDetect)");

const langMod = await import("../src/lib/languageDetect.js");
check("detectLanguage — tiếng Việt", langMod.detectLanguage("giá bao nhiêu ạ") === "vi");
check("detectLanguage — tiếng Nhật", langMod.detectLanguage("ありがとうございます") === "ja");
check("detectLanguage — tiếng Hàn", langMod.detectLanguage("안녕하세요 감사합니다") === "ko");
check("detectLanguage — tiếng Thái", langMod.detectLanguage("สวัสดีค่ะ ราคาเท่าไหร่") === "th");
check(
  "detectLanguage — tiếng Anh",
  langMod.detectLanguage("hello, how much is the price?") === "en"
);
check(
  "isLanguageTag — '🇻🇳 Tiếng Việt' là tag ngôn ngữ",
  langMod.isLanguageTag("🇻🇳 Tiếng Việt") === true
);
check(
  "isLanguageTag — 'đã mua hàng' KHÔNG phải tag ngôn ngữ",
  langMod.isLanguageTag("đã mua hàng") === false
);
check(
  "getActionTags — lọc đúng tag hành động",
  JSON.stringify(langMod.getActionTags(["🇻🇳 Tiếng Việt", "đã mua hàng"])) ===
    JSON.stringify(["đã mua hàng"])
);

line("6. Kiểm tra trích xuất giá / SĐT (llm.js)");

const llmMod = await import("../src/lib/llm.js");
check("isPriceInquiry — 'giá bao nhiêu'", llmMod.isPriceInquiry("giá bao nhiêu ạ") === true);
check("isPriceInquiry — 'how much'", llmMod.isPriceInquiry("how much is it") === true);
check(
  "messageHasPhone — SĐT Việt Nam",
  llmMod.messageHasPhone("SĐT 0912345678") === true
);
check(
  "messageHasPhone — text không có SĐT",
  llmMod.messageHasPhone("chào bạn") === false
);
check(
  "aiReplyMentionsPrice — '500k'",
  llmMod.aiReplyMentionsPrice("Giá 500k ạ") === true
);

line("7. Kiểm tra bộ câu mặc định (marketingTemplates.js)");

const defMod = await import("../src/lib/marketingTemplates.js");
const langs = ["vi", "ja", "en", "ko", "th", "id", "ms"];
let allOk = true;
for (const l of langs) {
  const list = defMod.MARKETING_DEFAULTS[l] || [];
  if (list.length !== 10) {
    allOk = false;
    console.log(`   ⚠️ ${l}: ${list.length} câu (mong đợi 10)`);
  }
}
check("Mỗi ngôn ngữ có đúng 10 câu mặc định", allOk);

const picked = defMod.getMarketingTemplates(defMod.MARKETING_DEFAULTS, "ja");
check(
  "Câu tiếp thị được chuẩn hoá thành {text, images}",
  picked[0] && typeof picked[0].text === "string" && Array.isArray(picked[0].images)
);
check(
  "getMarketingTemplates fallback về mặc định khi ngôn ngữ rỗng",
  defMod.getMarketingTemplates({}, "ko").length === 10
);
check(
  "normalizeMarketingItem nhận cả string",
  defMod.normalizeMarketingItem("Chào bạn").text === "Chào bạn"
);
check(
  "normalizeMarketingItem nhận object có image",
  defMod.normalizeMarketingItem({ text: "a", image: "http://x/y.jpg" }).images.length === 1
);

line("8. Kiểm tra luật tiếp thị lại (marketingRules.js)");

const rules = await import("../src/lib/marketingRules.js");
const NOW = Date.now();
const CFG = { marketingIntervalMs: 2 * 60 * 60 * 1000, marketingWindowHours: 24 };

// Hội thoại hợp lệ: khách nhắn 1 giờ trước, chưa có tag hành động
const goodConv = {
  pageId: "PAGE1",
  optedIn: true,
  tags: ["🇻🇳 Tiếng Việt"],
  aiDisabled: false,
  lastCustomerMsgAt: new Date(NOW - 60 * 60 * 1000),
};

const r1 = rules.checkMarketingEligibility({ conv: goodConv, config: CFG, now: NOW });
check("Hội thoại hợp lệ → được gửi", r1.ok === true, r1.reason || "");

// Khách opt-out
const optoutConv = { ...goodConv, optedIn: false };
const r2 = rules.checkMarketingEligibility({ conv: optoutConv, config: CFG, now: NOW });
check("Khách opt-out → chặn", r2.ok === false && r2.reason === "opted_out", r2.reason);

// Có tag hành động
const taggedConv = { ...goodConv, tags: ["đã mua hàng"] };
const r3 = rules.checkMarketingEligibility({ conv: taggedConv, config: CFG, now: NOW });
check(
  "Có tag 'đã mua hàng' → chặn",
  r3.ok === false && r3.reason.startsWith("has_action_tag"),
  r3.reason
);

// AI bị tắt (khách gửi địa chỉ)
const aiOffConv = { ...goodConv, aiDisabled: true };
const r4 = rules.checkMarketingEligibility({ conv: aiOffConv, config: CFG, now: NOW });
check("AI bị tắt → chặn", r4.ok === false && r4.reason === "ai_disabled", r4.reason);

// Ngoài cửa sổ 24h
const oldConv = { ...goodConv, lastCustomerMsgAt: new Date(NOW - 25 * 60 * 60 * 1000) };
const r5 = rules.checkMarketingEligibility({ conv: oldConv, config: CFG, now: NOW });
check(
  "Tin khách cũ hơn 24h → chặn",
  r5.ok === false && r5.reason.startsWith("outside_window"),
  r5.reason
);

// Vừa gửi cách đây 1 tiếng (< 2 tiếng)
const recentLog = { lastSentAt: new Date(NOW - 60 * 60 * 1000), recentSends: [] };
const r6 = rules.checkMarketingEligibility({ conv: goodConv, config: CFG, log: recentLog, now: NOW });
check(
  "Gửi cách đây 1 tiếng → chặn (cần ≥ 2 tiếng)",
  r6.ok === false && r6.reason === "interval_not_elapsed",
  r6.reason
);

// Đã gửi cách đây 3 tiếng → OK
const oldLog = { lastSentAt: new Date(NOW - 3 * 60 * 60 * 1000), recentSends: [] };
const r7 = rules.checkMarketingEligibility({ conv: goodConv, config: CFG, log: oldLog, now: NOW });
check("Gửi cách đây 3 tiếng → OK", r7.ok === true, r7.reason || "");

// Vượt giới hạn 24h
const capCfg = { ...CFG, marketingDailyCap: 2 };
const capLog = {
  lastSentAt: new Date(NOW - 3 * 60 * 60 * 1000),
  recentSends: [new Date(NOW - 3 * 3600e3), new Date(NOW - 2 * 3600e3)],
};
const r8 = rules.checkMarketingEligibility({ conv: goodConv, config: capCfg, log: capLog, now: NOW });
check(
  "Vượt giới hạn tin/24h → chặn",
  r8.ok === false && r8.reason === "daily_cap_reached",
  r8.reason
);

// Tag ngôn ngữ KHÔNG chặn tiếp thị
check(
  "Tag ngôn ngữ không chặn tiếp thị",
  rules.getActionTags(["🇯🇵 Tiếng Nhật", "🇻🇳 Tiếng Việt"]).length === 0
);
check(
  "Tag hành động được giữ lại",
  rules.getActionTags(["🇯🇵 Tiếng Nhật", "đã gửi hàng"]).length === 1
);
check(
  "lastCustomerMsgAt được ưu tiên",
  rules.lastCustomerMessageTime({ lastCustomerMsgAt: new Date(NOW) }) === NOW
);

// ------------------------------------------------------------------
//  Tổng kết
// ------------------------------------------------------------------
line("KẾT QUẢ");
console.log(`  ✅ Pass: ${pass}`);
console.log(`  ❌ Fail: ${fail}`);
console.log(`  ⏭  Skip: ${skip}`);
console.log(
  fail === 0
    ? "\n  🎉 TẤT CẢ TEST PASS!\n"
    : "\n  ⚠️ CÓ TEST FAIL — xem chi tiết ở trên.\n"
);
process.exit(fail === 0 ? 0 : 1);
