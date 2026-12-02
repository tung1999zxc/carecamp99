/**
 * Kiểm tra dữ liệu webhook đã ghi vào MongoDB.
 * Chạy: node scripts/check-webhook-data.mjs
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
const { InboxConversation, InboxConversationMap, WebhookEvent } = await import(
  "../src/lib/models.js"
);

await connectDB();

const convs = await InboxConversation.find({}).lean();
console.log("=== inbox_conversations ===");
console.log(
  JSON.stringify(
    convs.map((c) => ({
      ownerKey: c.ownerKey,
      conversationId: c.conversationId,
      pageId: c.pageId,
      pageName: c.pageName,
      snippet: c.snippet,
      unreadCount: c.unreadCount,
      source: c.source,
      participants: c.participants,
      messageCount: (c.messages || []).length,
      messages: (c.messages || []).map((m) => ({
        id: m.id,
        from: m.from,
        fromName: m.fromName,
        message: m.message,
        isMine: m.isMine,
        createdTime: m.createdTime,
      })),
    })),
    null,
    2
  )
);

const maps = await InboxConversationMap.find({}).lean();
console.log("\n=== inbox_conversation_map ===");
console.log(JSON.stringify(maps, null, 2));

const events = await WebhookEvent.find({}).lean();
console.log("\n=== webhook_events (dedupe log) ===");
console.log(JSON.stringify(events.map((e) => e.eventId), null, 2));

process.exit(0);
