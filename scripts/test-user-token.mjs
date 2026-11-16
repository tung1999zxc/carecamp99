/**
 * Test token EAAB do user cung cấp — thử nhiều version + endpoint,
 * đồng thời so sánh với token EAAW (long-lived từ Worker) đang chạy tốt.
 */
const USER_TOKEN =
  "EAABsbCS1iHgBTPXZC2sKgEcEmUQR2rNI3WPng9uDJm7FDHXyInQCGRbip8ZBk0C7JqMAH9i3V31kstwZAHEvJUsojVnqLXOYY05iGZBSSR2PFsLchfp38kngUURncWbNp7EyXTMJVz635ZBVgNJ2sofcdBEme08ITJkgvy0ZB3ZAUBOMVBw4MPeAXX272KPcp6Y5";

console.log("Độ dài token user:", USER_TOKEN.length);
console.log("Có ký tự lạ:", [...new Set(USER_TOKEN.replace(/[A-Za-z0-9_]/g, "").split(""))]);

async function hit(label, url, headers = {}) {
  try {
    const res = await fetch(url, { headers, cache: "no-store" });
    const text = await res.text();
    console.log(`${label} → ${text.slice(0, 200)}`);
    return text;
  } catch (e) {
    console.log(`${label} → ⚠️ ${e.message}`);
  }
}

// 1) Các version khác nhau — endpoint giống hệt extension cũ
for (const v of ["v19.0", "v20.0", "v21.0", "v22.0", "v23.0", "v24.0", "v25.0"]) {
  await hit(
    `${v} /me/adaccounts?fields=account_id&limit=500`,
    `https://graph.facebook.com/${v}/me/adaccounts?fields=account_id&limit=500&access_token=${encodeURIComponent(USER_TOKEN)}`
  );
}

// 2) /me
await hit(
  "v20.0 /me?fields=name,id",
  `https://graph.facebook.com/v20.0/me?fields=name,id&access_token=${encodeURIComponent(USER_TOKEN)}`
);

// 3) Với appsecret_proof (app Power Editor chưa có secret → thử app trong .env)
const crypto = await import("node:crypto");
const proof = crypto
  .createHmac("sha256", "97afe042aab5af6ff37bb6845abd59d7")
  .update(USER_TOKEN)
  .digest("hex");
await hit(
  "v20.0 /me + appsecret_proof",
  `https://graph.facebook.com/v20.0/me?fields=name,id&access_token=${encodeURIComponent(USER_TOKEN)}&appsecret_proof=${proof}`
);

// 4) Kiểm tra token có bị cắt không: thử thêm các đuôi phổ biến
for (const suffix of ["", "ZDZD", "....", "."]) {
  const t = USER_TOKEN + suffix;
  const txt = await hit(
    `suffix=${JSON.stringify(suffix)} len=${t.length}`,
    `https://graph.facebook.com/v20.0/me?fields=name,id&access_token=${encodeURIComponent(t)}`
  );
  if (txt && !txt.includes("error")) break;
}
