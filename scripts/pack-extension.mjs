import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";

/**
 * Đóng gói thư mục `extension/` thành `public/extension.zip` để tải về từ web.
 * Chạy: npm run pack:ext
 */
const root = process.cwd();
const src = path.join(root, "extension");
const outDir = path.join(root, "public");
const zip = path.join(outDir, "extension.zip");

if (!fs.existsSync(src)) {
  console.error("Không tìm thấy thư mục extension/");
  process.exit(1);
}
fs.mkdirSync(outDir, { recursive: true });

// Copy sang public/extension (web serve trực tiếp)
const pub = path.join(outDir, "extension");
fs.rmSync(pub, { recursive: true, force: true });
fs.cpSync(src, pub, { recursive: true });

if (fs.existsSync(zip)) fs.rmSync(zip);
try {
  execFileSync(
    "powershell",
    [
      "-NoProfile",
      "-Command",
      `Compress-Archive -Path "${pub}\\*" -DestinationPath "${zip}" -Force`,
    ],
    { stdio: "inherit" }
  );
} catch (e) {
  console.error("Không nén được extension.zip:", e.message);
  process.exit(1);
}

console.log("✅ Đã tạo public/extension.zip");
