import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import SidebarMenu from "@/components/SidebarMenu";
import KeepAliveShell from "@/components/KeepAliveShell";

export default async function AppLayout({ children }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  // Chuyển Mongoose Document sang object thuần trước khi truyền cho Client Component
  const userSafe = {
    _id: user._id.toString(),
    email: user.email,
    name: user.name,
    role: user.role,
  };

  return (
    <div className="shell">
      <div className="main-area">
        <TopBar user={userSafe} />
        {/*
          KeepAliveShell giữ toàn bộ các mục đã mở trong DOM.
          Nội dung route hiện tại (children) không render trực tiếp nữa —
          shell tự hiển thị đúng view theo pathname.
        */}
        <KeepAliveShell />
      </div>
      <SidebarMenu user={userSafe} />
    </div>
  );
}

function TopBar({ user }) {
  return (
    <div className="topbar">
      <div className="flex">
        <strong style={{ fontSize: 16 }}>🎯 Care Camp</strong>
        <span className="chip">{user.role === "admin" ? "Admin" : "Nhân viên MKT"}</span>
      </div>
      <div className="flex">
        <span className="muted">{user.name} ({user.email})</span>
        <form action="/api/auth/logout" method="post">
          <button className="btn btn-red btn-sm" type="submit">
            Đăng xuất
          </button>
        </form>
      </div>
    </div>
  );
}
