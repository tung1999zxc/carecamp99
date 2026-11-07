import fs from "fs";
import path from "path";

/**
 * Load file .env thủ công (Node thuần không tự đọc .env như Next.js).
 * Cũng hỗ trợ chạy bằng: node --env-file=.env scripts/seed-admin.mjs
 */
export function loadEnv(file = ".env") {
  const full = path.resolve(process.cwd(), file);
  if (!fs.existsSync(full)) return {};
  const content = fs.readFileSync(full, "utf8");
  const result = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    // bỏ dấu nháy nếu có
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = value;
    result[key] = value;
  }
  return result;
}

export default loadEnv;
