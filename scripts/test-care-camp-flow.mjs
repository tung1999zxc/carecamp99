/**
 * Test đầy đủ luồng Care Camp:
 *  - đăng nhập
 *  - lấy adsets
 *  - thêm 1 adset vào danh sách giám sát
 *  - bật/tắt thủ công (pause -> resume) và kiểm tra log
 */
const BASE = process.env.BASE || "http://localhost:3000";
const EMAIL = process.env.TEST_EMAIL || "admin@gmail.com";
const PASSWORD = process.env.TEST_PASSWORD || "admin123";

let cookie = "";

async function req(path, opts = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...opts,
    redirect: "manual",
    headers: { ...(opts.headers || {}), ...(cookie ? { cookie } : {}) },
  });
  const sc = res.headers.get("set-cookie");
  if (sc) {
    const c = sc
      .split(",")
      .map((x) => x.split(";")[0].trim())
      .filter((x) => x.startsWith("cc_session="))
      .join("; ");
    if (c) cookie = c;
  }
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, json, text };
}

const log = (l, r, n = 500) =>
  console.log(
    `[${r.status}] ${l}\n  ${String(r.json ? JSON.stringify(r.json) : r.text).slice(0, n)}\n`
  );

(async () => {
  await req("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });

  // 1. Lấy adsets
  const s = await req("/api/care-camp/my-settings");
  const accounts = s.json?.data?.accounts || [];
  const ids = accounts.map((a) => a.id).filter(Boolean);
  console.log("accounts:", ids.join(", "));

  const r = await req(
    `/api/care-camp/adsets?ids=${encodeURIComponent(ids.join(","))}&type=adsets`
  );
  const accs = r.json?.data || [];
  const allItems = accs.flatMap((a) => a.items || []);
  console.log(
    `\nTổng nhóm đang phân phối: ${allItems.length} (${accs
      .map((a) => `${a.accountId}:${a.items.length}${a.error ? " ERR:" + a.error : ""}`)
      .join(", ")})`
  );
  if (!allItems.length) {
    console.log("!! Không có nhóm nào đang phân phối -> dừng.");
    return;
  }

  const target = allItems[0];
  console.log(
    `\nNhóm test: ${target.name} (id=${target.id}) spend=${target.metrics.spend} cpm=${target.metrics.cpm}`
  );

  // 2. Thêm vào danh sách giám sát
  const put = await req("/api/care-camp/my-settings", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      monitored: [
        {
          adsetId: target.id,
          accountId: target.accountId,
          accountName: target.accountName,
          name: target.name,
          campaignName: target.campaignName,
          campaignId: target.campaignId,
          maxSpend: 999999999,
          maxPrice: 999999999,
          maxCpm: 999999999,
        },
      ],
    }),
  });
  log("PUT /api/care-camp/my-settings (monitored)", put, 300);

  // 3. Chạy check (không được tắt vì ngưỡng rất cao)
  const chk = await req("/api/care-camp/check");
  console.log(
    `[${chk.status}] GET /api/care-camp/check -> actions:`,
    JSON.stringify(chk.json?.actions || []).slice(0, 500)
  );

  // 4. Pause thủ công
  const p = await req("/api/care-camp/adsets", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      adsetId: target.id,
      action: "pause",
      name: target.name,
      accountId: target.accountId,
      accountName: target.accountName,
      campaignId: target.campaignId,
      campaignName: target.campaignName,
      metrics: target.metrics,
    }),
  });
  log("POST /api/care-camp/adsets (pause)", p, 300);

  await new Promise((r) => setTimeout(r, 1500));

  // 5. Kiểm tra trạng thái sau khi pause
  const st = await req(
    `/api/care-camp/adsets?ids=${encodeURIComponent(ids.join(","))}&type=adsets`
  );
  console.log(
    "\nSau khi pause, nhóm còn trong danh sách đang phân phối:",
    (st.json?.data || []).flatMap((a) => a.items || []).length
  );

  // 6. Resume
  const rs = await req("/api/care-camp/adsets", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ adsetId: target.id, action: "resume" }),
  });
  log("POST /api/care-camp/adsets (resume)", rs, 300);

  await new Promise((r) => setTimeout(r, 1500));
  const st2 = await req(
    `/api/care-camp/adsets?ids=${encodeURIComponent(ids.join(","))}&type=adsets`
  );
  console.log(
    "Sau khi resume, nhóm đang phân phối:",
    (st2.json?.data || []).flatMap((a) => a.items || []).length
  );

  // 7. Logs
  const lg = await req("/api/care-camp/logs?limit=10");
  console.log("\nLogs:", JSON.stringify(lg.json?.data || []).slice(0, 700));

  console.log("\n=== DONE ===");
})();
