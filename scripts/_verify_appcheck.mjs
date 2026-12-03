import fs from "fs";

// Nap .env
for (const line of fs.readFileSync(".env", "utf8").split("\n")) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
}

// Lay token hien tai tu DB
const mongodb = await import("mongodb");
const c = await mongodb.MongoClient.connect(process.env.MONGODB_URI);
const db = c.db("carecamp");
const emp = await db.collection("carecampemployees").findOne({ employeeKey: "global" });
const token = emp.accessToken;

const envAppId = process.env.FB_APP_ID;
const secret = process.env.FB_APP_SECRET;
const url =
  "https://graph.facebook.com/v20.0/debug_token?input_token=" +
  encodeURIComponent(token) +
  "&access_token=" +
  encodeURIComponent(envAppId + "|" + secret);
const res = await fetch(url, { cache: "no-store" });
const data = await res.json();
const tokenAppId = String(data?.data?.app_id || "").trim();

console.log("env FB_APP_ID      =", envAppId);
console.log("token app_id       =", tokenAppId);
console.log("scopes             =", (data?.data?.scopes || []).join(","));
console.log("MISMATCH (canh bao) =", !!tokenAppId && tokenAppId !== envAppId);

await c.close();
process.exit(0);
