"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { readJson } from "@/lib/json";

const FILTERS = [
  ["all", "Tất cả"],
  ["alive", "Đang sống"],
  ["dead", "Đã chết"],
  ["low", "Sắp hết tiền"],
  ["cap", "Sắp chạm hạn mức"],
];

const TONE = {
  green: "badge-green",
  red: "badge-red",
  orange: "badge-orange",
  gray: "badge-gray",
};

function stamp(value) {
  if (!value) return "Chưa đồng bộ";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Chưa đồng bộ";
  return date.toLocaleString("vi-VN");
}

function matchFilter(account, filter) {
  if (filter === "alive") return account.alive;
  if (filter === "dead") return account.dead;
  if (filter === "low") return account.lowBalance;
  if (filter === "cap") return account.nearCap;
  return true;
}

export default function AdAccountsView() {
  const [tokens, setTokens] = useState([]);
  const [groups, setGroups] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [people, setPeople] = useState([]);
  const [isAdmin, setIsAdmin] = useState(false);
  const [drafts, setDrafts] = useState({});
  const [selected, setSelected] = useState({});
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tokenLabel, setTokenLabel] = useState("");
  const [tokenValue, setTokenValue] = useState("");
  const [makePrimary, setMakePrimary] = useState(true);
  const [groupName, setGroupName] = useState("");
  const [groupNote, setGroupNote] = useState("");
  const [bulkGroup, setBulkGroup] = useState("");
  const [bulkAssignee, setBulkAssignee] = useState("");

  const apply = useCallback((data) => {
    const nextAccounts = data.accounts || [];
    setTokens(data.tokens || []);
    setGroups(data.groups || []);
    setAccounts(nextAccounts);
    setPeople(data.people || []);
    setIsAdmin(!!data.isAdmin);
    setDrafts(
      Object.fromEntries(
        nextAccounts.map((account) => [
          account.id,
          {
            nickname: account.nickname || "",
            note: account.note || "",
            groupId: account.groupId || "",
            assigneeKey: account.assigneeKey || "",
          },
        ])
      )
    );
    setSelected({});
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/ad-accounts", { cache: "no-store" });
      const data = await readJson(res);
      if (!res.ok || data.ok === false) throw new Error(data.error || "Không tải được danh sách");
      apply(data);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [apply]);

  useEffect(() => {
    load();
  }, [load]);

  const act = useCallback(
    async (body, busyKey) => {
      setBusy(busyKey || body.action);
      setError("");
      setNotice("");
      try {
        const res = await fetch("/api/ad-accounts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const data = await readJson(res);
        if (!res.ok || data.ok === false) throw new Error(data.error || "Không thực hiện được");
        apply(data);
        setNotice(data.message || "Đã lưu.");
        return true;
      } catch (e) {
        setError(e.message);
        return false;
      } finally {
        setBusy("");
      }
    },
    [apply]
  );

  const counts = useMemo(() => {
    return {
      all: accounts.length,
      alive: accounts.filter((account) => account.alive).length,
      dead: accounts.filter((account) => account.dead).length,
      low: accounts.filter((account) => account.lowBalance).length,
      cap: accounts.filter((account) => account.nearCap).length,
    };
  }, [accounts]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return accounts.filter((account) => {
      if (!matchFilter(account, filter)) return false;
      if (!q) return true;
      return [
        account.fbName,
        account.nickname,
        account.accountId,
        account.bmName,
        account.assigneeName,
        account.holderName,
        account.groupName,
        account.note,
      ]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(q));
    });
  }, [accounts, filter, query]);

  const selectedIds = Object.keys(selected).filter((id) => selected[id]);
  const allChecked = shown.length > 0 && shown.every((account) => selected[account.id]);

  function patchDraft(id, field, value) {
    setDrafts((prev) => ({
      ...prev,
      [id]: { ...(prev[id] || {}), [field]: value },
    }));
  }

  async function addToken(e) {
    e.preventDefault();
    const ok = await act(
      {
        action: "add-token",
        label: tokenLabel,
        accessToken: tokenValue,
        makePrimary,
      },
      "add-token"
    );
    if (ok) {
      setTokenLabel("");
      setTokenValue("");
    }
  }

  async function addGroup(e) {
    e.preventDefault();
    const ok = await act({ action: "save-group", name: groupName, note: groupNote }, "save-group");
    if (ok) {
      setGroupName("");
      setGroupNote("");
    }
  }


  return (
    <div>
      <h2 className="page-title">Quản lý tài khoản quảng cáo</h2>
      <p className="muted" style={{ marginTop: -8, marginBottom: 16, fontSize: 13 }}>
        Bảng này để mở mỗi sáng: trạng thái, lý do khóa, số dư, hạn mức, chi hôm nay, múi giờ và quyền của token.
        Nhóm dùng lại ở Tắt Camp Tự Động và Lên Camp Nhanh.
      </p>

      {error && <div className="alert alert-red">{error}</div>}
      {notice && <div className="alert alert-green">{notice}</div>}
      {isAdmin && (
        <div className="alert alert-blue">
          Bạn đang xem tài khoản của cả team. Cột người giữ token là nick đã kết nối. Người phụ trách là người được giao việc.
        </div>
      )}

      <div className="card">
        <div className="card-title">Token Facebook</div>
        <p className="muted" style={{ marginTop: -6, fontSize: 13 }}>
          Mỗi nick hoặc Business Manager một token. Token chính là token Care Camp và Lên Camp đang dùng khi tài khoản không gắn nick khác.
        </p>
        <form onSubmit={addToken} className="row" style={{ alignItems: "flex-end" }}>
          <div>
            <label htmlFor="ad-token-label">Tên nick</label>
            <input
              id="ad-token-label"
              value={tokenLabel}
              onChange={(e) => setTokenLabel(e.target.value)}
              placeholder="Nick chính, BM khách A..."
            />
          </div>
          <div style={{ flex: 2 }}>
            <label htmlFor="ad-token-value">Access token</label>
            <input
              id="ad-token-value"
              type="password"
              value={tokenValue}
              onChange={(e) => setTokenValue(e.target.value)}
              placeholder="EAAB..."
              required
            />
          </div>
          <label style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 8 }}>
            <input
              type="checkbox"
              checked={makePrimary}
              onChange={(e) => setMakePrimary(e.target.checked)}
              style={{ width: "auto" }}
            />
            Đặt làm token chính
          </label>
          <button className="btn" disabled={!!busy} type="submit">
            {busy === "add-token" ? "Đang lưu..." : "Thêm và đồng bộ"}
          </button>
        </form>

        <div style={{ marginTop: 12 }}>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!!busy || !tokens.length}
            onClick={() => act({ action: "sync-mine" }, "sync-mine")}
          >
            {busy === "sync-mine" ? "Đang đồng bộ..." : "Đồng bộ nick của tôi"}
          </button>
        </div>

        <div className="table-wrapper" style={{ marginTop: 12 }}>
          <table>
            <thead>
              <tr>
                <th>Tên</th>
                <th>Facebook</th>
                {isAdmin && <th>Người giữ</th>}
                <th>Vai trò</th>
                <th>Lần đồng bộ</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {tokens.map((token) => (
                <tr key={token.id}>
                  <td>
                    <b>{token.label}</b>
                    <div className="muted" style={{ fontSize: 12 }}>{token.masked}</div>
                    {token.lastError && <div style={{ color: "#d93025", fontSize: 12 }}>{token.lastError}</div>}
                    {token.warning && <div style={{ color: "#b45309", fontSize: 12 }}>{token.warning}</div>}
                  </td>
                  <td>{token.fbUserName || "—"}</td>
                  {isAdmin && <td>{token.holderName}</td>}
                  <td>{token.isPrimary ? <span className="badge badge-green">Token chính</span> : "Token phụ"}</td>
                  <td>{stamp(token.lastSyncAt)}</td>
                  <td>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={!!busy}
                        onClick={() => act({ action: "sync", tokenId: token.id }, token.id)}
                      >
                        {busy === token.id ? "..." : "Đồng bộ"}
                      </button>
                      {!token.isPrimary && (
                        <button
                          type="button"
                          className="btn btn-sm btn-plain"
                          disabled={!!busy}
                          onClick={() => act({ action: "set-primary", tokenId: token.id }, `primary-${token.id}`)}
                        >
                          Đặt chính
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-sm btn-red"
                        disabled={!!busy}
                        onClick={() => {
                          if (window.confirm(`Gỡ token "${token.label}"?`)) {
                            act({ action: "delete-token", tokenId: token.id }, `del-${token.id}`);
                          }
                        }}
                      >
                        Gỡ
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {!loading && tokens.length === 0 && (
                <tr>
                  <td colSpan={isAdmin ? 6 : 5} className="muted">
                    Chưa có token. Dán token ở trên, hoặc lấy token ở mục Cấu Hình rồi quay lại bấm đồng bộ.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <div className="card-title">Nhóm tài khoản</div>
        <form onSubmit={addGroup} className="row" style={{ alignItems: "flex-end" }}>
          <div>
            <label htmlFor="ad-group-name">Tên nhóm</label>
            <input
              id="ad-group-name"
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              placeholder="Mess khách A, Backup, Page mới..."
              required
            />
          </div>
          <div>
            <label htmlFor="ad-group-note">Ghi chú</label>
            <input
              id="ad-group-note"
              value={groupNote}
              onChange={(e) => setGroupNote(e.target.value)}
              placeholder="Tuỳ chọn"
            />
          </div>
          <button className="btn" disabled={!!busy} type="submit">
            Tạo nhóm
          </button>
        </form>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
          {groups.map((group) => (
            <span key={group.id} className="badge badge-blue" style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
              {group.name} ({group.count})
              {isAdmin && group.ownerName ? ` · ${group.ownerName}` : ""}
              <button
                type="button"
                className="btn btn-sm btn-plain"
                disabled={!!busy}
                onClick={() => {
                  const name = window.prompt("Tên nhóm", group.name);
                  if (name && name.trim()) {
                    act({ action: "save-group", id: group.id, name, note: group.note }, `rename-${group.id}`);
                  }
                }}
              >
                Sửa
              </button>
              <button
                type="button"
                className="btn btn-sm btn-red"
                disabled={!!busy}
                onClick={() => {
                  if (window.confirm(`Xoá nhóm "${group.name}"? Tài khoản không bị xoá trên Facebook.`)) {
                    act({ action: "delete-group", id: group.id }, `del-group-${group.id}`);
                  }
                }}
              >
                Xoá
              </button>
            </span>
          ))}
          {!groups.length && <span className="muted">Chưa có nhóm.</span>}
        </div>
      </div>

      <div className="card">
        <div className="card-title">Sức khỏe tài khoản</div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
          {FILTERS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`btn btn-sm ${filter === id ? "" : "btn-plain"}`}
              onClick={() => setFilter(id)}
            >
              {label} ({counts[id] || 0})
            </button>
          ))}
        </div>
        <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
          Sắp hết tiền: số dư trả trước hoặc phần hạn mức còn lại dưới 100.000đ (hoặc 20 đơn vị với tiền tệ khác).
          Sắp chạm hạn mức: đã dùng từ 80% trần chi tiêu. Bấm tên tài khoản để mở Ads Manager.
        </p>
        <div className="row" style={{ alignItems: "flex-end", marginBottom: 12 }}>
          <div>
            <label htmlFor="ad-search">Tìm</label>
            <input
              id="ad-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Tên, ID, BM, người phụ trách..."
            />
          </div>
          <div>
            <label htmlFor="ad-bulk-group">Gán nhóm cho dòng đã chọn</label>
            <select id="ad-bulk-group" value={bulkGroup} onChange={(e) => setBulkGroup(e.target.value)}>
              <option value="">Chọn nhóm</option>
              {groups.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.name}
                  {isAdmin ? ` · ${group.ownerName}` : ""}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!!busy || !selectedIds.length || !bulkGroup}
            onClick={() =>
              act(
                { action: "bulk-update", ids: selectedIds, groupId: bulkGroup },
                "bulk-group"
              )
            }
          >
            Gán nhóm
          </button>
          <div>
            <label htmlFor="ad-bulk-person">Người phụ trách</label>
            <select id="ad-bulk-person" value={bulkAssignee} onChange={(e) => setBulkAssignee(e.target.value)}>
              <option value="">Chọn người</option>
              {people.map((person) => (
                <option key={person.key} value={person.key}>
                  {person.name}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!!busy || !selectedIds.length || !bulkAssignee}
            onClick={() =>
              act(
                { action: "bulk-update", ids: selectedIds, assigneeKey: bulkAssignee },
                "bulk-person"
              )
            }
          >
            Gán người
          </button>
        </div>

        <div className="table-wrapper">
          <table>
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    checked={allChecked}
                    style={{ width: "auto" }}
                    onChange={(e) => {
                      const on = e.target.checked;
                      setSelected((prev) => {
                        const next = { ...prev };
                        for (const account of shown) next[account.id] = on;
                        return next;
                      });
                    }}
                  />
                </th>
                <th>Tài khoản</th>
                <th>Nhóm</th>
                <th>Người phụ trách</th>
                {isAdmin && <th>Người giữ token</th>}
                <th>Trạng thái</th>
                <th>Lý do khóa</th>
                <th>Số dư / hạn mức</th>
                <th>Đã chi hôm nay</th>
                <th>Tiền tệ + múi giờ</th>
                <th>Quyền token</th>
                <th>Business Manager</th>
                <th>Ghi chú</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((account) => {
                const draft = drafts[account.id] || {};
                const rowGroups = groups.filter((group) => group.ownerKey === account.ownerKey);
                const danger = account.dead || account.lowBalance || account.nearCap || account.missing;
                return (
                  <tr key={account.id} className={danger ? "danger-row" : ""}>
                    <td>
                      <input
                        type="checkbox"
                        checked={!!selected[account.id]}
                        style={{ width: "auto" }}
                        onChange={(e) =>
                          setSelected((prev) => ({ ...prev, [account.id]: e.target.checked }))
                        }
                      />
                    </td>
                    <td style={{ minWidth: 180 }}>
                      <input
                        value={draft.nickname || ""}
                        placeholder="Tên gọi"
                        onChange={(e) => patchDraft(account.id, "nickname", e.target.value)}
                      />
                      <a href={account.adsUrl} target="_blank" rel="noreferrer">
                        {account.fbName}
                      </a>
                      <div className="muted" style={{ fontSize: 12 }}>ID {account.accountId}</div>
                      {account.missing && (
                        <div style={{ color: "#d93025", fontSize: 12 }}>{account.syncError || "Không còn thấy trên token"}</div>
                      )}
                    </td>
                    <td style={{ minWidth: 140 }}>
                      <select
                        value={draft.groupId || ""}
                        onChange={(e) => patchDraft(account.id, "groupId", e.target.value)}
                      >
                        <option value="">Chưa vào nhóm</option>
                        {rowGroups.map((group) => (
                          <option key={group.id} value={group.id}>
                            {group.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td style={{ minWidth: 140 }}>
                      <select
                        value={draft.assigneeKey || ""}
                        onChange={(e) => patchDraft(account.id, "assigneeKey", e.target.value)}
                      >
                        <option value="">Chưa giao</option>
                        {people.map((person) => (
                          <option key={person.key} value={person.key}>
                            {person.name}
                          </option>
                        ))}
                        {draft.assigneeKey && !people.some((person) => person.key === draft.assigneeKey) && (
                          <option value={draft.assigneeKey}>{account.assigneeName || draft.assigneeKey}</option>
                        )}
                      </select>
                    </td>
                    {isAdmin && <td>{account.holderName}</td>}
                    <td>
                      <span className={`badge ${TONE[account.statusTone] || "badge-gray"}`}>
                        {account.statusLabel}
                      </span>
                      {account.lowBalance && <div className="badge badge-orange" style={{ marginTop: 4 }}>Sắp hết tiền</div>}
                      {account.nearCap && <div className="badge badge-orange" style={{ marginTop: 4 }}>Sắp chạm hạn mức</div>}
                    </td>
                    <td>{account.disableLabel}</td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      {account.moneyLines.map((line) => (
                        <div key={line}>{line}</div>
                      ))}
                    </td>
                    <td>{account.spentTodayLabel}</td>
                    <td>{account.zoneLabel}</td>
                    <td>
                      <span className={`badge ${account.canManage ? "badge-green" : "badge-gray"}`}>
                        {account.permLabel}
                      </span>
                    </td>
                    <td>
                      {account.bmName || "—"}
                      {account.relationLabel && (
                        <div className="muted" style={{ fontSize: 12 }}>{account.relationLabel}</div>
                      )}
                    </td>
                    <td style={{ minWidth: 140 }}>
                      <input
                        value={draft.note || ""}
                        placeholder="Ghi chú"
                        onChange={(e) => patchDraft(account.id, "note", e.target.value)}
                      />
                    </td>
                    <td>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={!!busy}
                          onClick={() =>
                            act(
                              {
                                action: "update-accounts",
                                ids: [account.id],
                                nickname: draft.nickname || "",
                                note: draft.note || "",
                                groupId: draft.groupId || "",
                                assigneeKey: draft.assigneeKey || "",
                              },
                              `save-${account.id}`
                            )
                          }
                        >
                          Lưu
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-plain"
                          disabled={!!busy}
                          onClick={() => {
                            if (window.confirm("Gỡ tài khoản này khỏi danh sách trong app? Không xoá trên Facebook.")) {
                              act({ action: "remove-accounts", ids: [account.id] }, `rm-${account.id}`);
                            }
                          }}
                        >
                          Gỡ
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {!loading && shown.length === 0 && (
                <tr>
                  <td colSpan={isAdmin ? 14 : 13} className="muted">
                    {accounts.length
                      ? "Không có tài khoản khớp bộ lọc."
                      : "Chưa có tài khoản. Thêm token rồi bấm Đồng bộ để kéo tài khoản sở hữu và tài khoản khách từ Business Manager."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {loading && <p className="muted">Đang tải...</p>}
      </div>
    </div>
  );
}
