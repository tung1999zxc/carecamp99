/**
 * Service worker (background) của extension Care Camp Connector.
 *
 * Nhiệm vụ:
 *  1. Nhận lệnh từ popup (đăng ký/đăng nhập tài khoản, lấy token, cấu hình).
 *  2. Lấy User Access Token (EAAB...) từ phiên đăng nhập Facebook — đúng logic
 *     của nút "⚡ LẤY TOKEN TỰ ĐỘNG" trong extension tham khảo (dashboard.js):
 *
 *        fetch("https://adsmanager.facebook.com/adsmanager/manage/campaigns",
 *              { method:"GET", credentials:"include", headers:{Accept:"text/html"} })
 *        → html.match(/(EAAB[a-zA-Z0-9_]+)/)
 *
 *     → fetch được thực hiện NGAY TRONG TRANG EXTENSION (origin chrome-extension://)
 *       nên Chrome tự gửi kèm cookie đăng nhập Facebook → KHÔNG cần mở tab Ads Manager.
 *  3. Đẩy token + thông tin nhân viên lên API Care Camp để lưu vào MongoDB.
 *
 * LƯU Ý QUAN TRỌNG:
 *   - Nếu fetch trực tiếp từ service worker bị CORS chặn, ta dùng content script
 *     / inject vào tab Ads Manager làm phương án dự phòng.
 *   - Mọi trạng thái/kết quả được ghi vào chrome.storage.local (cc_last_op)
 *     để popup đóng rồi mở lại vẫn thấy kết quả.
 */

import {
  DEFAULT_API_BASE,
  DEFAULT_WEB_URL,
  TOKEN_SOURCES,
  API_KEY,
  WEB_KEY,
  AUTH_KEY,
  POWER_EDITOR_TOKEN_RE,
  GENERIC_TOKEN_RE,
  REQUIRED_COOKIES,
  OPTIONAL_COOKIES,
} from "./config.js";

const OP_KEY = "cc_last_op";

/* ------------------------------------------------------------------ *
 *  Cấu hình & gọi API
 * ------------------------------------------------------------------ */
async function getSettings() {
  const data = await chrome.storage.local.get([API_KEY, WEB_KEY, AUTH_KEY]);
  return {
    apiBase: (data[API_KEY] || DEFAULT_API_BASE).replace(/\/+$/, ""),
    webUrl: (data[WEB_KEY] || DEFAULT_WEB_URL).replace(/\/+$/, ""),
    authToken: data[AUTH_KEY] || "",
  };
}

async function setSettings(patch) {
  await chrome.storage.local.set(patch);
}

/** Ghi trạng thái thao tác để popup hiển thị (và giữ lại sau khi popup đóng). */
async function setOp(patch) {
  const data = await chrome.storage.local.get(OP_KEY);
  const next = { ...(data[OP_KEY] || {}), ...patch, ts: Date.now() };
  await chrome.storage.local.set({ [OP_KEY]: next });
  return next;
}

async function getOp() {
  const data = await chrome.storage.local.get(OP_KEY);
  return data[OP_KEY] || null;
}

/** Gọi API của web Care Camp (kèm Bearer token do server cấp lúc đăng nhập). */
async function api(path, options = {}) {
  const { apiBase, authToken } = await getSettings();
  let res;
  try {
    res = await fetch(`${apiBase}${path}`, {
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        ...(options.headers || {}),
      },
      ...options,
    });
  } catch (e) {
    throw new Error(
      `Không gọi được ${apiBase}${path}: ${e.message}. ` +
        `Kiểm tra tab "Cấu hình" trong popup (API base URL) và xem web có đang chạy không.`
    );
  }

  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text || "Không đọc được phản hồi từ server" };
  }
  if (!res.ok) {
    const err = new Error(data.error || `Lỗi ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

/* ------------------------------------------------------------------ *
 *  Quét token — chạy NGAY TRONG TRANG EXTENSION
 * ------------------------------------------------------------------ */
/**
 * Dọn token: bỏ ký tự escape/quote dính ở cuối (\\, \", ', &, ...)
 * vì chúng làm Meta trả về "Invalid request" dù token gốc đúng.
 * Token Facebook hợp lệ chỉ gồm chữ, số, `_` và `-`.
 *
 * LƯU Ý: KHÔNG được cắt bỏ ký tự `-` ở giữa token (token Meta là base64url,
 * rất hay có dấu `-`). Chỉ dọn ký tự thừa ở CUỐI chuỗi.
 */
function cleanToken(t) {
  return String(t || "")
    .trim()
    .replace(/\\+$/, "")
    .replace(/[^A-Za-z0-9_\-]+$/, "");
}

/**
 * Quét token User Access Token từ HTML Ads Manager.
 *
 * ĐÚNG LOGIC extension tham khảo (`dashboard.js` → nút autoTokenBtn):
 *   const html = await response.text();
 *   const match = html.match(/(EAAB[a-zA-Z0-9_]+)/);
 *
 * Ở đây ta lấy TẤT CẢ token (dùng matchAll) thay vì chỉ token đầu tiên,
 * vì Ads Manager nhúng rất nhiều token của các app khác — API server sẽ thử
 * lần lượt và giữ token Meta chấp nhận.
 *
 * Regex: /EAAB[a-zA-Z0-9_\-]+/  (giữ ký tự `-` vì token Meta là base64url).
 * Token EAAW (loại đọc được TKQC không cần cookie) cũng được quét thêm.
 */
function extractPowerEditorTokens(html) {
  if (!html) return [];
  const text = String(html);
  const matches = [
    ...(text.match(POWER_EDITOR_TOKEN_RE) || []),
    ...(text.match(GENERIC_TOKEN_RE) || []),
  ];
  const unique = [];
  const seen = new Set();
  for (const raw of matches) {
    const t = cleanToken(raw);
    if (t.length < 40) continue;
    if (seen.has(t)) continue;
    seen.add(t);
    unique.push(t);
  }
  return unique;
}

/* ------------------------------------------------------------------ *
 *  Lấy cookie phiên Facebook từ trình duyệt
 * ------------------------------------------------------------------ *
 * Token "app1" (EAAB…) của Meta được kiểm tra ở TẦNG PHIÊN ĐĂNG NHẬP:
 * request không đi kèm cookie `c_user` + `xs` thì Meta trả
 * code 1 "Invalid request." — dù token vẫn còn hạn.
 *
 * Vì vậy extension đọc cookie thật của trình duyệt (chrome.cookies) rồi
 * gửi lên API để server gắn vào header Cookie khi gọi Graph API.
 */
async function grabFacebookCookies() {
  const wanted = new Set([...REQUIRED_COOKIES, ...OPTIONAL_COOKIES]);
  const found = {};
  const missing = [];

  try {
    const all = await chrome.cookies.getAll({ domain: ".facebook.com" });
    for (const c of all) {
      if (!wanted.has(c.name)) continue;
      if (found[c.name]) continue;
      found[c.name] = c.value;
    }
    // Một số cookie nằm ở domain khác (vd .business.facebook.com)
    const extra = await chrome.cookies.getAll({ url: "https://www.facebook.com/" });
    for (const c of extra) {
      if (!wanted.has(c.name) || found[c.name]) continue;
      found[c.name] = c.value;
    }
  } catch (e) {
    return {
      ok: false,
      error: `Không đọc được cookie: ${(e && e.message) || e}`,
      cookies: {},
      missing: [...wanted],
    };
  }

  for (const name of REQUIRED_COOKIES) {
    if (!found[name]) missing.push(name);
  }

  const cookieString = Object.entries(found)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");

  return {
    ok: missing.length === 0,
    cookies: found,
    cookieString,
    missing,
    error: missing.length
      ? `Thiếu cookie bắt buộc: ${missing.join(", ")}. Hãy đăng nhập Facebook trong trình duyệt này rồi thử lại.`
      : "",
  };
}

/**
 * Cách 1 (giống extension tham khảo): fetch Ads Manager NGAY TỪ service worker.
 * Chrome cho phép extension gửi cookie của site đã khai báo host_permissions.
 * Không cần mở tab Ads Manager.
 *
 * TỐI ƯU: fetch SONG SONG cả 3 nguồn thay vì tuần tự. Trước đây mỗi nguồn
 * mất ~0.5-1.5s nên tổng ~2.5s; song song chỉ còn ~1.2s (chậm nhất trong 3).
 * Ngoài ra thêm timeout 12s để không kẹt vô hạn nếu Facebook treo.
 */
async function grabTokenDirectly() {
  const attemptIndex = new Map();

  const results = await Promise.all(
    TOKEN_SOURCES.map(async (source, idx) => {
      const attempt = { method: "direct", url: source };
      attemptIndex.set(source, idx);
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 12000);
        let res;
        try {
          res = await fetch(source, {
            method: "GET",
            credentials: "include",
            headers: { Accept: "text/html" },
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timer);
        }
        const html = await res.text();
        const tokens = extractPowerEditorTokens(html);
        attempt.status = res.status;
        attempt.len = html.length;
        attempt.tokens = tokens.length;
        return { ok: tokens.length > 0, tokens, source, attempt };
      } catch (e) {
        attempt.error = String((e && e.message) || e);
        return { ok: false, tokens: [], source, attempt };
      }
    })
  );

  // Giữ đúng thứ tự nguồn trong attempts (để dễ đọc log) và ưu tiên nguồn
  // đầu tiên (adsmanager) khi nhiều nguồn cùng thành công.
  const attempts = TOKEN_SOURCES.map((s) =>
    results.find((r) => r.source === s)?.attempt
  ).filter(Boolean);

  const winner = results.find((r) => r.ok);
  if (winner) return { ok: true, tokens: winner.tokens, source: winner.source, attempts };

  return { ok: false, error: "", attempts, tokens: [] };
}

/* ------------------------------------------------------------------ *
 *  Cách 2 (dự phòng): inject script vào tab Ads Manager
 * ------------------------------------------------------------------ */
const FETCH_SCRIPT = (target) => {
  const finish = (result) => {
    try {
      document.documentElement.setAttribute("data-cc-result", JSON.stringify(result));
    } catch (e) {}
  };

  const clean = (t) =>
    String(t || "")
      .trim()
      .replace(/\\+$/, "")
      .replace(/[^A-Za-z0-9_\-]+$/, "");

  // Regex lấy token EAA — giữ ký tự `-` để không cắt cụt token
  // (token Meta là base64url và rất hay có dấu `-` ở giữa).
  const TOKEN_RE = /EAA[A-Za-z0-9_\-]{40,}/g;

  const scan = (html) => {
    const all = String(html || "").match(TOKEN_RE) || [];
    const tokens = [];
    const seen = new Set();
    for (const raw of all) {
      const t = clean(raw);
      if (t.length < 40 || seen.has(t)) continue;
      seen.add(t);
      tokens.push(t);
    }
    return tokens;
  };

  (async () => {
    const tried = [];
    try {
      const res = await fetch(target, {
        method: "GET",
        credentials: "include",
        headers: { Accept: "text/html" },
      });
      const html = await res.text();
      const tokens = scan(html);
      tried.push({ url: target, status: res.status, len: html.length, tokens: tokens.length });
      if (tokens.length) {
        finish({ ok: true, tokens, source: target, tried });
        return;
      }
    } catch (e) {
      tried.push({ url: target, error: String((e && e.message) || e) });
    }

    // Fallback: quét DOM hiện tại của trang Ads Manager
    try {
      const tokens = scan(document.documentElement.outerHTML);
      if (tokens.length) {
        finish({ ok: true, tokens, source: location.href, tried });
        return;
      }
    } catch (e) {}

    finish({
      ok: false,
      error: "Không tìm thấy token EAAB trong Ads Manager.",
      tried,
    });
  })();
};

async function waitForTabReady(tabId, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab && (tab.status === "complete" || tab.status === "idle")) {
        await new Promise((r) => setTimeout(r, 800));
        return true;
      }
    } catch (e) {
      /* tab chưa tồn tại */
    }
    await new Promise((r) => setTimeout(r, 600));
  }
  return false;
}

async function injectAndRead(tabId, target) {
  let injected = false;
  const injectErrors = [];
  for (const world of ["MAIN", "ISOLATED"]) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        world,
        func: FETCH_SCRIPT,
        args: [target],
      });
      injected = true;
      break;
    } catch (e) {
      injectErrors.push(`${world}: ${e.message}`);
    }
  }
  if (!injected) {
    return {
      ok: false,
      error: `Không inject được script vào trang Facebook (${injectErrors.join(" | ")})`,
    };
  }

  // Timeout đọc kết quả inject: 15s là đủ (script chạy ngay khi DOM sẵn sàng).
  // Trước đây là 40s — mỗi nguồn mất tới 80s, x3 nguồn là 4 phút.
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    try {
      const res = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          const raw = document.documentElement.getAttribute("data-cc-result");
          return raw ? JSON.parse(raw) : null;
        },
      });
      if (res && res[0] && res[0].result) return res[0].result;
    } catch (e) {
      /* ignore */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return { ok: false, error: "Hết thời gian chờ Ads Manager trả về token." };
}

/** Cách 2: mở tab Ads Manager (nền) rồi inject script quét. */
async function grabTokenViaTab() {
  const attempts = [];

  // Mở TẤT CẢ tab SONG SONG thay vì tuần tự. Trước đây mở 1 tab, chờ tới
  // 15s load + 15s inject = 30s, rồi mới sang tab kế tiếp => tới 90s.
  // Song song chỉ còn ~30s cho tất cả.
  const jobs = TOKEN_SOURCES.map(async (source) => {
    let tab = null;
    const attempt = { method: "tab", url: source };
    try {
      // active: false -> KHÔNG đóng popup extension (đóng popup = mất kênh message)
      tab = await chrome.tabs.create({ url: source, active: false });
      await waitForTabReady(tab.id);

      const result = await injectAndRead(tab.id, source);
      attempt.ok = !!result.ok;
      attempt.error = result.error || "";
      attempt.tokens = result.tokens?.length || 0;
      return { ok: !!result.ok, tokens: result.tokens || [], source, attempt };
    } catch (e) {
      attempt.error = String((e && e.message) || e);
      return { ok: false, tokens: [], source, attempt };
    } finally {
      if (tab) {
        try {
          await chrome.tabs.remove(tab.id);
        } catch (e) {}
      }
    }
  });

  const results = await Promise.all(jobs);

  // Giữ đúng thứ tự nguồn trong attempts (để dễ đọc log).
  for (const source of TOKEN_SOURCES) {
    const hit = results.find((r) => r.source === source);
    if (hit) attempts.push(hit.attempt);
  }

  // Ưu tiên nguồn đầu tiên (adsmanager) nếu nhiều tab cùng thành công.
  const winner = results.find((r) => r.ok);
  if (winner) return { ok: true, tokens: winner.tokens, source: winner.source, attempts };

  return { ok: false, error: "", attempts, tokens: [] };
}

/**
 * Lấy token từ Ads Manager: thử cách trực tiếp trước (không mở tab),
 * nếu không được thì mới mở tab Ads Manager.
 */
async function grabTokenFromAdsManager() {
  const direct = await grabTokenDirectly();
  if (direct.ok) return direct;

  const viaTab = await grabTokenViaTab();
  const attempts = [...(direct.attempts || []), ...(viaTab.attempts || [])];
  if (viaTab.ok) return { ...viaTab, attempts };

  return {
    ok: false,
    error:
      "Không lấy được token. Hãy đăng nhập Facebook trong trình duyệt này, " +
      "mở thử https://adsmanager.facebook.com/adsmanager/manage/campaigns " +
      "để chắc chắn không bị chặn đăng nhập, rồi bấm lại. " +
      "Nếu vẫn lỗi, dùng ô “Nhập token thủ công” bên dưới.",
    attempts,
    tokens: [],
  };
}

/** Lưu token + thông tin nhân viên vào MongoDB qua API web. */
async function saveToken(payload) {
  return api("/api/extension/token", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

/* ------------------------------------------------------------------ *
 *  Handlers
 * ------------------------------------------------------------------ */
const handlers = {
  async getSettings() {
    return getSettings();
  },
  async saveSettings({ apiBase, webUrl }) {
    const patch = {};
    if (apiBase) patch[API_KEY] = String(apiBase).replace(/\/+$/, "");
    if (webUrl) patch[WEB_KEY] = String(webUrl).replace(/\/+$/, "");
    await setSettings(patch);
    return getSettings();
  },
  async register({ name, email, password }) {
    const res = await api("/api/extension/auth/register", {
      method: "POST",
      body: JSON.stringify({ name, email, password }),
    });
    if (res.token) await setSettings({ [AUTH_KEY]: res.token });
    return res;
  },
  async login({ email, password }) {
    const res = await api("/api/extension/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
    if (res.token) await setSettings({ [AUTH_KEY]: res.token });
    return res;
  },
  async logout() {
    await setSettings({ [AUTH_KEY]: "" });
    return { ok: true };
  },
  async me() {
    return api("/api/extension/me");
  },
  /** Trạng thái thao tác lần trước (popup dùng để hiện kết quả khi mở lại). */
  async getOp() {
    return getOp();
  },
  /** Chỉ quét token, chưa lưu DB (dùng để test). */
  async grabToken() {
    await setOp({ status: "running", message: "Đang quét Ads Manager…" });
    const result = await grabTokenFromAdsManager();
    await setOp({
      status: result.ok ? "token-found" : "error",
      message: result.ok
        ? `Tìm thấy ${result.tokens.length} token từ ${result.source}`
        : result.error,
      attempts: result.attempts || [],
    });
    return result;
  },
  /** Quét token + cookie phiên Facebook, rồi lưu vào MongoDB. */
  async connectFb() {
    await setOp({ status: "running", message: "Đang quét Ads Manager…" });

    // 1) Lấy cookie phiên Facebook TRƯỚC — token app1 (EAAB…) cần cookie
    //    để Meta chấp nhận.
    const cookieResult = await grabFacebookCookies();

    // 2) Quét token
    const result = await grabTokenFromAdsManager();
    if (!result.ok) {
      await setOp({
        status: "error",
        message: result.error,
        attempts: result.attempts || [],
        cookie: cookieResult,
      });
      return { ...result, cookie: cookieResult };
    }

    await setOp({
      status: "saving",
      message: `Đã có ${result.tokens.length} token${
        cookieResult.ok ? " + cookie phiên" : " (thiếu cookie)"
      }, đang lưu vào MongoDB…`,
    });

    // 3) Gửi TẤT CẢ token + cookie lên API: server thử lần lượt từng token
    //    (có cookie kèm) và chỉ lưu token mà Meta thực sự chấp nhận.
    let lastError = "";
    try {
      const saved = await saveToken({
        tokens: result.tokens,
        cookies: cookieResult.cookieString || "",
      });
      if (saved.ok) {
        await setOp({
          status: "saved",
          message: saved.message || "Đã lưu token vào MongoDB.",
          saved,
          cookie: cookieResult,
        });
        return { ...result, saved, cookie: cookieResult };
      }
      lastError = saved.error || "Không lưu được token.";
    } catch (e) {
      lastError = e.message;
    }

    await setOp({
      status: "error",
      message: `Lấy được ${result.tokens.length} token nhưng không token nào Meta chấp nhận: ${lastError}`,
      attempts: result.attempts || [],
      cookie: cookieResult,
    });
    return {
      ok: false,
      error: lastError || "Không token nào Meta chấp nhận.",
      tokens: result.tokens.length,
      attempts: result.attempts || [],
      cookie: cookieResult,
    };
  },
  /** Chỉ lấy cookie phiên Facebook (để kiểm tra / cập nhật). */
  async grabCookies() {
    const result = await grabFacebookCookies();
    await setOp({
      status: result.ok ? "cookies-ok" : "error",
      message: result.ok
        ? `Đã lấy cookie phiên Facebook (${Object.keys(result.cookies).join(", ")}).`
        : result.error,
      cookie: result,
    });
    return result;
  },
  /** Lưu token nhập tay (fallback khi không quét được). */
  async saveManualToken({ token }) {
    const value = String(token || "").trim();
    if (value.length < 20) throw new Error("Token quá ngắn.");
    await setOp({ status: "saving", message: "Đang lưu token vào MongoDB…" });
    try {
      const saved = await saveToken({ token: value });
      await setOp({
        status: "saved",
        message: saved.message || "Đã lưu token vào MongoDB.",
        saved,
      });
      return { ok: true, saved };
    } catch (e) {
      await setOp({ status: "error", message: e.message });
      throw e;
    }
  },
  async openWeb(path = "/") {
    const { webUrl } = await getSettings();
    await chrome.tabs.create({ url: `${webUrl}${path}`, active: true });
    return { ok: true };
  },
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const handler = handlers[message?.type];
  if (!handler) return false;
  Promise.resolve(handler(message.payload || {}))
    .then((data) => sendResponse({ ok: true, data }))
    .catch((e) => sendResponse({ ok: false, error: e.message }));
  return true; // giữ channel mở cho async
});
