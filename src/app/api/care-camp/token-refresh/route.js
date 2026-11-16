import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import { getUserFromRequest } from "@/lib/auth";
import { getOwnerContext } from "@/lib/carecamp";
import { connectDB } from "@/lib/db";
import { CareCampEmployee } from "@/lib/models";
import { refreshToken } from "@/lib/facebookAuth";

export const dynamic = "force-dynamic";

/** Gia hạn Access Token 60 ngày (dùng khi token sắp hết hạn) */
async function __POST(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const ctx = await getOwnerContext(user);
  if (!ctx.token)
    return NextResponse.json({ error: "Chưa có token để gia hạn" }, { status: 400 });

  try {
    const data = await refreshToken(ctx.token);
    await connectDB();
    await CareCampEmployee.findOneAndUpdate(
      { employeeKey: ctx.ownerKey },
      {
        $set: { accessToken: data.accessToken, lastSyncAt: new Date() },
        $setOnInsert: { employeeKey: ctx.ownerKey },
      },
      { upsert: true }
    );
    return NextResponse.json({
      ok: true,
      expiresIn: data.expiresIn,
      message: "✅ Đã gia hạn token thành công",
    });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 400 });
  }
}

export const POST = withJsonErrors(__POST);
