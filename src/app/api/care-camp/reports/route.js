import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import { getUserFromRequest } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import { CampDailyStat, CareCampEmployee, User } from "@/lib/models";

export const dynamic = "force-dynamic";

/**
 * Admin chỉ đọc DB. Nhân viên chỉ thấy dữ liệu của chính mình.
 */
async function __GET(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const url = new URL(req.url);
  const date = url.searchParams.get("date") || "";
  const employee = url.searchParams.get("employee") || "";
  const account = url.searchParams.get("account") || "";

  await connectDB();

  const filter = {};
  if (date) filter.date = date;
  if (user.role !== "admin") {
    filter.ownerKey = user.employeeKey || user.email;
  } else if (employee) {
    filter.ownerKey = employee;
  }
  if (account) filter.accountId = account;

  const rows = await CampDailyStat.find(filter).sort({ createdAt: -1 }).lean();

  // Gom theo nhân viên
  const byEmployee = new Map();
  for (const r of rows) {
    if (!byEmployee.has(r.ownerKey)) {
      byEmployee.set(r.ownerKey, {
        ownerKey: r.ownerKey,
        employeeName: r.employeeName || r.ownerKey,
        date: r.date,
        totalGroups: 0,
        activeGroups: 0,
        totalSpend: 0,
        totalResults: 0,
        pricePerResult: 0,
        runtimeMinutes: 0,
        accounts: new Set(),
        details: [],
      });
    }
    const g = byEmployee.get(r.ownerKey);
    g.totalGroups += 1;
    if ((r.status || "").toUpperCase() === "ACTIVE") g.activeGroups += 1;
    g.totalSpend += Number(r.spend) || 0;
    g.totalResults += Number(r.results) || 0;
    if (r.accountId) g.accounts.add(r.accountId);
    g.details.push(r);
    if (r.startedAt) {
      const end = r.endedAt ? new Date(r.endedAt) : new Date();
      g.runtimeMinutes += Math.max(0, (end - new Date(r.startedAt)) / 60000);
    }
  }

  const result = [...byEmployee.values()].map((g) => ({
    ownerKey: g.ownerKey,
    employeeName: g.employeeName,
    date: g.date,
    totalGroups: g.totalGroups,
    activeGroups: g.activeGroups,
    totalSpend: Math.round(g.totalSpend),
    totalResults: g.totalResults,
    pricePerResult: g.totalResults > 0 ? Math.round(g.totalSpend / g.totalResults) : 0,
    runtimeMinutes: Math.round(g.runtimeMinutes),
    accountCount: g.accounts.size,
    accounts: [...g.accounts],
    details: g.details,
  }));

  // Danh sách nhân viên (tab "Nhân viên")
  let employees = [];
  if (user.role === "admin") {
    const emps = await CareCampEmployee.find().lean();
    const users = await User.find({ role: "mkt" }).lean();
    const statCount = await CampDailyStat.aggregate([
      { $group: { _id: "$ownerKey", groups: { $sum: 1 }, active: { $sum: 1 } } },
    ]);
    const statMap = new Map(statCount.map((s) => [s._id, s]));

    employees = [
      ...emps.map((e) => ({
        ownerKey: e.employeeKey,
        name: e.name,
        accountCount: (e.accountIds || []).length,
        hasToken: !!e.accessToken,
        lastSyncAt: e.lastSyncAt,
        monitoredGroups: statMap.get(e.employeeKey)?.groups || 0,
        activeGroups: statMap.get(e.employeeKey)?.active || 0,
        source: "careCampEmployees",
      })),
      ...users
        .filter((u) => !emps.find((e) => e.employeeKey === u.email))
        .map((u) => ({
          ownerKey: u.email,
          name: u.name,
          accountCount: 0,
          hasToken: false,
          lastSyncAt: null,
          monitoredGroups: 0,
          activeGroups: 0,
          source: "users",
        })),
    ];
  }

  const dates = await CampDailyStat.distinct("date", filter.ownerKey ? { ownerKey: filter.ownerKey } : {});

  // Thống kê theo ngày (dùng cho biểu đồ / bảng tổng hợp theo ngày ở Trang Chủ)
  // Bỏ qua filter.date để vẫn thấy xu hướng nhiều ngày, nhưng vẫn tôn trọng lọc tài khoản.
  const dailyMatch = { ...(filter.ownerKey ? { ownerKey: filter.ownerKey } : {}) };
  if (account) dailyMatch.accountId = account;

  const dailyRows = await CampDailyStat.aggregate([
    { $match: dailyMatch },
    {
      $group: {
        _id: "$date",
        spend: { $sum: { $ifNull: ["$spend", 0] } },
        results: { $sum: { $ifNull: ["$results", 0] } },
        groups: { $sum: 1 },
        active: {
          $sum: { $cond: [{ $eq: [{ $toUpper: { $ifNull: ["$status", ""] } }, "ACTIVE"] }, 1, 0] },
        },
        accounts: { $addToSet: "$accountId" },
      },
    },
    { $sort: { _id: -1 } },
  ]);

  // Danh sách tài khoản QC đã dùng (để lọc theo tài khoản)
  const accountRows = await CampDailyStat.aggregate([
    ...(filter.ownerKey ? [{ $match: { ownerKey: filter.ownerKey } }] : []),
    { $group: { _id: "$accountId", name: { $first: "$accountName" } } },
    { $match: { _id: { $nin: ["", null] } } },
  ]);

  return NextResponse.json({
    ok: true,
    groups: result,
    employees,
    dates: dates.sort().reverse(),
    daily: dailyRows.map((d) => ({
      date: d._id,
      totalSpend: Math.round(d.spend || 0),
      totalResults: d.results || 0,
      totalGroups: d.groups || 0,
      activeGroups: d.active || 0,
      pricePerResult:
        d.results > 0 ? Math.round((d.spend || 0) / d.results) : 0,
      accountCount: (d.accounts || []).filter(Boolean).length,
    })),
    accounts: accountRows
      .map((a) => ({ id: a._id, name: a.name || a._id }))
      .sort((a, b) => a.name.localeCompare(b.name, "vi")),
    role: user.role,
  });
}

export const GET = withJsonErrors(__GET);
