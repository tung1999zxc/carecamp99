/**
 * Kiểm tra nhanh bản ghi nhân viên trong MongoDB sau khi extension đăng ký.
 * Dùng: node scripts/check-employee.mjs <email>
 */
import mongoose from "mongoose";
import { loadEnv } from "./loadEnv.mjs";

loadEnv();

const email = (process.argv[2] || "").toLowerCase();
if (!email) {
  console.error("Cách dùng: node scripts/check-employee.mjs <email>");
  process.exit(1);
}

await mongoose.connect(process.env.MONGODB_URI);

const db = mongoose.connection.db;
const employees = await db
  .collection("carecampemployees")
  .find({ employeeKey: email })
  .toArray();
const users = await db.collection("users").find({ email }).toArray();
const tokens = await db
  .collection("fbtokens")
  .find({ ownerKey: email })
  .toArray();

const mask = (t) =>
  t ? `${String(t).slice(0, 8)}…${String(t).slice(-6)} (${String(t).length})` : "";

console.log("users:", users.map((u) => ({ email: u.email, name: u.name, role: u.role, employeeKey: u.employeeKey })));
console.log(
  "carecampemployees:",
  employees.map((e) => ({
    employeeKey: e.employeeKey,
    name: e.name,
    accessToken: mask(e.accessToken),
    accountIds: e.accountIds || [],
  }))
);
console.log(
  "fb_tokens:",
  tokens.map((t) => ({ label: t.label, fbUserName: t.fbUserName, isPrimary: t.isPrimary, accessToken: mask(t.accessToken) }))
);

await mongoose.disconnect();
