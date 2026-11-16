"use client";
import { readJson } from "@/lib/json";

import { useCallback, useEffect, useState } from "react";

export default function ReportsPage() {
  const [data, setData] = useState(null);
  const [dates, setDates] = useState([]);
  const [date, setDate] = useState("");
  const [employee, setEmployee] = useState("");
  const [expanded, setExpanded] = useState({});
  const [modal, setModal] = useState(null);
  const [tab, setTab] = useState("report");

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (date) params.set("date", date);
    if (employee) params.set("employee", employee);
    const res = await fetch(`/api/care-camp/reports?${params}`, { cache: "no-store" });
    const json = await readJson(res);
    if (json.ok) {
      setData(json);
      setDates(json.dates || []);
    }
  }, [date, employee]);

  useEffect(() => {
    load();
  }, [load]);

  const isAdmin = data?.role === "admin";

  return (
    <div>
      <h1 className="page-title">📅 Báo Cáo Care Camp</h1>

      <div className="tabs">
        <div className={`tab ${tab === "report" ? "active" : ""}`} onClick={() => setTab("report")}>
          📊 Báo Cáo
        </div>
        {isAdmin && (
          <div className={`tab ${tab === "employees" ? "active" : ""}`} onClick={() => setTab("employees")}>
            👥 Nhân Viên
          </div>
        )}
      </div>

      {tab === "report" ? (
        <div>
          <div className="card">
            <div className="row mb15">
              <div>
                <label>Chọn ngày</label>
                <select value={date} onChange={(e) => setDate(e.target.value)}>
                  <option value="">Tất cả ngày</option>
                  {dates.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>
              {isAdmin && (
                <div>
                  <label>Lọc theo nhân viên</label>
                  <select value={employee} onChange={(e) => setEmployee(e.target.value)}>
                    <option value="">Tất cả nhân viên</option>
                    {(data?.employees || []).map((e) => (
                      <option key={e.ownerKey} value={e.ownerKey}>
                        {e.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div style={{ display: "flex", alignItems: "flex-end" }}>
                <button className="btn btn-blue" onClick={load}>
                  🔄 Tải lại
                </button>
              </div>
            </div>

            <div className="table-wrapper">
              <table>
                <thead>
                  <tr>
                    <th>NHÂN VIÊN</th>
                    <th>TỔNG NHÓM (ĐANG CHẠY/TỔNG)</th>
                    <th>TỔNG CHI TIÊU</th>
                    <th>TỔNG KQ</th>
                    <th>CHI PHÍ/KQ</th>
                    <th>TỔNG GIỜ CHẠY</th>
                    <th>SỐ TK QC</th>
                    <th>CHI TIẾT</th>
                  </tr>
                </thead>
                <tbody>
                  {(data?.groups || []).length === 0 && (
                    <tr>
                      <td colSpan={8} className="center muted" style={{ padding: 24 }}>
                        Chưa có dữ liệu báo cáo
                      </td>
                    </tr>
                  )}
                  {(data?.groups || []).map((g) => (
                    <tr key={g.ownerKey}>
                      <td style={{ fontWeight: 700 }}>{g.employeeName}</td>
                      <td>
                        <span className="badge badge-green">{g.activeGroups}</span> / {g.totalGroups}
                      </td>
                      <td style={{ color: "#d97706", fontWeight: 700 }}>{fmt(g.totalSpend)} đ</td>
                      <td style={{ color: "#31a24c", fontWeight: 700 }}>{fmt(g.totalResults)}</td>
                      <td>{fmt(g.pricePerResult)} đ</td>
                      <td>{fmtDuration(g.runtimeMinutes)}</td>
                      <td>{g.accountCount}</td>
                      <td>
                        <div className="flex">
                          <button
                            className="btn btn-blue btn-sm"
                            onClick={() => setExpanded({ ...expanded, [g.ownerKey]: !expanded[g.ownerKey] })}
                          >
                            {expanded[g.ownerKey] ? "▲ Ẩn" : "▼ Mở"}
                          </button>
                          <button className="btn btn-purple btn-sm" onClick={() => setModal(g)}>
                            📋 Modal chi tiết
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mở rộng chi tiết từng nhóm */}
          {(data?.groups || [])
            .filter((g) => expanded[g.ownerKey])
            .map((g) => (
              <div className="card" key={`d-${g.ownerKey}`}>
                <h2 className="card-title">🔍 Chi tiết nhóm — {g.employeeName}</h2>
                <div className="table-wrapper">
                  <table>
                    <thead>
                      <tr>
                        <th>NHÓM</th>
                        <th>CHIẾN DỊCH</th>
                        <th>TÀI KHOẢN</th>
                        <th>TIÊU</th>
                        <th>KQ</th>
                        <th>CHI PHÍ/KQ</th>
                        <th>CPM</th>
                        <th>BẮT ĐẦU</th>
                        <th>KẾT THÚC</th>
                      </tr>
                    </thead>
                    <tbody>
                      {g.details.map((d, i) => (
                        <tr key={`${d.adsetId}-${i}`}>
                          <td style={{ fontWeight: 700 }}>{d.adsetName}</td>
                          <td>{d.campaignName}</td>
                          <td>{d.accountName}</td>
                          <td>{fmt(d.spend)} đ</td>
                          <td>{fmt(d.results)}</td>
                          <td>{fmt(d.pricePerResult)} đ</td>
                          <td>{fmt(Math.round(d.cpm))} đ</td>
                          <td className="muted">{d.startedAt ? new Date(d.startedAt).toLocaleString("vi-VN") : "—"}</td>
                          <td className="muted">{d.endedAt ? new Date(d.endedAt).toLocaleString("vi-VN") : "Đang chạy"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
        </div>
      ) : (
        <div className="card">
          <h2 className="card-title">👥 Nhân Viên Đã Dùng Care Camp</h2>
          <div className="table-wrapper">
            <table>
              <thead>
                <tr>
                  <th>NHÂN VIÊN</th>
                  <th>EMAIL / KEY</th>
                  <th>SỐ TK QC</th>
                  <th>SỐ NHÓM GIÁM SÁT</th>
                  <th>ĐANG CHẠY</th>
                  <th>CÓ TOKEN</th>
                  <th>SYNC GẦN NHẤT</th>
                </tr>
              </thead>
              <tbody>
                {(data?.employees || []).length === 0 && (
                  <tr>
                    <td colSpan={7} className="center muted" style={{ padding: 24 }}>
                      Chưa có nhân viên nào
                    </td>
                  </tr>
                )}
                {(data?.employees || []).map((e) => (
                  <tr key={e.ownerKey}>
                    <td style={{ fontWeight: 700 }}>{e.name}</td>
                    <td className="muted">{e.ownerKey}</td>
                    <td>{e.accountCount}</td>
                    <td>{e.monitoredGroups}</td>
                    <td>{e.activeGroups}</td>
                    <td>
                      {e.hasToken ? (
                        <span className="badge badge-green">CÓ</span>
                      ) : (
                        <span className="badge badge-gray">CHƯA</span>
                      )}
                    </td>
                    <td className="muted">
                      {e.lastSyncAt ? new Date(e.lastSyncAt).toLocaleString("vi-VN") : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Modal chi tiết */}
      {modal && (
        <div className="modal-backdrop" onClick={() => setModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="flex-between mb15">
              <h2 className="card-title" style={{ margin: 0, border: 0, padding: 0 }}>
                📋 {modal.employeeName} — {modal.date}
              </h2>
              <button className="btn btn-sm btn-red" onClick={() => setModal(null)}>
                ✕ Đóng
              </button>
            </div>

            <h3 style={{ fontSize: 14, color: "#1877f2" }}>Tài khoản QC đã dùng</h3>
            <div className="flex mb15" style={{ flexWrap: "wrap" }}>
              {modal.accounts.length === 0 && <span className="muted">Chưa có</span>}
              {modal.accounts.map((a) => (
                <span key={a} className="chip">
                  {a}
                </span>
              ))}
            </div>

            <h3 style={{ fontSize: 14, color: "#1877f2" }}>Danh sách nhóm đang chạy</h3>
            <div className="table-wrapper">
              <table>
                <thead>
                  <tr>
                    <th>NHÓM</th>
                    <th>TÀI KHOẢN</th>
                    <th>CHI TIÊU</th>
                    <th>KQ</th>
                    <th>TRẠNG THÁI</th>
                  </tr>
                </thead>
                <tbody>
                  {modal.details.map((d, i) => (
                    <tr key={i}>
                      <td>{d.adsetName}</td>
                      <td>{d.accountName}</td>
                      <td>{fmt(d.spend)} đ</td>
                      <td>{fmt(d.results)}</td>
                      <td>
                        <span className={`badge ${d.status === "ACTIVE" ? "badge-green" : "badge-gray"}`}>
                          {d.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function fmt(v) {
  return (Number(v) || 0).toLocaleString("vi-VN");
}

function fmtDuration(mins) {
  const m = Number(mins) || 0;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return h > 0 ? `${h}h ${r}p` : `${r}p`;
}
