import AntdProvider from "@/components/AntdProvider";
import "./globals.css";

export const metadata = {
  title: "Care Camp — Quản lý Facebook Ads",
  description:
    "Quản lý Facebook Ads nhiều nhân viên: theo dõi chỉ số, tự động tắt nhóm quảng cáo, báo cáo ngày, chatbot và cảnh báo Telegram.",
};

export default function RootLayout({ children }) {
  return (
    <html lang="vi">
      <body>
        <AntdProvider>{children}</AntdProvider>
      </body>
    </html>
  );
}
