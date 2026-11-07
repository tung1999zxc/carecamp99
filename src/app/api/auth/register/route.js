import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { User } from "@/lib/models";
import { hashPassword } from "@/lib/auth";

export async function POST(req) {
  await connectDB();
  const { name, email, password, role } = await req.json();

  if (!name || !email || !password) {
    return NextResponse.json({ error: "Thiếu thông tin" }, { status: 400 });
  }
  if (String(password).length < 6) {
    return NextResponse.json({ error: "Mật khẩu tối thiểu 6 ký tự" }, { status: 400 });
  }

  const exists = await User.findOne({ email: String(email).toLowerCase().trim() });
  if (exists) {
    return NextResponse.json({ error: "Email đã tồn tại" }, { status: 409 });
  }

  const user = await User.create({
    name: String(name).trim(),
    email: String(email).toLowerCase().trim(),
    passwordHash: hashPassword(String(password)),
    role: role === "admin" ? "admin" : "mkt",
    employeeKey: String(email).toLowerCase().trim(),
  });

  return NextResponse.json({ ok: true, user: { id: user._id, name: user.name, role: user.role } });
}
