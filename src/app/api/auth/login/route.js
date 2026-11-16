import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import { connectDB } from "@/lib/db";
import { User } from "@/lib/models";
import { hashPassword, verifyPassword, createSessionCookie } from "@/lib/auth";

async function __POST(req) {
  await connectDB();
  const { email, password } = await req.json();

  if (!email || !password) {
    return NextResponse.json({ error: "Thiếu email hoặc mật khẩu" }, { status: 400 });
  }

  const user = await User.findOne({ email: String(email).toLowerCase().trim() });
  if (!user || !verifyPassword(password, user.passwordHash)) {
    return NextResponse.json({ error: "Sai email hoặc mật khẩu" }, { status: 401 });
  }
  if (!user.active) {
    return NextResponse.json({ error: "Tài khoản đã bị khoá" }, { status: 403 });
  }

  const res = NextResponse.json({ ok: true, user: { name: user.name, role: user.role } });
  createSessionCookie(res, user);
  return res;
}

export const POST = withJsonErrors(__POST);
