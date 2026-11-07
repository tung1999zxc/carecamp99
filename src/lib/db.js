import mongoose from "mongoose";

// Cache promise (không phải connection) để các request song song
// chỉ khởi tạo 1 kết nối duy nhất — tránh lỗi
// "Cannot call `users.findOne()` before initial connection is complete".
let cached = global._mongooseConnPromise;

export async function connectDB() {
  if (cached) return cached;

  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error("Thiếu MONGODB_URI trong .env");

  cached = mongoose
    .connect(uri, {
      bufferCommands: false,
      maxPoolSize: 10,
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
