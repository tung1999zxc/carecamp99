/**
 * Dọn các Access Token rác trong DB (mật khẩu, "123456", chuỗi ngắn...).
 * Token rác này làm Meta trả lỗi "Invalid OAuth access token - Cannot parse access token".
 *
 * Dùng: node scripts/clean-bad-tokens.mjs [--dry]
 */
import mongoose from "mongoose";
import { loadEnv } from "./loadEnv.mjs";

loadEnv();

const DRY = process.argv.includes("--dry");

const TOKEN_FORMAT_RE = /^(EAA|EAB|EAAC|EAAD|EAAE|EAAF|EAAG)[A-Za-z0-9_\-]{20,}$/;
const isLikelyMetaToken = (t) => {
  const s = String(t || "").trim();
  return s.length >= 40 && TOKEN_FORMAT_RE.test(s) && !/[^\w\-]/.test(s);
};

await mongoose.connect(process.env.MONGODB_URI);
const db = mongoose.connection.db;

// 1) carecampemployees.accessToken
const emps = await db.collection("carecampemployees").find({}).toArray();
for (const e of emps) {
  const t = String(e.accessToken || "").trim();
  if (t && !isLikelyMetaToken(t)) {
    console.log(
      `✗ carecampemployees[${e.employeeKey}].accessToken = ${JSON.stringify(t)} → XOÁ`
    );
    if (!DRY)
      await db
        .collection("carecampemployees")
        .updateOne({ _id: e._id }, { $set: { accessToken: "" } });
  }
}

// 2) fbtokens.accessToken
const toks = await db.collection("fbtokens").find({}).toArray();
for (const t of toks) {
  const v = String(t.accessToken || "").trim();
  if (v && !isLikelyMetaToken(v)) {
    console.log(
      `✗ fbtokens[${t.ownerKey}/${t.label}] = ${JSON.stringify(v)} → XOÁ`
    );
    if (!DRY)
      await db.collection("fbtokens").deleteOne({ _id: t._id });
  }
}

if (DRY) console.log("\n(dry-run — chưa xoá gì, bỏ --dry để thực thi)");
else console.log("\n✅ Đã dọn xong token rác.");

await mongoose.disconnect();
