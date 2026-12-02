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
  const [profile, setProfile] = useState({ accountIds: "" });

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
        ? { type: "green", text: "💾 Đã lưu danh sách tài khoản QC của bạn" }
        : { type: "red", text: data.error }
    );
  }

  /**
   * Lấy Access Token qua popup OAuth Facebook — LUỒNG DUY NHẤT.
   * (Xem /api/care-camp/facebook/login → .../callback)
   */
  const getTokenOAuth = async () => {
    const popupWidth = 620;
    const popupHeight = 720;
    const left = window.screenX + (window.outerWidth - popupWidth) / 2;
    const top = window.screenY + (window.outerHeight - popupHeight) / 2;

    const popup = window.open(
      "/api/care-camp/facebook/login",
      "fb_oauth",
      `width=${popupWidth},height=${popupHeight},left=${Math.round(left)},top=${Math.round(top)}`,
    );

    if (!popup) {
      setMsg({ type: "red", text: "Trình duyệt chặn popup. Hãy cho phép popup cho trang này." });
      return;
    }

    let done = false;
    const finish = async (payload) => {
      if (done) return;
      done = true;
      window.removeEventListener("message", onMessage);
      clearInterval(timer);
      try {
        popup.close();
      } catch {
        /* ignore */
      }
      try {
        localStorage.removeItem("fbTokenResult");
      } catch {
        /* ignore */
      }
      if (payload?.ok) {
        setMsg({ type: "green", text: "✅ Đã lấy token tự động qua popup Facebook." });
        await load();
      } else {
        setMsg({ type: "red", text: payload?.message || "Không lấy được token." });
      }
    };

    const onMessage = (e) => {
      if (e.origin !== window.location.origin) return;
      if (e.data?.type === "FB_TOKEN_RESULT") finish(e.data.payload);
    };
    window.addEventListener("message", onMessage);

    const timer = setInterval(() => {
      if (popup.closed) {
        try {
          const raw = localStorage.getItem("fbTokenResult");
          if (raw) {
            const parsed = JSON.parse(raw);
            finish(parsed);
          } else {
            finish({ ok: false, message: "Đã đóng cửa sổ Facebook." });
          }
        } catch {
          finish({ ok: false, message: "Đã đóng cửa sổ Facebook." });
        }
      }
    }, 800);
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
                <div className="row" style={{ alignItems: "center", gap: 10 }}>
                  <input
                    type="password"
                    readOnly
                    value={
                      me.accessToken
                        ? `••••••${String(me.accessToken).slice(-6)}`
                        : ""
                    }
                    placeholder="Chưa có token — bấm nút bên dưới để lấy"
                    style={{ flex: 1 }}
                  />
                  <button
                    type="button"
                    className="btn btn-blue"
                    style={{ whiteSpace: "nowrap" }}
                    onClick={getTokenOAuth}
                  >
                    🔑 Lấy token tự động (popup Facebook)
                  </button>
                </div>
                <p className="muted" style={{ fontSize: 12, marginTop: 6 }}>
                  Đây là cách lấy Access Token duy nhất. Token được lưu thẳng vào
                  hệ thống sau khi bạn đồng ý trên Facebook.
                </p>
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
