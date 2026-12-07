import mongoose from "mongoose";

// Cache promise (không phải connection) để các request song song
// chỉ khởi tạo 1 kết nối duy nhất — tránh lỗi
// "Cannot call `users.findOne()` before initial connection is complete".
let cached = global._mongooseConnPromise;

/**
 * Một số mạng (VPN công ty, Wi-Fi nhà, mạng di động VN) chặn/hung treo
 * TLS 1.3 handshake tới shard primary của MongoDB Atlas → driver báo
 * `MongooseServerSelectionError: read ECONNRESET` dù ping/tcp vẫn thông.
 *
 * Khi đó, ép TLS 1.2 là kết nối được. Hàm này thử URI gốc trước, nếu fail
 * thì tự thêm `secureProtocol=TLSv1_2_method` và thử lại 1 lần.
 */
function withTls12Fallback(uri) {
  if (!uri || /secureProtocol=/i.test(uri)) return uri;
  return uri.includes("?")
    ? `${uri}&secureProtocol=TLSv1_2_method`
    : `${uri}?secureProtocol=TLSv1_2_method`;
}

/**
 * Tuỳ chỉnh pool kết nối theo quy mô.
 *
 * `maxPoolSize` = số kết nối song song tới MongoDB. Mỗi request server
 * dùng 1 connection trong thời gian xử lý → pool phải ≥ số request
 * đồng thời.
 *
 * Ở 100.000 người dùng:
 *   - Vercel: mỗi instance có vài request đồng thời → 10 là đủ.
 *   - VPS tự host: 1 process xử lý hết → cần nhiều hơn.
 *
 * Có thể override bằng biến môi trường `MONGODB_MAX_POOL_SIZE`.
 */
const MAX_POOL_SIZE = Number(process.env.MONGODB_MAX_POOL_SIZE || 10);

const CONNECT_OPTIONS = {
  bufferCommands: false,
  maxPoolSize: MAX_POOL_SIZE,
  // Không chờ quá lâu: Atlas thường phản hồi nhanh nếu mạng ổn.
  serverSelectionTimeoutMS: 15000,
  connectTimeoutMS: 15000,
  socketTimeoutMS: 45000,
  retryWrites: true,
  // ⭐ Read preference.
  //   Mặc định "primary" — an toàn tuyệt đối (đọc thấy ngay tin vừa ghi).
  //   ⚠️ KHÔNG nên để "secondaryPreferred" mặc định: đọc từ replica có
  //   thể trễ vài ms → Delta API có thể BỎ SÓT tin vừa ghi (tin nhắn
  //   không hiện trên UI, đúng lỗi bạn gặp trước đó).
  //   Nếu muốn giảm tải cho primary, đặt MONGODB_READ_PREF=secondaryPreferred
  //   SAU KHI đã xác nhận replication lag của Atlas là < 100ms.
  readPreference: process.env.MONGODB_READ_PREF || "primary",
};

/** Mở 1 kết nối mới; reject nếu fail (không đụng cache). */
function attempt(target) {
  return mongoose.connect(target, CONNECT_OPTIONS);
}

export async function connectDB() {
  if (cached) return cached;

  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error("Thiếu MONGODB_URI trong .env");

  cached = attempt(uri)
    .catch((err) => {
      // Lần 2: ép TLS 1.2 (xử lý mạng chặn TLS 1.3 handshake).
      console.warn(
        `[db] Kết nối MongoDB thất bại (${err?.message || err}) — thử lại với TLS 1.2...`
      );
      // Đóng kết nối hỏng trước, nếu không mongoose sẽ báo
      // "Can't call openUri() on an active connection with different connection strings".
      return mongoose
        .disconnect()
        .catch(() => {})
        .then(() => attempt(withTls12Fallback(uri)));
    })
    .then((conn) => {
      global._mongooseConnPromise = cached;
      return conn;
    })
    .catch((err) => {
      // Cho phép thử lại ở request sau nếu kết nối thất bại
      global._mongooseConnPromise = null;
      cached = null;
      throw err;
    });

  global._mongooseConnPromise = cached;
  return cached;
}

export default connectDB;
