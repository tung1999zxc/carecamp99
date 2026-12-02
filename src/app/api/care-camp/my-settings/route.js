import { NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { getOwnerContext } from "@/lib/carecamp";
import {
  getEmployeeSettings,
  maskToken,
  saveEmployeeSettings,
  syncAdsetConfigs,
} from "@/lib/careCampService";
import { withJsonErrors } from "@/lib/apiHandler";

export const dynamic = "force-dynamic";

/** GET — cấu hình của nhân viên đang đăng nhập (token đã che) */
async function __GET(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const ctx = await getOwnerContext(user);
  const settings = await getEmployeeSettings(ctx.ownerKey);

  return NextResponse.json({
    data: {
      ...settings,
      token: maskToken(settings.token),
      hasToken: !!settings.token,
    },
  });
}

/** PUT — lưu cấu hình của nhân viên đang đăng nhập */
async function __PUT(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const ctx = await getOwnerContext(user);
  const body = await req.json();
  const patch = {};

  // KHÔNG nhận `token` từ client: token chỉ được lưu bởi OAuth callback
  // (/api/care-camp/facebook/callback) sau khi đổi code thành công.
  if (body.accounts !== undefined)
    patch.accounts = (Array.isArray(body.accounts) ? body.accounts : []).map(
      (a) => ({
        id: String(a.id || "").replace(/^act_/i, "").trim(),
        name: String(a.name || a.id || "").trim(),
      })
    );
  if (body.monitored !== undefined) patch.monitored = body.monitored;
  if (body.prevResults !== undefined) patch.prevResults = body.prevResults;
  ["maxSpend", "maxPrice", "maxCpm", "maxCpc"].forEach((k) => {
    if (body[k] !== undefined && body[k] !== null && body[k] !== "")
      patch[k] = Number(body[k]);
  });
  ["useCpl", "useCpc", "useCpcCombo", "useCpmCombo", "pauseCampaignToo", "running"].forEach(
    (k) => {
      if (typeof body[k] === "boolean") patch[k] = body[k];
    }
  );

  let saved;
  try {
    saved = await saveEmployeeSettings(ctx.ownerKey, patch);
  } catch (e) {
    return NextResponse.json(
      { error: e?.message || "Lỗi lưu cấu hình." },
      { status: 400 }
    );
  }

  // Đồng bộ cấu hình riêng từng nhóm (dùng cho trang Cấu hình)
  if (patch.monitored !== undefined) {
    try {
      await syncAdsetConfigs(ctx.ownerKey, patch.monitored, {
        maxPrice: patch.maxPrice ?? saved.maxPrice,
        maxCpm: patch.maxCpm ?? saved.maxCpm,
        maxCpc: patch.maxCpc ?? saved.maxCpc,
      });
    } catch (e) {
      console.error("Lỗi đồng bộ cấu hình nhóm:", e);
    }
  }

  return NextResponse.json({
    message: "Đã lưu cấu hình",
    data: { ...saved, token: maskToken(saved.token), hasToken: !!saved.token },
  });
}

/** DELETE — xoá cấu hình + snapshot của nhân viên đang đăng nhập */
async function __DELETE(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const ctx = await getOwnerContext(user);
  const { connectDB } = await import("@/lib/db");
  const { CareCampEmployee, CampSettings, CampDailyStat } = await import(
    "@/lib/models"
  );
  await connectDB();

  await CareCampEmployee.deleteOne({ employeeKey: ctx.ownerKey });
  await CampSettings.deleteOne({ ownerKey: ctx.ownerKey });
  await CampDailyStat.deleteMany({ ownerKey: ctx.ownerKey });

  return NextResponse.json({ message: "Đã xoá cấu hình của nhân viên" });
}

export const GET = withJsonErrors(__GET);
export const PUT = withJsonErrors(__PUT);
export const DELETE = withJsonErrors(__DELETE);
