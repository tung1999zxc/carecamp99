import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import { getUserFromRequest } from "@/lib/auth";
import { getOwnerContext } from "@/lib/carecamp";
import {
  addToken,
  dashboard,
  deleteToken,
  loadToken,
  markPrimary,
  pickerData,
  removeGroup,
  removeProfiles,
  saveGroup,
  syncToken,
  updateAccounts,
} from "@/lib/adAccountAdmin";
import { FbToken } from "@/lib/models";
import { connectDB } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

async function gate(req) {
  const user = await getUserFromRequest(req);
  if (!user) return { error: NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 }) };
  const ctx = await getOwnerContext(user);
  return { user, ctx, isAdmin: user.role === "admin" };
}

async function __GET(req) {
  const bag = await gate(req);
  if (bag.error) return bag.error;
  const scope = new URL(req.url).searchParams.get("scope") || "";
  try {
    if (scope === "picker") {
      const data = await pickerData(bag.ctx.ownerKey);
      return NextResponse.json({ ok: true, ...data });
    }
    const data = await dashboard(bag.ctx.ownerKey, { isAdmin: bag.isAdmin });
    return NextResponse.json({ ok: true, ...data });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: e.message || "Không tải được tài khoản quảng cáo" },
      { status: 400 }
    );
  }
}

async function __POST(req) {
  const bag = await gate(req);
  if (bag.error) return bag.error;
  const { ctx, isAdmin } = bag;

  let body = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Dữ liệu không hợp lệ." }, { status: 400 });
  }

  try {
    let message = "Đã lưu.";
    if (body.action === "add-token") {
      const result = await addToken(ctx.ownerKey, {
        label: body.label,
        accessToken: body.accessToken,
        makePrimary: !!body.makePrimary,
      });
      message = result.message;
    } else if (body.action === "delete-token") {
      const row = await loadToken(body.tokenId, ctx.ownerKey, isAdmin);
      await deleteToken(row);
      message = "Đã gỡ token.";
    } else if (body.action === "set-primary") {
      const row = await loadToken(body.tokenId, ctx.ownerKey, isAdmin);
      await markPrimary(row);
      message = "Đã đặt token này làm token chính của Care Camp.";
    } else if (body.action === "sync") {
      const row = await loadToken(body.tokenId, ctx.ownerKey, isAdmin);
      const result = await syncToken(row);
      message = `Đã đồng bộ ${result.count} tài khoản từ ${row.label}.`;
      if (result.warnings.length) message += ` Cảnh báo: ${result.warnings[0]}`;
    } else if (body.action === "sync-mine") {
      await connectDB();
      const rows = await FbToken.find({ ownerKey: ctx.ownerKey });
      if (!rows.length) throw new Error("Chưa có token. Hãy thêm token của nick Facebook.");
      let total = 0;
      const problems = [];
      for (const row of rows) {
        try {
          const result = await syncToken(row);
          total += result.count;
          if (result.warnings[0]) problems.push(result.warnings[0]);
        } catch (e) {
          problems.push(`${row.label}: ${e.message}`);
        }
      }
      message = `Đã đồng bộ ${rows.length} token, ${total} lượt tài khoản.`;
      if (problems[0]) message += ` ${problems[0]}`;
    } else if (body.action === "save-group") {
      await saveGroup({
        id: body.id,
        ownerKey: ctx.ownerKey,
        name: body.name,
        note: body.note,
        isAdmin,
      });
      message = body.id ? "Đã đổi tên nhóm." : "Đã tạo nhóm.";
    } else if (body.action === "delete-group") {
      await removeGroup(body.id, ctx.ownerKey, isAdmin);
      message = "Đã xoá nhóm. Tài khoản trong nhóm vẫn còn trong danh sách.";
    } else if (body.action === "update-accounts" || body.action === "bulk-update") {
      const ids = Array.isArray(body.ids) ? body.ids : [];
      if (!ids.length) throw new Error("Chưa chọn tài khoản.");
      const patch = {};
      if (body.nickname !== undefined) patch.nickname = body.nickname;
      if (body.note !== undefined) patch.note = body.note;
      if (body.groupId !== undefined) patch.groupId = body.groupId;
      if (body.assigneeKey !== undefined) patch.assigneeKey = body.assigneeKey;
      const result = await updateAccounts(ids, patch, {
        ownerKey: ctx.ownerKey,
        isAdmin,
        lenient: body.action === "bulk-update",
      });
      message = `Đã cập nhật ${result.updated} tài khoản.`;
      if (result.skipped) message += ` Bỏ qua ${result.skipped} tài khoản không cùng người giữ.`;
    } else if (body.action === "remove-accounts") {
      const ids = Array.isArray(body.ids) ? body.ids : [];
      if (!ids.length) throw new Error("Chưa chọn tài khoản.");
      const count = await removeProfiles(ids, { ownerKey: ctx.ownerKey, isAdmin });
      message = `Đã gỡ ${count} tài khoản khỏi danh sách.`;
    } else {
      return NextResponse.json({ ok: false, error: "Thao tác không hợp lệ." }, { status: 400 });
    }

    const data = await dashboard(ctx.ownerKey, { isAdmin });
    return NextResponse.json({ ok: true, message, ...data });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e.message || "Lỗi" }, { status: 400 });
  }
}

export const GET = withJsonErrors(__GET);
export const POST = withJsonErrors(__POST);
