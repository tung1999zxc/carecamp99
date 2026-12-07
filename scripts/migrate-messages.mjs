/**
 * MIGRATE — chuyển tin nhắn từ mảng nhúng sang bảng `inbox_messages`
 * ==================================================================
 *
 * VÌ SAO?
 *   Trước: mảng `messages` nhúng trong `inbox_conversations` (tối đa 800
 *   tin/doc ≈ 160KB). `$push` vào mảng lớn → MongoDB ghi lại TOÀN BỘ
 *   document (write amplification) và phải tải doc nặng khi list.
 *
 *   Sau: 1 doc/tin trong `inbox_messages` → document hội thoại nhỏ gọn,
 *   TTL tự dọn, index phân trang gọn.
 *
 * CHẠY:
 *     node scripts/migrate-messages.mjs
 *
 * AN TOÀN:
 *   - Chạy lại nhiều lần được (dùng upsert theo messageId).
 *   - KHÔNG xoá dữ liệu cũ — mảng `messages` vẫn giữ để tương thích.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

/**
 * Import 1 module của dự án theo đường dẫn tuyệt đối.
 *
 * ⚠️ Trên Windows, dynamic import BẮT BUỘC dùng `file://` URL — truyền
 * đường dẫn thô (kiểu "E:\...") sẽ ném ERR_UNSUPPORTED_ESM_URL_SCHEME.
 */
const imp = (relPath) =>
  import(pathToFileURL(path.join(root, relPath)).href);

// Load .env (không dùng dotenv để tránh thêm dependency).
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

const { connectDB } = await imp("src/lib/db.js");
const { InboxConversation, InboxMessage } = await imp("src/lib/models.js");

const BATCH = 200;

async function main() {
  await connectDB();
  console.log("Đã kết nối MongoDB.\n");

  let cursor = null;
  let totalConv = 0;
  let totalMsg = 0;
  let inserted = 0;

  do {
    const filter = cursor
      ? { _id: { $gt: cursor }, "messages.0": { $exists: true } }
      : { "messages.0": { $exists: true } };

    const docs = await InboxConversation.find(filter)
      .sort({ _id: 1 })
      .limit(BATCH)
      .select("ownerKey conversationId pageId pageName messages")
      .lean();

    if (!docs.length) break;

    const ops = [];
    for (const d of docs) {
      totalConv += 1;
      const msgs = Array.isArray(d.messages) ? d.messages : [];
      totalMsg += msgs.length;
      for (const m of msgs) {
        const mid = String(m?.id || "");
        if (!mid) continue;
        ops.push({
          updateOne: {
            filter: { ownerKey: d.ownerKey, messageId: mid },
            update: {
              $set: {
                ownerKey: d.ownerKey,
                conversationId: String(d.conversationId),
                pageId: d.pageId || "",
                messageId: mid,
                from: String(m.from || ""),
                fromName: m.fromName || "",
                message: m.message || "",
                createdTime: m.createdTime ? new Date(m.createdTime) : new Date(),
                isMine: !!m.isMine,
                direction: m.isMine ? "echo" : "customer",
              },
            },
            upsert: true,
          },
        });
      }
    }

    // Ghi theo lô (bulkWrite nhanh hơn nhiều lần insertOne).
    if (ops.length) {
      const res = await InboxMessage.bulkWrite(ops, { ordered: false });
      inserted += res?.upsertedCount || 0;
    }

    cursor = docs[docs.length - 1]._id;
    process.stdout.write(
      `\r  Đã xử lý ${totalConv} hội thoại, ${totalMsg} tin, ${inserted} tin mới   `
    );
  } while (true);

  console.log(`\n\n✅ Hoàn tất migrate:`);
  console.log(`   - Hội thoại đã quét : ${totalConv}`);
  console.log(`   - Tin nhắn gặp      : ${totalMsg}`);
  console.log(`   - Tin mới chèn      : ${inserted}`);

  // Đánh dấu đã migrate (để lần sau có thể bỏ qua).
  await InboxConversation.updateMany(
    { "messages.0": { $exists: true } },
    { $set: { messagesMigrated: true } }
  );
  console.log("   - Đã đánh dấu messagesMigrated = true");
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch((e) => {
    console.error("\n❌ Lỗi:", e?.message || e);
    process.exit(1);
  });
