/** Logic của popup: đăng ký/đăng nhập, kết nối Facebook lấy token, cấu hình. */

const $ = (id) => document.getElementById(id);

function show(el, msg, type = "info") {
  const node = typeof el === "string" ? $(el) : el;
  node.textContent = msg;
  node.className = `status show ${type}`;
}

function hide(el) {
  const node = typeof el === "string" ? $(el) : el;
  node.className = "status";
  node.textContent = "";
}

function send(type, payload = {}) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type, payload }, (res) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (!res) {
        reject(new Error("Không có phản hồi từ background."));
        return;
      }
      if (!res.ok) {
        reject(new Error(res.error || "Lỗi không xác định"));
        return;
      }
      resolve(res.data);
    });
  });
}

/* ----------------------------- Tabs ----------------------------- */
const TABS = [
  ["tabAuth", "panelAuth"],
  ["tabToken", "panelToken"],
  ["tabSetting", "panelSetting"],
];
TABS.forEach(([tabId, panelId]) => {
  $(tabId).addEventListener("click", () => {
    TABS.forEach(([t, p]) => {
      $(t).classList.toggle("active", t === tabId);
      $(p).style.display = t === tabId ? "block" : "none";
    });
    if (tabId === "tabToken") restoreLastOp();
  });
});

/* --------------------------- Khởi tạo --------------------------- */
async function init() {
  const cfg = await send("getSettings");
  $("cfgApi").value = cfg.apiBase;
  $("subtitle").textContent = `App Facebook: 119211728144504 · ${cfg.apiBase}`;
  try {
    const me = await send("me");
    if (me && me.user) {
      showLoggedIn(me.user);
    }
  } catch (e) {
    /* chưa đăng nhập */
  }
  restoreLastOp();
}

function showLoggedIn(user) {
  $("authForms").style.display = "none";
  $("btnLogout").style.display = "block";
  const who = $("who");
  who.style.display = "block";
  who.innerHTML = `✅ Đang đăng nhập: <b>${user.name || user.email}</b><br>${user.email}`;
}

$("btnLogout").addEventListener("click", async () => {
  try {
    await send("logout");
    $("authForms").style.display = "block";
    $("btnLogout").style.display = "none";
    $("who").style.display = "none";
    show("authStatus", "✅ Đã đăng xuất.", "ok");
  } catch (e) {
    show("authStatus", `❌ ${e.message}`, "err");
  }
});

/* ---------------------- Đăng ký / đăng nhập ---------------------- */
$("btnRegister").addEventListener("click", async () => {
  const name = $("regName").value.trim();
  const email = $("regEmail").value.trim();
  const password = $("regPass").value;
  if (!name || !email || !password) {
    show("authStatus", "Vui lòng điền đủ họ tên, email và mật khẩu.", "err");
    return;
  }
  $("btnRegister").disabled = true;
  hide("authStatus");
  try {
    const res = await send("register", { name, email, password });
    show(
      "authStatus",
      `🎉 Đăng ký thành công: ${res.user?.name || email}. Đã tạo bản ghi nhân viên trong MongoDB.\n` +
        `Chuyển sang tab "Token Facebook" và bấm "Kết nối Facebook".`,
      "ok"
    );
    showLoggedIn(res.user || { name, email });
  } catch (e) {
    show("authStatus", `Đăng ký lỗi: ${e.message}`, "err");
  } finally {
    $("btnRegister").disabled = false;
  }
});

$("btnLogin").addEventListener("click", async () => {
  const email = $("logEmail").value.trim();
  const password = $("logPass").value;
  if (!email || !password) {
    show("authStatus", "Vui lòng nhập email và mật khẩu.", "err");
    return;
  }
  $("btnLogin").disabled = true;
  hide("authStatus");
  try {
    const res = await send("login", { email, password });
    showLoggedIn(res.user || { name: res.user?.name, email });
    show("authStatus", "✅ Đăng nhập thành công.", "ok");
  } catch (e) {
    show("authStatus", `Đăng nhập lỗi: ${e.message}`, "err");
  } finally {
    $("btnLogin").disabled = false;
  }
});

/* --------------------- Kết nối Facebook lấy token --------------------- */
function showDiag(attempts) {
  if (!attempts || !attempts.length) {
    $("diagBox").style.display = "none";
    return;
  }
  $("diagBox").style.display = "block";
  $("diagText").textContent = JSON.stringify(attempts, null, 2);
}

/** Hiển thị trạng thái cookie phiên Facebook. */
function showCookieStatus(cookie) {
  if (!cookie) {
    hide("cookieStatus");
    return;
  }
  if (cookie.ok) {
    const names = Object.keys(cookie.cookies || {}).join(", ");
    show(
      "cookieStatus",
      `🍪 Đã lấy cookie phiên Facebook: ${names}\n` +
        `(c_user + xs là bắt buộc cho token EAAB)`,
      "ok"
    );
  } else {
    show("cookieStatus", `⚠️ ${cookie.error || "Không lấy được cookie"}`, "err");
  }
}

$("btnConnectFb").addEventListener("click", async () => {
  $("btnConnectFb").disabled = true;
  show(
    "tokenStatus",
    "⏳ ĐANG LẤY TOKEN + COOKIE...\n(quét trực tiếp, không mở tab Ads Manager)",
    "info"
  );
  showDiag(null);
  hide("cookieStatus");
  try {
    const res = await send("connectFb", {});
    showCookieStatus(res.cookie);
    if (!res.ok) {
      show("tokenStatus", `❌ ${res.error || "Không lấy được token"}`, "err");
      showDiag(res.attempts);
      return;
    }
    const saved = res.saved || {};
    const extra = saved.warning ? `\n⚠️ ${saved.warning}` : "";
    show(
      "tokenStatus",
      `✅ Đã lưu token vào DB của nhân viên.\n` +
        `Nguồn: ${res.source}\n` +
        `Số token tìm thấy: ${res.tokens?.length ?? "?"} (đã thử ${saved.checkedCount ?? "?"} cái)\n` +
        `Cookie phiên: ${saved.hasCookies ? "✅ đã lưu" : "❌ không có"}\n` +
        `Nhân viên: ${saved.ownerKey || "—"} (${saved.employeeName || ""})\n` +
        `Nick Facebook: ${saved.fbUserName || "(chưa xác thực được)"}\n` +
        `Tài khoản QC kéo được: ${saved.accountsCount ?? "?"}${extra}\n` +
        `Kiểm tra: trang "Cầu Nối Extension" trên web.`,
      saved.verified === false ? "info" : "ok"
    );
    showDiag(res.attempts);
  } catch (e) {
    show("tokenStatus", `❌ ${e.message}`, "err");
  } finally {
    $("btnConnectFb").disabled = false;
  }
});

$("btnGrabCookies").addEventListener("click", async () => {
  $("btnGrabCookies").disabled = true;
  hide("cookieStatus");
  try {
    const res = await send("grabCookies", {});
    showCookieStatus(res);
  } catch (e) {
    show("cookieStatus", `❌ ${e.message}`, "err");
  } finally {
    $("btnGrabCookies").disabled = false;
  }
});

$("btnTestScan").addEventListener("click", async () => {
  $("btnTestScan").disabled = true;
  show("tokenStatus", "🔍 Đang quét Ads Manager (chưa lưu DB)…", "info");
  showDiag(null);
  try {
    const res = await send("grabToken", {});
    if (!res.ok) {
      show("tokenStatus", `❌ ${res.error}`, "err");
      showDiag(res.attempts);
      return;
    }
    const list = (res.tokens || [])
      .slice(0, 5)
      .map((t, i) => `${i + 1}. ${t.slice(0, 16)}…${t.slice(-6)} (${t.length})`)
      .join("\n");
    show(
      "tokenStatus",
      `🔍 Quét thành công — tìm thấy ${res.tokens.length} token.\n` +
        `${list}\n` +
        `Nguồn: ${res.source}\n(Bấm "Kết nối Facebook" để thử lần lượt và lưu vào MongoDB)`,
      "ok"
    );
    showDiag(res.attempts);
  } catch (e) {
    show("tokenStatus", `❌ ${e.message}`, "err");
  } finally {
    $("btnTestScan").disabled = false;
  }
});

$("btnSaveManual").addEventListener("click", async () => {
  const token = $("manualToken").value.trim();
  if (!token) {
    show("manualStatus", "Chưa nhập token.", "err");
    return;
  }
  $("btnSaveManual").disabled = true;
  hide("manualStatus");
  try {
    const res = await send("saveManualToken", { token });
    show(
      "manualStatus",
      `✅ Đã lưu: ${res.saved?.message || "OK"}\n` +
        `Nhân viên: ${res.saved?.ownerKey} · TKQC: ${res.saved?.accountsCount ?? "?"}`,
      "ok"
    );
  } catch (e) {
    show("manualStatus", `❌ ${e.message}`, "err");
  } finally {
    $("btnSaveManual").disabled = false;
  }
});

$("btnOpenWeb").addEventListener("click", async () => {
  try {
    await send("openWeb", { path: "/extension" });
  } catch (e) {
    show("tokenStatus", `❌ ${e.message}`, "err");
  }
});

/* ----------------------------- Cấu hình ----------------------------- */
$("btnSaveCfg").addEventListener("click", async () => {
  try {
    const cfg = await send("saveSettings", { apiBase: $("cfgApi").value.trim() });
    $("subtitle").textContent = `App Facebook: 119211728144504 · ${cfg.apiBase}`;
    show("cfgStatus", "✅ Đã lưu cấu hình.", "ok");
  } catch (e) {
    show("cfgStatus", `❌ ${e.message}`, "err");
  }
});

/* --------- Hiện lại trạng thái thao tác lần trước (popup đóng mở lại) --------- */
async function restoreLastOp() {
  try {
    const op = await send("getOp");
    if (!op) return;
    const msg = op.message || "";
    if (op.status === "saved") {
      show(
        "tokenStatus",
        `✅ ${msg}\n` +
          `Nhân viên: ${op.saved?.ownerKey || "—"}\n` +
          `Tài khoản QC: ${op.saved?.accountsCount ?? "?"}`,
        "ok"
      );
    } else if (op.status === "error") {
      show("tokenStatus", `❌ ${msg}`, "err");
      showDiag(op.attempts);
    } else if (op.status === "token-found") {
      show("tokenStatus", `🔍 ${msg}`, "info");
    }
  } catch (e) {
    /* ignore */
  }
}

init();
