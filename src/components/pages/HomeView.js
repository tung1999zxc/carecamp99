"use client";
import { readJson } from "@/lib/json";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";

export default function HomePage() {
  const [stats, setStats] = useState(null);
  const [logs, setLogs] = useState([]);
  const [msg, setMsg] = useState(null);

  // Bộ lọc theo ngày / tài khoản
  const [date, setDate] = useState("");
  const [account, setAccount] = useState("");

  async function load() {
    const params = new URLSearchParams();
    if (date) params.set("date", date);
    if (account) params.set("account", account);

    const logParams = new URLSearchParams({ limit: "10" });
    if (date) logParams.set("date", date);
    if (account) logParams.set("account", account);

    const [r, l] = await Promise.all([
      fetch(`/api/care-camp/reports?${params}`, { cache: "no-store" }),
      fetch(`/api/care-camp/logs?${logParams}`, { cache: "no-store" }),
    ]);
    const rd = await readJson(r);
    const ld = await readJson(l);
    if (rd.ok) setStats(rd);
    if (ld.data) setLogs(ld.data);
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, account]);

  async function runAuto() {
    setMsg(null);
    const res = await fetch("/api/care-camp/check", { cache: "no-store" });
    const data = await readJson(res);
    if (!res.ok) return setMsg({ type: "red", text: data.error });
    setMsg({
      type: "green",
      text: `⚡ Đã quét: ${(data.actions || []).filter((a) => a.type === "pause").length} nhóm bị tắt, ${(data.actions || []).filter((a) => a.type === "raise").length} nhóm nâng ngưỡng`,
    });
    load();
  }

  const groups = stats?.groups || [];
  const totals = groups.reduce(
    (acc, g) => ({
      spend: acc.spend + g.totalSpend,
      results: acc.results + g.totalResults,
      active: acc.active + g.activeGroups,
      groups: acc.groups + g.totalGroups,
      minutes: acc.minutes + g.runtimeMinutes,
    }),
    { spend: 0, results: 0, active: 0, groups: 0, minutes: 0 },
  );

  const dates = stats?.dates || [];
  const accounts = stats?.accounts || [];
  const daily = stats?.daily || [];

  // Chuỗi dữ liệu theo ngày (cũ -> mới) để vẽ biểu đồ cột đơn giản bằng CSS
  const chart = useMemo(() => {
    const list = [...daily]
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-14);
    const max = Math.max(1, ...list.map((d) => d.totalSpend));
    return list.map((d) => ({
      ...d,
      height: Math.round((d.totalSpend / max) * 100),
    }));
  }, [daily]);

  return (
    <div>
      <h1 className="page-title">🏠 Trang Chủ</h1>

      {msg && <div className={`alert alert-${msg.type}`}>{msg.text}</div>}

      {/* ---------------- Bộ lọc ngày / tài khoản ---------------- */}
      <div className="card">
        <div className="row mb15" style={{ alignItems: "flex-end" }}>
          <div>
            <label>Chọn ngày</label>
            <select value={date} onChange={(e) => setDate(e.target.value)}>
              <option value="">Tất cả ngày</option>
              {dates.map((d) => (
                <option key={d} value={d}>
                  {formatDate(d)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label>Chọn tài khoản</label>
            <select
              value={account}
              onChange={(e) => setAccount(e.target.value)}
            >
              <option value="">Tất cả tài khoản</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
          <div style={{ display: "flex", alignItems: "flex-end" }}>
            <button className="btn btn-blue" onClick={load}>
              🔄 Tải lại
            </button>
            {(date || account) && (
              <button
                className="btn btn-red"
                style={{ marginLeft: 8 }}
                onClick={() => {
                  setDate("");
                  setAccount("");
                }}
              >
                ✕ Xoá lọc
              </button>
            )}
          </div>
          {(date || account) && (
            <div className="muted" style={{ flex: "0 0 100%", marginTop: 4 }}>
              Đang xem:{" "}
              <strong>{date ? formatDate(date) : "tất cả ngày"}</strong> ·{" "}
              <strong>
                {account
                  ? accounts.find((a) => a.id === account)?.name || account
                  : "tất cả tài khoản"}
              </strong>
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-6 mb15">
        <div className="stat blue">
          <div className="label">Tổng chi tiêu</div>
          <div className="value">{fmt(totals.spend)} đ</div>
        </div>
        <div className="stat green">
          <div className="label">Tổng kết quả</div>
          <div className="value">{fmt(totals.results)}</div>
        </div>
        <div className="stat orange">
          <div className="label">Giá / KQ</div>
          <div className="value">
            {totals.results > 0
              ? fmt(Math.round(totals.spend / totals.results))
              : 0}{" "}
            đ
          </div>
        </div>
        <div className="stat purple">
          <div className="label">Nhóm đang chạy</div>
          <div className="value">
            {totals.active}/{totals.groups}
          </div>
        </div>
        
        <div className="stat red">
          <div className="label">Nhân viên</div>
          <div className="value">{groups.length}</div>
        </div>
      </div>

      {/* ---------------- Biểu đồ chi tiêu theo ngày ---------------- */}
      {chart.length > 0 && (
        <div className="card">
          <h2 className="card-title">📈 Chi tiêu theo ngày</h2>
          <div className="table-wrapper">
            <table>
              <thead>
                <tr>
                  <th>NGÀY</th>
                  <th>CHI TIÊU</th>
                  <th>KẾT QUẢ</th>
                  <th>Giá / KQ</th>
                  <th>NHÓM (CHẠY/TỔNG)</th>
                  <th>SỐ TK</th>
                  <th style={{ width: 220 }}>BIỂU ĐỒ</th>
                </tr>
              </thead>
              <tbody>
                {chart.map((d) => (
                  <tr key={d.date}>
                    <td style={{ fontWeight: 700 }}>{formatDate(d.date)}</td>
                    <td style={{ color: "#d97706", fontWeight: 700 }}>
                      {fmt(d.totalSpend)} đ
                    </td>
                    <td style={{ color: "#31a24c", fontWeight: 700 }}>
                      {fmt(d.totalResults)}
                    </td>
                    <td>{fmt(d.pricePerResult)} đ</td>
                    <td>
                      <span className="badge badge-green">
                        {d.activeGroups}
                      </span>{" "}
                      / {d.totalGroups}
                    </td>
                    <td>{d.accountCount}</td>
                    <td>
                      <div
                        style={{
                          height: 12,
                          borderRadius: 6,
                          background: "#e7f0fd",
                          overflow: "hidden",
                        }}
                      >
                        <div
                          style={{
                            width: `${d.height}%`,
                            height: "100%",
                            background: "#1877f2",
                            borderRadius: 6,
                          }}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="card">
        <h2 className="card-title">📜 Sự Kiện Gần Nhất</h2>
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
                  <td
                    colSpan={4}
                    className="center muted"
                    style={{ padding: 20 }}
                  >
                    Chưa có sự kiện nào
                  </td>
                </tr>
              )}
              {logs.map((l) => (
                <tr key={l._id}>
                  <td className="muted">
                    {new Date(l.createdAt).toLocaleString("vi-VN")}
                  </td>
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
    </div>
  );
}

function fmt(v) {
  return (Number(v) || 0).toLocaleString("vi-VN");
}

function formatDate(d) {
  if (!d) return "";
  const dt = new Date(`${d}T00:00:00`);
  if (Number.isNaN(dt.getTime())) return d;
  return dt.toLocaleDateString("vi-VN");
}
