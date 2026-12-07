/**
 * Kiểm tra nhanh trạng thái hội thoại & mốc đến hạn.
 * Dùng: node --import ./scripts/register-loader.mjs scripts/check-due.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(process.cwd());
const envPath = path.join(root, ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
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

const { connectDB } = await import(
  pathToFileURL(path.join(root, "src", "lib", "db.js")).href
);
const { InboxConversation } = await import(
  pathToFileURL(path.join(root, "src", "lib", "models.js")).href
);

await connectDB();

const now = new Date();
const total = await InboxConversation.countDocuments({});
const due = await InboxConversation.countDocuments({
  nextMarketingAt: { $lte: now },
});
const nulls = await InboxConversation.countDocuments({ nextMarketingAt: null });
const future = await InboxConversation.countDocuments({
  nextMarketingAt: { $gt: now },
});

console.log(`Tổng hội thoại      : ${total}`);
console.log(`Đến hạn (due)       : ${due}`);
console.log(`Chưa có mốc (null)  : ${nulls}`);
console.log(`Mốc tương lai       : ${future}`);

const missing = await InboxConversation.countDocuments({
  nextMarketingAt: { $exists: false },
});
console.log(`KHÔNG có field      : ${missing}`);

const sample0 = await InboxConversation.find({}).limit(3).lean();
console.log("\nMẫu giá trị thực tế:");
for (const s of sample0) {
  console.log(
    `  ownerKey=${s.ownerKey} folder=${s.folder} optedIn=${s.optedIn} nextMarketingAt=${s.nextMarketingAt} (${typeof s.nextMarketingAt})`
  );
}

if (due > 0) {
  const sample = await InboxConversation.find({
    nextMarketingAt: { $lte: now },
  })
    .limit(5)
    .select("ownerKey folder optedIn nextMarketingAt")
    .lean();
  console.log("\nMẫu hội thoại đến hạn:");
  console.log(sample);
}

process.exit(0);
