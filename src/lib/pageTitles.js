export const pageTitles = {
  "/": "Trang Chủ",
  "/quick-camp": "Lên Camp Nhanh",
  "/care-camp": "Tắt Camp Tự Động",
  "/care-camp/reports": "Báo Cáo Care Camp",
  "/settings": "Cấu Hình",
  "/ad-accounts": "Quản lý tài khoản quảng cáo",
  "/chatbot": "Chat Bot",
  "/accounts": "Tài Khoản",
  "/login": "Đăng Nhập",
};

export function getPageTitle(pathname) {
  if (!pathname) return pageTitles["/"];
  if (pageTitles[pathname]) return pageTitles[pathname];
  const found = Object.keys(pageTitles).find((k) => k !== "/" && pathname.startsWith(k));
  return found ? pageTitles[found] : "Care Camp";
}
