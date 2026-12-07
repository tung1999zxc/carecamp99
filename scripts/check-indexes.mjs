/**
 * Kiểm tra index thực tế của các collection chính + EXPLAIN query due-index.
 *
 * Dùng:  node --import ./scripts/register-loader.mjs scripts/check-indexes.mjs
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

const name = "inbox_conversations";
console.log("=== INDEX của inbox_conversations ===\n");
const idx = await InboxConversation.collection.indexes();
for (const i of idx) {
  console.log(`  ${JSON.stringify(i.key)}${i.unique ? "  [unique]" : ""}`);
}

// EXPLAIN query due-index
const ownerKey = process.argv[2] || (await InboxConversation.findOne({}).lean())?.ownerKey;
if (!ownerKey) {
  console.log("\n(Không có hội thoại nào để test EXPLAIN)");
  process.exit(0);
}

console.log(`\n=== EXPLAIN query due-index (ownerKey=${ownerKey}) ===\n`);
const explain = await InboxConversation.collection
  .find({
    ownerKey: String(ownerKey),
    folder: "inbox",
    optedIn: { $ne: false },
    nextMarketingAt: { $lte: new Date() },
  })
  .sort({ nextMarketingAt: 1 })
  .limit(500)
  .explain("executionStats");

const es = explain.executionStats || {};
const qp = explain.queryPlanner?.winningPlan || {};
console.log("  Winning plan:", JSON.stringify(qp).slice(0, 400));
console.log("  nReturned   :", es.nReturned);
console.log("  totalKeysExamined :", es.totalKeysExamined);
console.log("  totalDocsExamined :", es.totalDocsExamined);
console.log(
  "  Hiệu quả   :",
  es.totalDocsExamined <= es.nReturned + 5
    ? "✅ TỐT (index được dùng đầy đủ)"
    : "⚠️ Cần xem lại"
);

process.exit(0);
