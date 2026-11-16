import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import { connectDB } from "@/lib/db";
import { CareCampEmployee, FbToken, AdAccountProfile } from "@/lib/models";
import { getExtensionUser, ownerKeyOf } from "@/lib/extensionAuth";
import { extensionJson, extensionPreflight } from "@/lib/extensionCors";
import { isLikelyMetaToken } from "@/lib/metaToken";

export const dynamic = "force-dynamic";

export async function OPTIONS(req) {
  return extensionPreflight(req);
}

/**
 * GET /api/extension/token-status
 * Trạng thái token của nhân viên đang đăng nhập — dùng cho trang
 * "Cầu nối Extension" để kiểm tra token đã vào DB hay chưa.
 */
async function __GET(req) {
  const user = await getExtensionUser(req);
  if (!user) {
    return extensionJson({ error: "Chưa đăng nhập." }, { status: 401 }, req);
  }

  const ownerKey = ownerKeyOf(user);
  await connectDB();

  const emp = await CareCampEmployee.findOne({ employeeKey: ownerKey }).lean();
  const tokenRows = await FbToken.find({ ownerKey })
    .sort({ isPrimary: -1, updatedAt: -1 })
    .lean();
  const profiles = await AdAccountProfile.find({
    ownerKey,
    missing: { $ne: true },
  })
    .select("accountId")
    .lean();

  const accessToken = String(emp?.accessToken || "");
  const mask = (t) =>
    t ? `••••${String(t).slice(-6)} (${String(t).length} ký tự)` : "";

  return extensionJson(
    {
      ok: true,
      ownerKey,
      employeeName: emp?.name || user.name,
      hasToken: !!accessToken,
      maskedToken: mask(accessToken),
      tokenLooksValid: isLikelyMetaToken(accessToken),
      accountIds: emp?.accountIds || [],
      accountsCount: (emp?.accountIds || []).length,
      profilesCount: profiles.length,
      lastSyncAt: emp?.lastSyncAt || null,
      tokens: tokenRows.map((row) => ({
        id: String(row._id),
        label: row.label || "Token",
        fbUserName: row.fbUserName || "",
        fbUserId: row.fbUserId || "",
        isPrimary: !!row.isPrimary,
        masked: mask(row.accessToken),
        lastError: row.lastError || "",
        warning: row.warning || "",
        lastSyncAt: row.lastSyncAt || null,
      })),
    },
    {},
    req
  );
}

export const GET = withJsonErrors(__GET);
