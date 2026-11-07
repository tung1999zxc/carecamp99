/**
 * Test end-to-end các API Care Camp.
 * Đăng nhập bằng tài khoản admin, lấy cookie session, rồi gọi từng route.
 */
const BASE = process.env.BASE || "http://localhost:3000";
const EMAIL = process.env.TEST_EMAIL || "admin@gmail.com";
const PASSWORD = process.env.TEST_PASSWORD || "admin123";

let cookie = "";

async function req(path, opts = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...opts,
    redirect: "manual",
    headers: {
      ...(opts.headers || {}),
      ...(cookie ? { cookie } : {}),
    },
  });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie) {
    cookie = setCookie
      .split(",")
      .map((c) => c.split(";")[0].trim())
      .filter((c) => c.startsWith("cc_session="))
      .join("; ") || cookie;
  }
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* html */
  }
  return { status: res.status, json, text };
}

function show(label, r, max = 400) {
  const body = r.json
    ? JSON.stringify(r.json)
    : (r.text || "").slice(0, max);
  console.log(`\n[${r.status}] ${label}\n  ${String(body).slice(0, max)}`);
}

(async () => {
  console.log("=== 1. LOGIN ===");
  let r = await req("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  show("POST /api/auth/login", r);
  if (!cookie) {
    console.log("!! Không lấy được cookie -> dừng.");
    process.exit(1);
  }

  console.log("\n=== 2. MY-SETTINGS ===");
  r = await req("/api/care-camp/my-settings");
  show("GET /api/care-camp/my-settings", r);

  console.log("\n=== 3. FB STATUS ===");
  r = await req("/api/care-camp/facebook/status");
  show("GET /api/care-camp/facebook/status", r);

  console.log("\n=== 4. FB STATUS ?mode=accounts ===");
  r = await req("/api/care-camp/facebook/status?mode=accounts");
  show("GET /api/care-camp/facebook/status?mode=accounts", r);

  console.log("\n=== 5. LOGS ===");
  r = await req("/api/care-camp/logs?limit=5");
  show("GET /api/care-camp/logs", r);

  console.log("\n=== 6. CHECK ===");
  r = await req("/api/care-camp/check");
  show("GET /api/care-camp/check", r);

  console.log("\n=== 7. ADSETS (id mẫu) ===");
  const accounts = (await req("/api/care-camp/my-settings")).json?.data?.accounts || [];
  const ids = accounts.map((a) => a.id).filter(Boolean);
  if (ids.length) {
    r = await req(`/api/care-camp/adsets?ids=${encodeURIComponent(ids.join(","))}&type=adsets`);
    show(`GET /api/care-camp/adsets?ids=${ids.join(",")}`, r, 900);
  } else {
    console.log("  (chưa có tài khoản nào được cấu hình)");
    r = await req("/api/care-camp/adsets?ids=123456&type=adsets");
    show("GET /api/care-camp/adsets (id giả)", r, 600);
  }

  console.log("\n=== 8. OAUTH LOGIN (redirect) ===");
  r = await req("/api/care-camp/facebook/login");
  console.log(
    `\n[${r.status}] GET /api/care-camp/facebook/login\n  Location: ${r.json?.error || (r.status === 307 ? "redirect OK" : r.text.slice(0, 200))}`
  );

  console.log("\n=== 9. TOKEN-CHECK ===");
  r = await req("/api/care-camp/token-check");
  show("GET /api/care-camp/token-check", r, 600);

  console.log("\n=== 10. REPORTS ===");
  r = await req("/api/care-camp/reports");
  show("GET /api/care-camp/reports", r, 600);

  console.log("\n=== 11. TELEGRAM ===");
  r = await req("/api/care-camp/telegram");
  show("GET /api/care-camp/telegram", r, 400);

  console.log("\n=== DONE ===");
})();
