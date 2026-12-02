/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Cho phép build vào thư mục riêng (tránh xung đột với dev server đang chạy).
  distDir: process.env.NEXT_DIST_DIR || ".next",
};

export default nextConfig;
