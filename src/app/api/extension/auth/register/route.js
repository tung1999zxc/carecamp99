import { connectDB } from "@/lib/db";
import { withJsonErrors } from "@/lib/apiHandler";
import { signExtensionToken } from "@/lib/extensionAuth";
import { extensionJson, extensionPreflight } from "@/lib/extensionCors";
import { createUserWithEmployee } from "@/lib/carecamp";

export const dynamic = "force-dynamic";

export async function OPTIONS(req) {
  return extensionPreflight(req);
}

/**
 * POST /api/extension/auth/register
 * Đăng ký tài khoản nhân viên từ extension:
 *   - tạo bản ghi trong collection `users`
 *   - tạo bản ghi trong collection `carecampemployees` (token + danh sách TKQC)
 *   - trả về token Bearer để extension gọi các API khác
 *
 * Bảo mật: extension luôn đăng ký với role "mkt".
 * Không cho phép tự nâng quyền "admin" vì admin dùng ownerKey "global" —
 * sẽ đụng với token/tài khoản chung của toàn hệ thống.
 * Chỉ admin đăng nhập web mới có thể tạo tài khoản admin.
 */
async function __POST(req) {
  let body = {};
  try {
    body = await req.json();
  } catch {
    return extensionJson({ error: "Dữ liệu không hợp lệ." }, { status: 400 }, req);
  }

  const name = String(body.name || "").trim();
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");

  if (!name || !email || !password) {
    return extensionJson(
      { error: "Thiếu họ tên, email hoặc mật khẩu." },
      { status: 400 },
      req
    );
  }
  if (password.length < 6) {
    return extensionJson(
      { error: "Mật khẩu tối thiểu 6 ký tự." },
      { status: 400 },
      req
    );
  }

  await connectDB();

  // Role cố định "mkt" — extension không được tự nâng quyền admin.
  let created;
  try {
    created = await createUserWithEmployee({
      name,
      email,
      password,
      role: "mkt",
      active: true,
    });
  } catch (e) {
    const status = /tồn tại/i.test(e.message) ? 409 : 400;
    return extensionJson({ error: e.message }, { status }, req);
  }

  const user = created.user;

  return extensionJson(
    {
      ok: true,
      token: signExtensionToken(user),
      user: {
        id: user._id.toString(),
        name: user.name,
        email: user.email,
        role: user.role,
        ownerKey: created.ownerKey,
      },
    },
    {},
    req
  );
}

export const POST = withJsonErrors(__POST);
