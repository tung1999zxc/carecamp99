"use client";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Table,
  Button,
  Input,
  InputNumber,
  Switch,
  Checkbox,
  Tag,
  Space,
  Tooltip,
  message,
  Alert,
  Segmented,
  Popconfirm,
} from "antd";
import {
  ReloadOutlined,
  ThunderboltOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  SearchOutlined,
  SettingOutlined,
  DeleteOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import { useRouter } from "next/navigation";
import { SETTINGS_UPDATED_EVENT } from "@/components/FacebookConfigCard";
import { readJson } from "@/lib/json";

const money = (n) => Number(n || 0).toLocaleString("vi-VN");

const API_SETTINGS = "/api/care-camp/my-settings";
const API_ADSETS = "/api/care-camp/adsets";
const API_CHECK = "/api/care-camp/check";
const API_LOGS = "/api/care-camp/logs";
const API_AUTO_PAUSED = "/api/care-camp/auto-paused";

/* --------------------------------------------------------------------------
 * Helpers
 * -------------------------------------------------------------------------- */
function extractTag(name) {
  const m = String(name || "").match(/\[([A-Za-z0-9_\-]+)\]/i);
  return m ? m[1].toUpperCase() : "";
}

/**
 * Chọn chỉ số kết quả (giống logic extension).
 * @param {object} metrics
 * @param {boolean} useCpl
 * @param {boolean} useCpc
 * @param {string} optimizationGoal
 * @param {number|null} inboxCount  số hội thoại Inbox theo tag (null = chưa xác định)
 * @param {boolean} useCpcCombo
 */
function pickResult(
  metrics,
  useCpl,
  useCpc,
  optimizationGoal,
  inboxCount = null,
  useCpcCombo = false,
) {
  let count = 0;
  let label = "Tin nhắn";

  if (metrics.conversations > 0) {
    count = metrics.conversations;
    label = "Tin nhắn";
  }
  if (count === 0 && optimizationGoal === "LINK_CLICKS") {
    if (metrics.inlineLinkClicks > 0) {
      count = metrics.inlineLinkClicks;
      label = "Click Link";
    }
  }

  if (useCpcCombo) {
    if (useCpl && inboxCount != null) {
      count = inboxCount;
      label = "Hội thoại (Inbox)";
    }
  } else if (useCpc) {
    if (metrics.inlineLinkClicks > 0) {
      count = metrics.inlineLinkClicks;
      label = "Click Link";
    } else if (useCpl && inboxCount != null && inboxCount > 0) {
      count = inboxCount;
      label = "Hội thoại (Inbox)";
    }
  } else if (useCpl && inboxCount != null) {
    count = inboxCount;
    label = "Hội thoại (Inbox)";
  }

  return { count, label };
}

function calcPrice(metrics, result) {
  return result.count > 0 ? Math.round(metrics.spend / result.count) : 0;
}

function flattenAdsets(data) {
  const flat = [];
  (data || []).forEach((acc) => {
    (acc.items || []).forEach((it) => {
      flat.push({
        key: it.id,
        adsetId: it.id,
        accountId: acc.accountId,
        accountName: acc.accountName,
        name: it.name,
        campaignName: it.campaignName,
        campaignId: it.campaignId,
        optimizationGoal: it.optimizationGoal,
        dailyBudget: it.dailyBudget,
        lifetimeBudget: it.lifetimeBudget,
        metrics: it.metrics,
        delivering: it.delivering !== false,
      });
    });
  });
  return flat;
}

/* --------------------------------------------------------------------------
 * Component
 * -------------------------------------------------------------------------- */
export default function CareCampPage() {
  const router = useRouter();

  // tab hiển thị: "metrics" | "autopause" | "monitoring"
  const [tab, setTab] = useState("metrics");

  // cấu hình chung (token & tài khoản QC nằm ở mục Cấu Hình)
  const [accountsText, setAccountsText] = useState("");
  const [maxSpend, setMaxSpend] = useState(10000);
  const [maxPrice, setMaxPrice] = useState(12000);
  const [maxCpm, setMaxCpm] = useState(50000);
  const [maxCpc, setMaxCpc] = useState(800);
  const [useCpl, setUseCpl] = useState(false);
  const [useCpc, setUseCpc] = useState(false);
  const [useCpcCombo, setUseCpcCombo] = useState(false);
  const [useCpmCombo, setUseCpmCombo] = useState(false);
  const [pauseCampaignToo, setPauseCampaignToo] = useState(false);
  const [running, setRunning] = useState(false);
  const [monitored, setMonitored] = useState([]);
  const [prevResults, setPrevResults] = useState({});

  // dữ liệu bảng
  const [rows, setRows] = useState([]);
  const [selectedKeys, setSelectedKeys] = useState([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [logs, setLogs] = useState([]);
  const [logsLoading, setLogsLoading] = useState(false);
  // Nhóm đã bị hệ thống tắt tự động (chờ FB cập nhật chỉ số để bật lại)
  const [autoPaused, setAutoPaused] = useState([]);
  const [autoPausedLoading, setAutoPausedLoading] = useState(false);
  const [search, setSearch] = useState("");

  // Bảng "nhóm đang chạy" ở tab Tự Động Tắt (chọn được cả nhóm mới chưa tiêu tiền)
  const [candidateSearch, setCandidateSearch] = useState("");
  const [candidateKeys, setCandidateKeys] = useState([]);
  const [showOnlyDelivering, setShowOnlyDelivering] = useState(false);
  // Ngưỡng riêng tạm thời của các nhóm trong bảng ứng viên (chỉ lưu khi bấm nút)
  const [candidateLimits, setCandidateLimits] = useState({});

  // ---- Facebook ----
  const [hasToken, setHasToken] = useState(false);
  const [selectedAccountIds, setSelectedAccountIds] = useState([]);
  const [adGroups, setAdGroups] = useState([]);
  const [groupPick, setGroupPick] = useState("");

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
      setMaxSpend(d.maxSpend ?? 10000);
      setMaxPrice(d.maxPrice ?? 12000);
      setMaxCpm(d.maxCpm ?? 50000);
      setMaxCpc(d.maxCpc ?? 800);
      setUseCpl(!!d.useCpl);
      setUseCpc(!!d.useCpc);
      setUseCpcCombo(!!d.useCpcCombo);
      setUseCpmCombo(!!d.useCpmCombo);
      setPauseCampaignToo(!!d.pauseCampaignToo);
      setRunning(!!d.running);
      setHasToken(!!d.hasToken);
      setMonitored(Array.isArray(d.monitored) ? d.monitored : []);
      setAutoPaused(Array.isArray(d.autoPaused) ? d.autoPaused : []);
      setPrevResults(d.prevResults || {});
      if (Array.isArray(d.accounts) && d.accounts.length) {
        const ids = d.accounts.map((a) => a.id).filter(Boolean);
        setAccountsText(ids.join(", "));
        setSelectedAccountIds(ids);
      } else {
        setSelectedAccountIds([]);
      }
    } catch (e) {
      console.error(e);
    }
  }, []);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  const loadAdGroups = useCallback(async () => {
    try {
      const res = await fetch("/api/ad-accounts?scope=picker", { cache: "no-store" });
      const json = await readJson(res);
      if (res.ok) setAdGroups(json.groups || []);
    } catch {
      /* nhóm là tuỳ chọn */
    }
  }, []);

  useEffect(() => {
    loadAdGroups();
  }, [loadAdGroups]);

  const applyAdGroup = useCallback(async (groupId) => {
    setGroupPick(groupId);
    if (!groupId) return;
    try {
      const res = await fetch("/api/ad-accounts?scope=picker", { cache: "no-store" });
      const json = await readJson(res);
      if (!res.ok || json.ok === false) throw new Error(json.error || "Không tải được nhóm");
      setAdGroups(json.groups || []);
      const ids = (json.accounts || [])
        .filter((account) => account.groupId === groupId)
        .map((account) => account.accountId)
        .filter(Boolean);
      if (!ids.length) {
        message.warning("Nhóm này chưa có tài khoản.");
        return;
      }
      const text = ids.join(", ");
      accountsTextRef.current = text;
      setAccountsText(text);
      setSelectedAccountIds(ids);
      const save = await fetch(API_SETTINGS, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accounts: ids.map((id) => ({ id, name: id })) }),
      });
      const saved = await readJson(save);
      if (!save.ok) throw new Error(saved.error || "Không lưu được tài khoản của nhóm");
      message.success(`Đã chọn ${ids.length} tài khoản trong nhóm. Bấm Tải nhóm đang chạy để quét.`);
    } catch (e) {
      message.error(e.message || "Không chọn được nhóm");
    }
  }, []);

  // Đồng bộ lại cấu hình khi người dùng lưu ở mục "Cấu Hình"
  useEffect(() => {
    const onUpdated = () => loadSettings();
    window.addEventListener(SETTINGS_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(SETTINGS_UPDATED_EVENT, onUpdated);
  }, [loadSettings]);

  /* ---------------- Load nhóm quảng cáo ---------------- */
  const loadAdsets = useCallback(
    async (silent = false, fresh = false) => {
      const ids = (accountsTextRef.current || accountsText)
        .split(/[\s,;]+/)
        .map((s) => s.replace(/^act_/i, "").trim())
        .filter(Boolean);
      if (!ids.length) {
        if (!silent)
          message.warning("Vui lòng nhập ít nhất 1 ID tài khoản quảng cáo.");
        return;
      }
      setLoading(true);
      try {
        const freshQs = fresh ? "&fresh=1" : "";
        const res = await fetch(
          `${API_ADSETS}?ids=${encodeURIComponent(ids.join(","))}&type=adsets${freshQs}`,
          { cache: "no-store" },
        );
        const json = await readJson(res);
        if (!res.ok) throw new Error(json.error || "Lỗi tải danh sách nhóm.");
        const flat = flattenAdsets(json.data);
        setRows(flat);
        if (!silent) {
          // Báo rõ lỗi Meta nếu có tài khoản đọc lỗi — tránh báo "0 nhóm"
          // một cách gây hiểu nhầm rằng tài khoản không có nhóm nào chạy.
          const failed = (json.data || []).filter((acc) => acc?.error);
          if (failed.length) {
            const first = failed[0];
            message.error(
              `Không đọc được ${failed.length}/${(json.data || []).length} tài khoản: ` +
                `${first.accountName || first.accountId || ""} — ${first.error}` +
                (failed.length > 1 ? " (xem log để biết chi tiết)" : ""),
            );
          } else {
            message.success(
              `Đã tải ${flat.length} nhóm đang chạy (${flat.filter((r) => r.delivering).length} nhóm đang phân phối). Báo cáo hôm nay đã được lưu tự động.`,
            );
          }
        }
      } catch (e) {
        console.error(e);
        if (!silent) message.error(e?.message || "Lỗi tải danh sách nhóm.");
      } finally {
        setLoading(false);
      }
    },
    [accountsText],
  );

  /* ---------------- Load log ---------------- */
  const loadLogs = useCallback(async () => {
    setLogsLoading(true);
    try {
      const res = await fetch(`${API_LOGS}?limit=100`, { cache: "no-store" });
      const json = await readJson(res);
      setLogs(json.data || []);
    } catch (e) {
      console.error(e);
    } finally {
      setLogsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  /* ---------------- Load nhóm đã tắt tự động ---------------- */
  const loadAutoPaused = useCallback(async (silent = false) => {
    try {
      const res = await fetch(API_AUTO_PAUSED, { cache: "no-store" });
      const json = await readJson(res);
      if (!res.ok) throw new Error(json.error || "Lỗi tải danh sách nhóm đã tắt.");
      setAutoPaused(json.data?.autoPaused || []);
    } catch (e) {
      console.error(e);
      if (!silent) message.error(e?.message || "Lỗi tải danh sách nhóm đã tắt.");
    }
  }, []);

  useEffect(() => {
    loadAutoPaused(true);
  }, [loadAutoPaused]);

  /* ---------------- Quét bật lại nhóm đã tắt tự động ---------------- */
  const rescanAutoPaused = async () => {
    setAutoPausedLoading(true);
    try {
      const res = await fetch(API_AUTO_PAUSED, { method: "POST" });
      const json = await readJson(res);
      if (!res.ok) throw new Error(json.error || "Lỗi khi quét bật lại.");
      const resumed = (json.actions || []).filter((a) => a.type === "resume");
      const errors = (json.actions || []).filter((a) => a.type === "error");
      await loadAutoPaused(true);
      await loadLogs();
      if (resumed.length > 0) {
        message.success(
          `Đã bật lại ${resumed.length} nhóm đã trở lại trong ngưỡng cho phép.`,
        );
      } else if (errors.length > 0) {
        message.warning(
          `Không bật lại được nhóm nào (${errors.length} lỗi). Xem nhật ký để biết chi tiết.`,
        );
      } else {
        message.info(
          "Chưa có nhóm nào đủ điều kiện bật lại — các nhóm vẫn còn vượt ngưỡng.",
        );
      }
    } catch (e) {
      console.error(e);
      message.error(e?.message || "Lỗi khi quét bật lại.");
    } finally {
      setAutoPausedLoading(false);
    }
  };

  /* ---------------- Tự động quét mỗi 1 phút ---------------- */
  const [autoScan, setAutoScan] = useState(true);
  const [lastScanAt, setLastScanAt] = useState(null);
  const runningRef = useRef(false);
  useEffect(() => {
    runningRef.current = running;
  }, [running]);

  // Khoá để không gọi chồng nhau khi request quét kéo dài quá 1 phút
  const scanningRef = useRef(false);

  const runAutoScanRef = useRef(async () => {});

  const runAutoScan = useCallback(async () => {
    if (scanningRef.current) return;
    if (!runningRef.current) return;
    scanningRef.current = true;
    try {
      if (!accountsTextRef.current.trim()) {
        await loadSettings();
      }
      const ids = (accountsTextRef.current || "")
        .split(/[\s,;]+/)
        .map((s) => s.replace(/^act_/i, "").trim())
        .filter(Boolean);
      const qs = ids.length
        ? `?ids=${encodeURIComponent(ids.join(","))}`
        : "";
      // Một request. Server dùng snapshot 50 giây nên cron cùng phút không gọi thêm Meta.
      const res = await fetch(`${API_CHECK}${qs}`, { cache: "no-store" });
      const data = await readJson(res);
      if (!res.ok) throw new Error(data.error || "Lỗi khi quét.");
      const flat = flattenAdsets(data.data);
      if (flat.length) setRows(flat);
      const actions = data.actions || [];
      const paused = actions.filter((a) => a.type === "pause").length;
      const resumed = actions.filter((a) => a.type === "resume").length;
      setLastScanAt(new Date());
      if (paused > 0 || resumed > 0) {
        if (paused > 0) {
          message.warning(
            `🔄 Quét tự động: đã tắt ${paused} nhóm vượt ngưỡng.`,
            4,
          );
        }
        if (resumed > 0) {
          message.success(
            `♻️ Quét tự động: đã bật lại ${resumed} nhóm đã trở lại trong ngưỡng.`,
            4,
          );
        }
        loadLogs();
        loadAutoPaused(true);
        // Nhóm bị tắt sẽ bị gỡ khỏi danh sách giám sát -> cập nhật lại bảng.
        loadSettings();
      }
    } catch (e) {
      console.error("[AutoScan]", e);
    } finally {
      scanningRef.current = false;
    }
  }, [loadLogs, loadSettings, loadAutoPaused]);

  useEffect(() => {
    runAutoScanRef.current = runAutoScan;
  }, [runAutoScan]);

  // Chỉ tạo lại nhịp khi bật/tắt giám sát. Đổi ô tài khoản không quét thêm.
  useEffect(() => {
    if (!autoScan || !running) return undefined;
    const kick = setTimeout(() => runAutoScanRef.current(), 1500);
    const timer = setInterval(() => {
      runAutoScanRef.current();
    }, 60 * 1000);
    return () => {
      clearTimeout(kick);
      clearInterval(timer);
    };
  }, [autoScan, running]);

  /* ---------------- Lưu cấu hình ---------------- */
  // Token & danh sách tài khoản QC được quản lý ở mục "Cấu Hình",
  // nên ở đây KHÔNG gửi `accounts`/`token` để tránh ghi đè cấu hình đó.
  const saveSettings = useCallback(
    async (extra = {}) => {
      setSaving(true);
      try {
        const payload = {
          maxSpend,
          maxPrice,
          maxCpm,
          maxCpc,
          useCpl,
          useCpc,
          useCpcCombo,
          useCpmCombo,
          pauseCampaignToo,
          ...extra,
        };

        const res = await fetch(API_SETTINGS, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const json = await readJson(res);
        if (!res.ok) throw new Error(json.error || "Lỗi lưu cấu hình.");
        const d = json.data || {};
        setHasToken(!!d.hasToken);
        setRunning(!!d.running);
        setMonitored(Array.isArray(d.monitored) ? d.monitored : []);
        setPrevResults(d.prevResults || {});
        message.success(json.message || "Đã lưu cấu hình.");
        return true;
      } catch (e) {
        console.error(e);
        message.error(e?.message || "Lỗi lưu cấu hình.");
        return false;
      } finally {
        setSaving(false);
      }
    },
    [maxSpend, maxPrice, maxCpm, maxCpc, useCpl, useCpc, useCpcCombo, useCpmCombo, pauseCampaignToo],
  );

  /* ---------------- Bắt đầu / dừng giám sát ---------------- */
  const startMonitoring = async () => {
    // Ưu tiên các nhóm đang tick ở bảng ứng viên (tab Tự Động Tắt),
    // nếu chưa tick thì dùng các nhóm đang tick ở bảng Chỉ Số.
    const ids = (candidateKeys.length ? candidateKeys : selectedKeys).map(
      String,
    );
    if (!ids.length) {
      message.warning("Vui lòng chọn ít nhất 1 nhóm quảng cáo để giám sát.");
      return;
    }
    const list = rows
      .filter((r) => ids.includes(String(r.adsetId)))
      .map((r) => {
        const conf = monitored.find(
          (m) => String(m.adsetId) === String(r.adsetId),
        );
        const local = candidateLimits[String(r.adsetId)] || {};
        return {
          adsetId: r.adsetId,
          accountId: r.accountId,
          accountName: r.accountName,
          name: r.name,
          campaignName: r.campaignName,
          campaignId: r.campaignId,
          maxSpend: local.maxSpend || conf?.maxSpend || maxSpend,
          maxPrice: local.maxPrice || conf?.maxPrice || maxPrice,
          maxCpm: local.maxCpm || conf?.maxCpm || maxCpm,
          maxCpc: local.maxCpc || conf?.maxCpc || maxCpc,
        };
      });
    // Giữ lại cấu hình riêng của các nhóm đang giám sát mà lần này không tick
    const kept = monitored.filter(
      (m) => !list.some((r) => String(r.adsetId) === String(m.adsetId)),
    );
    const ok = await saveSettings({
      running: true,
      monitored: [...kept, ...list],
    });
    if (ok) {
      setSelectedKeys([]);
      setCandidateKeys([]);
      // Nhảy sang bảng "nhóm đang được giám sát" để dễ theo dõi
      setTab("monitoring");
      message.success(`Đang giám sát ${list.length} nhóm.`);
    }
  };

  const stopMonitoring = async () => {
    // Dừng giám sát -> xoá sạch danh sách nhóm đang giám sát.
    const ok = await saveSettings({ running: false, monitored: [] });
    if (ok) {
      setMonitored([]);
      // Dừng giám sát -> nhảy về bảng cũ (Bảng Chỉ Số)
      setTab("metrics");
      message.success("Đã dừng giám sát và xoá danh sách nhóm theo dõi.");
    }
  };

  /* ---------------- Bỏ giám sát 1 nhóm (giữ nguyên trạng thái chạy) ---------------- */
  const removeFromMonitoring = useCallback(
    async (adsetId) => {
      const next = monitored.filter(
        (m) => String(m.adsetId) !== String(adsetId),
      );
      const ok = await saveSettings({ monitored: next });
      if (ok) {
        message.success("Đã bỏ giám sát nhóm này.");
        loadAdsets(true);
      }
    },
    [monitored, saveSettings, loadAdsets],
  );

  /* ---------------- Quét ngay ---------------- */
  const runCheck = async () => {
    setChecking(true);
    try {
      const ids = (accountsTextRef.current || "")
        .split(/[\s,;]+/)
        .map((s) => s.replace(/^act_/i, "").trim())
        .filter(Boolean);
      const qs = new URLSearchParams({ fresh: "1" });
      if (ids.length) qs.set("ids", ids.join(","));
      const res = await fetch(`${API_CHECK}?${qs}`, { cache: "no-store" });
      const data = await readJson(res);
      if (!res.ok) throw new Error(data.error || "Lỗi khi quét.");
      const flat = flattenAdsets(data.data);
      if (flat.length) setRows(flat);
      if ((data.actions || []).length) {
        const paused = data.actions.filter((a) => a.type === "pause").length;
        const resumed = data.actions.filter((a) => a.type === "resume").length;
        message.success(
          `Đã quét. Tắt ${paused} nhóm, bật lại ${resumed} nhóm, ${data.actions.length} hành động.`,
        );
      } else {
        message.success("Đã quét — không có nhóm nào vượt ngưỡng.");
      }
      await loadSettings();
      await loadLogs();
      await loadAutoPaused(true);
    } catch (e) {
      console.error(e);
      message.error(e?.message || "Lỗi khi quét.");
    } finally {
      setChecking(false);
    }
  };

  /* ---------------- Quét chỉ đọc (KHÔNG nâng ngưỡng / không tắt nhóm) ---- */
  const runCheckReadOnly = async () => {
    setChecking(true);
    try {
      const ids = (accountsTextRef.current || "")
        .split(/[\s,;]+/)
        .map((s) => s.replace(/^act_/i, "").trim())
        .filter(Boolean);
      const qs = new URLSearchParams({ fresh: "1", readOnly: "1" });
      if (ids.length) qs.set("ids", ids.join(","));
      const res = await fetch(`${API_CHECK}?${qs}`, { cache: "no-store" });
      const data = await readJson(res);
      if (!res.ok) throw new Error(data.error || "Lỗi khi quét.");
      const flat = flattenAdsets(data.data);
      if (flat.length) setRows(flat);
      message.success(
        "Đã đọc chỉ số (chỉ đọc) — không nâng ngưỡng, không tắt/bật nhóm nào.",
      );
    } catch (e) {
      console.error(e);
      message.error(e?.message || "Lỗi khi quét.");
    } finally {
      setChecking(false);
    }
  };

  /* ---------------- Bật/tắt thủ công ---------------- */
  const toggleStatus = useCallback(
    async (row, action) => {
      try {
        const res = await fetch(API_ADSETS, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            adsetId: row.adsetId,
            action,
            name: row.name,
            accountId: row.accountId,
            accountName: row.accountName,
            campaignId: row.campaignId,
            campaignName: row.campaignName,
            metrics: row.metrics,
          }),
        });
        const json = await readJson(res);
        if (!res.ok) throw new Error(json.error || "Lỗi thao tác.");
        if (action === "pause") {
          // Nhóm đã tắt -> không còn ở bảng "đang được giám sát".
          setMonitored((prev) =>
            prev.filter((m) => String(m.adsetId) !== String(row.adsetId)),
          );
          message.success(`Đã tắt nhóm "${row.name}".`);
        } else {
          message.success(`Đã bật lại nhóm "${row.name}".`);
        }
        loadAdsets();
        loadAutoPaused(true);
      } catch (e) {
        message.error(e?.message || "Lỗi thao tác.");
      }
    },
    [loadAdsets, loadAutoPaused],
  );

  const pauseCampaign = useCallback(async (row) => {
    try {
      const res = await fetch(API_ADSETS, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "campaign",
          campaignId: row.campaignId,
          action: "pause",
        }),
      });
      const json = await readJson(res);
      if (!res.ok) throw new Error(json.error || "Lỗi tắt chiến dịch.");
      message.success(`Đã tắt chiến dịch "${row.campaignName}".`);
    } catch (e) {
      message.error(e?.message || "Lỗi tắt chiến dịch.");
    }
  }, []);

  /* ---------------- Cập nhật cấu hình riêng của nhóm ---------------- */
  const updateRowConfig = useCallback(
    (adsetId, patch) => {
      setMonitored((prev) => {
        const exists = prev.some((m) => String(m.adsetId) === String(adsetId));
        const base = prev.find(
          (m) => String(m.adsetId) === String(adsetId),
        ) || {
          adsetId,
          accountId: "",
          accountName: "",
          name: "",
          campaignName: "",
          maxSpend,
          maxPrice,
          maxCpm,
          maxCpc,
        };
        const updated = { ...base, ...patch, adsetId };
        if (exists)
          return prev.map((m) =>
            String(m.adsetId) === String(adsetId) ? updated : m,
          );
        return [...prev, updated];
      });
    },
    [maxSpend, maxPrice, maxCpm, maxCpc],
  );

  /* ---------------- Dữ liệu bảng đã enrich ---------------- */
  const enriched = useMemo(() => {
    return rows.map((r) => {
      const result = pickResult(
        r.metrics,
        useCpl,
        useCpc,
        r.optimizationGoal,
        null,
        useCpcCombo,
      );
      const price = calcPrice(r.metrics, result);
      const cpc =
        r.metrics.inlineLinkClicks > 0
          ? Math.round(r.metrics.spend / r.metrics.inlineLinkClicks)
          : 0;
      const conf = monitored.find(
        (m) => String(m.adsetId) === String(r.adsetId),
      );
      const local = candidateLimits[String(r.adsetId)] || {};
      const limitSpend = local.maxSpend || conf?.maxSpend || maxSpend;
      const limitPrice = local.maxPrice || conf?.maxPrice || maxPrice;
      const limitCpm = local.maxCpm || conf?.maxCpm || maxCpm;
      const limitCpc = local.maxCpc || conf?.maxCpc || maxCpc;

      // ⭐ Điều kiện TẮT (khớp backend):
      //   Mặc định:      spend > maxSpend && price > maxPrice   (KHÔNG xét CPM)
      //   Kết hợp CPC:  + cpc > maxCpc
      //   Kết hợp CPM:  + cpm > maxCpm
      const priceBreached = result.count === 0 || price > limitPrice;
      const cpcBreached =
        r.metrics.inlineLinkClicks === 0 || cpc > limitCpc;
      const spendOk = r.metrics.spend > limitSpend;
      const cpmOk = r.metrics.cpm > limitCpm;
      // ⭐ CPM CHỈ là điều kiện khi bật chế độ "Kết hợp CPM".
      const cpmCondition = useCpmCombo ? cpmOk : true;
      const breached = useCpcCombo
        ? spendOk && priceBreached && cpcBreached && cpmCondition
        : useCpc
          ? spendOk && cpcBreached && cpmCondition
          : spendOk && priceBreached && cpmCondition;

      // So sánh với lần quét trước (để hiển thị mức tăng KQ)
      const prev = prevResults[String(r.adsetId)];
      const delta =
        prev !== undefined && prev !== null
          ? result.count - Number(prev)
          : null;

      return {
        ...r,
        resultCount: result.count,
        resultLabel: result.label,
        price,
        cpc,
        limitSpend,
        limitPrice,
        limitCpm,
        limitCpc,
        breached,
        delta,
        tag: extractTag(r.name),
      };
    });
  }, [
    rows,
    useCpl,
    useCpc,
    useCpcCombo,
    useCpmCombo,
    monitored,
    candidateLimits,
    maxSpend,
    maxPrice,
    maxCpm,
    maxCpc,
    prevResults,
  ]);

  const filtered = useMemo(() => {
    // Bảng "Bảng Chỉ Số" chỉ hiển thị nhóm ĐANG PHÂN PHỐI (đã có tiêu/hiển thị hôm nay)
    const base = enriched.filter((r) => r.delivering);
    const q = search.trim().toLowerCase();
    if (!q) return base;
    return base.filter((r) =>
      [r.name, r.accountName, r.campaignName, r.tag]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q)),
    );
  }, [enriched, search]);

  /* ---------------- Ứng viên giám sát: MỌI nhóm ACTIVE (kể cả nhóm mới chưa tiêu) --- */
  const candidates = useMemo(() => {
    const q = candidateSearch.trim().toLowerCase();
    return enriched
      .filter((r) => (showOnlyDelivering ? r.delivering : true))
      .filter((r) =>
        !q
          ? true
          : [r.name, r.accountName, r.campaignName, r.tag]
              .filter(Boolean)
              .some((v) => String(v).toLowerCase().includes(q)),
      )
      .sort((a, b) => {
        // Nhóm đang phân phối lên đầu, sau đó nhóm mới (chưa tiêu)
        if (a.delivering !== b.delivering) return a.delivering ? -1 : 1;
        return (b.metrics?.spend || 0) - (a.metrics?.spend || 0);
      });
  }, [enriched, candidateSearch, showOnlyDelivering]);

  /* ---------------- Nhóm ĐANG ĐƯỢC GIÁM SÁT (bảng riêng) ---------------- */
  // Gộp dữ liệu chỉ số (enriched) với cấu hình giám sát (monitored) để theo dõi riêng.
  const monitoredRows = useMemo(() => {
    const confMap = new Map(
      monitored.map((m) => [String(m.adsetId), m]),
    );
    const base = enriched.filter((r) => confMap.has(String(r.adsetId)));

    // Nhóm đã lưu cấu hình giám sát nhưng không có trong danh sách nhóm ACTIVE
    // (đã bị xoá / đã tắt) -> vẫn hiện để không mất dấu vết.
    const missing = monitored
      .filter((m) => !base.some((r) => String(r.adsetId) === String(m.adsetId)))
      .map((m) => {
        const conf = confMap.get(String(m.adsetId)) || {};
        return {
          key: String(m.adsetId),
          adsetId: String(m.adsetId),
          accountId: m.accountId || conf.accountId || "",
          accountName: m.accountName || conf.accountName || "—",
          name: m.name || conf.name || "(không còn tồn tại)",
          campaignName: m.campaignName || conf.campaignName || "",
          campaignId: m.campaignId || conf.campaignId || "",
          metrics: { spend: 0, cpm: 0, impressions: 0, inlineLinkClicks: 0 },
          resultCount: 0,
          resultLabel: "—",
          price: 0,
          cpc: 0,
          limitSpend: conf.maxSpend || maxSpend,
          limitPrice: conf.maxPrice || maxPrice,
          limitCpm: conf.maxCpm || maxCpm,
          limitCpc: conf.maxCpc || maxCpc,
          breached: false,
          delta: null,
          delivering: false,
          missing: true,
          tag: extractTag(m.name || conf.name),
        };
      });

    return [...base, ...missing];
  }, [enriched, monitored, maxSpend, maxPrice, maxCpm, maxCpc]);

  /* ---------------- Cột bảng ---------------- */
  const columns = useMemo(
    () => [
      {
        title: (
          <Checkbox
            onChange={(e) =>
              setSelectedKeys(
                e.target.checked ? filtered.map((r) => r.key) : [],
              )
            }
            checked={
              filtered.length > 0 && selectedKeys.length === filtered.length
            }
            indeterminate={
              selectedKeys.length > 0 && selectedKeys.length < filtered.length
            }
          />
        ),
        key: "sel",
        width: 40,
        render: (_, r) => (
          <Checkbox
            checked={selectedKeys.includes(r.key)}
            onChange={(e) =>
              setSelectedKeys((prev) =>
                e.target.checked
                  ? [...prev, r.key]
                  : prev.filter((k) => k !== r.key),
              )
            }
          />
        ),
      },
      {
        title: "Tài khoản",
        dataIndex: "accountName",
        key: "accountName",
        width: 150,
        render: (v) => (
          <span style={{ fontSize: 12, color: "#475569" }}>{v}</span>
        ),
      },
      {
        title: "Chiến dịch",
        dataIndex: "campaignName",
        key: "campaignName",
        width: 180,
        render: (v) => (
          <span style={{ fontSize: 12, color: "#2563eb", fontWeight: 600 }}>
            {v || "-"}
          </span>
        ),
      },
      {
        title: "Nhóm quảng cáo",
        dataIndex: "name",
        key: "name",
        render: (v, r) => (
          <div>
            <div style={{ fontWeight: 700, fontSize: 13 }}>
              {v}{" "}
              {r.tag && (
                <Tag color="purple" style={{ marginLeft: 4 }}>
                  {r.tag}
                </Tag>
              )}
            </div>
            {r.adsetId && (
              <div
                style={{
                  fontSize: 10,
                  color: "#94a3b8",
                  fontFamily: "monospace",
                }}
              >
                {r.adsetId}
              </div>
            )}
          </div>
        ),
      },
      {
        title: "Tiêu hôm nay",
        key: "spend",
        width: 130,
        align: "right",
        render: (_, r) => (
          <span
            style={{
              fontFamily: "monospace",
              fontWeight: 700,
              color: r.metrics.spend > r.limitSpend ? "#dc2626" : "#b45309",
            }}
          >
            {money(r.metrics.spend)} đ
          </span>
        ),
      },
      {
        title: "Kết quả",
        key: "result",
        width: 110,
        align: "right",
        render: (_, r) => (
          <div>
            <span
              style={{
                fontFamily: "monospace",
                fontWeight: 700,
                color: "#16a34a",
              }}
            >
              {money(r.resultCount)}
            </span>
            <div style={{ fontSize: 10, color: "#94a3b8" }}>
              {r.resultLabel}
              {r.delta !== null && r.delta !== 0 && (
                <span
                  style={{
                    marginLeft: 4,
                    color: r.delta > 0 ? "#16a34a" : "#dc2626",
                    fontWeight: 700,
                  }}
                >
                  {r.delta > 0 ? `+${r.delta}` : r.delta}
                </span>
              )}
            </div>
          </div>
        ),
      },
      {
        title: "Giá / KQ",
        key: "price",
        width: 110,
        align: "right",
        render: (_, r) => (
          <span
            style={{
              fontFamily: "monospace",
              fontWeight: 700,
              color: r.price > r.limitPrice ? "#dc2626" : "#64748b",
            }}
          >
            {money(r.price)} đ
          </span>
        ),
      },
      {
        title: "CPC",
        key: "cpc",
        width: 100,
        align: "right",
        render: (_, r) => (
          <span style={{ fontFamily: "monospace", color: "#0e7490" }}>
            {money(r.cpc)} đ
          </span>
        ),
      },
      {
        title: "CPM",
        key: "cpm",
        width: 100,
        align: "right",
        render: (_, r) => (
          <span
            style={{
              fontFamily: "monospace",
              fontWeight: 600,
              color: r.metrics.cpm > r.limitCpm ? "#dc2626" : "#64748b",
            }}
          >
            {money(r.metrics.cpm)} đ
          </span>
        ),
      },
      {
        title: "Ngưỡng (tiền | giá | CPM | CPC)",
        key: "limits",
        width: 250,
        render: (_, r) => (
          <Space size={4}>
            <InputNumber
              size="small"
              style={{ width: 66 }}
              value={r.limitSpend}
              onChange={(v) =>
                updateRowConfig(r.adsetId, { maxSpend: Number(v) || 0 })
              }
              formatter={(v) => `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ".")}
              parser={(v) => v.replace(/\./g, "")}
            />
            <InputNumber
              size="small"
              style={{ width: 72 }}
              value={r.limitPrice}
              onChange={(v) =>
                updateRowConfig(r.adsetId, { maxPrice: Number(v) || 0 })
              }
              formatter={(v) => `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ".")}
              parser={(v) => v.replace(/\./g, "")}
            />
            <InputNumber
              size="small"
              style={{ width: 66 }}
              value={r.limitCpm}
              onChange={(v) =>
                updateRowConfig(r.adsetId, { maxCpm: Number(v) || 0 })
              }
              formatter={(v) => `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ".")}
              parser={(v) => v.replace(/\./g, "")}
            />
            <InputNumber
              size="small"
              style={{ width: 66 }}
              value={r.limitCpc}
              onChange={(v) =>
                updateRowConfig(r.adsetId, { maxCpc: Number(v) || 0 })
              }
              formatter={(v) => `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ".")}
              parser={(v) => v.replace(/\./g, "")}
            />
          </Space>
        ),
      },
      {
        title: "Trạng thái",
        key: "status",
        width: 90,
        align: "center",
        render: (_, r) =>
          r.breached ? (
            <Tooltip title="Vượt ngưỡng — sẽ bị tắt tự động">
              <Tag color="red">
                <WarningOutlined /> Vượt ngưỡng
              </Tag>
            </Tooltip>
          ) : (
            <Tag color="green">An toàn</Tag>
          ),
      },
      {
        title: "Thao tác",
        key: "act",
        width: 150,
        render: (_, r) => (
          <Space size={4}>
            <Tooltip title="Tắt nhóm này">
              <Button
                size="small"
                danger
                icon={<PauseCircleOutlined />}
                onClick={() => toggleStatus(r, "pause")}
              />
            </Tooltip>
            <Tooltip title="Bật lại nhóm">
              <Button
                size="small"
                icon={<PlayCircleOutlined />}
                onClick={() => toggleStatus(r, "resume")}
              />
            </Tooltip>
            {r.campaignId && (
              <Tooltip title="Tắt cả chiến dịch">
                <Button
                  size="small"
                  icon={<ThunderboltOutlined />}
                  onClick={() => pauseCampaign(r)}
                />
              </Tooltip>
            )}
          </Space>
        ),
      },
    ],
    [filtered, selectedKeys, updateRowConfig, toggleStatus, pauseCampaign],
  );

  /* ---------------- Cột bảng ứng viên giám sát (tab Tự Động Tắt) ---------------- */
  const candidateColumns = useMemo(
    () => [
      {
        title: (
          <Checkbox
            onChange={(e) =>
              setCandidateKeys(
                e.target.checked ? candidates.map((r) => r.key) : [],
              )
            }
            checked={
              candidates.length > 0 &&
              candidateKeys.length === candidates.length
            }
            indeterminate={
              candidateKeys.length > 0 &&
              candidateKeys.length < candidates.length
            }
          />
        ),
        key: "sel",
        width: 40,
        render: (_, r) => (
          <Checkbox
            checked={candidateKeys.includes(r.key)}
            onChange={(e) =>
              setCandidateKeys((prev) =>
                e.target.checked
                  ? [...prev, r.key]
                  : prev.filter((k) => k !== r.key),
              )
            }
          />
        ),
      },
      {
        title: "Tài khoản",
        dataIndex: "accountName",
        key: "accountName",
        width: 130,
        render: (v) => (
          <span style={{ fontSize: 12, color: "#475569" }}>{v}</span>
        ),
      },
      {
        title: "Chiến dịch",
        dataIndex: "campaignName",
        key: "campaignName",
        width: 150,
        render: (v) => (
          <span style={{ fontSize: 12, color: "#2563eb", fontWeight: 600 }}>
            {v || "-"}
          </span>
        ),
      },
      {
        title: "Nhóm quảng cáo",
        dataIndex: "name",
        key: "name",
        render: (v, r) => (
          <div>
            <div style={{ fontWeight: 700, fontSize: 13 }}>
              {v}{" "}
              {r.tag && (
                <Tag color="purple" style={{ marginLeft: 4 }}>
                  {r.tag}
                </Tag>
              )}
            </div>
            <div
              style={{
                fontSize: 10,
                color: "#94a3b8",
                fontFamily: "monospace",
              }}
            >
              {r.adsetId}
            </div>
          </div>
        ),
      },
      {
        title: "Trạng thái",
        key: "delivering",
        width: 140,
        align: "center",
        render: (_, r) => (
          <Space direction="vertical" size={2}>
            {r.delivering ? (
              <Tag color="green">Đang phân phối</Tag>
            ) : (
              <Tooltip title="Nhóm ACTIVE nhưng chưa có tiêu tiền/hiển thị hôm nay — vẫn có thể chọn giám sát">
                <Tag color="orange">Mới (chưa tiêu)</Tag>
              </Tooltip>
            )}
            {running &&
              monitored.some((m) => String(m.adsetId) === String(r.adsetId)) && (
                <Tag color="blue">Đang giám sát</Tag>
              )}
          </Space>
        ),
      },
      {
        title: "Tiêu hôm nay",
        key: "spend",
        width: 110,
        align: "right",
        render: (_, r) => (
          <span
            style={{
              fontFamily: "monospace",
              fontWeight: 700,
              color: r.metrics.spend > 0 ? "#b45309" : "#94a3b8",
            }}
          >
            {money(r.metrics.spend)} đ
          </span>
        ),
      },
      {
        title: "KQ / Giá",
        key: "price",
        width: 120,
        align: "right",
        render: (_, r) => (
          <div style={{ fontFamily: "monospace", fontSize: 12 }}>
            <div style={{ fontWeight: 700 }}>{r.resultCount} KQ</div>
            <div style={{ color: r.price > 0 ? "#dc2626" : "#94a3b8" }}>
              {r.price > 0 ? `${money(r.price)} đ` : "-"}
            </div>
          </div>
        ),
      },
      {
        title: "CPM",
        key: "cpm",
        width: 90,
        align: "right",
        render: (_, r) => (
          <span
            style={{ fontFamily: "monospace", fontSize: 12, color: "#dc2626" }}
          >
            {money(Math.floor(r.metrics.cpm || 0))} đ
          </span>
        ),
      },
      {
        title: "Ngưỡng riêng",
        key: "limits",
        width: 210,
        render: (_, r) => (
          <Space size={4}>
            <InputNumber
              size="small"
              style={{ width: 66 }}
              placeholder="Tiền"
              value={r.limitSpend}
              onChange={(v) =>
                setCandidateLimits((prev) => ({
                  ...prev,
                  [String(r.adsetId)]: {
                    ...(prev[String(r.adsetId)] || {}),
                    maxSpend: Number(v) || 0,
                  },
                }))
              }
              formatter={(v) => `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ".")}
              parser={(v) => v.replace(/\./g, "")}
            />
            <InputNumber
              size="small"
              style={{ width: 72 }}
              placeholder="Giá"
              value={r.limitPrice}
              onChange={(v) =>
                setCandidateLimits((prev) => ({
                  ...prev,
                  [String(r.adsetId)]: {
                    ...(prev[String(r.adsetId)] || {}),
                    maxPrice: Number(v) || 0,
                  },
                }))
              }
              formatter={(v) => `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ".")}
              parser={(v) => v.replace(/\./g, "")}
            />
            <InputNumber
              size="small"
              style={{ width: 66 }}
              placeholder="CPM"
              value={r.limitCpm}
              onChange={(v) =>
                setCandidateLimits((prev) => ({
                  ...prev,
                  [String(r.adsetId)]: {
                    ...(prev[String(r.adsetId)] || {}),
                    maxCpm: Number(v) || 0,
                  },
                }))
              }
              formatter={(v) => `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ".")}
              parser={(v) => v.replace(/\./g, "")}
            />
            <InputNumber
              size="small"
              style={{ width: 66 }}
              placeholder="CPC"
              value={r.limitCpc}
              onChange={(v) =>
                setCandidateLimits((prev) => ({
                  ...prev,
                  [String(r.adsetId)]: {
                    ...(prev[String(r.adsetId)] || {}),
                    maxCpc: Number(v) || 0,
                  },
                }))
              }
              formatter={(v) => `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ".")}
              parser={(v) => v.replace(/\./g, "")}
            />
          </Space>
        ),
      },
      {
        title: "Thao tác",
        key: "act",
        width: 130,
        render: (_, r) => (
          <Space size={4}>
            <Tooltip title="Tắt nhóm này">
              <Button
                size="small"
                danger
                icon={<PauseCircleOutlined />}
                onClick={() => toggleStatus(r, "pause")}
              />
            </Tooltip>
            <Tooltip title="Bật lại nhóm">
              <Button
                size="small"
                icon={<PlayCircleOutlined />}
                onClick={() => toggleStatus(r, "resume")}
              />
            </Tooltip>
          </Space>
        ),
      },
    ],
    [candidates, candidateKeys, monitored, updateRowConfig, toggleStatus],
  );

  /* ---------------- Cột bảng NHÓM ĐANG GIÁM SÁT ---------------- */
  const monitoredColumns = useMemo(
    () => [
      {
        title: "Tài khoản",
        dataIndex: "accountName",
        key: "accountName",
        width: 140,
        render: (v) => (
          <span style={{ fontSize: 12, color: "#475569" }}>{v || "—"}</span>
        ),
      },
      {
        title: "Chiến dịch",
        dataIndex: "campaignName",
        key: "campaignName",
        width: 170,
        render: (v) => (
          <span style={{ fontSize: 12, color: "#2563eb", fontWeight: 600 }}>
            {v || "-"}
          </span>
        ),
      },
      {
        title: "Nhóm quảng cáo",
        dataIndex: "name",
        key: "name",
        render: (v, r) => (
          <div>
            <div style={{ fontWeight: 700, fontSize: 13 }}>
              {v}{" "}
              {r.tag && (
                <Tag color="purple" style={{ marginLeft: 4 }}>
                  {r.tag}
                </Tag>
              )}
              {r.missing && (
                <Tag color="default" style={{ marginLeft: 4 }}>
                  Không còn tồn tại
                </Tag>
              )}
            </div>
            {r.adsetId && (
              <div
                style={{
                  fontSize: 10,
                  color: "#94a3b8",
                  fontFamily: "monospace",
                }}
              >
                {r.adsetId}
              </div>
            )}
          </div>
        ),
      },
      {
        title: "Tiêu hôm nay",
        key: "spend",
        width: 120,
        align: "right",
        render: (_, r) => (
          <span
            style={{
              fontFamily: "monospace",
              fontWeight: 700,
              color:
                r.metrics.spend > r.limitSpend ? "#dc2626" : "#b45309",
            }}
          >
            {money(r.metrics.spend)} đ
          </span>
        ),
      },
      {
        title: "KQ / Giá",
        key: "price",
        width: 120,
        align: "right",
        render: (_, r) => (
          <div style={{ fontFamily: "monospace", fontSize: 12 }}>
            <div style={{ fontWeight: 700 }}>
              {r.resultCount} KQ{" "}
              <span style={{ color: "#94a3b8", fontSize: 10 }}>
                {r.resultLabel}
              </span>
            </div>
            <div style={{ color: r.price > 0 ? "#dc2626" : "#94a3b8" }}>
              {r.price > 0 ? `${money(r.price)} đ` : "-"}
            </div>
          </div>
        ),
      },
      {
        title: "CPM",
        key: "cpm",
        width: 90,
        align: "right",
        render: (_, r) => (
          <span style={{ fontFamily: "monospace", fontSize: 12, color: "#dc2626" }}>
            {money(Math.floor(r.metrics.cpm || 0))} đ
          </span>
        ),
      },
      {
        title: "Ngưỡng (Tiền / Giá / CPM / CPC)",
        key: "limits",
        width: 250,
        render: (_, r) => (
          <span style={{ fontFamily: "monospace", fontSize: 11, color: "#334155" }}>
            {money(r.limitSpend)} / {money(r.limitPrice)} / {money(r.limitCpm)}{" "}
            / {money(r.limitCpc)}
          </span>
        ),
      },
      {
        title: "Trạng thái",
        key: "status",
        width: 150,
        align: "center",
        render: (_, r) =>
          r.breached ? (
            <Tooltip title="Vượt ngưỡng — sẽ bị tắt ở lượt quét tới">
              <Tag color="red">
                <WarningOutlined /> Vượt ngưỡng
              </Tag>
            </Tooltip>
          ) : (
            <Tag color="green">An toàn</Tag>
          ),
      },
      {
        title: "Thao tác",
        key: "act",
        width: 130,
        render: (_, r) => (
          <Space size={4}>
            <Tooltip title="Bỏ giám sát nhóm này">
              <Button
                size="small"
                danger
                icon={<DeleteOutlined />}
                onClick={() => removeFromMonitoring(r.adsetId)}
              />
            </Tooltip>
            <Tooltip title="Tắt nhóm này">
              <Button
                size="small"
                danger
                icon={<PauseCircleOutlined />}
                onClick={() => toggleStatus(r, "pause")}
              />
            </Tooltip>
            <Tooltip title="Bật lại nhóm">
              <Button
                size="small"
                icon={<PlayCircleOutlined />}
                onClick={() => toggleStatus(r, "resume")}
              />
            </Tooltip>
          </Space>
        ),
      },
    ],
    [removeFromMonitoring, toggleStatus],
  );

  /* ---------------- Cột bảng NHÓM ĐÃ TẮT TỰ ĐỘNG ---------------- */
  const autoPausedColumns = useMemo(
    () => [
      {
        title: "Tài khoản",
        dataIndex: "accountName",
        key: "accountName",
        width: 140,
        render: (v, r) => (
          <span style={{ fontSize: 12, color: "#475569" }}>
            {v || r.accountId || "—"}
          </span>
        ),
      },
      {
        title: "Chiến dịch",
        dataIndex: "campaignName",
        key: "campaignName",
        width: 170,
        render: (v) => (
          <span style={{ fontSize: 12, color: "#2563eb", fontWeight: 600 }}>
            {v || "-"}
          </span>
        ),
      },
      {
        title: "Nhóm quảng cáo",
        dataIndex: "name",
        key: "name",
        render: (v, r) => (
          <div>
            <div style={{ fontWeight: 700, fontSize: 13 }}>
              {v || "-"}
              {r.tag && (
                <Tag color="purple" style={{ marginLeft: 4 }}>
                  {r.tag}
                </Tag>
              )}
            </div>
            {r.adsetId && (
              <div
                style={{
                  fontSize: 10,
                  color: "#94a3b8",
                  fontFamily: "monospace",
                }}
              >
                {r.adsetId}
              </div>
            )}
          </div>
        ),
      },
      {
        title: "Tiêu lúc tắt",
        key: "spend",
        width: 120,
        align: "right",
        render: (_, r) => (
          <span
            style={{ fontFamily: "monospace", fontWeight: 700, color: "#dc2626" }}
          >
            {money(r.spend || 0)} đ
          </span>
        ),
      },
      {
        title: "Giá / KQ",
        key: "price",
        width: 120,
        align: "right",
        render: (_, r) => (
          <div style={{ fontFamily: "monospace", fontSize: 12 }}>
            <div style={{ fontWeight: 700 }}>
              {r.result || 0} KQ{" "}
              <span style={{ color: "#94a3b8", fontSize: 10 }}>
                {r.resultLabel || "—"}
              </span>
            </div>
            <div style={{ color: r.price > 0 ? "#dc2626" : "#94a3b8" }}>
              {r.price > 0 ? `${money(r.price)} đ` : "-"}
            </div>
          </div>
        ),
      },
      {
        title: "CPM",
        key: "cpm",
        width: 90,
        align: "right",
        render: (_, r) => (
          <span style={{ fontFamily: "monospace", fontSize: 12, color: "#dc2626" }}>
            {money(Math.floor(r.cpm || 0))} đ
          </span>
        ),
      },
      {
        title: "Ngưỡng đã dùng",
        key: "limits",
        width: 200,
        render: (_, r) => (
          <span style={{ fontFamily: "monospace", fontSize: 11, color: "#334155" }}>
            {money(r.maxSpend)} / {money(r.maxPrice)} / {money(r.maxCpm)}
          </span>
        ),
      },
      {
        title: "KQ lúc tắt",
        key: "resultAtPause",
        width: 110,
        align: "right",
        render: (_, r) => (
          <span style={{ fontFamily: "monospace", fontSize: 12, color: "#475569" }}>
            {r.result ?? 0} KQ
            <div style={{ fontSize: 10, color: "#94a3b8" }}>
              {r.resultLabel || "—"}
            </div>
          </span>
        ),
      },
      {
        title: "Lý do tắt",
        dataIndex: "reason",
        key: "reason",
        width: 180,
        render: (v) => (
          <span style={{ fontSize: 12, color: "#b45309" }}>{v || "—"}</span>
        ),
      },
      {
        title: "Thời điểm tắt",
        dataIndex: "pausedAt",
        key: "pausedAt",
        width: 160,
        render: (v) => (
          <span style={{ fontSize: 12, color: "#64748b" }}>
            {v ? new Date(v).toLocaleString("vi-VN") : "-"}
          </span>
        ),
      },
      {
        title: "Thao tác",
        key: "act",
        width: 110,
        render: (_, r) => (
          <Space size={4}>
            <Tooltip title="Bật lại nhóm này ngay">
              <Button
                size="small"
                icon={<PlayCircleOutlined />}
                onClick={() => toggleStatus(r, "resume")}
              />
            </Tooltip>
          </Space>
        ),
      },
    ],
    [toggleStatus],
  );

  /* ---------------- Bảng log ---------------- */
  const logColumns = [
    {
      title: "Thời gian",
      dataIndex: "createdAt",
      key: "createdAt",
      width: 160,
      render: (v) => (v ? new Date(v).toLocaleString("vi-VN") : "-"),
    },
    {
      title: "Loại",
      dataIndex: "type",
      key: "type",
      width: 120,
      render: (v) => {
        const map = {
          auto_pause: { c: "red", t: "TẮT NHÓM" },
          raise_threshold: { c: "blue", t: "NÂNG NGƯỠNG" },
          manual_pause: { c: "orange", t: "TẮT TAY" },
          manual_resume: { c: "green", t: "BẬT TAY" },
          auto_enable: { c: "green", t: "BẬT LẠI" },
          quick_create: { c: "green", t: "LÊN CAMP" },
          error: { c: "orange", t: "LỖI" },
          removed: { c: "default", t: "ĐÃ XOÁ" },
          pause: { c: "red", t: "TẮT NHÓM" },
          raise: { c: "blue", t: "NÂNG NGƯỠNG" },
        };
        const m = map[v] || { c: "default", t: v };
        return <Tag color={m.c}>{m.t}</Tag>;
      },
    },
    {
      title: "Nhóm",
      dataIndex: "adsetName",
      key: "adsetName",
      render: (v, r) => (
        <div>
          <b style={{ fontSize: 12 }}>{v || "-"}</b>
          {r.campaignName && (
            <div style={{ fontSize: 11, color: "#2563eb" }}>
              {r.campaignName}
            </div>
          )}
        </div>
      ),
    },
    {
      title: "Chi tiết",
      dataIndex: "message",
      key: "message",
      render: (v) => (
        <span style={{ fontSize: 12, color: "#475569" }}>{v}</span>
      ),
    },
  ];

  const statCards = useMemo(() => {
    const deliveringRows = enriched.filter((r) => r.delivering);
    const totalSpend = deliveringRows.reduce(
      (s, r) => s + (r.metrics.spend || 0),
      0,
    );
    const totalResult = deliveringRows.reduce(
      (s, r) => s + (r.resultCount || 0),
      0,
    );
    const breached = deliveringRows.filter((r) => r.breached).length;
    const cpmAvg = totalSpend
      ? Math.round(
          deliveringRows.reduce((s, r) => s + (r.metrics.cpm || 0), 0) /
            Math.max(1, deliveringRows.length),
        )
      : 0;
    return [
      {
        label: "Số nhóm đã tiêu tiền",
        value: enriched.filter((r) => (r.metrics?.spend || 0) > 0).length,
        color: "#2563eb",
      },
      {
        label: "Tổng tiêu hôm nay",
        value: `${money(totalSpend)} đ`,
        color: "#b45309",
      },
      { label: "Tổng kết quả", value: money(totalResult), color: "#16a34a" },
      {
        label: "CPM trung bình",
        value: `${money(cpmAvg)} đ`,
        color: "#0e7490",
      },
      {
        label: "Vượt ngưỡng",
        value: breached,
        color: breached ? "#dc2626" : "#64748b",
      },
      {
        label: "Đang giám sát",
        value: running ? `${monitored.length} nhóm` : "TẮT",
        color: running ? "#16a34a" : "#64748b",
      },
    ];
  }, [enriched, running, monitored]);

  /* ---------------- Render ---------------- */
  return (
    <div
      style={{ padding: "16px 18px", background: "#f8fafc", minHeight: "100%" }}
    >
      {/* Header */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 12,
          marginBottom: 14,
        }}
      >
       
      
        <Segmented
          value={tab}
          onChange={setTab}
          options={[
            { label: "📊 Bảng Chỉ Số", value: "metrics" },
            { label: "✂️ Tự Động Tắt Nhóm", value: "autopause" },
            {
              label: `🛡️ Đang Giám Sát (${monitored.length})`,
              value: "monitoring",
            },
          ]}
        />
      </div>

      {/* Thẻ tổng quan — chỉ hiển thị ở tab "📊 Bảng Chỉ Số" */}
      {tab === "metrics" && (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
            gap: 10,
            marginBottom: 14,
          }}
        >
          {statCards.map((c) => (
            <div
              key={c.label}
              style={{
                background: "#fff",
                border: "1px solid #e2e8f0",
                borderRadius: 12,
                padding: "12px 14px",
              }}
            >
              <div style={{ fontSize: 11, color: "#64748b", fontWeight: 700 }}>
                {c.label}
              </div>
              <div
                style={{
                  fontSize: 22,
                  fontWeight: 800,
                  color: c.color,
                  fontFamily: "monospace",
                  marginTop: 4,
                }}
              >
                {c.value}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Thanh cấu hình nhanh — cấu hình token/tài khoản đã chuyển sang mục Cấu Hình */}
      {/* <div
        style={{
          background: "#fff",
          border: "1px solid #e2e8f0",
          borderRadius: 12,
          padding: "10px 14px",
          marginBottom: 14,
          display: "flex",
          alignItems: "center",
          gap: 10,
          flexWrap: "wrap",
        }}
      >
        <span style={{ fontSize: 12, color: "#334155" }}>
          🔑 Token:{" "}
          {hasToken ? (
            <Tag color="green" style={{ marginInlineEnd: 0 }}>
              Đã có
            </Tag>
          ) : (
            <Tag color="orange" style={{ marginInlineEnd: 0 }}>
              Chưa có
            </Tag>
          )}
        </span>
        <span style={{ fontSize: 12, color: "#334155" }}>
          🆔 Tài khoản QC:{" "}
          <b>
            {selectedAccountIds.length > 0
              ? selectedAccountIds.join(", ")
              : "Chưa chọn"}
          </b>
        </span>
        <select
          value={groupPick}
          onFocus={loadAdGroups}
          onChange={(e) => applyAdGroup(e.target.value)}
          title="Chọn nhóm tài khoản đã tạo ở mục TK Quảng Cáo"
          style={{ fontSize: 12, padding: "4px 8px", maxWidth: 240, width: "auto" }}
        >
          <option value="">Chọn nhóm tài khoản...</option>
          {adGroups.map((group) => (
            <option key={group.id} value={group.id}>
              {group.name} ({group.count})
            </option>
          ))}
        </select>
        <Tooltip title="Mở mục Cấu Hình để dán Access Token và chọn tài khoản quảng cáo">
          <Button
            size="small"
            icon={<SettingOutlined />}
            onClick={() => router.push("/settings")}
          >
            Cấu Hình
          </Button>
        </Tooltip>
        <Button size="small" onClick={() => router.push("/ad-accounts")}>
          Quản lý TK
        </Button>
        <div style={{ flex: 1 }} />
        <Tooltip title="Tải TẤT CẢ nhóm ACTIVE (kể cả nhóm mới chưa tiêu tiền) — bảng 'Bảng Chỉ Số' chỉ hiển thị nhóm đã có chi tiêu/hiển thị hôm nay, còn bảng ở tab 'Tự Động Tắt Nhóm' chọn được mọi nhóm">
          <Button
            type="primary"
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={() => loadAdsets(false)}
          >
            Tải nhóm đang chạy
          </Button>
        </Tooltip>
      </div> */}

      {/* Nội dung theo tab */}
      {tab === "metrics" ? (
        <div
          style={{
            background: "#fff",
            border: "1px solid #e2e8f0",
            borderRadius: 12,
            padding: 14,
          }}
        >
          <div
            style={{
              display: "flex",
              gap: 10,
              alignItems: "center",
              marginBottom: 12,
              flexWrap: "wrap",
            }}
          >
            <Input
              allowClear
              prefix={<SearchOutlined />}
              placeholder="Tìm theo tên nhóm / chiến dịch / tài khoản / tag"
              style={{ width: 320 }}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <span style={{ fontSize: 12, color: "#64748b" }}>
              Đã chọn <b>{selectedKeys.length}</b> nhóm
            </span>
            <div style={{ flex: 1 }} />
            <Button
                type="primary"
                icon={<ReloadOutlined />}
                loading={loading}
                onClick={() => loadAdsets(false)}
              >
                Tải danh sách nhóm
              </Button>
            <Tooltip
              title={
                running
                  ? "Quét ngay và tắt các nhóm đang giám sát vượt ngưỡng."
                  : "Quét ngay để xem chỉ số. Muốn TẮT nhóm vượt ngưỡng, hãy bật giám sát trước (tab ✂️ Tự Động Tắt Nhóm)."
              }
            >
              <Button
                type="primary"
                icon={<ThunderboltOutlined />}
                loading={checking}
                onClick={runCheck}
              >
                Quét &amp; tắt ngay
              </Button>
            </Tooltip>
          </div>

          <Table
            size="small"
            rowKey="key"
            loading={loading}
            columns={columns}
            dataSource={filtered}
            scroll={{ x: 1500 }}
            pagination={{ pageSize: 15, showSizeChanger: true }}
          />
        </div>
      ) : tab === "monitoring" ? (
        /* ================= BẢNG NHÓM ĐANG ĐƯỢC GIÁM SÁT ================= */
        <div
          style={{
            background: "#fff",
            border: "1px solid #e2e8f0",
            borderRadius: 12,
            padding: 14,
          }}
        >
          <div
            style={{
              display: "flex",
              gap: 10,
              alignItems: "center",
              marginBottom: 12,
              flexWrap: "wrap",
            }}
          >
            <h3 style={{ margin: 0, fontSize: 15, color: "#0f172a" }}>
              🛡️ Nhóm đang được giám sát
            </h3>
            <Tag color={running ? "green" : "default"}>
              Trạng thái: {running ? "ĐANG GIÁM SÁT" : "ĐÃ DỪNG"}
            </Tag>
            <Tag color="blue">{monitoredRows.length} nhóm</Tag>
            <Tag color="green">
              {monitoredRows.filter((r) => r.breached).length} vượt ngưỡng
            </Tag>
            <div style={{ flex: 1 }} />
            <Button
              icon={<ReloadOutlined />}
              loading={loading}
              onClick={() => loadAdsets(true, true)}
            >
              Làm mới chỉ số
            </Button>
            <Tooltip title="Chỉ đọc chỉ số — KHÔNG nâng ngưỡng, KHÔNG tắt/bật nhóm.">
              <Button
                icon={<SearchOutlined />}
                loading={checking}
                onClick={runCheckReadOnly}
              >
                Xem chỉ số
              </Button>
            </Tooltip>
            <Button
              type="primary"
              icon={<ThunderboltOutlined />}
              loading={checking}
              onClick={runCheck}
            >
              Quét &amp; tắt ngay
            </Button>
            <Button danger loading={saving} onClick={stopMonitoring}>
              🛑 Dừng giám sát
            </Button>
          </div>

          {monitoredRows.length === 0 ? (
            <Alert
              type="info"
              showIcon
              title="Chưa có nhóm nào được giám sát. Vào tab 'Tự Động Tắt Nhóm', tick các nhóm rồi bấm 'Lưu & bắt đầu giám sát'."
            />
          ) : (
            <Table
              size="small"
              rowKey="key"
              loading={loading}
              columns={monitoredColumns}
              dataSource={monitoredRows}
              scroll={{ x: 1300 }}
              pagination={{ pageSize: 15, showSizeChanger: true }}
            />
          )}

          

          {/* ============ BẢNG NHÓM ĐÃ TẮT TỰ ĐỘNG ============ */}
          <div
            style={{
              marginTop: 14,
              background: "#fff",
              border: "1px solid #fecaca",
              borderRadius: 12,
              padding: 14,
            }}
          >
            <div
              style={{
                display: "flex",
                gap: 10,
                alignItems: "center",
                marginBottom: 12,
                flexWrap: "wrap",
              }}
            >
              <h3 style={{ margin: 0, fontSize: 15, color: "#991b1b" }}>
                🛑 Nhóm đã tắt tự động
              </h3>
              <Tag color="red">{autoPaused.length} nhóm</Tag>
              <div style={{ flex: 1 }} />
              <Button
                icon={<ReloadOutlined />}
                loading={autoPausedLoading}
                onClick={() => loadAutoPaused()}
              >
                Làm mới
              </Button>
              <Button
                type="primary"
                danger
                icon={<PlayCircleOutlined />}
                loading={autoPausedLoading}
                disabled={autoPaused.length === 0}
                onClick={rescanAutoPaused}
              >
                ♻️ Quét &amp; bật lại nhóm đủ điều kiện
              </Button>
            </div>

            {autoPaused.length === 0 ? (
              <Alert
                type="success"
                showIcon
                title="Chưa có nhóm nào bị tắt tự động."
                description="Khi nhóm vượt ngưỡng và bị hệ thống tắt, nhóm sẽ xuất hiện trong bảng này để theo dõi."
              />
            ) : (
              <Table
                size="small"
                rowKey="adsetId"
                loading={autoPausedLoading}
                columns={autoPausedColumns}
                dataSource={autoPaused.map((p) => ({
                  ...p,
                  key: String(p.adsetId),
                  tag: extractTag(p.name),
                }))}
                scroll={{ x: 1400 }}
                pagination={{ pageSize: 10, showSizeChanger: true }}
              />
            )}

            <div
              style={{
                marginTop: 12,
                fontSize: 11,
                color: "#475569",
                background: "#fef2f2",
                border: "1px dashed #fecaca",
                borderRadius: 8,
                padding: 10,
              }}
            >
              💡 Facebook thường cập nhật chỉ số <b>chậm hơn bình thường</b>, nên
              nhóm có thể bị tắt sớm khi thực tế chưa vượt ngưỡng. Bấm{" "}
              <b>♻️ Quét &amp; bật lại</b> để đọc lại chỉ số mới nhất: nhóm nào{" "}
              <b>đã trở lại trong ngưỡng cho phép</b> sẽ được bật lại tự động;
              nhóm vẫn còn vượt ngưỡng thì tiếp tục giữ nguyên trạng thái tắt.
            </div>
          </div>
        </div>
      ) : (
        <div
          style={{
            background: "#fff",
            border: "1px solid #e2e8f0",
            borderRadius: 12,
            padding: 14,
          }}
        >
          {/* Quy tắc chung */}
          <div
            style={{
              background: "#fff",
              border: "1px solid #bae6fd",
              borderRadius: 10,
              padding: 14,
              marginBottom: 14,
            }}
          >
            <div
              style={{ fontWeight: 800, color: "#0369a1", marginBottom: 10 }}
            >
              ⚙️ QUY TẮC TỰ ĐỘNG TẮT NHÓM (dùng chung)
            </div>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
                gap: 12,
              }}
            >
              <div>
                <label
                  style={{ fontSize: 12, fontWeight: 700, color: "#b45309" }}
                >
                  1. Tổng chi tiêu &gt; (VNĐ)
                </label>
                <InputNumber
                  style={{ width: "100%", marginTop: 4 }}
                  value={maxSpend}
                  onChange={(v) => setMaxSpend(Number(v) || 0)}
                  formatter={(v) =>
                    `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ".")
                  }
                  parser={(v) => v.replace(/\./g, "")}
                />
              </div>
              <div>
                <label
                  style={{ fontSize: 12, fontWeight: 700, color: "#0e7490" }}
                >
                  2. Giá / KQ (CPR·CPL·CPC) &gt; (VNĐ)
                </label>
                <InputNumber
                  style={{ width: "100%", marginTop: 4 }}
                  value={maxPrice}
                  onChange={(v) => setMaxPrice(Number(v) || 0)}
                  formatter={(v) =>
                    `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ".")
                  }
                  parser={(v) => v.replace(/\./g, "")}
                />
              </div>
              <div>
                <label
                  style={{ fontSize: 12, fontWeight: 700, color: "#7c3aed" }}
                >
                  3. CPM &gt; (VNĐ) — chỉ dùng ở chế độ Kết hợp CPM
                </label>
                <InputNumber
                  style={{ width: "100%", marginTop: 4 }}
                  value={maxCpm}
                  onChange={(v) => setMaxCpm(Number(v) || 0)}
                  formatter={(v) =>
                    `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ".")
                  }
                  parser={(v) => v.replace(/\./g, "")}
                />
              </div>
              <div>
                <label
                  style={{ fontSize: 12, fontWeight: 700, color: "#be123c" }}
                >
                  4. CPC &gt; (VNĐ) — chỉ dùng ở chế độ Kết hợp CPC
                </label>
                <InputNumber
                  style={{ width: "100%", marginTop: 4 }}
                  value={maxCpc}
                  onChange={(v) => setMaxCpc(Number(v) || 0)}
                  formatter={(v) =>
                    `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ".")
                  }
                  parser={(v) => v.replace(/\./g, "")}
                />
              </div>
              <div>
                <label
                  style={{ fontSize: 12, fontWeight: 700, color: "#334155" }}
                >
                  Chế độ chỉ số
                </label>
                <div
                  style={{
                    marginTop: 8,
                    display: "flex",
                    gap: 16,
                    flexWrap: "wrap",
                  }}
                >
                  <span style={{ fontSize: 12 }}>
                    <Switch
                      size="small"
                      checked={useCpl}
                      onChange={setUseCpl}
                    />{" "}
                    <span style={{ color: "#0e7490" }}>
                      Dùng CPL (hội thoại inbox theo tag [N1])
                    </span>
                  </span>
                  <span style={{ fontSize: 12 }}>
                    <Switch
                      size="small"
                      checked={useCpc}
                      onChange={setUseCpc}
                    />{" "}
                    <span style={{ color: "#0e7490" }}>
                      Dùng CPC (click link)
                    </span>
                  </span>
                  <span style={{ fontSize: 12 }}>
                    <Switch
                      size="small"
                      checked={useCpcCombo}
                      onChange={setUseCpcCombo}
                    />{" "}
                    <span style={{ color: "#be123c" }}>
                      Kết hợp CPC (thêm điều kiện CPC)
                    </span>
                  </span>
                  <span style={{ fontSize: 12 }}>
                    <Switch
                      size="small"
                      checked={useCpmCombo}
                      onChange={setUseCpmCombo}
                    />{" "}
                    <span style={{ color: "#7c3aed" }}>
                      Kết hợp CPM (thêm điều kiện CPM)
                    </span>
                  </span>
                  <span style={{ fontSize: 12 }}>
                    <Switch
                      size="small"
                      checked={pauseCampaignToo}
                      onChange={setPauseCampaignToo}
                    />{" "}
                    <span style={{ color: "#dc2626" }}>
                      Tắt luôn chiến dịch khi tắt nhóm
                    </span>
                  </span>
                </div>
              </div>
            </div>

            <div
              style={{
                marginTop: 12,
                fontSize: 11,
                color: "#475569",
                background: "#fff",
                borderRadius: 8,
                padding: 10,
                border: "1px dashed #bae6fd",
              }}
            >
              💡 Nhóm bị tắt khi <b>ĐỒNG THỘI</b>: tiêu &gt; ngưỡng tiền{" "}
              <b>VÀ</b> giá /KQ &gt; ngưỡng giá
              {useCpcCombo ? (
                <>
                  {" "}
                  <b>VÀ</b> CPC &gt; ngưỡng CPC
                </>
              ) : null}
              {useCpmCombo ? (
                <>
                  {" "}
                  <b>VÀ</b> CPM &gt; ngưỡng CPM
                </>
              ) : null}
              .{" "}
              {useCpmCombo ? null : (
                <>
                  <b>CPM KHÔNG phải điều kiện tắt</b> (mặc định) — bật{" "}
                  <b>Kết hợp CPM</b> để thêm điều kiện CPM.{" "}
                </>
              )}
              Khi số kết quả tăng lên, ngưỡng tiêu tự động được nâng thêm{" "}
              <b>ngưỡng giá × số KQ tăng</b>.
              <br />
              ♻️ <b>Bật lại</b> nhóm đã tắt tự động: KHÔNG xét CPM, chỉ cần{" "}
              <b>giá/KQ mới ≤ ngưỡng giá HOẶC tổng tiêu ≤ ngưỡng tiêu</b>.
              <br />
              📅 <b>Sang ngày mới</b>: tự động reset mốc đếm KQ, đưa ngưỡng riêng
              của từng nhóm về ngưỡng chung và xoá danh sách nhóm đã tắt tự
              động của hôm qua (không bật lại).
            </div>

            <Space style={{ marginTop: 12 }} wrap>
              <Button
                type="primary"
                icon={<ThunderboltOutlined />}
                loading={saving}
                onClick={startMonitoring}
              >
                🚀 Lưu &amp; bắt đầu giám sát (
                {candidateKeys.length || selectedKeys.length} nhóm)
              </Button>
              
            
              
              <span style={{ fontSize: 12, color: "#334155" }}>
                <Switch
                  size="small"
                  checked={autoScan}
                  onChange={setAutoScan}
                />{" "}
                <b>🔁 Tự động quét mỗi 1 phút</b>
              </span>
              {lastScanAt && (
                <Tag color="blue" style={{ padding: "4px 10px" }}>
                  Lần quét cuối: {lastScanAt.toLocaleTimeString("vi-VN")}
                </Tag>
              )}
              {autoScan && !running && (
                <Tag color="orange" style={{ padding: "4px 10px" }}>
                  ⚠️ Cần bật "Lưu &amp; bắt đầu giám sát" để tự động tắt nhóm
                </Tag>
              )}
            </Space>

           
          </div>

          {/* Bảng nhóm đang chạy — chọn giám sát ngay cả nhóm mới chưa tiêu tiền */}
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
                gap: 10,
                alignItems: "center",
                marginBottom: 12,
                flexWrap: "wrap",
              }}
            >
              <h3 style={{ margin: 0, fontSize: 15, color: "#0f172a" }}>
                🔄 1. TẢI DANH SÁCH NHÓM ĐANG CHẠY
              </h3>
              <Button
                type="primary"
                icon={<ReloadOutlined />}
                loading={loading}
                onClick={() => loadAdsets(false)}
              >
                Tải danh sách nhóm
              </Button>
              <Tag color="blue">
                {candidates.length} nhóm ACTIVE ·{" "}
                {candidates.filter((r) => r.delivering).length} đang phân phối
              </Tag>
              {candidateKeys.length > 0 && (
                <Tag color="green">Đã chọn {candidateKeys.length} nhóm</Tag>
              )}
              <Button
                size="small"
                type="primary"
                ghost
                icon={<ThunderboltOutlined />}
                loading={saving}
                disabled={candidateKeys.length === 0}
                onClick={startMonitoring}
              >
                Thêm vào giám sát
              </Button>
              <div style={{ flex: 1 }} />
              <Input
                allowClear
                size="small"
                prefix={<SearchOutlined />}
                placeholder="Tìm nhóm / chiến dịch / tài khoản / tag"
                style={{ width: 260 }}
                value={candidateSearch}
                onChange={(e) => setCandidateSearch(e.target.value)}
              />
              <span style={{ fontSize: 12, color: "#64748b" }}>
                <Switch
                  size="small"
                  checked={showOnlyDelivering}
                  onChange={setShowOnlyDelivering}
                />{" "}
                Chỉ nhóm đang phân phối
              </span>
            </div>

            {rows.length === 0 ? (
              <Alert
                type="info"
                showIcon
                title="Chưa có dữ liệu — bấm 'Tải danh sách nhóm' để lấy các nhóm đang chạy (kể cả nhóm mới chưa tiêu tiền)."
              />
            ) : (
              <Table
                size="small"
                rowKey="key"
                loading={loading}
                columns={candidateColumns}
                dataSource={candidates}
                scroll={{ x: 1200 }}
                pagination={{ pageSize: 10, showSizeChanger: true }}
              />
            )}

           
          </div>

          {/* Bảng log */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              marginBottom: 10,
            }}
          >
            <h3 style={{ margin: 0, fontSize: 15, color: "#0f172a" }}>
              📜 Nhật ký tự động tắt / nâng ngưỡng
            </h3>
            <div style={{ flex: 1 }} />
            <Button size="small" icon={<ReloadOutlined />} onClick={loadLogs}>
              Làm mới
            </Button>
            <Popconfirm
              title="Xoá toàn bộ nhật ký?"
              onConfirm={async () => {
                await fetch(API_LOGS, { method: "DELETE" });
                loadLogs();
                message.success("Đã xoá nhật ký.");
              }}
            >
              <Button size="small" danger icon={<DeleteOutlined />}>
                Xoá log
              </Button>
            </Popconfirm>
          </div>
          <Table
            size="small"
            rowKey={(r) => r._id?.toString() || Math.random()}
            loading={logsLoading}
            columns={logColumns}
            dataSource={logs}
            pagination={{ pageSize: 10 }}
          />
        </div>
      )}
    </div>
  );
}
