/**
 * Tạo 1 bản ghi inbox_pages giả để test webhook (Page chưa có thật).
 * Chạy: node scripts/seed-test-page.mjs
 *
 * Dùng chính model của app để đúng schema.
 */
import path from "path";
import fs from "fs";

const ROOT = path.resolve(process.cwd());
const envPath = path.join(ROOT, ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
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
}

const { connectDB } = await import("../src/lib/db.js");
const { InboxPage } = await import("../src/lib/models.js");

await connectDB();

const pageId = process.env.TEST_PAGE_ID || "999999999999";
const ownerKey = process.env.TEST_OWNER_KEY || "global";

await InboxPage.findOneAndUpdate(
  { ownerKey, pageId },
  {
    $set: {
      pageName: "PAGE-TEST-WEBHOOK",
      selected: true,
      manualToken: false,
      pageToken: "",
    },
    $setOnInsert: { ownerKey, pageId },
  },
  { upsert: true }
);

console.log(`Đã tạo test page: ownerKey=${ownerKey} pageId=${pageId}`);
process.exit(0);
