import { connectDB } from "./db";
import { CareCampEmployee, User } from "./models";
import { normalizeAccountIds } from "./meta";

export const GLOBAL_KEY = "global";

/**
 * Lấy ngữ cảnh làm việc của người dùng:
 * - Nhân viên MKT: token + danh sách ID tài khoản QC của riêng họ (careCampEmployees)
 * - Admin: token chung fallback (careCampEmployees với employeeKey = "global")
 */
export async function getOwnerContext(user) {
  await connectDB();

  // Admin dùng khoá "global" (token chung), không tạo bản ghi nhân viên riêng
  const ownerKey =
    user?.role === "admin"
      ? GLOBAL_KEY
      : user?.employeeKey || user?.email || GLOBAL_KEY;

  let emp = await CareCampEmployee.findOne({ employeeKey: ownerKey });
  if (!emp && user?.role !== "admin") {
    // Tự tạo bản ghi nhân viên khi user lần đầu vào /care-camp
    emp = await CareCampEmployee.create({
      employeeKey: ownerKey,
      name: user?.name || ownerKey,
      accessToken: "",
      accountIds: [],
    });
  }

  let token = emp?.accessToken || "";
  let accountIds = emp?.accountIds || [];

  if ((!token || accountIds.length === 0) && user?.role === "admin") {
    const shared = await CareCampEmployee.findOne({ employeeKey: GLOBAL_KEY });
    if (shared) {
      token = token || shared.accessToken || "";
      accountIds = accountIds.length ? accountIds : shared.accountIds || [];
    }
  }

  return {
    ownerKey,
    employeeName: emp?.name || user?.name || ownerKey,
    token,
    accountIds: normalizeAccountIds(accountIds),
    employee: emp,
  };
}

export async function getUsersWithTelegram() {
  await connectDB();
  return User.find({ active: true }).lean();
}
