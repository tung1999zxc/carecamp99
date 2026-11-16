/**
 * Lấy token EAAB hiện có trong DB để test trực tiếp từ trình duyệt.
 */
import mongoose from "mongoose";
import { loadEnv } from "./loadEnv.mjs";

loadEnv();
await mongoose.connect(process.env.MONGODB_URI);
const db = mongoose.connection.db;

const emp = await db.collection("carecampemployees").findOne({ employeeKey: "global" });
const t = emp?.accessToken;
console.log("LEN:", t.length);
console.log("TOKEN:", t);
console.log("CO_DAU:", t.slice(0, 20));
console.log("CO_CUOI:", t.slice(-20));
console.log("CO_DAU_35:", t.slice(0, 35));
console.log("CO_CUOI_35:", t.slice(-35));
console.log("VI_TRI_DAU_35:", t.indexOf(t.slice(-35)));
console.log("CO_DAU_20:", t.slice(0, 20));
console.log("CO_CUOI_20:", t.slice(-20));
console.log("VI_TRI_DAU_20:", t.indexOf(t.slice(-20)));
await mongoose.disconnect();
