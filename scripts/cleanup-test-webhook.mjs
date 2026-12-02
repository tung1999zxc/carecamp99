/**
 * Dọn dữ liệu test webhook khỏi MongoDB.
 * Chạy: node scripts/cleanup-test-webhook.mjs
 */
import path from "path";
import fs from "fs";

const ROOT = path.resolve(process.cwd());
for (const line of fs.readFileSync(path.join(ROOT, ".env"), "utf8").split(/\r?\n/)) {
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

const { connectDB } = await import("../src/lib/db.js");
const {
  InboxConversation,
  InboxConversationMap,
  InboxPage,
  WebhookEvent,
} = await import("../src/lib/models.js");

await connectDB();

const TEST_PAGE = process.env.TEST_PAGE_ID || "999999999999";

const c1 = await InboxConversation.deleteMany({
  $or: [
    { pageId: TEST_PAGE },
    { conversationId: { $regex: "^w_999999999999_" } },
  ],
});
const c2 = await InboxConversationMap.deleteMany({ pageId: TEST_PAGE });
const c3 = await WebhookEvent.deleteMany({
  eventId: { $regex: "^mid\\.(test|sse)\\." },
});
const c4 = await InboxPage.deleteMany({ pageId: TEST_PAGE });

console.log(
  `Đã xoá: conversations=${c1.deletedCount} maps=${c2.deletedCount} events=${c3.deletedCount} pages=${c4.deletedCount}`
);
process.exit(0);
