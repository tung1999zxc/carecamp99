"use client";

import { useCallback, useEffect, useState } from "react";
import { readJson } from "@/lib/json";

/**
 * Trang "Cầu nối Extension" — hướng dẫn cài extension, tải file,
 * và kiểm tra trạng thái token của nhân viên hiện tại trong MongoDB.
 */
export default function ExtensionView() {
  const [status, setStatus] = useState(null);
  const [tokenState, setTokenState] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [meRes, tokRes] = await Promise.all([
        fetch("/api/extension/me", { cache: "no-store" }),
        fetch("/api/extension/token-status", { cache: "no-store" }),
      ]);
      const meData = await readJson(meRes);
      if (!meRes.ok) throw new Error(meData.error || "Không tải được thông tin.");
      setStatus(meData.user);

      if (tokRes.ok) {
        setTokenState(await readJson(tokRes));
      } else {
        setTokenState(null);
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div>
      <h2 className="page-title">Cầu nối Extension (Power Editor)</h2>

      <div className="card">
        <h3>Trạng thái token của nhân viên (MongoDB)</h3>
        {loading && <p className="muted">Đang tải…</p>}
        {error && <p style={{ color: "red" }}>{error}</p>}

        {tokenState && (
          <>
            <p>
              {tokenState.hasToken ? (
                <span className="badge badge-green">✅ Đã có token trong DB</span>
              ) : (
                <span className="badge badge-red">❌ Chưa có token trong DB</span>
              )}
            </p>
            <table className="table">
              <tbody>
                <tr>
                  <td><b>ownerKey</b></td>
                  <td>{tokenState.ownerKey}</td>
                </tr>
                <tr>
                  <td><b>Nhân viên</b></td>
                  <td>{tokenState.employeeName || "—"}</td>
                </tr>
                <tr>
                  <td><b>accessToken</b></td>
                  <td>
                    {tokenState.hasToken ? (
                      <>
                        <code>{tokenState.maskedToken}</code>
                        {tokenState.tokenLooksValid === false && (
                          <div style={{ color: "#d93025", fontSize: 12, marginTop: 4 }}>
                            ⚠️ Giá trị này không phải Access Token của Facebook (định dạng
                            không hợp lệ). Facebook sẽ báo lỗi “Cannot parse access token”.
                            Hãy lấy token mới từ extension.
                          </div>
                        )}
                      </>
                    ) : (
                      <span className="muted">(rỗng)</span>
                    )}
                  </td>
                </tr>
                <tr>
                  <td><b>accountIds</b></td>
                  <td>
                    {tokenState.accountsCount || 0} tài khoản QC
                    {tokenState.accountIds?.length ? (
                      <div className="muted" style={{ marginTop: 4, fontSize: 11 }}>
                        {tokenState.accountIds.slice(0, 12).join(", ")}
                      </div>
                    ) : null}
                  </td>
                </tr>
                <tr>
                  <td><b>Đồng bộ lúc</b></td>
                  <td>
                    {tokenState.lastSyncAt
                      ? new Date(tokenState.lastSyncAt).toLocaleString("vi-VN")
                      : "—"}
                  </td>
                </tr>
              </tbody>
            </table>

            {tokenState.tokens?.length > 0 && (
              <>
                <h4 style={{ marginTop: 14 }}>Token chi tiết (fb_tokens)</h4>
                <table className="table">
                  <thead>
                    <tr>
                      <th>Nhãn</th>
                      <th>Nick Facebook</th>
                      <th>Token</th>
                      <th>Chính</th>
                      <th>Lỗi</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tokenState.tokens.map((row) => (
                      <tr key={row.id}>
                        <td>{row.label}</td>
                        <td>{row.fbUserName || "—"}</td>
                        <td><code>{row.masked}</code></td>
                        <td>{row.isPrimary ? "✅" : "—"}</td>
                        <td style={{ color: row.lastError ? "#d93025" : "inherit" }}>
                          {row.lastError || "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </>
        )}

        <button className="btn" onClick={load} disabled={loading}>
          {loading ? "Đang tải…" : "🔄 Làm mới"}
        </button>
      </div>

      <div className="card">
        <h2>🔌 Care Camp Connector (Power Editor 119211728144504)</h2>
        <p className="muted">
          Extension là cầu nối lấy <b>User Access Token</b> (dạng <code>EAAB…</code>) từ
          phiên đăng nhập Facebook trong trình duyệt — đúng logic của <code>autoTokenBtn</code>:
          tải HTML Ads Manager kèm cookie → quét regex → lấy token — rồi gửi về web để lưu vào
          bản ghi nhân viên trong MongoDB.
        </p>

        <h3>1. Cài extension</h3>
        <ol>
          <li>
            Tải file zip:{" "}
            <a href="/extension.zip" download>
              extension.zip
            </a>{" "}
            (hoặc dùng thư mục <code>extension/</code> trong source — luôn mới nhất).
          </li>
          <li>
            Mở <code>chrome://extensions</code> → bật <b>Developer mode</b>.
          </li>
          <li>
            Bấm <b>Load unpacked</b> → chọn thư mục <code>extension</code> vừa giải nén.
          </li>
          <li>
            Sau khi sửa code extension: bấm <b>Reload</b> (icon ↻) trên thẻ extension để nạp lại.
          </li>
        </ol>

        <h3>2. Đăng ký / đăng nhập nhân viên</h3>
        <p className="muted">
          Trong popup extension → tab <b>Tài khoản</b>: điền Họ tên + Email + Mật khẩu → bấm{" "}
          <b>Đăng ký &amp; lưu vào MongoDB</b>. Bản ghi được tạo trong collection{" "}
          <code>users</code> và <code>carecampemployees</code> (employeeKey = email). Tài khoản
          đăng ký từ extension luôn có vai trò <b>MKT</b>; muốn tạo tài khoản Admin thì admin
          đăng nhập web tạo trong trang <b>Tài khoản</b>.
        </p>

        <h3>3. Kết nối Facebook &amp; lấy token</h3>
        <p className="muted">
          Tab <b>Token Facebook</b> → bấm <b>🔗 Kết nối Facebook &amp; lấy token</b>. Extension mở tab
          Ads Manager ở chế độ nền, chạy fetch kèm cookie đăng nhập, quét token rồi lưu vào:
        </p>
        <ul>
          <li>
            <code>carecampemployees.accessToken</code> + <code>accountIds</code> (bản ghi của nhân viên)
          </li>
          <li>
            <code>fb_tokens</code> (chi tiết token, đánh dấu token chính)
          </li>
          <li>
            <code>adaccountprofiles</code> (snapshot tài khoản QC kéo được)
          </li>
        </ul>
        <p className="muted">
          Nếu bấm mà không thấy token trong DB: bấm <b>🔍 Chỉ quét token</b> để xem lỗi chi tiết,
          hoặc dán token <code>EAAB…</code> vào ô <b>Nhập token thủ công</b> rồi bấm lưu.
        </p>

        <h3>4. Cấu hình địa chỉ web</h3>
        <p className="muted">
          Tab <b>Cấu hình</b> trong popup: nhập API base URL của web Care Camp (mặc định{" "}
          <code>http://localhost:3001</code>) nếu chạy khác cổng.
        </p>
      </div>
    </div>
  );
}
