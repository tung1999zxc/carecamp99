import mongoose from "mongoose";
import { loadEnv } from "./loadEnv.mjs";

loadEnv();

await mongoose.connect(process.env.MONGODB_URI);
const db = mongoose.connection.db;

const mask = (t) =>
  t ? `${String(t).slice(0, 10)}…${String(t).slice(-6)} (len ${String(t).length})` : "(rỗng)";

const emps = await db
  .collection("carecampemployees")
  .find({}, { projection: { employeeKey: 1, name: 1, accessToken: 1, accountIds: 1, updatedAt: 1 } })
  .toArray();
const users = await db
  .collection("users")
  .find({}, { projection: { email: 1, name: 1, role: 1, employeeKey: 1 } })
  .toArray();
const tokens = await db
  .collection("fbtokens")
  .find({}, { projection: { ownerKey: 1, label: 1, fbUserName: 1, isPrimary: 1, accessToken: 1, updatedAt: 1 } })
  .toArray();

console.log("== users ==");
console.log(users.map((u) => `${u.email} | ${u.name} | ${u.role} | employeeKey=${u.employeeKey}`));
console.log("\n== carecampemployees ==");
console.log(
  emps.map((e) => `${e.employeeKey} | ${e.name} | token=${mask(e.accessToken)} | accounts=${(e.accountIds || []).length} | ${e.updatedAt}`)
);
console.log("\n== fb_tokens ==");
console.log(
  tokens.map((t) => `${t.ownerKey} | ${t.label} | ${t.fbUserName || ""} | primary=${t.isPrimary} | ${mask(t.accessToken)} | ${t.updatedAt}`)
);

await mongoose.disconnect();
