/**
 * WORKER — tiến trình nền xử lý job auto-reply
 * ==================================================================
 *
 * Dùng khi TỰ HOST (VPS). Chạy:
 *     npm run worker
 *
 * ⚠️ VÌ SAO GỌI HTTP THAY VÌ IMPORT TRỰC TIẾP?
 *   Các file trong `src/lib/` dùng import KHÔNG CÓ ĐUÔI FILE (vd
 *   `from "./db"`) — đây là quy ước của Next.js/webpack. Node ESM thì
 *   BẮT BUỘC phải có đuôi (`.js`) → import trực tiếp sẽ ném
 *   ERR_MODULE_NOT_FOUND.
 *   Nên worker gọi HTTP endpoint `/api/chatbot/worker` — vừa đúng chuẩn,
 *   vừa tách bạch: web server xử lý job, worker chỉ "đẩy" cho nó.
 *
 * VÌ SAO CẦN WORKER KHI ĐÃ CÓ CRON VERCEL?
 *   - Cron Vercel chạy mỗi 1-5 phút → độ trễ tối đa 1-5 phút trước
 *     khi AI trả lời. Với khách đang chờ, 5 phút là quá lâu.
 *   - Worker chạy liên tục → độ trễ < 2 giây.
 *
 * Trên Vercel (serverless) KHÔNG chạy được tiến trình dài hạn → dùng
 * cron `/api/chatbot/worker` thay thế (độ trễ chấp nhận được).
 *
 * Dừng worker: Ctrl+C.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

/* ------------------------------------------------------------------ *
 *  Đọc .env (không dùng dotenv để tránh thêm dependency)
 * ------------------------------------------------------------------ */
const envPath = path.join(root, ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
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

/** URL gốc của web server. */
const BASE_URL = String(
  process.env.WORKER_BASE_URL || `http://localhost:${process.env.PORT || 3001}`
).replace(/\/$/, "");

/** Số job xử lý mỗi vòng. */
const BATCH_SIZE = Number(process.env.WORKER_BATCH_SIZE || 5);

/** Nghỉ giữa các vòng (ms). */
const IDLE_MS = Number(process.env.WORKER_IDLE_MS || 1500);

/**
 * Token xác thực.
 *
 * ⚠️ Phải trùng với `CRON_SECRET` của web server — endpoint
 *   `/api/chatbot/worker` dùng chung secret đó để xác thực.
 *   (Đổi tên biến ở đây chỉ để dễ đọc; giá trị lấy từ CRON_SECRET.)
 */
const WORKER_TOKEN = String(
  process.env.WORKER_TOKEN || process.env.CRON_SECRET || ""
).trim();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function callWorker() {
  const headers = { "Content-Type": "application/json" };
  if (WORKER_TOKEN) headers.Authorization = `Bearer ${WORKER_TOKEN}`;

  const res = await fetch(`${BASE_URL}/api/chatbot/worker?limit=${BATCH_SIZE}`, {
    method: "POST",
    headers,
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return res.json();
}
async function main() {
  console.log("╔══════════════════════════════════════════════════╗");
  console.log("║  CARE CAMP — WORKER TIẾP THỊ & AUTO-REPLY        ║");
  console.log("╚══════════════════════════════════════════════════╝");
  console.log(`Web server : ${BASE_URL}`);
  console.log(`Batch size : ${BATCH_SIZE}`);
  console.log("Đang chạy... (Ctrl+C để dừng)\n");

  let idleRounds = 0;
  let shuttingDown = false;

  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[worker] Nhận ${signal} — đang dừng sau vòng hiện tại...`);
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  while (!shuttingDown) {
    try {
      const stats = await callWorker();
      const claimed = Number(stats?.claimed || 0);

      if (claimed > 0) {
        idleRounds = 0;
        console.log(
          `[worker] xử lý ${claimed} job (ok ${stats.processed}, lỗi ${stats.failed})`
        );
      } else {
        idleRounds += 1;
        // Không có job → chờ lâu hơn để giảm CPU.
        await sleep(idleRounds > 20 ? IDLE_MS * 3 : IDLE_MS);
      }
    } catch (e) {
      console.error("[worker] Không gọi được worker endpoint:", e?.message);
      await sleep(5000);
    }
  }

  console.log("[worker] Đã dừng.");
  process.exit(0);
}

main().catch((e) => {
  console.error("[worker] Lỗi khởi động:", e?.message);
  process.exit(1);
});
