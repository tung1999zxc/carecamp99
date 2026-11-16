import { connectDB } from "@/lib/db";
import { withJsonErrors } from "@/lib/apiHandler";
import { User } from "@/lib/models";
import { verifyPassword } from "@/lib/auth";
import { signExtensionToken, ownerKeyOf } from "@/lib/extensionAuth";
import { extensionJson, extensionPreflight } from "@/lib/extensionCors";
import { ensureEmployeeProfile } from "@/lib/carecamp";

export const dynamic = "force-dynamic";

export async function OPTIONS(req) {
  return extensionPreflight(req);
}

/**
 * POST /api/extension/auth/login
 * Đăng nhập tài khoản nhân viên từ extension → trả token Bearer.
 * Nếu bản ghi `carecampemployees` chưa tồn tại thì tạo luôn.
 */
async function __POST(req) {
  let body = {};
  try {
    body = await req.json();
  } catch {
    return extensionJson({ error: "Dữ liệu không hợp lệ." }, { status: 400 }, req);
  }

  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");

  if (!email || !password) {
    return extensionJson(
      { error: "Thiếu email hoặc mật khẩu." },
      { status: 400 },
      req
    );
  }

  await connectDB();
  const user = await User.findOne({ email });
  if (!user || !verifyPassword(password, user.passwordHash)) {
    return extensionJson(
      { error: "Sai email hoặc mật khẩu." },
      { status: 401 },
      req
    );
  }
  if (!user.active) {
    return extensionJson(
      { error: "Tài khoản đã bị khoá." },
      { status: 403 },
      req
    );
  }

  const ownerKey = ownerKeyOf(user);
  await ensureEmployeeProfile(ownerKey, user.name);

  return extensionJson(
    {
      ok: true,
      token: signExtensionToken(user),
      user: {
        id: user._id.toString(),
        name: user.name,
        email: user.email,
        role: user.role,
        ownerKey,
      },
    },
    {},
    req
  );
}

export const POST = withJsonErrors(__POST);
