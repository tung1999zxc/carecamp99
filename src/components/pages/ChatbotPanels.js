"use client";

import { readJson } from "@/lib/json";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/* ------------------------------------------------------------------ *
 *  Ngôn ngữ hỗ trợ (khớp src/lib/languageDetect.js)
 * ------------------------------------------------------------------ */
const LANGS = [
  { code: "vi", flag: "🇻🇳", label: "Tiếng Việt" },
  { code: "ja", flag: "🇯🇵", label: "Tiếng Nhật" },
  { code: "en", flag: "🇺🇸", label: "Tiếng Anh" },
  { code: "ko", flag: "🇰🇷", label: "Tiếng Hàn" },
  { code: "th", flag: "🇹🇭", label: "Tiếng Thái" },
  { code: "id", flag: "🇮🇩", label: "Indonesia" },
  { code: "ms", flag: "🇲🇾", label: "Malaysia" },
];

/* ------------------------------------------------------------------ *
 *  Tab 🤖 Auto-reply
 * ------------------------------------------------------------------ */
export function AutoReplyPanel({ pages, active = true }) {
  const [pageId, setPageId] = useState("");
  const [cfg, setCfg] = useState(null);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [hasApiKey, setHasApiKey] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState(null);
  const [disabledList, setDisabledList] = useState([]);
  const [runs, setRuns] = useState([]);
  const [busyConv, setBusyConv] = useState("");

  // Đánh dấu đã tải lần đầu → quay lại tab KHÔNG gọi lại API.
  // Lưu pageId đã tải để đổi Page vẫn reload đúng.
  const loadedPageRef = useRef(null);

  const load = useCallback(async (pid) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/chatbot/config?pageId=${encodeURIComponent(pid)}`, {
        cache: "no-store",
      });
      const data = await readJson(res);
      if (data.ok) {
        setCfg(data.config || null);
        setHasApiKey(!!data.config?.hasApiKey);
        setApiKeyInput("");
      }
    } catch {
      /* ignore */
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDisabled = useCallback(async () => {
    try {
      const res = await fetch("/api/chatbot/auto-reply", { cache: "no-store" });
      const data = await readJson(res);
      if (data.ok) {
        setDisabledList(data.disabled || []);
        setRuns(data.runs || []);
      }
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    // Chỉ tải lần đầu khi panel được mở. Quay lại tab sau đó KHÔNG gọi
    // lại API — dữ liệu đã nằm trong state.
    // Đổi Page thì vẫn reload (cần cấu hình của Page mới).
    if (!active) return;
    if (loadedPageRef.current === pageId) return;
    loadedPageRef.current = pageId;
    load(pageId).catch(() => {});
  }, [pageId, load, active]);

  useEffect(() => {
    if (!active) return;
    loadDisabled().catch(() => {});
  }, [loadDisabled, active]);

  async function save(patch) {
    setSaving(true);
    setMsg(null);
    try {
      const res = await fetch("/api/chatbot/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pageId, patch }),
      });
      const data = await readJson(res);
      if (data.ok) {
        setMsg({ type: "green", text: "💾 Đã lưu cấu hình" });
        await load(pageId);
        await loadDisabled();
      } else {
        setMsg({ type: "red", text: data.error || "Lỗi lưu" });
      }
    } catch (e) {
      setMsg({ type: "red", text: e.message });
    } finally {
      setSaving(false);
    }
  }

  async function reenable(conversationId) {
    setBusyConv(conversationId);
    try {
      const res = await fetch("/api/chatbot/auto-reply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reenable", conversationId }),
      });
      const data = await readJson(res);
      if (data.ok) {
        setMsg({ type: "green", text: "✅ Đã bật lại AI cho hội thoại này" });
        await loadDisabled();
      } else {
        setMsg({ type: "red", text: data.error || "Lỗi" });
      }
    } catch (e) {
      setMsg({ type: "red", text: e.message });
    } finally {
      setBusyConv("");
    }
  }

  async function testReply(conversationId) {
    setBusyConv(conversationId);
    setMsg(null);
    try {
      const res = await fetch("/api/chatbot/auto-reply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test", conversationId }),
      });
      const data = await readJson(res);
      if (data.ok) {
        const r = data.result || {};
        setMsg({
          type: r.reason === "replied" ? "green" : "orange",
          text:
            r.reason === "replied"
              ? "✅ Đã trả lời thành công"
              : `⚠️ Không gửi được: ${r.reason || "không rõ"}`,
        });
        await loadDisabled();
      } else {
        setMsg({ type: "red", text: data.error || "Lỗi" });
      }
    } catch (e) {
      setMsg({ type: "red", text: e.message });
    } finally {
      setBusyConv("");
    }
  }

  const pageOptions = useMemo(() => {
    const list = (pages || []).map((p) => ({
      id: String(p.id),
      name: p.name || p.id,
    }));
    return [{ id: "", name: "🔧 Cấu hình CHUNG (mọi Page)" }, ...list];
  }, [pages]);

  if (loading && !cfg) {
    return <div className="muted" style={{ padding: 20 }}>⏳ Đang tải cấu hình…</div>;
  }

  return (
    <div>
      {msg && (
        <div className={`alert alert-${msg.type === "green" ? "green" : msg.type === "red" ? "red" : "orange"}`}>
          {msg.text}
        </div>
      )}

      {/* ---- Chọn Page ---- */}
      <div className="card">
        <h2 className="card-title">🎯 Phạm vi áp dụng</h2>
        <label>Áp dụng cho Page</label>
        <select value={pageId} onChange={(e) => setPageId(e.target.value)}>
          {pageOptions.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <div className="muted" style={{ marginTop: 8 }}>
          Cấu hình riêng cho từng Page sẽ <b>ghi đè</b> cấu hình chung.
          Auto-reply chạy <b>realtime qua webhook</b> — không cần mở trình duyệt.
        </div>
      </div>

      {/* ---- Bật/tắt ---- */}
      <div className="card">
        <h2 className="card-title">🤖 Trả lời tự động bằng AI</h2>

        <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <input
            type="checkbox"
            style={{ width: "auto" }}
            checked={!!cfg?.enabled}
            onChange={(e) => save({ enabled: e.target.checked })}
          />
          <span>
            <b>Bật trả lời tự động</b> — khách nhắn là AI trả lời ngay
          </span>
        </label>

        <div style={{ marginTop: 14 }}>
          <label>Model AI</label>
          <select
            value={cfg?.model || "gpt-4o-mini"}
            onChange={(e) => save({ model: e.target.value })}
          >
            <option value="gpt-4o-mini">gpt-4o-mini (rẻ, nhanh)</option>
            <option value="gpt-4o">gpt-4o (mạnh hơn)</option>
            <option value="gpt-4.1-mini">gpt-4.1-mini</option>
            <option value="gpt-4.1">gpt-4.1</option>
            <option value="gpt-3.5-turbo">gpt-3.5-turbo</option>
          </select>
        </div>

        <div style={{ marginTop: 12 }}>
          <label>Base URL (cho OpenAI-compatible provider)</label>
          <input
            value={cfg?.baseUrl || "https://api.openai.com/v1"}
            onChange={(e) => setCfg({ ...cfg, baseUrl: e.target.value })}
            onBlur={(e) => save({ baseUrl: e.target.value })}
          />
        </div>

        <div style={{ marginTop: 12 }}>
          <label>
            API Key {hasApiKey && <span className="badge badge-green">đã có</span>}
          </label>
          <input
            type="password"
            placeholder={
              hasApiKey ? "•••••• (đã lưu — nhập mới để thay đổi)" : "sk-..."
            }
            value={apiKeyInput}
            onChange={(e) => setApiKeyInput(e.target.value)}
          />
          {apiKeyInput && (
            <button
              className="btn btn-blue btn-sm"
              style={{ marginTop: 8 }}
              disabled={saving}
              onClick={() => {
                save({ apiKey: apiKeyInput });
                setApiKeyInput("");
              }}
            >
              💾 Lưu API Key
            </button>
          )}
          <div className="muted" style={{ marginTop: 6 }}>
            API Key được lưu trên server (MongoDB), KHÔNG gửi xuống trình duyệt.
          </div>
        </div>

        <div style={{ marginTop: 12 }}>
          <label>Prompt hệ thống (riêng Page này)</label>
          <textarea
            rows={5}
            placeholder="Bạn là nhân viên tư vấn bán hàng đa ngôn ngữ..."
            value={cfg?.system || ""}
            onChange={(e) => setCfg({ ...cfg, system: e.target.value })}
            onBlur={(e) => save({ system: e.target.value })}
          />
        </div>

        <div style={{ marginTop: 12 }}>
          <label>Gợi ý giọng điệu / phong cách trả lời</label>
          <textarea
            rows={3}
            placeholder="VD: Trả lời thân thiện, ngắn gọn dưới 2 câu, luôn gọi khách là anh/chị..."
            value={cfg?.replyStyle || ""}
            onChange={(e) => setCfg({ ...cfg, replyStyle: e.target.value })}
            onBlur={(e) => save({ replyStyle: e.target.value })}
          />
        </div>

        <div style={{ marginTop: 14 }}>
          <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input
              type="checkbox"
              style={{ width: "auto" }}
              checked={cfg?.autoOffOnAddress !== false}
              onChange={(e) => save({ autoOffOnAddress: e.target.checked })}
            />
            <span>
              Tự tắt AI khi khách gửi <b>địa chỉ</b> (chuyển cho nhân viên xử lý)
            </span>
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8 }}>
            <input
              type="checkbox"
              style={{ width: "auto" }}
              checked={cfg?.autoOffOnPhone !== false}
              onChange={(e) => save({ autoOffOnPhone: e.target.checked })}
            />
            <span>
              Tự tắt AI khi khách gửi <b>số điện thoại</b>
            </span>
          </label>
        </div>
      </div>

      {/* ---- Cấu hình chung ---- */}
      <div className="card">
        <h2 className="card-title">🌐 Cấu hình dùng chung (mọi bot)</h2>

        <div>
          <label>Prompt hệ thống chung</label>
          <textarea
            rows={4}
            placeholder="Thông tin sản phẩm / shop / chính sách chung áp dụng cho mọi bot..."
            value={cfg?.globalSystem || ""}
            onChange={(e) => setCfg({ ...cfg, globalSystem: e.target.value })}
            onBlur={(e) => save({ globalSystem: e.target.value })}
          />
        </div>

        <div style={{ marginTop: 12 }}>
          <label>Giọng điệu chung</label>
          <textarea
            rows={3}
            value={cfg?.globalReplyStyle || ""}
            onChange={(e) => setCfg({ ...cfg, globalReplyStyle: e.target.value })}
            onBlur={(e) => save({ globalReplyStyle: e.target.value })}
          />
        </div>

        <div style={{ marginTop: 12 }}>
          <label>API Key chung (dùng khi Page chưa có key riêng)</label>
          <input
            type="password"
            placeholder={
              hasApiKey ? "•••••• (đã lưu)" : "sk-..."
            }
            value={apiKeyInput}
            onChange={(e) => setApiKeyInput(e.target.value)}
          />
          {apiKeyInput && (
            <button
              className="btn btn-blue btn-sm"
              style={{ marginTop: 8 }}
              disabled={saving}
              onClick={() => {
                save({ globalApiKey: apiKeyInput });
                setApiKeyInput("");
              }}
            >
              💾 Lưu API Key chung
            </button>
          )}
        </div>
      </div>

      {/* ---- Hội thoại bị tắt AI ---- */}
      <div className="card">
        <h2 className="card-title">🚫 Hội thoại đang bị tắt AI</h2>
        <div className="muted" style={{ marginBottom: 12 }}>
          AI tự tắt khi phát hiện khách gửi địa chỉ hoặc số điện thoại — lúc đó
          nhân viên thật nên xử lý. Bạn có thể bật lại bất cứ lúc nào.
        </div>

        {disabledList.length === 0 ? (
          <div className="muted">✅ Không có hội thoại nào bị tắt AI.</div>
        ) : (
          <div className="table-wrapper">
            <table>
              <thead>
                <tr>
                  <th>KHÁCH</th>
                  <th>PAGE</th>
                  <th>LÝ DO</th>
                  <th>CẬP NHẬT</th>
                  <th>THAO TÁC</th>
                </tr>
              </thead>
              <tbody>
                {disabledList.map((d) => (
                  <tr key={d.conversationId}>
                    <td>{d.customerName || "—"}</td>
                    <td className="muted">{d.pageName || d.pageId || "—"}</td>
                    <td>
                      <span className="badge badge-orange">
                        {d.aiDisabledReason === "address"
                          ? "📍 Có địa chỉ"
                          : d.aiDisabledReason === "phone"
                            ? "📱 Có SĐT"
                            : d.aiDisabledReason || "—"}
                      </span>
                    </td>
                    <td className="muted">
                      {d.updatedTime
                        ? new Date(d.updatedTime).toLocaleString("vi-VN")
                        : "—"}
                    </td>
                    <td>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          className="btn btn-blue btn-sm"
                          disabled={busyConv === d.conversationId}
                          onClick={() => testReply(d.conversationId)}
                        >
                          🧪 Thử trả lời
                        </button>
                        <button
                          className="btn btn-green btn-sm"
                          disabled={busyConv === d.conversationId}
                          onClick={() => reenable(d.conversationId)}
                        >
                          🔓 Bật lại AI
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ---- Nhật ký auto-reply ---- */}
      <div className="card">
        <h2 className="card-title">📊 Nhật ký trả lời tự động</h2>
        <RunTable runs={runs} />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 *  Tab 📣 Tiếp thị lại
 * ------------------------------------------------------------------ */
export function MarketingPanel({ pages, active = true }) {
  const [cfg, setCfg] = useState(null);
  const [defaults, setDefaults] = useState({});
  const [lang, setLang] = useState("vi");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState(null);
  const [running, setRunning] = useState(false);
  const [runResult, setRunResult] = useState(null);
  const [runs, setRuns] = useState([]);
  const [bulkMsgIdx, setBulkMsgIdx] = useState("");

  // Đánh dấu đã tải → quay lại tab KHÔNG gọi lại API.
  const loadedRef = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/chatbot/config", { cache: "no-store" });
      const data = await readJson(res);
      if (data.ok) {
        setDefaults(data.defaults?.marketingMessagesByLang || {});
        setCfg(data.configs?.find((c) => !c.pageId) || null);
      }
    } catch {
      /* ignore */
    } finally {
      setLoading(false);
    }
  }, []);

  const loadRuns = useCallback(async () => {
    try {
      const res = await fetch("/api/chatbot/marketing?type=marketing", {
        cache: "no-store",
      });
      const data = await readJson(res);
      if (data.ok) setRuns(data.runs || []);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    // Chỉ tải lần đầu khi panel được mở — quay lại tab không gọi lại API.
    if (!active) return;
    if (loadedRef.current) return;
    loadedRef.current = true;
    load().catch(() => {});
    loadRuns().catch(() => {});
  }, [load, loadRuns, active]);

  // Danh sách câu đang edit (theo ngôn ngữ) — lấy từ config đã lưu,
  // fallback về bộ mặc định khi chưa cấu hình.
  const templates = useMemo(() => {
    const byLang = cfg?.marketingMessagesByLang || {};
    const list = byLang[lang];
    if (Array.isArray(list) && list.length) return list;
    const def = defaults[lang] || defaults.vi || [];
    return def.map((t) => ({ text: t, images: [] }));
  }, [cfg, lang, defaults]);

  async function save(patch) {
    setSaving(true);
    setMsg(null);
    try {
      const res = await fetch("/api/chatbot/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pageId: "", patch }),
      });
      const data = await readJson(res);
      if (data.ok) {
        setMsg({ type: "green", text: "💾 Đã lưu" });
        await load();
      } else {
        setMsg({ type: "red", text: data.error || "Lỗi lưu" });
      }
    } catch (e) {
      setMsg({ type: "red", text: e.message });
    } finally {
      setSaving(false);
    }
  }

  /** Lưu toàn bộ bộ câu theo ngôn ngữ đang edit. */
  async function saveTemplates(list) {
    const byLang = { ...(cfg?.marketingMessagesByLang || {}) };
    byLang[lang] = list;
    await save({ marketingMessagesByLang: byLang });
  }

  function updateTemplate(idx, patch) {
    const next = templates.map((t, i) => (i === idx ? { ...t, ...patch } : t));
    setCfg({ ...cfg, marketingMessagesByLang: { ...(cfg.marketingMessagesByLang || {}), [lang]: next } });
  }

  function addTemplate() {
    const next = [...templates, { text: "", images: [] }];
    setCfg({ ...cfg, marketingMessagesByLang: { ...(cfg.marketingMessagesByLang || {}), [lang]: next } });
    saveTemplates(next);
  }

  function removeTemplate(idx) {
    const next = templates.filter((_, i) => i !== idx);
    setCfg({ ...cfg, marketingMessagesByLang: { ...(cfg.marketingMessagesByLang || {}), [lang]: next } });
    saveTemplates(next);
  }

  function clearTemplates() {
    if (!confirm("Xoá toàn bộ câu tiếp thị của ngôn ngữ này?")) return;
    const next = [];
    setCfg({ ...cfg, marketingMessagesByLang: { ...(cfg.marketingMessagesByLang || {}), [lang]: next } });
    saveTemplates(next);
  }

  async function runNow() {
    setRunning(true);
    setMsg(null);
    setRunResult(null);
    try {
      const res = await fetch("/api/chatbot/marketing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "run",
          force: true,
          specificIndex: bulkMsgIdx === "" ? null : Number(bulkMsgIdx),
        }),
      });
      const data = await readJson(res);
      if (data.ok) {
        setRunResult(data);
        setMsg({
          type: "green",
          text: `📣 Đã gửi ${data.sent}/${data.scanned} hội thoại (bỏ qua ${data.skipped})`,
        });
        await loadRuns();
      } else {
        setMsg({ type: "red", text: data.error || "Lỗi" });
      }
    } catch (e) {
      setMsg({ type: "red", text: e.message });
    } finally {
      setRunning(false);
    }
  }

  const intervalMin = Math.round(
    (Number(cfg?.marketingIntervalMs) || 7200000) / 60000
  );
  const pageOptions = (pages || []).map((p) => ({
    id: String(p.id),
    name: p.name || p.id,
  }));
  const selectedPages = cfg?.marketingPageIds || [];

  if (loading && !cfg) {
    return <div className="muted" style={{ padding: 20 }}>⏳ Đang tải cấu hình…</div>;
  }

  return (
    <div>
      {msg && (
        <div className={`alert alert-${msg.type === "green" ? "green" : msg.type === "red" ? "red" : "orange"}`}>
          {msg.text}
        </div>
      )}

      {/* ---- Bật/tắt + tuỳ chọn ---- */}
      <div className="card">
        <h2 className="card-title">📣 Tiếp thị lại (Re-marketing)</h2>

        <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <input
            type="checkbox"
            style={{ width: "auto" }}
            checked={!!cfg?.marketingEnabled}
            onChange={(e) => save({ marketingEnabled: e.target.checked })}
          />
          <span>
            <b>Bật tiếp thị lại</b> — mỗi lượt quét sẽ gửi 1 câu cho khách chưa
            "chốt" (không có tag hành động) và còn trong cửa sổ 24h.
          </span>
        </label>

        <div className="row" style={{ marginTop: 14 }}>
          <div>
            <label>Khoảng cách tối thiểu giữa 2 lần gửi (phút)</label>
            <input
              type="number"
              min={5}
              max={10080}
              value={intervalMin}
              onChange={(e) =>
                setCfg({ ...cfg, marketingIntervalMs: Number(e.target.value) * 60000 })
              }
              onBlur={(e) =>
                save({ marketingIntervalMs: Number(e.target.value) * 60000 })
              }
            />
            <div className="muted" style={{ marginTop: 4 }}>
              Mặc định 120 phút (2 tiếng). Cron quét mỗi 5 phút.
            </div>
          </div>
          <div>
            <label>Cửa sổ gửi tin (giờ)</label>
            <input
              type="number"
              min={1}
              max={168}
              value={cfg?.marketingWindowHours || 24}
              onChange={(e) =>
                setCfg({ ...cfg, marketingWindowHours: Number(e.target.value) })
              }
              onBlur={(e) =>
                save({ marketingWindowHours: Number(e.target.value) })
              }
            />
            <div className="muted" style={{ marginTop: 4 }}>
              Meta chỉ cho gửi trong 24h — nên để 24.
            </div>
          </div>
          <div>
            <label>Giới hạn tin/khách/24h (0 = không giới hạn)</label>
            <input
              type="number"
              min={0}
              max={50}
              value={cfg?.marketingDailyCap || 0}
              onChange={(e) =>
                setCfg({ ...cfg, marketingDailyCap: Number(e.target.value) })
              }
              onBlur={(e) => save({ marketingDailyCap: Number(e.target.value) })}
            />
            <div className="muted" style={{ marginTop: 4 }}>
              Chống gửi quá nhiều → tránh bị Meta giới hạn tài khoản.
            </div>
          </div>
        </div>

        <div style={{ marginTop: 14 }}>
          <label>Áp dụng cho Page (không chọn = tất cả)</label>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 8,
              marginTop: 6,
            }}
          >
            {pageOptions.map((p) => {
              const on = selectedPages.includes(p.id);
              return (
                <button
                  key={p.id}
                  className={`btn btn-sm ${on ? "btn-green" : "btn-plain"}`}
                  onClick={() => {
                    const next = on
                      ? selectedPages.filter((x) => x !== p.id)
                      : [...selectedPages, p.id];
                    setCfg({ ...cfg, marketingPageIds: next });
                    save({ marketingPageIds: next });
                  }}
                >
                  {on ? "✓ " : ""}
                  {p.name}
                </button>
              );
            })}
          </div>
        </div>

        <div className="row" style={{ marginTop: 16, alignItems: "flex-end" }}>
          <div>
            <label>Gửi ngay — chọn câu (để trống = tự chọn theo ngôn ngữ)</label>
            <select
              value={bulkMsgIdx}
              onChange={(e) => setBulkMsgIdx(e.target.value)}
            >
              <option value="">🎲 Tự động theo ngôn ngữ (no-repeat)</option>
              {templates.map((t, i) => (
                <option key={i} value={i}>
                  #{i + 1} {t.text?.slice(0, 50) || "[Hình ảnh]"}
                </option>
              ))}
            </select>
          </div>
          <div style={{ flex: "0 0 auto" }}>
            <button
              className="btn btn-green"
              disabled={running}
              onClick={runNow}
            >
              {running ? "⏳ Đang gửi…" : "📣 Gửi ngay"}
            </button>
          </div>
        </div>

        {runResult && (
          <div className="alert alert-blue" style={{ marginTop: 12 }}>
            <b>Kết quả:</b> quét {runResult.scanned} · gửi {runResult.sent} ·
            bỏ qua {runResult.skipped} · lỗi {runResult.errors}
            {runResult.details?.length > 0 && (
              <div style={{ marginTop: 8, maxHeight: 220, overflow: "auto" }}>
                {runResult.details.slice(0, 100).map((d, i) => (
                  <div key={i} className="muted">
                    • {d.customerName || d.conversationId} — {d.reason}
                    {d.content ? `: ${String(d.content).slice(0, 60)}` : ""}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* ---- Bộ câu theo ngôn ngữ ---- */}
      <div className="card">
        <h2 className="card-title">
          🌐 Ngôn ngữ mẫu câu ({templates.length} câu / ngôn ngữ)
        </h2>

        <div className="tabs" style={{ marginBottom: 14 }}>
          {LANGS.map((l) => (
            <div
              key={l.code}
              className={`tab ${lang === l.code ? "active" : ""}`}
              onClick={() => setLang(l.code)}
            >
              {l.flag} {l.label}
            </div>
          ))}
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))",
            gap: 10,
          }}
        >
          {templates.map((t, i) => (
            <div
              key={i}
              style={{
                border: "1px solid #e2e8f0",
                borderRadius: 8,
                padding: 10,
                background: "#f8fafc",
              }}
            >
              <div className="flex-between" style={{ marginBottom: 6 }}>
                <span className="muted">#{i + 1}</span>
                <button
                  className="btn btn-red btn-sm"
                  onClick={() => removeTemplate(i)}
                  title="Xoá câu này"
                >
                  🗑
                </button>
              </div>
              <textarea
                rows={3}
                placeholder="Nội dung câu tiếp thị..."
                value={t.text || ""}
                onChange={(e) => updateTemplate(i, { text: e.target.value })}
                onBlur={() => saveTemplates(templates)}
              />
              <div className="muted" style={{ marginTop: 6, fontSize: 11 }}>
                Ảnh đính kèm: {t.images?.length || 0}
              </div>
            </div>
          ))}
          {templates.length === 0 && (
            <div className="muted" style={{ gridColumn: "1 / -1" }}>
              Chưa có câu nào cho ngôn ngữ này. Bấm "➕ Thêm câu" để bắt đầu.
            </div>
          )}
        </div>

        <div style={{ display: "flex", gap: 8, marginTop: 14, flexWrap: "wrap" }}>
          <button className="btn btn-blue btn-sm" onClick={addTemplate}>
            ➕ Thêm câu
          </button>
          <button className="btn btn-red btn-sm" onClick={clearTemplates}>
            🗑 Xoá hết ngôn ngữ này
          </button>
          <button
            className="btn btn-blue btn-sm"
            disabled={saving}
            onClick={() => saveTemplates(templates)}
          >
            💾 Lưu câu
          </button>
          <div className="muted" style={{ marginLeft: "auto" }}>
            Đã gửi tổng: <b>{cfg?.marketingTotalSent || 0}</b> tin
          </div>
        </div>
      </div>

      {/* ---- Nhật ký ---- */}
      <div className="card">
        <h2 className="card-title">📊 Nhật ký tiếp thị</h2>
        <RunTable runs={runs} />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 *  Bảng nhật ký dùng chung
 * ------------------------------------------------------------------ */
function RunTable({ runs }) {
  if (!runs || runs.length === 0) {
    return <div className="muted">Chưa có sự kiện nào.</div>;
  }
  return (
    <div className="table-wrapper">
      <table>
        <thead>
          <tr>
            <th>THỜI GIAN</th>
            <th>KHÁCH</th>
            <th>TRẠNG THÁI</th>
            <th>LÝ DO / NỘI DUNG</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((r) => (
            <tr key={r._id}>
              <td className="muted" style={{ whiteSpace: "nowrap" }}>
                {new Date(r.createdAt).toLocaleString("vi-VN")}
              </td>
              <td>{r.customerName || "—"}</td>
              <td>
                <span
                  className={`badge ${
                    r.status === "sent"
                      ? "badge-green"
                      : r.status === "error"
                        ? "badge-red"
                        : "badge-gray"
                  }`}
                >
                  {r.status === "sent" ? "✅ Đã gửi" : r.status === "error" ? "❌ Lỗi" : "⏭ Bỏ qua"}
                </span>
              </td>
              <td className="muted">
                {r.content
                  ? String(r.content).slice(0, 120)
                  : r.reason || "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
