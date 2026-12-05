"use client";
import { readJson } from "@/lib/json";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/* ------------------------------------------------------------------ *
 *  Tag mặc định (giống extension)
 * ------------------------------------------------------------------ */
const DEFAULT_TAGS = [
  "đã mua hàng",
  "🇯🇵 Tiếng Nhật",
  "🇻🇳 Tiếng Việt",
  "🇺🇸 Tiếng Anh",
  "🇰🇷 Tiếng Hàn",
  "🇹🇭 Tiếng Thái",
  "🇮🇩 Tiếng Indonesia",
  "🇲🇾 Tiếng Malaysia",
  "câu hỏi",
  "đã gửi hàng",
  "thiếu thông tin",
  "đã thanh toán",
  "chưa thanh toán",
];

const FOLDERS = [
  { value: "inbox", label: "Hộp thư" },
  { value: "other", label: "Khác" },
];

function fmtTime(v) {
  if (!v) return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  return d.toLocaleString("vi-VN", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function InboxMerged() {
  /* ---------------- Page ---------------- */
  const [pages, setPages] = useState([]); // tất cả Page của token
  const [selected, setSelected] = useState([]); // Page đang chọn (lưu DB)
  const [pageSearch, setPageSearch] = useState("");
  const [manualPageId, setManualPageId] = useState("");
  const [manualToken, setManualToken] = useState("");

  /* ---------------- Hội thoại ---------------- */
  const [conversations, setConversations] = useState([]);
  const [folder, setFolder] = useState("inbox");
  const [search, setSearch] = useState("");
  const [tagFilter, setTagFilter] = useState("");

  /* ---------------- Chat ---------------- */
  const [current, setCurrent] = useState(null);
  const [reply, setReply] = useState("");

  // Lazy-load: mỗi lần 10 tin, lướt lên để tải 10 tin cũ hơn
  const [msgCursor, setMsgCursor] = useState("");
  const [hasMore, setHasMore] = useState(true);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const currentIdRef = useRef("");

  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState("Chưa tải Page");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState(null);

  // Trạng thái realtime (webhook)
  const [live, setLive] = useState(false); // SSE đã kết nối hay chưa
  const [webhookInfo, setWebhookInfo] = useState(null); // callbackUrl, subscribedFields
  const [subscribing, setSubscribing] = useState(false);

  const messagesRef = useRef(null);
  // Giữ vị trí scroll khi thêm tin cũ hơn (để không bị nhảy)
  const prevScrollHeightRef = useRef(0);
  // Id hội thoại đang xem (chỉ cuộn đáy khi đổi hội thoại)
  const lastConvIdRef = useRef("");
  // Chống gọi trùng khi lướt lên liên tục
  const loadingOlderRef = useRef(false);
  // Đếm số tin đến từ webhook (để hiển thị badge "có tin mới")
  const newMsgCountRef = useRef(0);

  /* ---------------- API helpers ---------------- */
  const apiGet = useCallback(async (qs = "") => {
    const res = await fetch(`/api/care-camp/inbox${qs}`, { cache: "no-store" });
    const data = await readJson(res);
    if (!res.ok || data.ok === false) throw new Error(data.error || "Lỗi tải dữ liệu");
    return data;
  }, []);

  const apiPost = useCallback(async (payload) => {
    const res = await fetch("/api/care-camp/inbox", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await readJson(res);
    if (!res.ok || data.ok === false) {
      // Gắn luôn payload vào error để caller có thể đọc `results`/`errors`
      // (ví dụ subscribe một phần thành công, một phần lỗi).
      const err = new Error(data.error || "Lỗi xử lý");
      err.payload = data;
      throw err;
    }
    return data;
  }, []);

  /* ---------------- Load Page đã chọn từ DB ---------------- */
  const loadSelected = useCallback(async () => {
    const data = await apiGet("?mode=selected");
    setSelected(data.pages || []);
    return data.pages || [];
  }, [apiGet]);

  const loadPages = useCallback(async () => {
    setLoading(true);
    setError("");
    setStatus("Đang tải danh sách Page...");
    try {
      const data = await apiGet("?mode=pages");
      setPages(data.pages || []);
      setStatus(`${(data.pages || []).length} Page`);
    } catch (e) {
      setError(e.message);
      setStatus("Lỗi tải Page");
    } finally {
      setLoading(false);
    }
  }, [apiGet]);

  const loadConversations = useCallback(
    async (folderKey = folder, silent = false) => {
      if (!silent) setLoading(true);
      try {
        const data = await apiGet(`?mode=conversations&folder=${folderKey}`);
        setConversations(data.conversations || []);
      } catch (e) {
        if (!silent) setError(e.message);
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [apiGet, folder]
  );

  useEffect(() => {
    loadSelected().catch(() => {});
    loadConversations(folder).catch(() => {});
  }, [loadSelected, loadConversations, folder]);

  /* ---------------- Lấy thông tin cấu hình webhook ---------------- */
  const loadWebhookInfo = useCallback(() => {
    return apiGet("?mode=webhook")
      .then((d) => {
        setWebhookInfo(d);
        return d;
      })
      .catch(() => null);
  }, [apiGet]);

  useEffect(() => {
    loadWebhookInfo();
  }, [loadWebhookInfo]);

  /* ================================================================
   *  REALTIME — nhận tin nhắn mới từ webhook
   *
   *  Cơ chế 2 tầng:
   *   1. SSE  — nhận event ngay lập tức (nếu server cùng instance).
   *   2. Polling 5s — dự phòng luôn bật (Vercel serverless nhiều instance
   *      nên SSE có thể không nhận được event; polling đảm bảo không lỡ tin).
   * ================================================================ */
  useEffect(() => {
    let es = null;
    let timer = null;
    let closed = false;

    const applyEvent = (p) => {
      if (!p?.conversationId) return;

      // Cập nhật danh sách hội thoại
      setConversations((list) => {
        const idx = list.findIndex((c) => c.id === p.conversationId);
        if (idx === -1) {
          // Hội thoại chưa có trong list -> thêm mới (để không bỏ lỡ tin)
          return [
            {
              id: p.conversationId,
              folder: "inbox",
              pageId: p.pageId,
              pageName: p.pageName,
              customerName: "Khách",
              snippet: p.message?.message || "",
              updatedTime: p.message?.createdTime || new Date().toISOString(),
              unreadCount: 1,
              tags: [],
            },
            ...list,
          ];
        }
        const next = [...list];
        next[idx] = {
          ...next[idx],
          snippet: p.message?.message || next[idx].snippet,
          updatedTime: p.message?.createdTime || next[idx].updatedTime,
          unreadCount: (Number(next[idx].unreadCount) || 0) + 1,
        };
        return next;
      });

      // Nếu đang mở đúng hội thoại đó -> thêm tin vào khung chat
      setCurrent((c) => {
        if (!c || c.id !== p.conversationId) return c;
        const msgs = c.messages || [];
        if (msgs.some((m) => m.id === p.message?.id)) return c; // đã có
        return {
          ...c,
          messages: [...msgs, p.message],
          snippet: p.message?.message || c.snippet,
          updatedTime: p.message?.createdTime || c.updatedTime,
        };
      });
    };

    // ---- 1. SSE ----
    try {
      es = new EventSource("/api/care-camp/inbox/stream");
      es.addEventListener("hello", () => {
        if (!closed) setLive(true);
      });
      es.addEventListener("message", (e) => {
        try {
          applyEvent(JSON.parse(e.data));
        } catch {
          /* ignore */
        }
      });
      es.onerror = () => {
        // EventSource tự reconnect; chỉ cần báo mất kết nối.
        if (!closed) setLive(false);
      };
    } catch {
      /* SSE không khả dụng -> dùng polling */
    }

    // ---- 2. Polling dự phòng ----
    const POLL_MS = 5000;
    timer = setInterval(() => {
      // Chỉ poll khi tab đang hiển thị (tiết kiệm tài nguyên).
      if (typeof document !== "undefined" && document.hidden) return;
      loadConversations(folder, true).catch(() => {});
    }, POLL_MS);

    return () => {
      closed = true;
      if (timer) clearInterval(timer);
      if (es) es.close();
    };
  }, [loadConversations, folder]);

  /* ---------------- Lọc hiển thị ---------------- */
  const visiblePages = useMemo(() => {
    const q = pageSearch.trim().toLowerCase();
    if (!q) return pages;
    return pages.filter(
      (p) =>
        (p.name || "").toLowerCase().includes(q) || String(p.id).includes(q)
    );
  }, [pages, pageSearch]);

  const selectedMap = useMemo(() => {
    const map = new Map();
    selected.forEach((p) => map.set(String(p.id), p));
    return map;
  }, [selected]);

  const visibleConversations = useMemo(() => {
    const q = search.trim().toLowerCase();
    return conversations.filter((c) => {
      if (tagFilter === "__none__") {
        if ((c.tags || []).length > 0) return false;
      } else if (tagFilter && !(c.tags || []).includes(tagFilter)) {
        return false;
      }
      if (!q) return true;
      return (
        (c.customerName || "").toLowerCase().includes(q) ||
        (c.pageName || "").toLowerCase().includes(q) ||
        (c.snippet || "").toLowerCase().includes(q)
      );
    });
  }, [conversations, search, tagFilter]);

  const allTags = useMemo(() => {
    const set = new Set(DEFAULT_TAGS);
    conversations.forEach((c) => (c.tags || []).forEach((t) => set.add(t)));
    return [...set];
  }, [conversations]);

  /* ---------------- Hành động ---------------- */
  function togglePage(id) {
    const key = String(id);
    const existing = selectedMap.get(key);
    if (existing) {
      // Bỏ chọn Page này (nhưng vẫn giữ trong DB để nhớ lựa chọn)
      setSelected(
        selected.map((p) =>
          String(p.id) === key ? { ...p, selected: false } : p
        )
      );
    } else {
      const meta = pages.find((p) => String(p.id) === key);
      setSelected([
        ...selected,
        {
          id: key,
          name: meta?.name || key,
          // Page Token do server tự lấy từ me/accounts -> không cần gửi token
          // xuống trình duyệt.
          pageToken: "",
          manualToken: false,
          selected: true,
        },
      ]);
    }
  }

  function selectAllPages() {
    setSelected([
      ...selected.map((p) => ({ ...p, selected: false })),
      ...visiblePages.map((p) => ({
        id: String(p.id),
        name: p.name,
        // Token do server tự lấy -> client không cần giữ token
        pageToken: "",
        manualToken: selectedMap.get(String(p.id))?.manualToken || false,
        selected: true,
      })),
    ]);
  }

  function clearPages() {
    setSelected(selected.map((p) => ({ ...p, selected: false })));
  }

  /** Gán Page Access Token thủ công cho 1 Page đã chọn. */
  function setManualTokenFor(id, value) {
    setSelected(
      selected.map((p) =>
        String(p.id) === String(id)
          ? { ...p, pageToken: value, manualToken: !!value.trim() }
          : p
      )
    );
  }

  async function savePages() {
    setLoading(true);
    setError("");
    try {
      const data = await apiPost({
        action: "savePages",
        pages: selected.map((p) => ({
          id: p.id,
          name: p.name,
          // Chỉ gửi token khi user dán tay; server tự lo phần token auto
          ...(p.pageToken
            ? { pageToken: p.pageToken, manualToken: !!p.manualToken }
            : {}),
          selected: p.selected !== false,
        })),
      });
      setSelected(data.pages || []);
      setNotice({ type: "green", text: "💾 Đã lưu danh sách Page vào DB" });
      setTimeout(() => setNotice(null), 3000);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  /**
   * Subscribe/Unsubscribe các Page đã chọn vào webhook của Meta.
   * Mỗi Page phải subscribe riêng — subscribe ở cấp app là chưa đủ.
   */
  async function toggleWebhook(unsubscribe = false) {
    setSubscribing(true);
    setError("");
    try {
      const data = await apiPost({
        action: unsubscribe ? "unsubscribeWebhook" : "subscribeWebhook",
      });
      const okCount = (data.results || []).length;
      const errs = data.errors || [];

      if (errs.length) {
        // Có Page lỗi nhưng cũng có Page thành công -> hiện cả hai,
        // đừng báo chung chung "Lỗi xử lý" làm user mất thông tin.
        if (okCount > 0) {
          setNotice({
            type: "orange",
            text:
              `${unsubscribe ? "🔇 Đã hủy" : "🔌 Đã bật"} webhook cho ${okCount}/${okCount + errs.length} Page. ` +
              `Lỗi: ${errs.join(" · ")}`,
          });
        } else {
          setError(errs.join(" · "));
        }
      } else {
        setNotice({
          type: "green",
          text: unsubscribe
            ? `🔌 Đã hủy webhook cho ${okCount} Page`
            : `🔌 Đã bật webhook cho ${okCount} Page`,
        });
      }
      setTimeout(() => setNotice(null), 8000);
    } catch (e) {
      // Server trả ok=false khi có Page lỗi -> dùng `errors` chi tiết nếu có.
      const errs = e?.payload?.errors || [];
      setError(
        errs.length ? errs.join(" · ") : e.message || "Không bật được webhook"
      );
    } finally {
      setSubscribing(false);
      // Cập nhật lại trạng thái đăng ký webhook ở cấp app cho UI.
      loadWebhookInfo();
    }
  }

  async function addManualPage() {
    const id = manualPageId.trim();
    if (!id) return;
    const meta = pages.find((p) => String(p.id) === id);
    setSelected([
      ...selected.filter((p) => String(p.id) !== id),
      {
        id,
        name: meta?.name || id,
        pageToken: manualToken.trim(),
        manualToken: !!manualToken.trim(),
        selected: true,
      },
    ]);
    setManualPageId("");
    setManualToken("");
  }

  async function refreshInbox() {
    setLoading(true);
    setError("");
    setStatus("Đang làm mới hộp thư...");
    try {
      const data = await apiPost({ action: "refresh", folder });
      setConversations(data.conversations || []);      const errCount = (data.errors || []).length;
      setStatus(
        `${data.saved || 0} hội thoại · ${selected.filter((p) => p.selected !== false).length} Page` +
          (errCount ? ` · ${errCount} Page lỗi quyền` : "")
      );
      if (errCount) setNotice({ type: "orange", text: (data.errors || []).join(" · ") });
    } catch (e) {
      setError(e.message);
      setStatus("Lỗi làm mới");
    } finally {
      setLoading(false);
    }
  }

  /**
   * Tải tin nhắn.
   *  - cursor rỗng: 10 tin mới nhất (lần đầu mở hội thoại)
   *  - cursor có  : 10 tin cũ hơn (lướt lên)
   */
  const loadMessages = useCallback(
    async (conv, cursor = "", isOlder = false) => {
      if (!conv?.id) return;
      if (isOlder) setLoadingOlder(true);
      else setLoadingMsgs(true);
      try {
        const qs = new URLSearchParams({
          mode: "messages",
          conversationId: conv.id,
          folder: conv.folder || folder,
        });
        if (cursor) qs.set("cursor", cursor);
        const data = await apiGet(`?${qs.toString()}`);
        if (currentIdRef.current !== conv.id) return; // đã chuyển hội thoại khác
        setCurrent((c) =>
          c && c.id === conv.id
            ? {
                ...c,
                messages: data.messages || [],
                messageCursor: data.cursor || "",
                hasMoreMessages: !!data.hasMore,
              }
            : c
        );
        setMsgCursor(data.cursor || "");
        setHasMore(!!data.hasMore);
        // Lần đầu mở hội thoại -> cuộn xuống đáy (sau khi tin đã render)
        if (!isOlder) {
          requestAnimationFrame(() => {
            const el = messagesRef.current;
            if (el) el.scrollTop = el.scrollHeight;
          });
        }
      } catch (e) {
        setError(e.message);
        setHasMore(false);
      } finally {
        setLoadingMsgs(false);
        setLoadingOlder(false);
        loadingOlderRef.current = false;
      }
    },
    [apiGet, folder]
  );

  function openConversation(conv) {
    setCurrent(conv);
    setReply("");
    currentIdRef.current = conv.id;
    setMsgCursor("");
    setHasMore(true);
    // Tải 10 tin nhắn mới nhất (lazy-load)
    loadMessages(conv, "", false);
  }

  /** Khi lướt lên gần đầy container -> tải 10 tin cũ hơn. */
  function handleMessagesScroll(e) {
    const el = e.currentTarget;
    if (el.scrollTop > 24) return;
    if (loadingOlderRef.current) return;
    if (!hasMore || !msgCursor || !current) return;
    loadingOlderRef.current = true;
    prevScrollHeightRef.current = el.scrollHeight;
    loadMessages(current, msgCursor, true);
  }

  async function toggleTag(conv, tag) {
    const clear = tag === "__clear__";
    const has = (conv.tags || []).includes(tag);
    try {
      const data = await apiPost({
        action: "tag",
        conversationId: conv.id,
        folder: conv.folder || folder,
        tags: clear ? [] : [tag],
        mode: clear ? "clear" : has ? "remove" : "add",
      });
      const nextTags = data.tags || [];
      setCurrent((c) => (c && c.id === conv.id ? { ...c, tags: nextTags } : c));
      setConversations((list) =>
        list.map((c) => (c.id === conv.id ? { ...c, tags: nextTags } : c))
      );
    } catch (e) {
      setError(e.message);
    }
  }

  async function sendMessage() {
    const text = reply.trim();
    if (!text || !current) return;
    setSending(true);
    setError("");
    try {
      await apiPost({
        action: "send",
        conversationId: current.id,
        folder: current.folder || folder,
        text,
      });
      setReply("");
      const data = await apiGet(
        `?mode=conversation&conversationId=${encodeURIComponent(current.id)}&folder=${current.folder || folder}`
      );
      if (data.conversation) {
        setCurrent((c) =>
          c && c.id === current.id
            ? {
                ...c,
                ...data.conversation,
                // Giữ nguyên cursor để vẫn lướt lên tải tin cũ hơn được
                messageCursor: msgCursor || data.conversation.messageCursor || "",
                hasMoreMessages: data.conversation.hasMoreMessages !== false,
              }
            : c
        );
        setConversations((list) =>
          list.map((c) => (c.id === data.conversation.id ? { ...c, ...data.conversation } : c))
        );
      }
      setNotice({ type: "green", text: "✅ Đã gửi tin nhắn" });
      setTimeout(() => setNotice(null), 2500);
      // Cuộn xuống đáy để thấy tin vừa gửi
      requestAnimationFrame(() => {
        const el = messagesRef.current;
        if (el) el.scrollTop = el.scrollHeight;
      });
    } catch (e) {
      setError(e.message);
    } finally {
      setSending(false);
    }
  }

  // Cuộn xuống cuối khi mở hội thoại / có tin mới
  useEffect(() => {
    if (!current?.id) return;
    if (lastConvIdRef.current === current.id) return;
    lastConvIdRef.current = current.id;
    // Đợi render xong rồi cuộn xuống đáy
    requestAnimationFrame(() => {
      if (messagesRef.current) {
        messagesRef.current.scrollTop = messagesRef.current.scrollHeight;
      }
    });
  }, [current?.id]);

  // Giữ vị trí scroll khi vừa nạp thêm tin cũ hơn (không bị nhảy xuống đáy)
  useEffect(() => {
    const el = messagesRef.current;
    if (el && prevScrollHeightRef.current) {
      const delta = el.scrollHeight - prevScrollHeightRef.current;
      if (delta > 0) el.scrollTop = delta;
      prevScrollHeightRef.current = 0;
    }
  }, [current?.messages]);

  /* ---------------- Render ---------------- */
  return (
    <div className="card" style={{ padding: 18 }}>
      {/* Header giống extension */}
      <div className="inbox-header-row">
        <div>
          <h2
            className="card-title"
            style={{ marginBottom: 6, borderBottom: "none", paddingBottom: 0 }}
          >
            💬 HỘP THƯ GỘP CÁC PAGE
          </h2>
          <p className="muted" style={{ margin: 0, lineHeight: 1.5 }}>
            Chọn những Page cần quản lý chung. Hội thoại sẽ được gom vào một
            danh sách, đồng thời vẫn giữ nhãn Page nguồn để trả lời đúng nơi.
          </p>
        </div>
        <div className="inbox-toolbar">
          <button className="btn btn-blue btn-sm" onClick={loadPages} disabled={loading}>
            {loading ? "⏳" : "🔄"} TẢI DANH SÁCH PAGE
          </button>
          <button className="btn btn-green btn-sm" onClick={refreshInbox} disabled={loading}>
            {loading ? "⏳" : "📥"} LÀM MỚI HỘP THƯ
          </button>
          <span className="muted">{status}</span>
          <span
            className="muted"
            title={
              live
                ? "Đang nhận tin nhắn trực tiếp qua webhook"
                : "Chưa kết nối realtime (vẫn có polling 5s)"
            }
            style={{ fontSize: 11 }}
          >
            {live ? "🟢 REALTIME" : "🟡 POLLING"}
          </span>
        </div>
      </div>

      {/* Thanh cấu hình webhook */}
      <div
        className="alert alert-blue"
        style={{ fontSize: 12, lineHeight: 1.7, marginBottom: 12 }}
      >
        <div style={{ fontWeight: 700, marginBottom: 4 }}>
          🔌 WEBHOOK (nhận tin nhắn trực tiếp, không cần bấm làm mới)
        </div>
        <div>
          <b>Callback URL:</b>{" "}
          <code style={{ wordBreak: "break-all" }}>
            {webhookInfo?.callbackUrl || "/api/webhook/messenger"}
          </code>{" "}
          — đăng ký chính xác URL này trong Meta Developers → Webhooks.
        </div>
        <div>
          <b>Subscribe fields:</b>{" "}
          <code>{(webhookInfo?.subscribedFields || []).join(", ")}</code>
        </div>
        {webhookInfo?.appWebhook && (
          <div
            style={{
              color: webhookInfo.appWebhook.active ? "#1a7f37" : "#b45309",
              fontWeight: 700,
            }}
          >
            {webhookInfo.appWebhook.active ? (
              <>
                ✅ Đã đăng ký callback ở cấp app
                {webhookInfo.appWebhook.callbackUrl && (
                  <> → <code>{webhookInfo.appWebhook.callbackUrl}</code></>
                )}
              </>
            ) : (
              <>
                ⚠️ Chưa đăng ký webhook ở cấp app — Meta sẽ KHÔNG gửi tin nhắn
                về callback URL. Bấm "BẬT WEBHOOK" bên dưới để đăng ký.
                {webhookInfo.appWebhook.error && (
                  <div style={{ fontWeight: 400, marginTop: 2 }}>
                    {webhookInfo.appWebhook.error}
                  </div>
                )}
              </>
            )}
          </div>
        )}
        {webhookInfo && !webhookInfo.hasVerifyToken && (
          <div style={{ color: "#b45309", fontWeight: 700 }}>
            ⚠️ Server chưa có <code>META_WEBHOOK_VERIFY_TOKEN</code> — Meta sẽ
            không verify được callback (lỗi 403). Thêm biến này vào .env (local)
            và Vercel env (production), rồi deploy lại.
          </div>
        )}
        <div style={{ marginTop: 6, display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            className="btn btn-blue btn-sm"
            onClick={() => toggleWebhook(false)}
            disabled={subscribing}
          >
            {subscribing ? "⏳" : "🔌"} BẬT WEBHOOK CHO CÁC PAGE ĐÃ CHỌN
          </button>
          <button
            className="btn btn-plain btn-sm"
            onClick={() => toggleWebhook(true)}
            disabled={subscribing}
          >
            🔇 Tắt webhook
          </button>
        </div>
      </div>

      {error && <div className="alert alert-red">{error}</div>}
      {notice && <div className={`alert alert-${notice.type}`}>{notice.text}</div>}

      {/* 3 cột */}
      <div className="inbox-shell">
        {/* ---------- 1. CHỌN PAGE ---------- */}
        <section className="inbox-column">
          <div className="inbox-column-header">
            <h3 className="inbox-column-title">1. CHỌN PAGE</h3>
            <p className="inbox-column-subtitle">
              Chọn các Page bạn muốn quản lý hộp thư và auto-reply.
            </p>
            <input
              type="search"
              placeholder="Tìm tên hoặc ID Page..."
              value={pageSearch}
              onChange={(e) => setPageSearch(e.target.value)}
            />
            <div className="inbox-search-row">
              <input
                type="text"
                placeholder="ID Page cần thêm..."
                value={manualPageId}
                onChange={(e) => setManualPageId(e.target.value)}
              />
            </div>
            <div className="inbox-search-row">
              <input
                type="text"
                placeholder="Page Access Token (tuỳ chọn)"
                value={manualToken}
                onChange={(e) => setManualToken(e.target.value)}
              />
              <button className="btn btn-green btn-sm" onClick={addManualPage}>
                ➕ Thêm
              </button>
            </div>

            {/* Danh sách Page đang chọn + ô dán Page Access Token riêng */}
            {selected.some((p) => p.selected !== false) && (
              <div className="inbox-manual-token-list">
                <div className="muted" style={{ fontSize: 11, marginBottom: 4 }}>
                  🔑 Dán Page Access Token (để tránh lỗi quyền)
                </div>
                {selected
                  .filter((p) => p.selected !== false)
                  .map((p) => (
                    <div key={p.id} className="inbox-manual-token-row">
                      <span className="inbox-manual-token-name" title={p.name}>
                        {p.name}
                      </span>
                      <input
                        type="text"
                        placeholder={p.manualToken ? "•••••• (đã đặt)" : "EAA..."}
                        value={p.manualToken ? "••••••••" : ""}
                        onChange={(e) => setManualTokenFor(p.id, e.target.value)}
                        onFocus={(e) => {
                          if (p.manualToken) e.target.value = "";
                        }}
                      />
                    </div>
                  ))}
              </div>
            )}
          </div>

          <div className="inbox-page-actions">
            <button className="btn btn-sm btn-plain" onClick={selectAllPages}>
              Chọn tất cả
            </button>
            <button className="btn btn-sm btn-plain" onClick={clearPages}>
              Bỏ chọn
            </button>
          </div>

          <div className="inbox-scroll inbox-page-list">
            {visiblePages.length === 0 && (
              <div className="inbox-empty">
                Bấm “Tải danh sách Page” để bắt đầu.
              </div>
            )}
            {visiblePages.map((p) => {
              const row = selectedMap.get(String(p.id));
              const isOn = !!row && row.selected !== false;
              return (
                <label key={p.id} className="inbox-page-item">
                  <div className="inbox-page-row-main">
                    <input
                      type="checkbox"
                      checked={isOn}
                      onChange={() => togglePage(p.id)}
                    />
                    <div className="inbox-page-meta">
                      <div className="inbox-page-name">{p.name}</div>
                      <div className="muted" style={{ fontSize: 11 }}>
                        ID: {p.id}
                        {row?.manualToken && " · 🔑 token thủ công"}
                        {!row?.manualToken && p.hasToken && " · ✅ có token"}
                        {row?.manualToken === false && !p.hasToken && " · ⚠️ thiếu token"}
                      </div>
                    </div>
                  </div>
                </label>
              );
            })}
          </div>

          <div className="inbox-selection-summary">
            <div>
              Đã chọn {selected.filter((p) => p.selected !== false).length} Page
              {selected.some((p) => p.manualToken) && (
                <span className="muted" style={{ fontWeight: 400 }}>
                  {" "}
                  · 🔑 {selected.filter((p) => p.manualToken).length} token thủ công
                </span>
              )}
            </div>
            <button className="btn btn-blue btn-sm" onClick={savePages}>
              💾 Lưu vào DB
            </button>
          </div>
        </section>

        {/* ---------- 2. HỘI THOẠI ---------- */}
        <section className="inbox-column">
          <div className="inbox-column-header">
            <h3 className="inbox-column-title">2. HỘI THOẠI</h3>
            <p className="inbox-column-subtitle">
              Các cuộc trò chuyện mới nhất từ toàn bộ Page đã chọn.
            </p>
            <div className="inbox-search-row">
              <input
                type="search"
                placeholder="Tìm theo tên khách hoặc tên Page..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <select
                value={folder}
                onChange={(e) => setFolder(e.target.value)}
                title="Lọc thư mục"
              >
                {FOLDERS.map((f) => (
                  <option key={f.value} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>
            <select
              value={tagFilter}
              onChange={(e) => setTagFilter(e.target.value)}
              title="Lọc theo tag"
            >
              <option value="">— Tất cả tag —</option>
              <option value="__none__">⚪ Chưa gắn tag</option>
              {allTags.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <div className="inbox-tag-picker">
              <span className="inbox-tag-picker-label">🏷️ Gắn nhanh:</span>
              {DEFAULT_TAGS.map((t) => (
                <button
                  key={t}
                  type="button"
                  className="inbox-tag-chip inbox-tag-chip-default"
                  onClick={() => current && toggleTag(current, t)}
                >
                  {t}
                </button>
              ))}
              <button
                type="button"
                className="inbox-tag-chip inbox-tag-chip-clear"
                onClick={() => current && toggleTag(current, "__clear__")}
              >
                🗑 Bỏ tag
              </button>
            </div>
          </div>

          <div className="inbox-scroll">
            {visibleConversations.length === 0 && (
              <div className="inbox-empty">
                {loading ? "⏳ Đang tải..." : "Chưa có hội thoại nào"}
              </div>
            )}
            {visibleConversations.map((c) => (
              <div
                key={`${c.pageId}-${c.id}`}
                className={`inbox-conv-item ${current?.id === c.id ? "active" : ""}`}
                onClick={() => openConversation(c)}
              >
                <div className="inbox-conv-top">
                  <strong>{c.customerName || "Khách"}</strong>
                  <span className="muted">{fmtTime(c.updatedTime)}</span>
                </div>
                <div className="muted inbox-conv-page">📄 {c.pageName || c.pageId}</div>
                <div className="muted inbox-conv-snippet">{c.snippet}</div>
                {/* Nguồn khách (từ messaging_referrals) */}
                {c.referralSource && (
                  <div className="muted" style={{ fontSize: 11 }}>
                    🎯 Đến từ:{" "}
                    <strong>
                      {c.referralSource === "ad"
                        ? "Quảng cáo"
                        : c.referralSource === "post"
                        ? "Bài đăng"
                        : c.referralSource}
                    </strong>
                    {c.referralSourceId ? ` (#${c.referralSourceId})` : ""}
                  </div>
                )}
                {/* Nhãn Meta (từ inbox_labels) */}
                {(c.metaLabels || []).length > 0 && (
                  <div className="conversation-tag-list">
                    {(c.metaLabels || []).map((l) => (
                      <span key={l.id} className="conversation-tag meta-label">
                        🏷 {l.name || l.id}
                      </span>
                    ))}
                  </div>
                )}
                {/* Khách đã opt-out -> không được gửi tin */}
                {c.optedIn === false && (
                  <div
                    style={{
                      color: "#b91c1c",
                      fontWeight: 700,
                      fontSize: 11,
                    }}
                  >
                    ⛔ Khách đã từ chối nhận tin — không được gửi tiếp
                  </div>
                )}
                {(c.tags || []).length > 0 && (
                  <div className="conversation-tag-list">
                    {(c.tags || []).map((t) => (
                      <span key={t} className="conversation-tag">
                        {t}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>

        {/* ---------- 3. CHAT ---------- */}
        <section className="inbox-column">
          <div className="chat-header">
            {current ? (
              <div>
                <strong>{current.customerName || "Khách"}</strong>
                <div className="muted" style={{ fontSize: 11 }}>
                  📄 {current.pageName || current.pageId} · {fmtTime(current.updatedTime)}
                </div>
              </div>
            ) : (
              <div className="muted">Chọn một hội thoại để xem tin nhắn.</div>
            )}
          </div>

          {current && (current.tags || []).length > 0 && (
            <div className="conversation-tag-list" style={{ padding: "8px 14px 0" }}>
              {(current.tags || []).map((t) => (
                <span key={t} className="conversation-tag">
                  {t}
                </span>
              ))}
            </div>
          )}

          {/* Cảnh báo khách đã opt-out (từ messaging_optouts) */}
          {current && current.optedIn === false && (
            <div
              className="alert alert-red"
              style={{ margin: "8px 14px 0", fontSize: 12 }}
            >
              ⛔ <strong>Khách đã từ chối nhận tin (opt-out).</strong> Meta đã gửi
              sự kiện <code>messaging_optouts</code> — bạn không được gửi tin
              cho khách này nữa, nếu không sẽ vi phạm chính sách và app có thể
              bị hạn chế. Hãy vào Messenger để xác nhận lại trước khi gửi.
            </div>
          )}

          {/* Nguồn khách + nhãn Meta */}
          {current &&
            (current.referralSource || (current.metaLabels || []).length > 0) && (
              <div
                className="muted"
                style={{ padding: "8px 14px 0", fontSize: 11 }}
              >
                {current.referralSource && (
                  <div>
                    🎯 Nguồn khách:{" "}
                    <strong>
                      {current.referralSource === "ad"
                        ? "Quảng cáo"
                        : current.referralSource === "post"
                        ? "Bài đăng"
                        : current.referralSource}
                    </strong>
                    {current.referralSourceId
                      ? ` (#${current.referralSourceId})`
                      : ""}
                    {current.referralRefType
                      ? ` · ${current.referralRefType}`
                      : ""}
                  </div>
                )}
                {(current.metaLabels || []).length > 0 && (
                  <div>
                    🏷 Nhãn:{" "}
                    {(current.metaLabels || [])
                      .map((l) => l.name || l.id)
                      .join(", ")}
                  </div>
                )}
              </div>
            )}

          <div
            className="inbox-messages"
            ref={messagesRef}
            onScroll={handleMessagesScroll}
          >
            {!current && (
              <div className="inbox-empty">
                Tin nhắn của hội thoại được chọn sẽ hiển thị ở đây.
              </div>
            )}

            {current && loadingMsgs && (
              <div className="inbox-empty">⏳ Đang tải 10 tin nhắn gần nhất...</div>
            )}

            {current && !loadingMsgs && loadingOlder && (
              <div className="inbox-load-older">⏳ Đang tải tin nhắn cũ hơn...</div>
            )}

            {current && !loadingMsgs && !hasMore && (current?.messages || []).length > 0 && (
              <div className="inbox-load-older">— Đã tải hết tin nhắn —</div>
            )}

            {(current?.messages || []).map((m, idx) => (
              <div key={m.id || idx} className={`message-row ${m.isMine ? "mine" : "theirs"}`}>
                <div className="message-bubble">
                  <div className="message-meta">
                    {m.fromName} · {fmtTime(m.createdTime)}
                  </div>
                  <div className="message-text">{m.message}</div>
                </div>
              </div>
            ))}
          </div>

          <div className="inbox-composer">
            <div className="inbox-composer-row">
              <textarea
                placeholder="Nhập nội dung trả lời... (Enter gửi, Shift+Enter xuống dòng)"
                value={reply}
                disabled={!current || current.optedIn === false}
                onChange={(e) => setReply(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    sendMessage();
                  }
                }}
              />
              <button
                className="btn btn-blue"
                disabled={
                  !current ||
                  sending ||
                  !reply.trim() ||
                  current.optedIn === false
                }
                onClick={sendMessage}
              >
                {sending ? "⏳..." : "GỬI"}
              </button>
            </div>
            <div className="muted" style={{ fontSize: 10, marginTop: 6 }}>
              Chỉ gửi được trong cửa sổ phản hồi 24 giờ của Meta và khi Page
              Token có quyền nhắn tin.
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
