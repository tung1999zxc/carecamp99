"use client";
import { readJson } from "@/lib/json";

import { useEffect, useState } from "react";
import FacebookConfigCard from "@/components/FacebookConfigCard";

export default function SettingsPage() {
  const [tele, setTele] = useState({ botToken: "", chatId: "" });
  const [msg, setMsg] = useState(null);
  const [env, setEnv] = useState(null);
  const [redirectUri, setRedirectUri] = useState("");

  useEffect(() => {
    fetch("/api/care-camp/telegram", { cache: "no-store" })
      .then((r) => readJson(r))
      .then((d) => {
        if (d.ok) {
          setTele({ botToken: d.telegram.botToken, chatId: d.telegram.chatId });
          setEnv(d.telegram.envFallback);
        }
      });
    fetch("/api/care-camp/token-check?token=probe", { cache: "no-store" })
      .then((r) => readJson(r))
      .then((d) => d.redirectUri && setRedirectUri(d.redirectUri))
      .catch(() => {});
  }, []);

  async function save() {
    setMsg(null);
    const res = await fetch("/api/care-camp/telegram", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "save", ...tele }),
    });
    const data = await readJson(res);
    setMsg(
      data.ok
        ? { type: "green", text: "💾 Đã lưu cấu hình" }
        : { type: "red", text: data.error },
    );
  }

  async function test() {
    setMsg(null);
    const res = await fetch("/api/care-camp/telegram", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "test" }),
    });
    const data = await readJson(res);
    setMsg(
      data.ok
        ? { type: "green", text: "✅ Đã gửi tin nhắn thử" }
        : { type: "red", text: data.error },
    );
  }

  return (
    <div>
      <h1 className="page-title">⚙️ Cấu Hình</h1>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))",
          gap: 18,
          alignItems: "start",
          maxWidth: 1440,
          margin: "0 auto",
        }}
      >
        <div className="card" style={{ maxWidth: "100%" }}>
          <h2 className="card-title">🔑 Access Token &amp; Tài Khoản QC</h2>
          <p className="muted mb15">
            Cấu hình token Facebook và các tài khoản quảng cáo dùng cho chăm sóc
            & tự động tắt. Trang <b>Tắt Camp Tự Động</b> sẽ tự đồng bộ cấu hình
            này.
          </p>
          <FacebookConfigCard />
        </div>
      </div>
      <div className="card" style={{ maxWidth: "100%" }}>
        <h2 className="card-title">🔔 Cấu Hình Telegram Của Bạn</h2>
        <p className="muted mb15">
          Mỗi người dùng có <b>1 bản cấu hình riêng</b> — lưu trong DB và liên
          kết với tài khoản của bạn.
        </p>
        <div className="mb15">
          <label>TELEGRAM_BOT_TOKEN</label>
          <input
            value={tele.botToken}
            onChange={(e) => setTele({ ...tele, botToken: e.target.value })}
            placeholder="123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11"
          />
        </div>
        <div className="mb15">
          <label>TELEGRAM_CHAT_ID</label>
          <input
            value={tele.chatId}
            onChange={(e) => setTele({ ...tele, chatId: e.target.value })}
            placeholder="123456789"
          />
        </div>
        <div className="flex">
          <button className="btn btn-green" onClick={save}>
            💾 Lưu cấu hình
          </button>
          <button className="btn btn-blue" onClick={test}>
            🧪 Gửi tin thử
          </button>
        </div>
        {msg && (
          <div className={`alert alert-${msg.type}`} style={{ marginTop: 12 }}>
            {msg.text}
          </div>
        )}
        {env && (
          <div className="alert alert-blue" style={{ marginTop: 14 }}>
            ℹ️ Fallback từ .env: BOT_TOKEN{" "}
            {env.botToken ? "✅ có" : "❌ chưa có"} — CHAT_ID{" "}
            {env.chatId ? "✅ có" : "❌ chưa có"}
          </div>
        )}
      </div>
    </div>
  );
}
