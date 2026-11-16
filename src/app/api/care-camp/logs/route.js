import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import { getUserFromRequest } from "@/lib/auth";
import { getOwnerContext } from "@/lib/carecamp";
import { connectDB } from "@/lib/db";
import { CampLog } from "@/lib/models";

export const dynamic = "force-dynamic";

/** GET /api/care-camp/logs?limit=100&date=YYYY-MM-DD&account=ID — nhật ký gần nhất của nhân viên đang đăng nhập */
async function __GET(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const url = new URL(req.url);
  const limit = Math.min(Number(url.searchParams.get("limit")) || 100, 500);
  const date = url.searchParams.get("date") || "";
  const account = url.searchParams.get("account") || "";
  const ctx = await getOwnerContext(user);

  const filter = { ownerKey: ctx.ownerKey };
  if (account) filter.accountId = account;
  if (date) {
    const start = new Date(`${date}T00:00:00`);
    const end = new Date(`${date}T23:59:59.999`);
    filter.createdAt = { $gte: start, $lte: end };
  }

  await connectDB();
  const logs = await CampLog.find(filter)
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();

  return NextResponse.json({ data: logs });
}

/** DELETE /api/care-camp/logs — xoá nhật ký của nhân viên đang đăng nhập */
async function __DELETE(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const ctx = await getOwnerContext(user);
  await connectDB();
  const res = await CampLog.deleteMany({ ownerKey: ctx.ownerKey });

  return NextResponse.json({ success: true, deleted: res.deletedCount });
}

export const GET = withJsonErrors(__GET);
export const DELETE = withJsonErrors(__DELETE);
