import { connectDB } from "./db";
import { CareCampEmployee, User } from "./models";
import { normalizeAccountIds } from "./meta";
import { hashPassword } from "./auth";

export const GLOBAL_KEY = "global";

/**
 * Tạo tài khoản người dùng + hồ sơ nhân viên (careCampEmployees) đi kèm.
 * Luồng duy nhất dùng chung cho mọi cách đăng ký/tạo tài khoản
 * (extension, web dashboard, trang đăng ký) để tránh tình trạng
 * user có nhưng thiếu hồ sơ nhân viên → API đọc theo hồ sơ trả về rỗng.
 *
 * @param {object} params
 * @param {string} params.name
 * @param {string} params.email
 * @param {string} params.password
 * @param {"admin"|"mkt"} [params.role]  role; mặc định "mkt"
 * @param {boolean} [params.active]
 * @returns {Promise<{user: import("mongoose").Document, ownerKey: string}>}
 */
export async function createUserWithEmployee({
  name,
  email,
  password,
  role = "mkt",
  active = true,
}) {
  await connectDB();

  const mail = String(email || "").toLowerCase().trim();
  const cleanName = String(name || "").trim();
  const finalRole = role === "admin" ? "admin" : "mkt";

  if (!cleanName || !mail || !password) {
    throw new Error("Thiếu thông tin");
  }
  if (String(password).length < 6) {
    throw new Error("Mật khẩu tối thiểu 6 ký tự");
  }
  if (await User.findOne({ email: mail })) {
    throw new Error("Email đã tồn tại");
  }

  const user = await User.create({
    name: cleanName,
    email: mail,
    passwordHash: hashPassword(String(password)),
    role: finalRole,
    employeeKey: mail,
    active,
  });

  // Admin dùng khoá chung "global" → không tạo hồ sơ nhân viên riêng.
  // Nhân viên MKT có hồ sơ riêng với employeeKey = email.
  const ownerKey = finalRole === "admin" ? GLOBAL_KEY : mail;

  if (finalRole === "mkt") {
    await CareCampEmployee.findOneAndUpdate(
      { employeeKey: ownerKey },
      {
        $set: { name: cleanName },
        $setOnInsert: { employeeKey: ownerKey, accessToken: "", accountIds: [] },
      },
      { upsert: true }
    );
  }

  return { user, ownerKey };
}

/**
 * Bảo đảm bản ghi `careCampEmployees` tồn tại cho một ownerKey.
 * Dùng chung cho: đăng nhập extension, lần đầu vào /care-camp, ...
 * - ownerKey "global" (admin): chỉ tạo nếu chưa có, không ghi đè tên của
 *   bản ghi chung (có thể đã được đặt bởi admin khác).
 * - ownerKey cá nhân (mkt): tạo nếu chưa có và cập nhật tên theo user.
 */
export async function ensureEmployeeProfile(ownerKey, name) {
  await connectDB();
  if (!ownerKey) return null;

  const cleanName = String(name || "").trim() || ownerKey;

  // Không ghi đè tên của bản ghi chung "global" (có thể đã được đặt bởi admin khác).
  const isGlobal = ownerKey === GLOBAL_KEY;
  const update = {
    $setOnInsert: { employeeKey: ownerKey, accessToken: "", accountIds: [] },
  };
  if (isGlobal) {
    update.$setOnInsert.name = cleanName;
  } else {
    update.$set = { name: cleanName };
  }

  await CareCampEmployee.findOneAndUpdate(
    { employeeKey: ownerKey },
    update,
    { upsert: true }
  );
  return CareCampEmployee.findOne({ employeeKey: ownerKey }).lean();
}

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
    emp = await ensureEmployeeProfile(ownerKey, user?.name || ownerKey);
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
