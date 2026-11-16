import { connectDB } from "@/lib/db";
import { withJsonErrors } from "@/lib/apiHandler";
import { User, CareCampEmployee } from "@/lib/models";
import { exchangeCodeForToken, getRedirectUri } from "@/lib/facebookAuth";
import { handleFacebookCallback } from "@/lib/facebookCallback";

export const dynamic = "force-dynamic";

/**
 * GET /api/auth/facebook/callback
 *   Luồng OAuth full-page (dùng khi vào trực tiếp từ trang Cài Đặt).
 *   Dùng chung logic với /api/care-camp/facebook/callback.
 */
async function __GET(req) {
  const redirectUri = getRedirectUri(req);

  return handleFacebookCallback(req, {
    redirectUri,
    exchangeCode: (code, uri) => exchangeCodeForToken(code, uri),
    saveToken: async (accessToken) => {
      await connectDB();

      const { searchParams } = new URL(req.url);
      const state = searchParams.get("state") || "";
      let uid = "";
      try {
        uid = JSON.parse(Buffer.from(state, "base64url").toString()).uid || "";
      } catch {
        /* ignore */
      }

      const user = uid ? await User.findById(uid) : null;
      if (!user) return "";

      const ownerKey =
        user.role === "admin" ? "global" : user.employeeKey || user.email;

      await CareCampEmployee.findOneAndUpdate(
        { employeeKey: ownerKey },
        {
          $set: { accessToken, name: user.name },
          $setOnInsert: { employeeKey: ownerKey },
        },
        { upsert: true }
      );

      return user.name || "";
    },
  });
}

export const GET = withJsonErrors(__GET);
