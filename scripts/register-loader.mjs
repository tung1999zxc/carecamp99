/**
 * Kích hoạt ESM loader hook để import được các file không đuôi (kiểu bundler).
 *
 * Dùng:  node --import ./scripts/register-loader.mjs script.mjs
 *
 * Ưu tiên `module.registerHooks()` (Node >= 22.15) — chạy CÙNG thread,
 * nhanh hơn và không bị cảnh báo deprecated.
 * Dự phòng `module.register()` cho Node cũ.
 */
import * as mod from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const loaderPath = path.join(here, "extension-loader.mjs");

if (typeof mod.registerHooks === "function") {
  // registerHooks chạy đồng bộ trong cùng thread → import hook trực tiếp.
  const { resolve } = await import(pathToFileURL(loaderPath).href);
  mod.registerHooks({ resolve });
} else {
  mod.register(pathToFileURL(loaderPath).href);
}
