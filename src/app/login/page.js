"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { readJson } from "@/lib/json";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState("login");
  const [name, setName] = useState("");

  async function submit(e) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await fetch(
        mode === "login" ? "/api/auth/login" : "/api/auth/register",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            mode === "login" ? { email, password } : { name, email, password }
          ),
        }
      );
      const data = await readJson(res);
      if (!res.ok) {
        setError(data.error || "Lỗi");
        return;
      }
      if (mode === "register") {
        await fetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password }),
        });
      }
      router.push("/");
      router.refresh();
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="login-wrap">
      <div className="login-card">
        <h1 style={{ textAlign: "center", color: "#1877f2", fontSize: 22 }}>
          🎯 Care Camp
        </h1>
        <p className="muted center" style={{ marginBottom: 20 }}>
          {mode === "login" ? "Đăng nhập hệ thống" : "Tạo tài khoản nhân viên"}
        </p>

        {error && <div className="alert alert-red">{error}</div>}

        <form onSubmit={submit}>
          {mode === "register" && (
            <div className="mb15">
              <label>Họ tên</label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Nguyễn Văn A"
              />
            </div>
          )}
          <div className="mb15">
            <label>Email</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="email@congty.com"
              required
            />
          </div>
          <div className="mb15">
            <label>Mật khẩu</label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••"
              required
            />
          </div>
          <button className="btn btn-blue" style={{ width: "100%" }} disabled={loading}>
            {loading ? "Đang xử lý..." : mode === "login" ? "ĐĂNG NHẬP" : "ĐĂNG KÝ"}
          </button>
        </form>

        <div className="center" style={{ marginTop: 14 }}>
          <a
            href="#"
            className="muted"
            onClick={(e) => {
              e.preventDefault();
              setMode(mode === "login" ? "register" : "login");
              setError("");
            }}
          >
            {mode === "login" ? "Chưa có tài khoản? Đăng ký" : "Đã có tài khoản? Đăng nhập"}
          </a>
        </div>
      </div>
    </div>
  );
}
