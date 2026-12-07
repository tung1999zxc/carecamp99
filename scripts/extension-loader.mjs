/**
 * ESM loader hook: cho phép import file không có đuôi (kiểu Next.js).
 *
 * Node ESM yêu cầu đuôi file đầy đủ, nhưng source của dự án dùng
 * `import { connectDB } from "./db"` (không đuôi) — chuẩn của bundler.
 * Hook này tự thêm `.js` / `.mjs` / `/index.js` khi không tìm thấy.
 *
 * ⚠️ Hook được viết ĐỒNG BỘ (không async) để chạy được với cả:
 *    - `module.registerHooks()` (Node >= 22.15) — đồng bộ, cùng thread
 *    - `module.register()` (Node cũ) — chạy thread riêng
 */
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const CANDIDATES = [".js", ".mjs", ".cjs", "/index.js", "/index.mjs"];

export function resolve(specifier, context, nextResolve) {
  // Trường hợp thường: có đuôi file → để Node xử lý.
  try {
    return nextResolve(specifier, context);
  } catch (err) {
    if (!specifier.startsWith(".") && !specifier.startsWith("/")) throw err;

    const parentURL = context?.parentURL;
    const baseDir = parentURL
      ? path.dirname(fileURLToPath(parentURL))
      : process.cwd();

    const base = specifier.startsWith("/")
      ? path.join(process.cwd(), specifier)
      : path.resolve(baseDir, specifier);

    for (const ext of CANDIDATES) {
      const candidate = base + ext;
      if (existsSync(candidate)) {
        return {
          url: pathToFileURL(candidate).href,
          shortCircuit: true,
        };
      }
    }
    throw err;
  }
}
