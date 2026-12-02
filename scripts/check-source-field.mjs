import path from "path";
import fs from "fs";

const ROOT = path.resolve(process.cwd());
const envPath = path.join(ROOT, ".env");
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

const { connectDB } = await import("../src/lib/db.js");
const { InboxConversation } = await import("../src/lib/models.js");

await connectDB();
console.log("schema has 'source' path:", !!InboxConversation.schema.path("source"));
const c = await InboxConversation.findOne({
  conversationId: "w_999999999999_555000111222333",
}).lean();
console.log("doc.source =", JSON.stringify(c?.source));
process.exit(0);
