import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import { connectDB } from "@/lib/db";
import { User } from "@/lib/models";
import { createUserWithEmployee } from "@/lib/carecamp";

/**
 * POST /api/auth/register — đăng ký tài khoản từ trang web.
 *
 * Bảo mật: role cố định "mkt" (không cho tự nâng quyền admin).
 * Chỉ admin đã đăng nhập mới tạo được tài khoản admin qua
 * POST /api/accounts với action = "create-user".
 */
async function __POST(req) {
  await connectDB();
  const { name, email, password } = await req.json();

  if (!name || !email || !password) {
    return NextResponse.json({ error: "Thiếu thông tin" }, { status: 400 });
  }
  if (String(password).length < 6) {
    return NextResponse.json({ error: "Mật khẩu tối thiểu 6 ký tự" }, { status: 400 });
  }

  const mail = String(email).toLowerCase().trim();
  const exists = await User.findOne({ email: mail });
  if (exists) {
    return NextResponse.json({ error: "Email đã tồn tại" }, { status: 409 });
  }

  // Tạo cả `users` và `carecampemployees` để nhân viên có hồ sơ ngay từ đầu.
  let created;
  try {
    created = await createUserWithEmployee({
      name,
      email: mail,
      password,
      role: "mkt",
      active: true,
    });
  } catch (e) {
    const status = /tồn tại/i.test(e.message) ? 409 : 400;
    return NextResponse.json({ error: e.message }, { status });
  }

  const user = created.user;
  return NextResponse.json({
    ok: true,
    user: {
      id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      ownerKey: created.ownerKey,
    },
  });
}

export const POST = withJsonErrors(__POST);
