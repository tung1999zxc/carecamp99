"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const MENU = [
  { href: "/", icon: "🏠", title: "Trang Chủ" },
  { href: "/quick-camp", icon: "🚀", title: "Lên Camp Nhanh" },
  { href: "/settings", icon: "⚙️", title: "Cấu Hình" },
  { href: "/care-camp", icon: "✂️", title: "Tắt Camp Tự Động" },
  { href: "/care-camp/reports", icon: "📅", title: "Báo Cáo Care Camp" },
  { href: "/chatbot", icon: "💬", title: "Chat Bot" },
  { href: "/accounts", icon: "👤", title: "Tài Khoản" },
  { href: "/ad-accounts", icon: "💼", title: "Tài Khoản QC" },
  { href: "/extension", icon: "🔌", title: "Cầu Nối Extension" },
];

export default function SidebarMenu({ user }) {
  const pathname = usePathname() || "/";

  return (
    <div className="sidebar-right">
      {MENU.map((m) => {
        // Route con (vd /care-camp/reports) làm mục cha (/care-camp) không được sáng
        const isChildRoute = MENU.some(
          (x) => x.href !== m.href && x.href.startsWith(m.href + "/")
        );
        let active;
        if (isChildRoute) {
          active = pathname === m.href;
        } else if (m.href === "/") {
          active = pathname === "/";
        } else {
          active = pathname.startsWith(m.href);
        }
        return (
          <Link
            key={m.href}
            href={m.href}
            className={`sidebar-icon ${active ? "active-icon" : ""}`}
            title={m.title}
          >
            {m.icon}
            <span className="tip">{m.title}</span>
          </Link>
        );
      })}
      <div className="divider" />
      <div className="sidebar-icon" title={user?.name || ""}>
        {user?.role === "admin" ? "🛡️" : "👤"}
        <span className="tip">
          {user?.name} — {user?.role === "admin" ? "Admin" : "MKT"}
        </span>
      </div>
    </div>
  );
}
