import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import { connectDB } from "@/lib/db";
import { User } from "@/lib/models";
import { hashPassword } from "@/lib/auth";

/**
 * Tạo tài khoản admin mặc định (chạy 1 lần): node scripts/seed-admin.js
 * hoặc gọi POST /api/auth/seed-admin (chỉ chạy được khi chưa có admin nào)
 */
async function __POST(req) {
  await connectDB();
  const count = await User.countDocuments({ role: "admin" });
  if (count > 0) {
    return NextResponse.json({ error: "Đã có tài khoản admin" }, { status: 400 });
  }
  const email = (
    process.env.ADMIN_EMAIL || "admin@gmail.com"
  ).toLowerCase();
  const password = process.env.ADMIN_PASSWORD || "admin123";
  const user = await User.create({
    name: "Admin",
    email,
    passwordHash: hashPassword(password),
    role: "admin",
    employeeKey: email,
  });
  return NextResponse.json({ ok: true, email, id: user._id });
}

export const POST = withJsonErrors(__POST);
