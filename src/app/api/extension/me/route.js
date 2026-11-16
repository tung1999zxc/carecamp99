import { getExtensionUser, ownerKeyOf } from "@/lib/extensionAuth";
import { withJsonErrors } from "@/lib/apiHandler";
import { extensionJson, extensionPreflight } from "@/lib/extensionCors";

export const dynamic = "force-dynamic";

export async function OPTIONS(req) {
  return extensionPreflight(req);
}

/** GET /api/extension/me — thông tin user đang đăng nhập (từ extension). */
async function __GET(req) {
  const user = await getExtensionUser(req);
  if (!user) {
    return extensionJson({ error: "Chưa đăng nhập." }, { status: 401 }, req);
  }
  return extensionJson(
    {
      ok: true,
      user: {
        id: user._id.toString(),
        name: user.name,
        email: user.email,
        role: user.role,
        ownerKey: ownerKeyOf(user),
      },
    },
    {},
    req
  );
}

export const GET = withJsonErrors(__GET);
