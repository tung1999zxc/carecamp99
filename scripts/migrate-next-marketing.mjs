/**
 * Backfill `nextMarketingAt` cho hội thoại legacy (chưa có mốc = null).
 *
 * ⚠️ CHẠY 1 LẦN sau khi deploy due-index (idempotent, an toàn chạy lại):
 *   node --import ./scripts/register-loader.mjs scripts/migrate-next-marketing.mjs
 *
 * Lý do: hội thoại tạo trước khi có `nextMarketingAt` sẽ có giá trị `null`.
 * Query due-index yêu cầu `nextMarketingAt: { $lte: now }` → các
 * hội thoại này KHÔNG BAO GIỜ được cron tiếp thị chạm tới → im lặng mất
 * tiếp thị cho toàn bộ dữ liệu cũ.
 *
 * Chi phí: 1 lần `updateMany` với filter có index → O(N) ghi 1 lần, không lặp.
 *
 * Tuỳ chọn: truyền ownerKey để chỉ backfill cho 1 owner.
 *   node --import ./scripts/register-loader.mjs scripts/migrate-next-marketing.mjs owner_123
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(process.cwd());

// Load .env (không thêm dependency dotenv).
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

const libUrl = pathToFileURL(
  path.join(root, "src", "lib", "scheduleService.js")
).href;

const { backfillDueMarketing } = await import(libUrl);

const ownerKey = process.argv[2] ? String(process.argv[2]).trim() : "";

const n = await backfillDueMarketing(ownerKey);
console.log(
  ownerKey
    ? `✅ Đã backfill ${n} hội thoại của owner "${ownerKey}".`
    : `✅ Đã backfill ${n} hội thoại (tất cả owner).`
);

process.exit(0);
