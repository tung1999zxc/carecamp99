"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";

import HomeView from "@/components/pages/HomeView";
import QuickCampView from "@/components/pages/QuickCampView";
import SettingsView from "@/components/pages/SettingsView";
import CareCampView from "@/components/pages/CareCampView";
import ReportsView from "@/components/pages/ReportsView";
import ChatbotView from "@/components/pages/ChatbotView";
import AccountsView from "@/components/pages/AccountsView";
import AdAccountsView from "@/components/pages/AdAccountsView";
import ExtensionView from "@/components/pages/ExtensionView";

/* --------------------------------------------------------------------------
 * Bảng đồ route -> component
 * -------------------------------------------------------------------------- */
const VIEWS = {
  "/": HomeView,
  "/quick-camp": QuickCampView,
  "/settings": SettingsView,
  "/care-camp": CareCampView,
  "/care-camp/reports": ReportsView,
  "/chatbot": ChatbotView,
  "/accounts": AccountsView,
  "/ad-accounts": AdAccountsView,
  "/extension": ExtensionView,
};

/** Chuẩn hoá pathname về đúng key có trong VIEWS (hỗ trợ route con) */
function resolveKey(pathname) {
  if (!pathname) return "/";
  if (VIEWS[pathname]) return pathname;
  const found = Object.keys(VIEWS)
    .filter((k) => k !== "/")
    .sort((a, b) => b.length - a.length)
    .find((k) => pathname === k || pathname.startsWith(k + "/"));
  return found || "/";
}

/* --------------------------------------------------------------------------
 * KeepAliveShell
 * - Giữ mọi trang đã từng mở trong DOM (display:none khi không active)
 * - Chuyển qua lại giữa các mục KHÔNG remount => KHÔNG fetch lại dữ liệu
 * -------------------------------------------------------------------------- */
export default function KeepAliveShell() {
  const pathname = usePathname() || "/";
  const currentKey = resolveKey(pathname);

  // Danh sách các route đã từng được mở (giữ thứ tự mở lần đầu)
  const [visited, setVisited] = useState(() => [currentKey]);
  const visitedRef = useRef(visited);
  visitedRef.current = visited;

  // Thêm route mới vào danh sách giữ lại (không render lại các route cũ)
  useEffect(() => {
    if (!visitedRef.current.includes(currentKey)) {
      setVisited((prev) =>
        prev.includes(currentKey) ? prev : [...prev, currentKey]
      );
    }
  }, [currentKey]);

  // Luôn render view hiện tại ngay (không chờ effect) để tránh nháy trắng
  const panes = visited.includes(currentKey)
    ? visited
    : [...visited, currentKey];

  return (
    <div className="keep-alive-root">
      {panes.map((key) => {
        const View = VIEWS[key];
        if (!View) return null;
        const isActive = key === currentKey;
        return (
          <div
            key={key}
            data-keepalive-view={key}
            className={isActive ? "keep-alive-pane active" : "keep-alive-pane"}
            style={
              isActive
                ? undefined
                : {
                    // Vẫn nằm trong flow nên có width thật (Ant Design Table
                    // đo được kích thước cột), nhưng bị ẩn hoàn toàn.
                    height: 0,
                    overflow: "hidden",
                    visibility: "hidden",
                    pointerEvents: "none",
                  }
            }
            aria-hidden={isActive ? undefined : true}
          >
            <View />
          </div>
        );
      })}
    </div>
  );
}
