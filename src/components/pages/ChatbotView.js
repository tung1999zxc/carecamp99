"use client";
import { readJson } from "@/lib/json";

import { useCallback, useEffect, useState } from "react";
import InboxMerged from "@/components/pages/InboxMerged";
import { AutoReplyPanel, MarketingPanel } from "@/components/pages/ChatbotPanels";

export default function ChatbotPage() {
  const [tab, setTab] = useState("inbox");
  const [tele, setTele] = useState({ botToken: "", chatId: "" });
  const [logs, setLogs] = useState([]);
  const [msg, setMsg] = useState(null);
  const [pages, setPages] = useState([]);

  const loadTele = useCallback(async () => {
    const res = await fetch("/api/care-camp/telegram", { cache: "no-store" });
    const data = await readJson(res);
    if (data.ok)
      setTele({ botToken: data.telegram.botToken, chatId: data.telegram.chatId });
  }, []);

  const loadLogs = useCallback(async () => {
    const res = await fetch("/api/care-camp/logs?limit=100", { cache: "no-store" });
    const data = await readJson(res);
    if (data.ok !== false) setLogs(data.data || []);
  }, []);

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
    loadTele();
    loadLogs();
    loadPages();
  }, [loadTele, loadLogs, loadPages]);

  async function saveTele() {
    const res = await fetch("/api/care-camp/telegram", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "save", ...tele }),
    });
    const data = await readJson(res);
    setMsg(
      data.ok
        ? { type: "green", text: "💾 Đã lưu cấu hình Telegram của bạn" }
        : { type: "red", text: data.error }
    );
  }

  async function testTele() {
    setMsg(null);
    const res = await fetch("/api/care-camp/telegram", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    const data = await readJson(res);
    setMsg(
      data.ok
        ? { type: "green", text: "✅ Đã gửi tin nhắn thử thành công" }
        : { type: "red", text: data.error }
    );
  }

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

      {tab === "inbox" && <InboxMerged />}
      {tab === "auto" && <AutoReplyPanel pages={pages} />}
      {tab === "marketing" && <MarketingPanel pages={pages} />}
    </div>
  );
}

function NotifyTab({ logs, reload }) {
  return (
    <div className="card">
      <div className="flex-between mb15">
        <h2 className="card-title" style={{ margin: 0, border: 0, padding: 0 }}>
          🔔 Nhóm Đã Tắt & Nâng Ngưỡng (đã gửi Telegram)
        </h2>
        <button className="btn btn-blue btn-sm" onClick={reload}>
          🔄 Tải lại
        </button>
      </div>
      <div className="table-wrapper">
        <table>
          <thead>
            <tr>
              <th>THỜI GIAN</th>
              <th>LOẠI</th>
              <th>NHÓM</th>
              <th>NỘI DUNG</th>
            </tr>
          </thead>
          <tbody>
            {logs.length === 0 && (
              <tr>
                <td colSpan={4} className="center muted" style={{ padding: 20 }}>
                  Chưa có sự kiện nào
                </td>
              </tr>
            )}
            {logs.map((l) => (
              <tr key={l._id}>
                <td className="muted">{new Date(l.createdAt).toLocaleString("vi-VN")}</td>
                <td>
                  <span
                    className={`badge ${
                      l.type === "quick_create"
                        ? "badge-green"
                        : l.type === "auto_pause"
                          ? "badge-red"
                          : l.type === "raise_threshold"
                            ? "badge-blue"
                            : "badge-gray"
                    }`}
                  >
                    {l.type === "quick_create"
                      ? "🚀 Lên camp"
                      : l.type === "auto_pause"
                        ? "🛑 Tự tắt"
                        : l.type === "auto_enable"
                          ? "♻️ Bật lại"
                          : l.type === "raise_threshold"
                            ? "🚀 Nâng ngưỡng"
                            : "✋ Thủ công"}
                  </span>
                </td>
                <td>{l.adsetName || "—"}</td>
                <td>{l.message}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
