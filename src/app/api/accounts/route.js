import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import { getUserFromRequest, hashPassword, verifyPassword } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import { CareCampEmployee, User } from "@/lib/models";
import { createUserWithEmployee } from "@/lib/carecamp";

export const dynamic = "force-dynamic";

async function __GET(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  await connectDB();
  if (user.role === "admin") {
    const users = await User.find({}).select("-passwordHash").lean();
    return NextResponse.json({ ok: true, users });
  }

  const emp = await CareCampEmployee.findOne({ employeeKey: user.employeeKey || user.email }).lean();
  return NextResponse.json({
    ok: true,
    me: {
      name: user.name,
      email: user.email,
      role: user.role,
      telegramBotToken: user.telegramBotToken || "",
      telegramChatId: user.telegramChatId || "",
      accessToken: emp?.accessToken || "",
      accountIds: emp?.accountIds || [],
      lastSyncAt: emp?.lastSyncAt || null,
    },
  });
}

async function __POST(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const body = await req.json();
  await connectDB();

  /* ---- Admin tạo tài khoản mới ---- */
  if (body.action === "create-user" && user.role === "admin") {
    const { name, email, password, role } = body;
    if (!name || !email || !password)
      return NextResponse.json({ error: "Thiếu thông tin" }, { status: 400 });
    if (String(password).length < 6)
      return NextResponse.json({ error: "Mật khẩu tối thiểu 6 ký tự" }, { status: 400 });

    const mail = String(email).toLowerCase().trim();
    if (await User.findOne({ email: mail }))
      return NextResponse.json({ error: "Email đã tồn tại" }, { status: 409 });

    // Tạo cả `users` và `carecampemployees` trong một lần — nhân viên có hồ sơ
    // ngay từ đầu nên các API đọc theo hồ sơ không bị trả về rỗng.
    let created;
    try {
      created = await createUserWithEmployee({
        name,
        email: mail,
        password,
        role: role === "admin" ? "admin" : "mkt",
        active: true,
      });
    } catch (e) {
      const status = /tồn tại/i.test(e.message) ? 409 : 400;
      return NextResponse.json({ error: e.message }, { status });
    }

    const newUser = created.user;
    return NextResponse.json({
      ok: true,
      user: {
        id: newUser._id,
        name: newUser.name,
        email: newUser.email,
        role: newUser.role,
        ownerKey: created.ownerKey,
      },
    });
  }

  /* ---- Cập nhật cấu hình Telegram của chính mình ---- */
  if (body.action === "update-telegram") {
    await User.updateOne(
      { _id: user._id },
      {
        $set: {
          telegramBotToken: String(body.telegramBotToken || "").trim(),
          telegramChatId: String(body.telegramChatId || "").trim(),
        },
      }
    );
    return NextResponse.json({ ok: true });
  }

  /* ---- Đổi mật khẩu ---- */
  if (body.action === "change-password") {
    const { oldPassword, newPassword } = body;
    if (String(body.newPassword || "").length < 6)
      return NextResponse.json({ error: "Mật khẩu mới tối thiểu 6 ký tự" }, { status: 400 });
    if (!verifyPassword(String(body.oldPassword || ""), user.passwordHash))
      return NextResponse.json({ error: "Mật khẩu cũ không đúng" }, { status: 401 });
    await User.updateOne({ _id: user._id }, { $set: { passwordHash: hashPassword(String(newPassword)) } });
    return NextResponse.json({ ok: true });
  }

  /* ---- Admin bật/tắt tài khoản ---- */
  if (body.action === "toggle-active" && user.role === "admin") {
    await User.updateOne({ _id: body.userId }, { $set: { active: !!body.active } });
    return NextResponse.json({ ok: true });
  }

  /* ---- Xóa tài khoản (admin) ---- */
  if (body.action === "delete-user" && user.role === "admin") {
    if (String(body.userId) === String(user._id))
      return NextResponse.json({ error: "Không thể xóa chính mình" }, { status: 400 });
    const target = await User.findById(body.userId).select("email employeeKey role").lean();
    if (!target) return NextResponse.json({ error: "Không tìm thấy tài khoản" }, { status: 404 });
    await User.deleteOne({ _id: body.userId });
    // Xóa hồ sơ nhân viên theo employeeKey thật của user (không dựa vào body.email
    // để tránh sót lại bản ghi rác khi email đã bị đổi).
    const empKey = target.employeeKey || target.email;
    if (empKey) await CareCampEmployee.deleteOne({ employeeKey: empKey });
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: "Action không hợp lệ" }, { status: 400 });
}

export const GET = withJsonErrors(__GET);
export const POST = withJsonErrors(__POST);
