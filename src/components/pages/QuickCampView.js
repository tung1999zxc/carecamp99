"use client";
import { readJson } from "@/lib/json";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { SETTINGS_UPDATED_EVENT } from "@/components/FacebookConfigCard";

const OBJECTIVES = [
  {
    id: "awareness",
    icon: "📢",
    title: "Nhận biết",
    desc: "Tiếp cận và lượt xem",
    goals: [
      ["reach", "Lượt tiếp cận"],
      ["impressions", "Lượt hiển thị"],
      ["thruplay", "ThruPlay"],
    ],
  },
  {
    id: "engagement",
    icon: "👍",
    title: "Tương tác",
    desc: "Bài viết, video, tin nhắn",
    goals: [
      ["post", "Tương tác bài viết"],
      ["video", "Lượt xem video"],
      ["messages", "Tối đa số cuộc trò chuyện"],
    ],
  },
  {
    id: "traffic",
    icon: "🔗",
    title: "Lưu lượng",
    desc: "Click và trang đích",
    goals: [
      ["link", "Lượt click liên kết"],
      ["landing", "Lượt xem trang đích"],
    ],
  },
];

const GOAL_LABEL = Object.fromEntries(OBJECTIVES.flatMap((o) => o.goals));

const COUNTRIES = [
  ["VN", "Việt Nam"],
  ["US", "Hoa Kỳ"],
  ["TH", "Thái Lan"],
  ["KH", "Campuchia"],
  ["LA", "Lào"],
  ["PH", "Philippines"],
  ["MY", "Malaysia"],
  ["ID", "Indonesia"],
  ["SG", "Singapore"],
  ["JP", "Nhật Bản"],
  ["KR", "Hàn Quốc"],
  ["AU", "Úc"],
  ["GB", "Anh"],
  ["CA", "Canada"],
  ["FR", "Pháp"],
  ["DE", "Đức"],
];

const FB_POS = [
  ["feed", "Bảng feed"],
  ["story", "Story"],
  ["facebook_reels", "Reels"],
  ["marketplace", "Marketplace"],
  ["video_feeds", "Video feeds"],
  ["search", "Kết quả tìm kiếm"],
];
const IG_POS = [
  ["stream", "Feed"],
  ["story", "Story"],
  ["reels", "Reels"],
  ["explore", "Khám phá"],
];

const CTAS = [
  ["LEARN_MORE", "Tìm hiểu thêm"],
  ["WATCH_MORE", "Xem thêm"],
  ["MESSAGE_PAGE", "Nhắn tin"],
  ["WHATSAPP_MESSAGE", "WhatsApp"],
  ["SHOP_NOW", "Mua ngay"],
  ["SIGN_UP", "Đăng ký"],
  ["CONTACT_US", "Liên hệ"],
  ["GET_OFFER", "Nhận ưu đãi"],
  ["SUBSCRIBE", "Đăng ký theo dõi"],
  ["APPLY_NOW", "Đăng ký ngay"],
];

function defaultBudget(currency) {
  if (!currency || currency === "VND") return 150000;
  if (currency === "JPY" || currency === "KRW") return 1000;
  return 10;
}

function vnStamp(days, hm) {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const [y, m, d] = today.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.toISOString().slice(0, 10)}T${hm}`;
}

function suggestName(pageName, goalId) {
  const label = GOAL_LABEL[goalId] || "Camp";
  const page = pageName || "Page";
  const stamp = new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date());
  return `${label} · ${page} · ${stamp}`;
}

function objectiveOf(goal) {
  return OBJECTIVES.find((o) => o.goals.some(([id]) => id === goal))?.id || "engagement";
}

export default function QuickCampView() {
  const [hasToken, setHasToken] = useState(true);
  const [accounts, setAccounts] = useState([]);
  const [groups, setGroups] = useState([]);
  const [groupId, setGroupId] = useState("");
  const [pages, setPages] = useState([]);
  const [languages, setLanguages] = useState([]);
  const [recent, setRecent] = useState([]);
  const [accountError, setAccountError] = useState("");
  const [loading, setLoading] = useState(true);

  const [url, setUrl] = useState("");
  const [preview, setPreview] = useState(null);
  const [resolving, setResolving] = useState(false);
  const [pageId, setPageId] = useState("");

  const [accountId, setAccountId] = useState("");
  const [goal, setGoal] = useState("messages");
  const [goalTouched, setGoalTouched] = useState(false);
  const [conversion, setConversion] = useState("messaging");
  const [messagingApps, setMessagingApps] = useState(["messenger"]);
  const [advantageAudience, setAdvantageAudience] = useState(true);
  const [budgetType, setBudgetType] = useState("daily");
  const [budget, setBudget] = useState(150000);
  const [budgetTouched, setBudgetTouched] = useState(false);
  const [countries, setCountries] = useState(["VN"]);
  const [city, setCity] = useState("");
  const [radius, setRadius] = useState(25);
  const [ageMin, setAgeMin] = useState(18);
  const [ageMax, setAgeMax] = useState(65);
  const [gender, setGender] = useState("all");
  const [localeId, setLocaleId] = useState("");
  const [localeTouched, setLocaleTouched] = useState(false);
  const [placement, setPlacement] = useState("advantage");
  const [fbPos, setFbPos] = useState(["feed", "story", "facebook_reels", "marketplace"]);
  const [igPos, setIgPos] = useState(["stream", "story", "reels"]);
  const [devices, setDevices] = useState(["mobile", "desktop"]);
  const [bidStrategy, setBidStrategy] = useState("LOWEST_COST_WITHOUT_CAP");
  const [bidAmount, setBidAmount] = useState("");
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState(() => vnStamp(7, "23:59"));
  const [specialCategory, setSpecialCategory] = useState("NONE");
  const [cta, setCta] = useState("MESSAGE_PAGE");
  const [destinationUrl, setDestinationUrl] = useState("");
  const [primaryText, setPrimaryText] = useState("");
  const [headline, setHeadline] = useState("");
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [runNow, setRunNow] = useState(true);

  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(null);

  const visibleAccounts = useMemo(() => {
    if (!groupId) return accounts;
    return accounts.filter((account) => account.groupId === groupId);
  }, [accounts, groupId]);
  const account = useMemo(
    () => visibleAccounts.find((a) => a.id === accountId) || accounts.find((a) => a.id === accountId) || null,
    [visibleAccounts, accounts, accountId]
  );
  const page = pages.find((p) => p.id === pageId) || null;
  const objective = objectiveOf(goal);
  const perfGoals = OBJECTIVES.find((o) => o.id === objective)?.goals || [];

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/care-camp/quick-camp", { cache: "no-store" });
      const data = await readJson(res);
      if (!res.ok) throw new Error(data.error || "Không tải được dữ liệu");
      setHasToken(!!data.hasToken);
      setAccounts(data.accounts || []);
      setGroups(data.groups || []);
      setPages(data.pages || []);
      setLanguages(data.languages || []);
      setRecent(data.recent || []);
      setAccountError(data.accountError || "");
      setAccountId((cur) => cur || data.defaultAccountId || data.accounts?.[0]?.id || "");
      setPageId((cur) => {
        if (cur) return cur;
        const list = data.pages || [];
        const hinted = list.find((p) => /bí mật|mẹo vặt|meo vat/i.test(p.name || ""));
        if (hinted) return hinted.id;
        return list.length === 1 ? list[0].id : "";
      });
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const onUpdated = () => load();
    window.addEventListener(SETTINGS_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(SETTINGS_UPDATED_EVENT, onUpdated);
  }, [load]);

  useEffect(() => {
    if (budgetTouched || !account) return;
    setBudget(defaultBudget(account.currency));
  }, [account, budgetTouched]);

  useEffect(() => {
    if (localeTouched || localeId || !languages.length) return;
    const vi = languages.find((l) => /vietnamese|tiếng việt|^việt/i.test(l.name || ""));
    if (vi) setLocaleId(vi.id);
  }, [languages, localeTouched, localeId]);

  useEffect(() => {
    if (nameTouched) return;
    if (preview) setName(suggestName(page?.name || preview.pageName, goal));
  }, [preview, goal, nameTouched, page]);

  async function resolve(nextUrl = url) {
    const link = String(nextUrl || "").trim();
    if (!link) {
      setError("Hãy dán link bài viết Facebook.");
      return;
    }
    setResolving(true);
    setError("");
    setSuccess(null);
    try {
      const res = await fetch("/api/care-camp/quick-camp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "resolve", url: link, pageId }),
      });
      const data = await readJson(res);
      if (!res.ok || data.ok === false) throw new Error(data.error || "Không đọc được bài");
      setPreview(data);
      if (data.pageId) setPageId(data.pageId);
    } catch (e) {
      setPreview(null);
      setError(e.message);
    } finally {
      setResolving(false);
    }
  }

  function chooseObjective(id) {
    const obj = OBJECTIVES.find((o) => o.id === id);
    if (!obj) return;
    setGoalTouched(true);
    if (id === "traffic") {
      setConversion("website");
      setGoal("link");
      setCta("LEARN_MORE");
      return;
    }
    if (id === "awareness") {
      setConversion("on_ad");
      setGoal(obj.goals[0][0]);
      setCta("LEARN_MORE");
      return;
    }
    setConversion("messaging");
    setGoal("messages");
    setCta("MESSAGE_PAGE");
  }

  function chooseConversion(id) {
    setConversion(id);
    setGoalTouched(true);
    if (id === "messaging") {
      setGoal("messages");
      setCta("MESSAGE_PAGE");
      return;
    }
    if (id === "website") {
      setGoal("link");
      setCta("LEARN_MORE");
      return;
    }
    setGoal("post");
    setCta("LEARN_MORE");
  }

  function toggle(list, setList, value) {
    setList(list.includes(value) ? list.filter((x) => x !== value) : [...list, value]);
  }

  const ready = !!(preview && pageId && (preview.objectStoryId || preview.videoId || preview.postId));

  async function publish(e) {
    e.preventDefault();
    if (!ready) {
      setError(preview ? "Hãy chọn Page sở hữu bài." : "Hãy dán link và bấm Xem bài trước khi đăng.");
      return;
    }
    if (!accountId) {
      setError("Hãy chọn tài khoản quảng cáo.");
      return;
    }
    setCreating(true);
    setError("");
    setSuccess(null);
    try {
      const res = await fetch("/api/care-camp/quick-camp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create",
          url,
          objectStoryId: preview.objectStoryId || "",
          videoId: preview.videoId || "",
          pageId,
          pageName: page?.name || preview.pageName || "",
          permalink: preview.permalink,
          accountId,
          goal,
          budgetType,
          dailyBudget: Number(budget),
          countries,
          city,
          radius: Number(radius),
          ageMin: Number(ageMin),
          ageMax: Number(ageMax),
          gender,
          localeId,
          placement,
          advantageAudience,
          conversion,
          messagingApps,
          fbPos,
          igPos,
          devices,
          bidStrategy,
          bidAmount: bidAmount === "" ? 0 : Number(bidAmount),
          startTime,
          endTime,
          specialCategory,
          cta,
          destinationUrl,
          primaryText,
          headline,
          runNow,
          name,
        }),
      });
      const data = await readJson(res);
      if (!res.ok || data.ok === false) throw new Error(data.error || "Không đăng được camp");
      setSuccess(data);
      setNameTouched(false);
      setName(suggestName(page?.name || preview.pageName, goal));
      load();
    } catch (err) {
      setError(err.message);
    } finally {
      setCreating(false);
    }
  }

  const currency = account?.currency || "VND";
  const budgetUnit = budgetType === "lifetime" ? "trọn đời" : "mỗi ngày";

  return (
    <div className="quick-camp">
      <h2 className="page-title">Lên Camp Nhanh</h2>
      <p className="muted" style={{ marginTop: -8, marginBottom: 16, fontSize: 13 }}>
        Dán link bài hoặc reel, chọn Page. Mặc định đang để đúng mẫu: Messenger, 150.000đ/ngày, Việt Nam 18–65, Advantage+, tiếng Việt, chạy 7 ngày.
      </p>

      {!loading && !hasToken && (
        <div className="alert alert-orange">
          Chưa có token Facebook.{" "}
          <Link href="/settings" style={{ color: "#b45309", textDecoration: "underline" }}>
            Mở Cấu Hình để lấy token
          </Link>
          , rồi quay lại đây.
        </div>
      )}

      {accountError && <div className="alert alert-red">{accountError}</div>}
      {error && <div className="alert alert-red">{error}</div>}
      {success && (
        <div className="alert alert-green">
          <b>{success.status === "ACTIVE" ? "Đã đăng và bật camp." : "Đã tạo camp ở trạng thái tạm dừng."}</b>
          <div style={{ marginTop: 4 }}>
            {success.name} · {success.goal} · {Number(success.dailyBudget || 0).toLocaleString("vi-VN")} {success.currency}
            {success.pageName ? ` · ${success.pageName}` : ""}
          </div>
          {success.warning && <div style={{ marginTop: 4 }}>{success.warning}</div>}
          {success.status === "ACTIVE" && (
            <div style={{ marginTop: 4 }}>
              Facebook còn bước duyệt bài. Camp bắt đầu tiêu tiền sau khi bài được duyệt.
            </div>
          )}
        </div>
      )}

      <form onSubmit={publish}>
        <div className="card">
          <div className="card-title">Bài quảng cáo</div>
          <label htmlFor="qc-url">Link bài / reel / video</label>
          <div className="quick-link-row">
            <input
              id="qc-url"
              value={url}
              placeholder="https://www.facebook.com/reel/1142... hoặc link bài viết"
              autoComplete="off"
              onChange={(e) => {
                setUrl(e.target.value);
                setPreview(null);
                setSuccess(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  resolve(e.currentTarget.value);
                }
              }}
            />
            <button
              type="button"
              className="btn btn-plain"
              disabled={resolving || !hasToken}
              onClick={() => resolve()}
            >
              {resolving ? "Đang đọc..." : "Xem bài"}
            </button>
          </div>
          <div className="muted" style={{ marginTop: 6 }}>
            Nhận link facebook.com/reel/..., /videos/..., /posts/... và permalink. Phần theo dõi phía sau dấu ? được bỏ qua.
          </div>

          {preview && (
            <div className="post-preview">
              {preview.picture ? (
                <img
                  src={preview.picture}
                  alt=""
                  onError={(ev) => {
                    ev.currentTarget.style.display = "none";
                  }}
                />
              ) : (
                <div className="post-preview-ph">{preview.kind === "reel" ? "🎬" : "📄"}</div>
              )}
              <div style={{ minWidth: 0 }}>
                <b>{preview.pageName || (preview.kind === "reel" ? "Reel" : "Bài viết")}</b>
                <div className="snippet">
                  {preview.message || "Đã nhận link. Chọn Page bên dưới nếu tên Page chưa hiện."}
                </div>
                <div className="muted" style={{ marginTop: 4 }}>
                  {preview.videoId ? `Reel/video ${preview.videoId}` : ""}
                  {preview.objectStoryId ? ` · ID bài ${preview.objectStoryId}` : ""}
                  {preview.pageName ? ` · ${preview.pageName}` : ""}
                </div>
              </div>
            </div>
          )}
          {preview?.warning && !(preview.needsPage && pageId) && (
            <div className="alert alert-orange" style={{ marginTop: 10, marginBottom: 0 }}>
              {preview.warning}
            </div>
          )}

          <div className="row" style={{ marginTop: 12 }}>
            <div>
              <label htmlFor="qc-page">Page chạy quảng cáo</label>
              <select
                id="qc-page"
                value={pageId}
                onChange={(e) => {
                  const id = e.target.value;
                  setPageId(id);
                  setPreview((p) => {
                    if (!p) return p;
                    const next = {
                      ...p,
                      pageId: id,
                      needsPage: !id,
                      pageName: pages.find((x) => x.id === id)?.name || p.pageName,
                    };
                    if (id && p.needsPage && !p.videoId) next.warning = "";
                    return next;
                  });
                }}
              >
                <option value="">Chọn Page</option>
                {pages.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.id}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="qc-group">Nhóm tài khoản</label>
              <select
                id="qc-group"
                value={groupId}
                onChange={(e) => {
                  const nextGroup = e.target.value;
                  setGroupId(nextGroup);
                  const list = nextGroup
                    ? accounts.filter((item) => item.groupId === nextGroup)
                    : accounts;
                  if (!list.some((item) => item.id === accountId)) {
                    const usable = list.find(
                      (item) =>
                        item.status === "" ||
                        item.status === 1 ||
                        item.status === 9 ||
                        item.status === "1" ||
                        item.status === "9"
                    );
                    setAccountId(usable?.id || "");
                  }
                }}
              >
                <option value="">Tất cả tài khoản</option>
                {groups.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name} ({group.count})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="qc-account">Tài khoản quảng cáo</label>
              <select
                id="qc-account"
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                disabled={!visibleAccounts.length}
              >
                {!visibleAccounts.length && <option value="">Chưa có tài khoản</option>}
                {visibleAccounts.map((a) => {
                  const off = a.status !== "" && a.status !== 1 && a.status !== 9 && a.status !== "1" && a.status !== "9";
                  const groupMark = !groupId && a.groupName ? ` · ${a.groupName}` : "";
                  return (
                    <option key={a.id} value={a.id} disabled={off}>
                      {a.name} · {a.currency || "—"} · {a.id}
                      {groupMark}
                      {off ? " (không hoạt động)" : ""}
                    </option>
                  );
                })}
              </select>
            </div>
          </div>
        </div>

        <div className="card">
          <div className="card-title">Chiến dịch</div>
          <label>Vị trí chuyển đổi</label>
          <div className="chk-grid">
            {[
              ["messaging", "Ứng dụng nhắn tin"],
              ["on_ad", "Trên quảng cáo"],
              ["website", "Trang web"],
            ].map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`goal-btn sm ${conversion === id ? "active" : ""}`}
                onClick={() => chooseConversion(id)}
              >
                {label}
              </button>
            ))}
          </div>
          {conversion === "messaging" && (
            <>
              <label style={{ marginTop: 12 }}>Ứng dụng nhắn tin</label>
              <div className="chk-grid">
                {[
                  ["messenger", "Messenger"],
                  ["instagram", "Instagram"],
                  ["whatsapp", "WhatsApp"],
                ].map(([id, label]) => (
                  <label key={id}>
                    <input
                      type="checkbox"
                      className="chk"
                      checked={messagingApps.includes(id)}
                      onChange={() => {
                        setMessagingApps((cur) => {
                          const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
                          return next.length ? next : cur;
                        });
                      }}
                    />
                    {label}
                  </label>
                ))}
              </div>
            </>
          )}

          <label style={{ marginTop: 12 }}>Mục tiêu chiến dịch</label>
          <div className="goal-grid">
            {OBJECTIVES.map((o) => (
              <button
                key={o.id}
                type="button"
                className={`goal-btn ${objective === o.id ? "active" : ""}`}
                onClick={() => chooseObjective(o.id)}
              >
                <span className="goal-ico">{o.icon}</span>
                <span>
                  {o.title}
                  <small>{o.desc}</small>
                </span>
              </button>
            ))}
          </div>

          <label style={{ marginTop: 12 }}>Mục tiêu hiệu suất</label>
          <div className="chk-grid">
            {perfGoals.map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`goal-btn sm ${goal === id ? "active" : ""}`}
                onClick={() => {
                  setGoalTouched(true);
                  setGoal(id);
                  if (id === "messages") {
                    setConversion("messaging");
                    setCta("MESSAGE_PAGE");
                  }
                  if (id === "video" || id === "thruplay") setCta("WATCH_MORE");
                  if (id === "link" || id === "landing") {
                    setConversion("website");
                    setCta("LEARN_MORE");
                  }
                  if (id === "post" || id === "reach" || id === "impressions") setCta("LEARN_MORE");
                }}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="row" style={{ marginTop: 12 }}>
            <div>
              <label htmlFor="qc-name">Tên chiến dịch</label>
              <input
                id="qc-name"
                value={name}
                onChange={(e) => {
                  setNameTouched(true);
                  setName(e.target.value);
                }}
              />
            </div>
            <div>
              <label htmlFor="qc-special">Danh mục đặc biệt</label>
              <select
                id="qc-special"
                value={specialCategory}
                onChange={(e) => setSpecialCategory(e.target.value)}
              >
                <option value="NONE">Không</option>
                <option value="HOUSING">Nhà ở</option>
                <option value="EMPLOYMENT">Việc làm</option>
                <option value="CREDIT">Tín dụng</option>
                <option value="ISSUES_ELECTIONS_POLITICS">Vấn đề xã hội / bầu cử / chính trị</option>
              </select>
            </div>
          </div>
        </div>

        <div className="card">
          <div className="card-title">Nhóm quảng cáo</div>
          <div className="row">
            <div>
              <label htmlFor="qc-budget-type">Loại ngân sách</label>
              <select id="qc-budget-type" value={budgetType} onChange={(e) => setBudgetType(e.target.value)}>
                <option value="daily">Ngân sách hàng ngày</option>
                <option value="lifetime">Ngân sách trọn đời</option>
              </select>
            </div>
            <div>
              <label htmlFor="qc-budget">Số tiền {budgetUnit} ({currency})</label>
              <input
                id="qc-budget"
                type="number"
                min="1"
                step={currency === "VND" ? "1000" : "1"}
                value={budget}
                onChange={(e) => {
                  setBudgetTouched(true);
                  setBudget(e.target.value);
                }}
              />
            </div>
            <div>
              <label htmlFor="qc-bid">Chiến lược giá thầu</label>
              <select id="qc-bid" value={bidStrategy} onChange={(e) => setBidStrategy(e.target.value)}>
                <option value="LOWEST_COST_WITHOUT_CAP">Chi phí thấp nhất</option>
                <option value="COST_CAP">Mục tiêu chi phí / kết quả</option>
                <option value="LOWEST_COST_WITH_BID_CAP">Giới hạn giá thầu</option>
              </select>
            </div>
          </div>
          {bidStrategy !== "LOWEST_COST_WITHOUT_CAP" && (
            <div className="row" style={{ marginTop: 12 }}>
              <div>
                <label htmlFor="qc-bid-amount">Trần giá ({currency})</label>
                <input
                  id="qc-bid-amount"
                  type="number"
                  min="1"
                  value={bidAmount}
                  onChange={(e) => setBidAmount(e.target.value)}
                />
              </div>
            </div>
          )}

          <div className="row" style={{ marginTop: 12 }}>
            <div>
              <label htmlFor="qc-start">Bắt đầu (giờ VN, để trống = ngay)</label>
              <input id="qc-start" type="datetime-local" value={startTime} onChange={(e) => setStartTime(e.target.value)} />
            </div>
            <div>
              <label htmlFor="qc-end">Kết thúc {budgetType === "lifetime" ? "(bắt buộc)" : "(tuỳ chọn)"}</label>
              <input id="qc-end" type="datetime-local" value={endTime} onChange={(e) => setEndTime(e.target.value)} />
            </div>
          </div>

          <label htmlFor="qc-countries" style={{ marginTop: 12 }}>Quốc gia (giữ Ctrl để chọn nhiều)</label>
          <select
            id="qc-countries"
            multiple
            value={countries}
            onChange={(e) => setCountries([...e.target.selectedOptions].map((o) => o.value))}
            style={{ height: 112 }}
          >
            {COUNTRIES.map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </select>

          <div className="row" style={{ marginTop: 12 }}>
            <div>
              <label htmlFor="qc-city">Thành phố (để trống = cả nước)</label>
              <input
                id="qc-city"
                value={city}
                placeholder="Hồ Chí Minh, Hà Nội..."
                onChange={(e) => setCity(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="qc-radius">Bán kính (km)</label>
              <input
                id="qc-radius"
                type="number"
                min="17"
                max="80"
                value={radius}
                disabled={!city.trim()}
                onChange={(e) => setRadius(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="qc-locale">Ngôn ngữ</label>
              <select id="qc-locale" value={localeId} onChange={(e) => { setLocaleTouched(true); setLocaleId(e.target.value); }}>
                <option value="">Tất cả</option>
                {languages.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <label className="run-now">
            <input
              type="checkbox"
              className="chk"
              checked={advantageAudience}
              onChange={(e) => setAdvantageAudience(e.target.checked)}
            />
            <span>Đối tượng Advantage+</span>
          </label>
          <div className="muted" style={{ marginBottom: 10 }}>
            Tuổi, giới tính và ngôn ngữ là gợi ý. Facebook có thể mở rộng để tìm thêm cuộc trò chuyện.
          </div>

          <div className="row">
            <div>
              <label htmlFor="qc-age-min">Tuổi từ</label>
              <input id="qc-age-min" type="number" min="18" max="65" value={ageMin} onChange={(e) => setAgeMin(e.target.value)} />
            </div>
            <div>
              <label htmlFor="qc-age-max">Tuổi đến</label>
              <input id="qc-age-max" type="number" min="18" max="65" value={ageMax} onChange={(e) => setAgeMax(e.target.value)} />
            </div>
            <div>
              <label htmlFor="qc-gender">Giới tính</label>
              <select id="qc-gender" value={gender} onChange={(e) => setGender(e.target.value)}>
                <option value="all">Tất cả</option>
                <option value="male">Nam</option>
                <option value="female">Nữ</option>
              </select>
            </div>
          </div>

          <label style={{ marginTop: 12 }}>Vị trí</label>
          <div className="chk-grid">
            {[
              ["advantage", "Advantage+ — Facebook tự chọn"],
              ["facebook", "Facebook (Feed, Reels, Story)"],
              ["manual", "Tự chọn vị trí"],
            ].map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`goal-btn sm ${placement === id ? "active" : ""}`}
                onClick={() => setPlacement(id)}
              >
                {label}
              </button>
            ))}
          </div>

          {placement === "manual" && (
            <>
              <label style={{ marginTop: 12 }}>Facebook</label>
              <div className="chk-grid">
                {FB_POS.map(([id, label]) => (
                  <label key={id}>
                    <input
                      type="checkbox"
                      className="chk"
                      checked={fbPos.includes(id)}
                      onChange={() => toggle(fbPos, setFbPos, id)}
                    />
                    {label}
                  </label>
                ))}
              </div>
              <label style={{ marginTop: 10 }}>Instagram</label>
              <div className="chk-grid">
                {IG_POS.map(([id, label]) => (
                  <label key={id}>
                    <input
                      type="checkbox"
                      className="chk"
                      checked={igPos.includes(id)}
                      onChange={() => toggle(igPos, setIgPos, id)}
                    />
                    {label}
                  </label>
                ))}
              </div>
              <label style={{ marginTop: 10 }}>Thiết bị</label>
              <div className="chk-grid">
                {[
                  ["mobile", "Di động"],
                  ["desktop", "Máy tính"],
                ].map(([id, label]) => (
                  <label key={id}>
                    <input
                      type="checkbox"
                      className="chk"
                      checked={devices.includes(id)}
                      onChange={() => toggle(devices, setDevices, id)}
                    />
                    {label}
                  </label>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="card">
          <div className="card-title">Nội dung quảng cáo</div>
          <p className="muted" style={{ marginTop: -6 }}>
            Bài có sẵn được dùng nguyên. Các ô dưới chỉ dùng khi Facebook không cho chạy thẳng reel và phải tạo quảng cáo từ video.
          </p>
          <div className="row">
            <div>
              <label htmlFor="qc-cta">Nút kêu gọi</label>
              <select id="qc-cta" value={cta} onChange={(e) => setCta(e.target.value)}>
                {CTAS.map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="qc-dest">Link đích</label>
              <input
                id="qc-dest"
                value={destinationUrl}
                placeholder="https://... — để trống thì mở reel"
                onChange={(e) => setDestinationUrl(e.target.value)}
              />
            </div>
          </div>
          <div className="row" style={{ marginTop: 12 }}>
            <div>
              <label htmlFor="qc-text">Văn bản chính</label>
              <textarea id="qc-text" rows={3} value={primaryText} onChange={(e) => setPrimaryText(e.target.value)} />
            </div>
            <div>
              <label htmlFor="qc-headline">Tiêu đề</label>
              <input id="qc-headline" value={headline} onChange={(e) => setHeadline(e.target.value)} />
            </div>
          </div>

          <label className="run-now">
            <input type="checkbox" className="chk" checked={runNow} onChange={(e) => setRunNow(e.target.checked)} />
            <span>Bật chạy ngay sau khi tạo</span>
          </label>
          <div className="muted" style={{ marginBottom: 14 }}>
            {runNow
              ? `Camp sẽ tiêu khoảng ${Number(budget || 0).toLocaleString("vi-VN")} ${currency} ${budgetUnit} sau khi Facebook duyệt bài.`
              : "Camp được tạo ở trạng thái tạm dừng, chưa tiêu tiền."}
          </div>

          <button className="btn btn-lg" type="submit" disabled={creating || resolving || !hasToken || !ready}>
            {creating ? "Đang đăng..." : runNow ? "Đăng và chạy camp" : "Tạo camp (tạm dừng)"}
          </button>
        </div>
      </form>

      <div className="card">
        <div className="card-title">Camp vừa tạo</div>
        {recent.length === 0 ? (
          <div className="muted">Chưa có camp nào được tạo từ mục này.</div>
        ) : (
          <div className="table-wrapper">
            <table>
              <thead>
                <tr>
                  <th>Thời gian</th>
                  <th>Camp</th>
                  <th>Trạng thái</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((r) => (
                  <tr key={r.id}>
                    <td className="muted">{r.at ? new Date(r.at).toLocaleString("vi-VN") : "—"}</td>
                    <td>
                      <b>{r.name || "—"}</b>
                      <div className="muted">{r.message}</div>
                    </td>
                    <td>
                      <span className={`badge ${r.status === "ACTIVE" ? "badge-green" : "badge-gray"}`}>
                        {r.status === "ACTIVE" ? "Đang chạy" : "Tạm dừng"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
