"use client";
import { readJson } from "@/lib/json";

import { useCallback, useEffect, useState } from "react";

export default function AccountsPage() {
  const [users, setUsers] = useState([]);
  const [me, setMe] = useState(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [msg, setMsg] = useState(null);
  const [form, setForm] = useState({ name: "", email: "", password: "", role: "mkt" });
  const [pw, setPw] = useState({ oldPassword: "", newPassword: "" });
  const [profile, setProfile] = useState({ accessToken: "", accountIds: "" });

  const load = useCallback(async () => {
    const res = await fetch("/api/accounts", { cache: "no-store" });
    const data = await readJson(res);
    if (!data.ok) return;
    if (data.users) {
      setUsers(data.users);
      setIsAdmin(true);
    } else {
      setMe(data.me);
      setProfile({
        accessToken: data.me.accessToken || "",
        accountIds: (data.me.accountIds || []).join(", "),
      });
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function createUser(e) {
    e.preventDefault();
    setMsg(null);
    const res = await fetch("/api/accounts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "create-user", ...form }),
    });
    const data = await readJson(res);
    if (!res.ok) return setMsg({ type: "red", text: data.error });
    setMsg({ type: "green", text: `✅ Đã tạo tài khoản ${data.user.email}` });
    setForm({ name: "", email: "", password: "", role: "mkt" });
    load();
  }

  async function toggleActive(u) {
    await fetch("/api/accounts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "toggle-active", userId: u._id, active: !u.active }),
    });
    load();
  }

  async function deleteUser(u) {
    if (!confirm(`Xóa tài khoản ${u.email}?`)) return;
    await fetch("/api/accounts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "delete-user", userId: u._id, email: u.email }),
    });
    load();
  }

  async function changePassword(e) {
    e.preventDefault();
    setMsg(null);
    const res = await fetch("/api/accounts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "change-password", ...pw }),
    });
    const data = await readJson(res);
    setMsg(
      data.ok
        ? { type: "green", text: "🔐 Đã đổi mật khẩu" }
        : { type: "red", text: data.error }
    );
    if (data.ok) setPw({ oldPassword: "", newPassword: "" });
  }

  async function saveProfile() {
    setMsg(null);
    const res = await fetch("/api/care-camp/adsets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "save-profile", ...profile }),
    });
    const data = await readJson(res);
    setMsg(
      data.ok
        ? { type: "green", text: "💾 Đã lưu token & tài khoản QC của bạn" }
        : { type: "red", text: data.error }
    );
  }

  return (
    <div>
      <h1 className="page-title">👤 Tài Khoản</h1>
      {msg && <div className={`alert alert-${msg.type}`}>{msg.text}</div>}

      {isAdmin ? (
        <div>
          <div className="card" style={{ maxWidth: 720 }}>
            <h2 className="card-title">➕ Tạo Tài Khoản Nhân Viên</h2>
            <form onSubmit={createUser}>
              <div className="row mb10">
                <div>
                  <label>Họ tên</label>
                  <input
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    required
                  />
                </div>
                <div>
                  <label>Email</label>
                  <input
                    type="email"
                    value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                    required
                  />
                </div>
              </div>
              <div className="row mb15">
                <div>
                  <label>Mật khẩu</label>
                  <input
                    type="password"
                    value={form.password}
                    onChange={(e) => setForm({ ...form, password: e.target.value })}
                    required
                  />
                </div>
                <div>
                  <label>Vai trò</label>
                  <select
                    value={form.role}
                    onChange={(e) => setForm({ ...form, role: e.target.value })}
                  >
                    <option value="mkt">Nhân viên MKT</option>
                    <option value="admin">Admin</option>
                  </select>
                </div>
              </div>
              <button className="btn btn-green">✅ Tạo tài khoản</button>
            </form>
          </div>

          <div className="card">
            <h2 className="card-title">👥 Danh Sách Tài Khoản</h2>
            <div className="table-wrapper">
              <table>
                <thead>
                  <tr>
                    <th>HỌ TÊN</th>
                    <th>EMAIL</th>
                    <th>VAI TRÒ</th>
                    <th>TRẠNG THÁI</th>
                    <th>TELEGRAM</th>
                    <th>THAO TÁC</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <tr key={u._id}>
                      <td style={{ fontWeight: 700 }}>{u.name}</td>
                      <td>{u.email}</td>
                      <td>
                        <span
                          className={`badge ${u.role === "admin" ? "badge-blue" : "badge-gray"}`}
                        >
                          {u.role === "admin" ? "Admin" : "MKT"}
                        </span>
                      </td>
                      <td>
                        <span className={`badge ${u.active ? "badge-green" : "badge-red"}`}>
                          {u.active ? "Hoạt động" : "Đã khoá"}
                        </span>
                      </td>
                      <td>
                        {u.telegramBotToken && u.telegramChatId ? (
                          <span className="badge badge-green">Đã cấu hình</span>
                        ) : (
                          <span className="badge badge-orange">Chưa cấu hình</span>
                        )}
                      </td>
                      <td>
                        <div className="flex">
                          <button className="btn btn-sm btn-orange" onClick={() => toggleActive(u)}>
                            {u.active ? "Khoá" : "Mở"}
                          </button>
                          <button className="btn btn-sm btn-red" onClick={() => deleteUser(u)}>
                            Xóa
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : (
        me && (
          <div>
            <div className="card" style={{ maxWidth: 720 }}>
              <h2 className="card-title">🔑 Token & Tài Khoản QC Của Tôi</h2>
              <div className="mb15">
                <label>Access Token</label>
                <input
                  type="password"
                  value={profile.accessToken}
                  onChange={(e) => setProfile({ ...profile, accessToken: e.target.value })}
                />
              </div>
              <div className="mb15">
                <label>Danh sách ID tài khoản QC</label>
                <textarea
                  rows={2}
                  value={profile.accountIds}
                  onChange={(e) => setProfile({ ...profile, accountIds: e.target.value })}
                />
              </div>
              <button className="btn btn-green" onClick={saveProfile}>
                💾 Lưu
              </button>
            </div>

            <div className="card" style={{ maxWidth: 720 }}>
              <h2 className="card-title">🔐 Đổi Mật Khẩu</h2>
              <form onSubmit={changePassword}>
                <div className="row mb15">
                  <div>
                    <label>Mật khẩu cũ</label>
                    <input
                      type="password"
                      value={pw.oldPassword}
                      onChange={(e) => setPw({ ...pw, oldPassword: e.target.value })}
                      required
                    />
                  </div>
                  <div>
                    <label>Mật khẩu mới</label>
                    <input
                      type="password"
                      value={pw.newPassword}
                      onChange={(e) => setPw({ ...pw, newPassword: e.target.value })}
                      required
                    />
                  </div>
                </div>
                <button className="btn btn-blue">💾 Đổi mật khẩu</button>
              </form>
            </div>
          </div>
        )
      )}
    </div>
  );
}
