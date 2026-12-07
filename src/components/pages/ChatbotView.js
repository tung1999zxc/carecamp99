"use client";
import { readJson } from "@/lib/json";

import { useCallback, useEffect, useState } from "react";
import InboxMerged from "@/components/pages/InboxMerged";
import { AutoReplyPanel, MarketingPanel } from "@/components/pages/ChatbotPanels";

export default function ChatbotPage() {
  const [tab, setTab] = useState("inbox");
  const [pages, setPages] = useState([]);

  /** Danh sách Page đã chọn — dùng cho bộ lọc Page trong các panel. */
  const loadPages = useCallback(async () => {
    try {
      const res = await fetch("/api/care-camp/inbox?mode=selected", {
        cache: "no-store",
      });
      const data = await readJson(res);
      if (data.ok) setPages(data.pages || []);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    loadPages();
  }, [loadPages]);

  return (
    <div>
      <h1 className="page-title">💬 Chat Bot</h1>

      <div className="tabs">
        <div
          className={`tab ${tab === "inbox" ? "active" : ""}`}
          onClick={() => setTab("inbox")}
        >
          💬 Hộp Thư Các Page
        </div>
        <div
          className={`tab ${tab === "auto" ? "active" : ""}`}
          onClick={() => setTab("auto")}
        >
          🤖 Trả lời tự động
        </div>
        <div
          className={`tab ${tab === "marketing" ? "active" : ""}`}
          onClick={() => setTab("marketing")}
        >
          📣 Tiếp thị lại (2 tiếng)
        </div>
      </div>

      {/*
        ⚠️ QUAN TRỌNG — KHÔNG dùng `{tab === "x" && <Panel />}`:
        Cách đó UNMOUNT component khi đổi tab → mount lại khi quay về →
        useEffect chạy lại → gọi API lại từ đầu (mất dữ liệu đã tải,
        mất scroll, mất tin đang mở).

        Thay vào đó: giữ TẤT CẢ panel mounted, chỉ ẩn bằng CSS.
        Dữ liệu giữ nguyên, đổi tab không gọi lại API.
        Panel ẩn nhận `active={false}` để tự tạm dừng polling.
      */}
      <div style={{ display: tab === "inbox" ? "block" : "none" }}>
        <InboxMerged active={tab === "inbox"} />
      </div>
      <div style={{ display: tab === "auto" ? "block" : "none" }}>
        <AutoReplyPanel pages={pages} active={tab === "auto"} />
      </div>
      <div style={{ display: tab === "marketing" ? "block" : "none" }}>
        <MarketingPanel pages={pages} active={tab === "marketing"} />
      </div>
    </div>
  );
}
