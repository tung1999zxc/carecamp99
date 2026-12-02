/**
 * Tóm tắt nhanh dữ liệu webhook trong DB (không dump toàn bộ).
 * Chạy: node scripts/check-webhook-summary.mjs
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
const {
  InboxConversation,
  InboxConversationMap,
  InboxPage,
  WebhookEvent,
} = await import("../src/lib/models.js");

await connectDB();

const pages = await InboxPage.find({}).lean();
console.log("=== inbox_pages ===");
console.log(
  pages
    .map(
      (p) =>
        `  owner=${p.ownerKey} page=${p.pageId} name="${p.pageName}" selected=${p.selected} hasToken=${!!p.pageToken}`
    )
    .join("\n") || "  (rỗng)"
);

const convs = await InboxConversation.find({}).lean();
console.log(`\n=== inbox_conversations (${convs.length}) ===`);
convs.forEach((c) => {
  console.log(
    `  conv=${c.conversationId} owner=${c.ownerKey} page=${c.pageId} source=${c.source || "-"} msgs=${(c.messages || []).length} snippet="${(c.snippet || "").slice(0, 40)}"`
  );
});

const testConv = convs.find((c) => String(c.conversationId).startsWith("w_"));
if (testConv) {
  console.log("\n=== TIN TEST TỪ WEBHOOK ===");
  console.log(JSON.stringify(testConv, null, 2));
}

const maps = await InboxConversationMap.find({}).lean();
console.log(`\n=== inbox_conversation_map (${maps.length}) ===`);
maps.forEach((m) =>
  console.log(`  ${m.ownerKey} / ${m.pageId} / psid=${m.psid} -> conv=${m.conversationId}`)
);

const events = await WebhookEvent.find({}).lean();
console.log(`\n=== webhook_events (${events.length}) ===`);
events.forEach((e) => console.log(`  ${e.eventId}`));

process.exit(0);
