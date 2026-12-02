"use client";

/**
 * Cấu hình Access Token + Tài khoản QC (Facebook).
 *
 * Tách riêng thành component để dùng chung cho trang "Cấu Hình" (/settings),
 * tránh nhân bản logic OAuth popup.
 *
 * ⚠️ ĐÂY LÀ LUỒNG LẤY TOKEN DUY NHẤT của hệ thống: OAuth popup
 * (code → access token 60 ngày). Mọi luồng khác (quét Ads Manager, dán token
 * thủ công, extension) đã bị gỡ bỏ.
 *
 * Mọi thay đổi sau khi lưu sẽ báo qua window event "carecamp:settings-updated"
 * để trang Care Camp đồng bộ lại cấu hình (token, tài khoản đã chọn).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Alert, Button, Input, Space, Tag, Tooltip, message } from "antd";
import {
  FacebookOutlined,
  SaveOutlined,
  SearchOutlined,
  SyncOutlined,
} from "@ant-design/icons";
import { readJson } from "@/lib/json";

const API_SETTINGS = "/api/care-camp/my-settings";
const API_FB_STATUS = "/api/care-camp/facebook/status";

/** Báo cho các trang khác biết cấu hình vừa được lưu. */
export const SETTINGS_UPDATED_EVENT = "carecamp:settings-updated";

export function notifySettingsUpdated() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(SETTINGS_UPDATED_EVENT));
}

/**
 * Đọc JSON an toàn từ Response.
 *
 * Nếu server trả về HTML (404, trang login, lỗi proxy…) thì `res.json()` sẽ ném
 * lỗi "Unexpected token '<', "<!DOCTYPE "... is not valid JSON" và làm hỏng cả
 * luồng xử lý. Hàm này đọc text trước rồi mới parse, và trả về object rỗng
 * kèm `__html` để caller hiển thị thông báo dễ hiểu.
 */
export { readJson } from "@/lib/json";

export default function FacebookConfigCard() {
  const [hasToken, setHasToken] = useState(false);
  const [accountsText, setAccountsText] = useState("");
  const [selectedAccountIds, setSelectedAccountIds] = useState([]);
  const [fbAccounts, setFbAccounts] = useState([]);
  const [accSearch, setAccSearch] = useState("");
  const [accLoading, setAccLoading] = useState(false);
  const [fbLoading, setFbLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [fbAppConfigured, setFbAppConfigured] = useState(false);
  // Token đang lưu trong DB có đúng định dạng Access Token của Facebook không?
  const [tokenLooksValid, setTokenLooksValid] = useState(true);

  // Ref theo dõi ô nhập ID tài khoản (tránh stale closure khi đồng bộ chip)
  const accountsTextRef = useRef("");
  useEffect(() => {
    accountsTextRef.current = accountsText;
  }, [accountsText]);

  /* ---------------- Load cấu hình ---------------- */
  const loadSettings = useCallback(async () => {
    try {
      const res = await fetch(API_SETTINGS, { cache: "no-store" });
      const json = await readJson(res);
      if (!res.ok) return;
      const d = json.data || {};
      setHasToken(!!d.hasToken);
      if (Array.isArray(d.accounts) && d.accounts.length) {
        const ids = d.accounts.map((a) => a.id).filter(Boolean);
        setAccountsText(ids.join(", "));
        setSelectedAccountIds(ids);
      }
    } catch (e) {
      console.error(e);
    }
  }, []);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  /* ---------------- Facebook: kiểm tra cấu hình App ---------------- */
  const loadFbStatus = useCallback(async () => {
    try {
      const res = await fetch(API_FB_STATUS, { cache: "no-store" });
      const json = await readJson(res);
      if (json.ok !== false) setFbAppConfigured(!!json.data?.fbAppConfigured);
      if (typeof json.data?.tokenLooksValid === "boolean")
        setTokenLooksValid(json.data.tokenLooksValid);
    } catch (e) {
      console.error(e);
    }
  }, []);

  useEffect(() => {
    loadFbStatus();
  }, [loadFbStatus]);

  /* ---------------- Facebook: lấy danh sách tài khoản QC ---------------- */
  // Chỉ HIỂN THỊ danh sách, KHÔNG tự chọn sẵn.
  // Người dùng tự bấm vào tài khoản nào cần dùng.
  const loadFbAccounts = useCallback(async (silent = false) => {
    setAccLoading(true);
    try {
      const res = await fetch(`${API_FB_STATUS}?mode=accounts`, {
        cache: "no-store",
      });
      const json = await readJson(res);
      if (!res.ok)
        throw new Error(json.error || "Không lấy được danh sách TKQC");
      const list = json.data || [];
      setFbAccounts(list);
      if (json.warning) message.warning(json.warning, 8);      // Đồng bộ trạng thái chọn theo những gì đang có trong ô nhập
      const current = accountsTextRef.current
        .split(/[\s,;]+/)
        .map((s) => s.replace(/^act_/i, "").trim())
        .filter(Boolean);
      setSelectedAccountIds(current);
      if (silent) return; // tải tự động: không hiện thông báo làm phiền
      if (!list.length) {
        message.info("Không tìm thấy tài khoản quảng cáo nào với token này.");
      } else {
        message.success(
          `Đã hiện ${list.length} tài khoản quảng cáo. Bấm vào tài khoản nào bạn cần dùng.`,
        );
      }
    } catch (e) {
      console.error(e);
      if (!silent)
        message.error({
          content: e?.message || "Không lấy được danh sách tài khoản QC.",
          duration: 8,
        });
    } finally {
      setAccLoading(false);
    }
  }, []);

  // Tự động tải danh sách tài khoản QC ngay khi có token
  useEffect(() => {
    if (!hasToken) return;
    loadFbAccounts(true);
  }, [hasToken, loadFbAccounts]);

  /* ---------------- Facebook: lấy token tự động (popup OAuth) ---------------- */
  const autoGetToken = async () => {
    if (!fbAppConfigured) {
      message.error(
        "Server chưa cấu hình Facebook App (FB_APP_ID / FB_APP_SECRET). Hãy liên hệ admin cấu hình.",
      );
      return;
    }

    setFbLoading(true);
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
      setFbLoading(false);
      message.error(
        "Trình duyệt chặn popup. Hãy cho phép popup cho trang này.",
      );
      return;
    }

    // Lắng nghe kết quả từ popup (postMessage) hoặc localStorage
    let done = false;
    const finish = async (payload) => {
      if (done) return;
      done = true;
      window.removeEventListener("message", onMessage);
      clearInterval(timer);
      setFbLoading(false);
      try {
        popup.close();
      } catch {
        // ignore
      }
      // Xóa kết quả lưu tạm ngay lập tức — nếu không, lần OAuth sau có thể
      // đọc lại kết quả cũ và báo "thành công" dựa trên token của lần trước.
      try {
        localStorage.removeItem("fbTokenResult");
      } catch {
        /* ignore */
      }

      if (payload?.ok) {
        message.success(
          `Đã lấy token tự động${
            payload.employeeName ? ` cho ${payload.employeeName}` : ""
          }.`,
        );
        await loadSettings();
        await loadFbAccounts(true);
        notifySettingsUpdated();
      } else {
        message.error(payload?.message || "Không lấy được token từ Facebook.");
      }
    };

    const onMessage = (e) => {
      // Chỉ nhận message từ cùng origin của ứng dụng.
      if (e.origin !== window.location.origin) return;
      if (e.data?.type === "FB_TOKEN_RESULT") finish(e.data.payload);
    };
    window.addEventListener("message", onMessage);

    // Dự phòng: popup đóng mà chưa có postMessage
    const timer = setInterval(() => {
      if (popup.closed) {
        try {
          const raw = localStorage.getItem("fbTokenResult");
          if (raw) {
            const parsed = JSON.parse(raw);
            localStorage.removeItem("fbTokenResult");
            finish(parsed);
          } else {
            finish({ ok: false, message: "Đã đóng cửa sổ Facebook." });
          }
        } catch {
          finish({ ok: false, message: "Đã đóng cửa sổ Facebook." });
        }
      }
    }, 800);
  };

  /* ---------------- Chọn / bỏ chọn tài khoản QC ---------------- */
  const toggleAccount = (id) => {
    setSelectedAccountIds((prev) => {
      const next = prev.includes(id)
        ? prev.filter((x) => x !== id)
        : [...prev, id];
      setAccountsText(next.join(", "));
      return next;
    });
  };

  /* ---------------- Bỏ chọn tất cả ---------------- */
  const clearAccounts = () => {
    setSelectedAccountIds([]);
    setAccountsText("");
  };

  /* ---------------- Lưu cấu hình ---------------- */
  const saveSettings = useCallback(async () => {
    setSaving(true);
    try {
      const accounts = accountsText
        .split(/[\s,;]+/)
        .map((s) => s.replace(/^act_/i, "").trim())
        .filter(Boolean)
        .map((id) => ({ id, name: id }));

      // KHÔNG gửi token: token được lưu thẳng vào DB bởi OAuth callback.
      // Luồng lấy token duy nhất là popup OAuth.
      const res = await fetch(API_SETTINGS, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accounts }),
      });
      const json = await readJson(res);
      if (!res.ok) throw new Error(json.error || "Lỗi lưu cấu hình.");
      const d = json.data || {};
      setHasToken(!!d.hasToken);
      message.success(json.message || "Đã lưu cấu hình.");
      notifySettingsUpdated();
      return true;
    } catch (e) {
      console.error(e);
      message.error(e?.message || "Lỗi lưu cấu hình.");
      return false;
    } finally {
      setSaving(false);
    }
  }, [accountsText]);

  /* ---------------- Danh sách tài khoản QC đã lọc ---------------- */
  const filteredFbAccounts = useMemo(() => {
    const q = accSearch.trim().toLowerCase();
    if (!q) return fbAccounts;
    return fbAccounts.filter((a) =>
      [a.name, a.id, a.currency]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q)),
    );
  }, [fbAccounts, accSearch]);

  return (
    <div
      style={{
        background: "#fff",
        border: "1px solid #e2e8f0",
        borderRadius: 12,
        padding: 14,
        marginBottom: 14,
      }}
    >
      <div
        style={{
          display: "flex",
          gap: 12,
          alignItems: "flex-end",
          flexWrap: "wrap",
        }}
      >
        <div style={{ flex: "1 1 320px", minWidth: 260 }}>
          <label style={{ fontSize: 12, fontWeight: 700, color: "#334155" }}>
            🔑 Access Token {hasToken && <Tag color="green">Đã có</Tag>}
          </label>
          <Space.Compact style={{ width: "100%", marginTop: 4 }}>
            <Tooltip title="Lấy Access Token từ nick Facebook đang đăng nhập (mở popup Facebook — luồng duy nhất)">
              <Button
                icon={<FacebookOutlined />}
                loading={fbLoading}
                onClick={autoGetToken}
                style={{ whiteSpace: "nowrap", width: "100%" }}
              >
                Lấy token tự động (popup Facebook)
              </Button>
            </Tooltip>
          </Space.Compact>
        </div>
        <div style={{ flex: "1 1 320px", minWidth: 260 }}>
          <label style={{ fontSize: 12, fontWeight: 700, color: "#334155" }}>
            🆔 ID Tài Khoản Quảng Cáo (phân cách dấu phẩy)
          </label>
          <Space.Compact style={{ width: "100%", marginTop: 4 }}>
            <Input
              style={{ flex: 1 }}
              placeholder="VD: 123456789, 987654321"
              value={accountsText}
              onChange={(e) => {
                setAccountsText(e.target.value);
                // Đồng bộ chip đã chọn theo nội dung nhập tay
                setSelectedAccountIds(
                  e.target.value
                    .split(/[\s,;]+/)
                    .map((s) => s.replace(/^act_/i, "").trim())
                    .filter(Boolean),
                );
              }}
            />
            <Tooltip title="Hiện danh sách tài khoản QC của bạn — không tự chọn, bạn bấm vào tài khoản nào cần dùng">
              <Button
                icon={<SyncOutlined />}
                loading={accLoading}
                onClick={() => loadFbAccounts(false)}
                style={{ whiteSpace: "nowrap" }}
              >
                Lấy TK QC
              </Button>
            </Tooltip>
          </Space.Compact>
        </div>
        <Space>
          <Button
            icon={<SaveOutlined />}
            loading={saving}
            onClick={() => saveSettings()}
          >
            Lưu cấu hình
          </Button>
        </Space>
      </div>

      {!hasToken && (
        <Alert
          style={{ marginTop: 12 }}
          type="warning"
          showIcon
          title={
            fbAppConfigured
              ? "Chưa có Access Token — bấm 'Lấy token tự động' để lấy token từ nick Facebook đang đăng nhập."
              : "Chưa có Access Token — cần cấu hình FB_APP_ID / FB_APP_SECRET trên server để lấy token qua popup Facebook."
          }
        />
      )}

      {hasToken && !tokenLooksValid && (
        <Alert
          style={{ marginTop: 12 }}
          type="error"
          showIcon
          title="Access Token đang lưu không hợp lệ (không phải token Facebook) — Facebook sẽ báo lỗi 'Cannot parse access token'. Hãy lấy token mới bằng nút 'Lấy token tự động'."
        />
      )}

      <div style={{ marginTop: 12 }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            flexWrap: "wrap",
          }}
        >
          <label style={{ fontSize: 12, fontWeight: 700, color: "#334155" }}>
            📋 Tài khoản QC của bạn — bấm để chọn
          </label>
          <Tag color="blue">
            Đã chọn: {selectedAccountIds.length}/{fbAccounts.length}
          </Tag>
          {selectedAccountIds.length > 0 && (
            <Button size="small" type="link" onClick={clearAccounts}>
              Bỏ chọn tất cả
            </Button>
          )}
          <div style={{ flex: 1 }} />
          <Input
            allowClear
            size="small"
            placeholder="Tìm tài khoản..."
            prefix={<SearchOutlined />}
            style={{ width: 200 }}
            value={accSearch}
            onChange={(e) => setAccSearch(e.target.value)}
          />
          <Button
            size="small"
            icon={<SyncOutlined />}
            loading={accLoading}
            onClick={() => loadFbAccounts(false)}
          >
            Tải lại
          </Button>
        </div>
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 8,
            marginTop: 8,
            maxHeight: 220,
            overflowY: "auto",
          }}
        >
          {filteredFbAccounts.map((a) => {
            const selected = selectedAccountIds.includes(a.id);
            return (
              <Tag
                key={a.id}
                color={selected ? "blue" : "default"}
                style={{
                  cursor: "pointer",
                  padding: "4px 10px",
                  fontSize: 12,
                }}
                onClick={() => toggleAccount(a.id)}
                title={`ID: ${a.id}${a.currency ? ` · ${a.currency}` : ""}`}
              >
                {selected ? "✓ " : "+ "}
                {a.name}
                {a.currency ? ` · ${a.currency}` : ""}
              </Tag>
            );
          })}
          {accLoading && fbAccounts.length === 0 && (
            <span style={{ fontSize: 12, color: "#94a3b8" }}>
              Đang tải danh sách tài khoản QC...
            </span>
          )}
          {!accLoading && filteredFbAccounts.length === 0 && (
            <span style={{ fontSize: 12, color: "#94a3b8" }}>
              {fbAccounts.length === 0
                ? "Chưa có tài khoản QC nào. Bấm 'Tải lại' sau khi lấy Access Token."
                : "Không có tài khoản nào khớp tìm kiếm."}
            </span>
          )}
        </div>
        <div style={{ marginTop: 8, fontSize: 12 }}>
          <Link href="/ad-accounts">Quản lý sức khỏe, nhóm và nhiều token →</Link>
        </div>
      </div>
    </div>
  );
}
