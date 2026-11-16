/**
 * Xoá bản ghi test của extension (users + carecampemployees + fb_tokens).
 * Dùng: node scripts/cleanup-employee.mjs <email>
 */
import mongoose from "mongoose";
import { loadEnv } from "./loadEnv.mjs";

loadEnv();

const email = (process.argv[2] || "").toLowerCase();
if (!email) {
  console.error("Cách dùng: node scripts/cleanup-employee.mjs <email>");
  process.exit(1);
}

await mongoose.connect(process.env.MONGODB_URI);
const db = mongoose.connection.db;

const users = await db.collection("users").deleteMany({ email });
const employees = await db.collection("carecampemployees").deleteMany({
  employeeKey: email,
});
const tokens = await db.collection("fbtokens").deleteMany({ ownerKey: email });

console.log({
  users: users.deletedCount,
  carecampemployees: employees.deletedCount,
  fb_tokens: tokens.deletedCount,
});

await mongoose.disconnect();
