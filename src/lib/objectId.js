import mongoose from "mongoose";

/**
 * Ép chuỗi 24 ký tự hex thành ObjectId.
 *
 * LÝ DO CẦN:
 * `AdAccountProfile.tokenId` được lưu dạng STRING trong MongoDB
 * (String(row._id)), còn `FbToken._id` là ObjectId. Mongoose KHÔNG tự cast
 * string → ObjectId khi query với điều kiện `_id: { $in: [...] }`, nên
 * query sẽ không trả về token nào → mất liên kết tài khoản ↔ token.
 *
 * @param {string|import("mongoose").Types.ObjectId} value
 * @returns {import("mongoose").Types.ObjectId|null}
 */
export function toObjectId(value) {
  if (!value) return null;
  if (value instanceof mongoose.Types.ObjectId) return value;
  const str = String(value).trim();
  if (!/^[0-9a-fA-F]{24}$/.test(str)) return null;
  try {
    return new mongoose.Types.ObjectId(str);
  } catch {
    return null;
  }
}
