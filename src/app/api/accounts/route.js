import { NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import { CareCampEmployee, User } from "@/lib/models";
import { hashPassword } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req) {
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

export async function POST(req) {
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

    const created = await User.create({
      name: String(name).trim(),
      email: mail,
      passwordHash: hashPassword(String(password)),
      role: role === "admin" ? "admin" : "mkt",
      employeeKey: mail,
    });
    return NextResponse.json({ ok: true, user: { id: created._id, name: created.name, email: created.email, role: created.role } });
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
    if (!newPassword || String(newPassword).length < 6)
      return NextResponse.json({ error: "Mật khẩu mới tối thiểu 6 ký tự" }, { status: 400 });
    const { verifyPassword } = await import("@/lib/auth");
    if (!verifyPassword(String(oldPassword || ""), user.passwordHash))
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
    await User.deleteOne({ _id: body.userId });
    await CareCampEmployee.deleteOne({ employeeKey: body.email });
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: "Action không hợp lệ" }, { status: 400 });
}
