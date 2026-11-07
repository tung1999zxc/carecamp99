import { loadEnv } from "./loadEnv.mjs";

loadEnv(".env");

if (!process.env.MONGODB_URI) {
  console.error("❌ Thiếu MONGODB_URI. Hãy kiểm tra file .env ở thư mục gốc project.");
  console.error("   Ví dụ: MONGODB_URI=mongodb+srv://user:pass@cluster0.xxxx.mongodb.net/carecamp");
  process.exit(1);
}

const mongoose = (await import("mongoose")).default;
const crypto = await import("crypto");

const email = (process.env.ADMIN_EMAIL || "admin@gmail.com").toLowerCase();
const password = process.env.ADMIN_PASSWORD || "admin123";

const UserSchema = new mongoose.Schema(
  {
    email: { type: String, unique: true },
    passwordHash: String,
    name: String,
    role: { type: String, default: "mkt" },
    telegramBotToken: { type: String, default: "" },
    telegramChatId: { type: String, default: "" },
    employeeKey: { type: String, default: "" },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

const User = mongoose.models.User || mongoose.model("User", UserSchema);

const salt = crypto.randomBytes(16).toString("hex");
const hash = crypto
  .pbkdf2Sync(password, salt, 10000, 64, "sha512")
  .toString("hex");

await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
console.log("✔ Đã kết nối MongoDB");

const exists = await User.findOne({ email });
if (exists) {
  console.log(`✔ Admin đã tồn tại: ${email} (không tạo lại)`);
} else {
  await User.create({
    name: "Admin",
    email,
    passwordHash: `${salt}:${hash}`,
    role: "admin",
    employeeKey: email,
  });
  console.log(`✔ Đã tạo admin: ${email} / ${password}`);
}

await mongoose.disconnect();
process.exit(0);
