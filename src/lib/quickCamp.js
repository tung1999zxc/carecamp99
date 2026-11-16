/**
 * Lên camp nhanh: từ link bài viết trên Page → campaign + ad set + ad
 * qua Marketing API, không cần mở Ads Manager.
 */

import { GRAPH_BASE } from "./meta";
import { baseHeaders, buildCookieHeader, resolveFbCookies } from "./metaFetch";
import { listUserPages } from "./inboxService";
import { getCachedAdAccounts, setCachedAdAccounts } from "./careCampCache";
import { connectDB } from "./db";
import { CampLog } from "./models";

const ZERO_DECIMAL = new Set([
  "BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA",
  "PYG", "RWF", "VND", "VUV", "XAF", "XOF", "XPF",
]);

export const COUNTRIES = [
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

export const GOALS = {
  reach: {
    label: "Lượt tiếp cận",
    objective: "OUTCOME_AWARENESS",
    optimization_goal: "REACH",
    needsPage: true,
  },
  impressions: {
    label: "Lượt hiển thị",
    objective: "OUTCOME_AWARENESS",
    optimization_goal: "IMPRESSIONS",
    needsPage: true,
  },
  thruplay: {
    label: "ThruPlay",
    objective: "OUTCOME_AWARENESS",
    optimization_goal: "THRUPLAY",
    needsPage: true,
  },
  post: {
    label: "Tương tác bài viết",
    objective: "OUTCOME_ENGAGEMENT",
    optimization_goal: "POST_ENGAGEMENT",
    needsPage: true,
  },
  video: {
    label: "Lượt xem video",
    objective: "OUTCOME_ENGAGEMENT",
    optimization_goal: "THRUPLAY",
    needsPage: true,
  },
  messages: {
    label: "Tối đa số cuộc trò chuyện",
    objective: "OUTCOME_ENGAGEMENT",
    optimization_goal: "CONVERSATIONS",
    destination_type: "MESSENGER",
    needsPage: true,
  },
  link: {
    label: "Lượt click liên kết",
    objective: "OUTCOME_TRAFFIC",
    optimization_goal: "LINK_CLICKS",
    destination_type: "WEBSITE",
    needsPage: false,
  },
  landing: {
    label: "Lượt xem trang đích",
    objective: "OUTCOME_TRAFFIC",
    optimization_goal: "LANDING_PAGE_VIEWS",
    destination_type: "WEBSITE",
    needsPage: false,
  },
};
// Tên cũ của bản form đầu tiên
GOALS.engagement = GOALS.post;
GOALS.traffic = GOALS.link;

const SPECIALS = new Set([
  "NONE",
  "HOUSING",
  "EMPLOYMENT",
  "CREDIT",
  "ISSUES_ELECTIONS_POLITICS",
]);
const BID_STRATEGIES = new Set([
  "LOWEST_COST_WITHOUT_CAP",
  "COST_CAP",
  "LOWEST_COST_WITH_BID_CAP",
]);
const CTAS = new Set([
  "LEARN_MORE",
  "WATCH_MORE",
  "MESSAGE_PAGE",
  "WHATSAPP_MESSAGE",
  "SHOP_NOW",
  "SIGN_UP",
  "CONTACT_US",
  "GET_OFFER",
  "SUBSCRIBE",
  "APPLY_NOW",
]);
const FB_POSITIONS = new Set([
  "feed",
  "story",
  "facebook_reels",
  "marketplace",
  "video_feeds",
  "search",
]);
const IG_POSITIONS = new Set(["stream", "story", "reels", "explore"]);

const LINK_HELP =
  "Không đọc được ID bài từ link này. Hãy mở bài viết, bấm vào ngày giờ đăng để copy link permalink (dạng permalink.php?story_fbid=...&id=...), rồi dán lại.";

export function explainMeta(err) {
  const code = err?.metaError?.code;
  const msg =
    err?.metaError?.error_user_msg ||
    err?.message ||
    "Lỗi Meta API";
  if (code === 190) {
    return "Token Facebook đã hết hạn. Hãy lấy lại token ở mục Cấu Hình.";
  }
  if (code === 613) {
    return "Facebook đang giới hạn số lần gọi. Đợi khoảng 1 phút rồi thử lại.";
  }
  const sub = Number(err?.metaError?.error_subcode);
  if (sub === 1885183) {
    return "Ứng dụng Facebook chatboxHKT đang ở chế độ Development nên Facebook không cho tạo quảng cáo từ video. Mở developers.facebook.com, chọn ứng dụng chatboxHKT, gạt Development sang Live, rồi đăng lại.";
  }
  if (sub === 1487472) {
    return "Bài viết này không chạy được dưới dạng quảng cáo. Hãy dùng reel đang công khai của Page mà bạn quản trị.";
  }
  return msg;
}

/**
 * Gọi Graph API — luôn kèm User-Agent Chrome + cookie phiên FB nếu có.
 * Cookie lấy từ DB theo token (token app1 EAAB… bắt buộc cần cookie).
 */
async function graphGet(path, token, params = {}) {
  const url = new URL(`${GRAPH_BASE}/${String(path || "").replace(/^\//, "")}`);
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  });
  url.searchParams.set("access_token", token);
  const res = await fetch(url.toString(), {
    headers: baseHeaders(buildCookieHeader(await resolveFbCookies("", token))),
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  if (data?.error) {
    const err = new Error(data.error.error_user_msg || data.error.message || "Lỗi Meta API");
    err.metaError = data.error;
    throw err;
  }
  return data;
}

async function graphPost(path, token, params) {
  const body = new URLSearchParams();
  Object.entries(params || {}).forEach(([k, v]) => {
    if (v === undefined || v === null || v === "") return;
    body.set(k, typeof v === "object" ? JSON.stringify(v) : String(v));
  });
  body.set("access_token", token);
  const res = await fetch(`${GRAPH_BASE}/${String(path).replace(/^\//, "")}`, {
    method: "POST",
    headers: {
      ...baseHeaders(buildCookieHeader(await resolveFbCookies("", token))),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  if (data?.error) {
    const err = new Error(data.error.error_user_msg || data.error.message || "Lỗi Meta API");
    err.metaError = data.error;
    throw err;
  }
  return data;
}

async function graphDelete(id, token) {
  try {
    const url = new URL(`${GRAPH_BASE}/${id}`);
    url.searchParams.set("access_token", token);
    const res = await fetch(url, {
      method: "DELETE",
      headers: baseHeaders(buildCookieHeader(await resolveFbCookies("", token))),
      cache: "no-store",
    });
    const data = await res.json().catch(() => ({}));
    return !data?.error;
  } catch {
    return false;
  }
}

function decodeHtml(s) {
  return String(s || "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function slugKey(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Chuẩn hoá mọi dạng link bài Facebook thành các mảnh ID có thể đọc được. */
export function parseFacebookLink(raw) {
  const text = String(raw || "").trim();
  if (!text) return { error: "Hãy dán link bài viết Facebook." };
  if (/^\d{6,}_\d{6,}$/.test(text)) {
    const [pageId, postId] = text.split("_");
    return { objectStoryId: text, pageId, postId };
  }

  let href = text;
  if (!/^https?:\/\//i.test(href)) href = `https://${href}`;
  let url;
  try {
    url = new URL(href);
  } catch {
    return { error: "Link không đúng định dạng." };
  }

  if (/l\.facebook\.com$/i.test(url.hostname) && url.searchParams.get("u")) {
    return parseFacebookLink(url.searchParams.get("u"));
  }

  const host = url.hostname
    .toLowerCase()
    .replace(/^(www|m|mbasic|web|touch|lm|business)\./, "");
  if (host === "fb.watch" || host.endsWith(".fb.watch")) {
    return { url: url.toString(), short: true };
  }
  if (!(host === "facebook.com" || host === "fb.com")) {
    return { error: "Chỉ nhận link bài viết trên Facebook, không phải link website." };
  }

  const parts = url.pathname.split("/").filter(Boolean).map((p) => {
    try { return decodeURIComponent(p); } catch { return p; }
  });
  if (parts[0] === "groups") {
    return { error: "Chỉ đăng được bài viết trên Page, không phải bài trong nhóm." };
  }

  const q = url.searchParams;
  const story = q.get("story_fbid") || "";
  const pageFromQuery = (q.get("id") || "").replace(/\D/g, "");

  if (/permalink\.php|story\.php/.test(url.pathname)) {
    return packStory(pageFromQuery, story, url);
  }

  const fbid = q.get("fbid") || "";
  if ((/photo\.php/.test(url.pathname) || parts[0] === "photo") && fbid) {
    return { url: url.toString(), photoId: fbid, pageId: pageFromQuery };
  }

  if (parts[0] === "watch") {
    return { url: url.toString(), videoId: q.get("v") || "" };
  }
  if (parts[0] === "share" || parts[0] === "reel" || parts[0] === "reels") {
    if (parts[0] === "share") return { url: url.toString(), short: true };
    const videoId = (parts[1] || "").replace(/\D/g, "");
    return {
      url: url.toString(),
      videoId,
      kind: parts[0] === "share" ? "video" : "reel",
    };
  }

  const key = parts.findIndex((p) => ["posts", "videos", "photos", "reel", "reels"].includes(p));
  if (key >= 0) {
    const kind = parts[key];
    const slug = parts[key - 1] || "";
    const pageId = /^\d{5,}$/.test(slug) ? slug : "";
    const pageSlug = pageId ? "" : slug;
    const rest = parts.slice(key + 1);
    const numeric = rest.filter((p) => /^\d{5,}$/.test(p));
    if (kind === "posts") return packStory(pageId, rest[0] || "", url, pageSlug);
    if (kind === "photos") {
      return {
        url: url.toString(),
        photoId: numeric[numeric.length - 1] || rest[rest.length - 1] || "",
        pageId,
        pageSlug,
      };
    }
    const videoId = (numeric[0] || rest[0] || "").replace(/\D/g, "");
    return {
      url: url.toString(),
      videoId,
      pageId,
      pageSlug,
      kind: kind === "reel" || kind === "reels" ? "reel" : "video",
    };
  }

  return { url: url.toString(), unresolved: true };
}

function packStory(pageId, story, url, pageSlug = "") {
  const s = String(story || "").trim();
  if (/^\d{6,}_\d{6,}$/.test(s)) {
    const [p, postId] = s.split("_");
    return { url: url.toString(), objectStoryId: s, pageId: p, postId, pageSlug };
  }
  const numeric = /^\d{5,}$/.test(s);
  const pfbid = /^pfbid/i.test(s);
  const out = {
    url: url.toString(),
    pageId: pageId || "",
    pageSlug,
    postId: numeric ? s : "",
    pfbid: pfbid ? s : "",
  };
  if (out.pageId && out.postId) out.objectStoryId = `${out.pageId}_${out.postId}`;
  return out;
}

async function expandShortLink(parsed) {
  if (!parsed?.url || (!parsed.short && !parsed.unresolved)) return parsed;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(parsed.url, {
      redirect: "follow",
      signal: ctrl.signal,
      headers: {
        "User-Agent": "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
        Accept: "text/html",
      },
    });
    const html = await res.text();
    const og =
      html.match(/property=["']og:url["']\s+content=["']([^"']+)["']/i)?.[1] ||
      html.match(/content=["']([^"']+)["']\s+property=["']og:url["']/i)?.[1] ||
      html.match(/rel=["']canonical["']\s+href=["']([^"']+)["']/i)?.[1];
    const next = decodeHtml(og || res.url || "");
    if (next && next !== parsed.url && /facebook\.com|fb\.com|fb\.watch/i.test(next)) {
      const again = parseFacebookLink(next);
      if (!again.error && (again.objectStoryId || again.postId || again.pfbid || again.videoId || again.photoId)) {
        return again;
      }
    }
  } catch {
    /* link rút gọn không mở được — xử lý tiếp bên dưới */
  } finally {
    clearTimeout(timer);
  }
  return parsed;
}

async function resolvePage(parsed, token, pages, pageIdHint) {
  const wanted = String(pageIdHint || parsed.pageId || "");
  if (wanted) {
    const hit = pages.find((p) => p.id === wanted);
    return { id: wanted, name: hit?.name || "", token: hit?._accessToken || "" };
  }
  const slug = parsed.pageSlug || "";
  if (!slug || ["www", "facebook", "share", "watch", "reel", "reels", "photo"].includes(slug)) {
    return null;
  }
  const byName = pages.find((p) => slugKey(p.name) === slugKey(slug));
  if (byName) return { id: byName.id, name: byName.name, token: byName._accessToken || "" };
  if (!/^[\w.\-]+$/.test(slug)) return null;
  try {
    const node = await graphGet(slug, token, { fields: "id,name" });
    if (node?.id) {
      const hit = pages.find((p) => p.id === String(node.id));
      return {
        id: String(node.id),
        name: node.name || hit?.name || slug,
        token: hit?._accessToken || "",
      };
    }
  } catch {
    /* slug không phải Page */
  }
  return null;
}

const FIELD_SETS = [
  "id,from{id,name},message,full_picture,permalink_url,is_published",
  "id,from{id,name},message,permalink_url",
  "id,from,name,picture,permalink_url,title,description",
];

async function tryRead(id, tokens) {
  if (!id) return null;
  // Chỉ vài token: link reel không kèm Page, quét hết Page sẽ rất chậm.
  const list = tokens.filter(Boolean).slice(0, 3);
  for (const token of list) {
    for (const fields of FIELD_SETS) {
      try {
        const node = await graphGet(id, token, { fields });
        if (node?.id) return node;
      } catch {
        /* thử bộ field / token khác */
      }
    }
  }
  return null;
}

function storyFromNode(node, page) {
  if (!node?.id) return null;
  const fromId = node.from?.id ? String(node.from.id) : page?.id || "";
  const fromName = node.from?.name || page?.name || "";
  const rawId = String(node.id);
  let objectStoryId = "";
  let postId = "";
  if (/^\d{6,}_\d{6,}$/.test(rawId)) {
    objectStoryId = rawId;
    postId = rawId.split("_")[1];
  } else if (fromId && /^\d{5,}$/.test(rawId)) {
    objectStoryId = `${fromId}_${rawId}`;
    postId = rawId;
  }
  return {
    pageId: fromId || objectStoryId.split("_")[0] || "",
    pageName: fromName,
    postId,
    objectStoryId,
    message: node.message || node.description || node.title || node.name || "",
    picture: node.full_picture || (typeof node.picture === "string" ? node.picture : "") || "",
    permalink: node.permalink_url || "",
  };
}

async function findOnPage(page, needles, userToken) {
  const token = page?.token || userToken;
  if (!page?.id || !token) return null;
  const edges = ["posts", "published_posts", "promotable_posts"];
  for (const edge of edges) {
    try {
      const data = await graphGet(`${page.id}/${edge}`, token, {
        fields: "id,message,permalink_url,full_picture",
        limit: 40,
      });
      const hit = (data.data || []).find((p) => {
        if (!String(p.id || "").includes("_")) return false;
        const blob = `${p.id || ""} ${p.permalink_url || ""}`;
        return needles.some((n) => n && blob.includes(String(n)));
      });
      if (hit) return storyFromNode(hit, page);
    } catch {
      /* edge này không có quyền — thử edge kia */
    }
  }
  return null;
}

function tokensFor(page, userToken, pages) {
  const list = [];
  if (page?.token) list.push(page.token);
  if (userToken) list.push(userToken);
  return [...new Set(list)];
}

function cleanLink(raw) {
  if (!raw) return "";
  try {
    const u = new URL(raw);
    [...u.searchParams.keys()].forEach((k) => {
      if (k.startsWith("__") || k === "fbclid" || k === "mibextid") u.searchParams.delete(k);
    });
    return u.toString();
  } catch {
    return String(raw);
  }
}

function reelHiddenFromToken(err) {
  const sub = Number(err?.metaError?.error_subcode);
  const msg = `${err?.metaError?.message || ""} ${err?.message || ""}`;
  return sub === 33 || /does not exist/i.test(msg);
}

/** Page token nào "thấy" video (kể cả khi app không có quyền đọc nội dung) thì Page đó sở hữu reel. */
async function findVideoOwner(userToken, videoId, preferId = "") {
  const key = String(videoId || "");
  if (!key) return null;
  const cache = globalThis.__qcVideoOwner || (globalThis.__qcVideoOwner = new Map());
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.page;

  const pages = await listUserPages(userToken);
  const withToken = pages.filter((p) => p._accessToken);
  if (preferId) {
    withToken.sort((a, b) => (a.id === preferId ? -1 : b.id === preferId ? 1 : 0));
  }

  let found = null;
  for (let i = 0; i < withToken.length && !found; i += 8) {
    const slice = withToken.slice(i, i + 8);
    const results = await Promise.all(
      slice.map(async (p) => {
        try {
          await graphGet(key, p._accessToken, { fields: "id" });
          return p;
        } catch (e) {
          if (reelHiddenFromToken(e)) return null;
          const code = Number(e?.metaError?.code);
          if (code === 10 || code === 200) return p;
          return null;
        }
      })
    );
    found = results.find(Boolean) || null;
  }

  const page = found
    ? { id: found.id, name: found.name || "", token: found._accessToken || "" }
    : null;
  if (page) cache.set(key, { at: Date.now(), page });
  return page;
}

function packResult(story, extra = {}) {
  return {
    ok: true,
    verified: !!extra.verified,
    partial: !!extra.partial,
    needsPage: !!extra.needsPage,
    kind: extra.kind || "post",
    warning: extra.warning || "",
    pageId: story.pageId || "",
    pageName: story.pageName || "",
    postId: story.postId || "",
    videoId: extra.videoId || "",
    objectStoryId: story.objectStoryId || "",
    message: story.message || "",
    picture: story.picture || "",
    permalink: cleanLink(story.permalink || extra.permalink || ""),
  };
}

export async function resolvePost(userToken, rawUrl, pageIdHint) {
  let parsed = parseFacebookLink(rawUrl);
  if (parsed.error) return { ok: false, error: parsed.error };
  parsed = await expandShortLink(parsed);
  if (parsed.error) return { ok: false, error: parsed.error };

  let pages = [];
  try {
    pages = await listUserPages(userToken);
  } catch (e) {
    return { ok: false, error: explainMeta(e) };
  }

  const page = await resolvePage(parsed, userToken, pages, pageIdHint);
  const tokens = tokensFor(page, userToken, pages);

  const candidates = [
    parsed.objectStoryId,
    page && parsed.postId ? `${page.id}_${parsed.postId}` : "",
    parsed.pfbid,
    parsed.postId,
    parsed.videoId,
    parsed.photoId,
    page && parsed.photoId ? `${page.id}_${parsed.photoId}` : "",
  ].filter(Boolean);

  for (const id of [...new Set(candidates)]) {
    const node = await tryRead(id, tokens);
    const story = storyFromNode(node, page);
    const reelGuess = parsed.videoId && story?.objectStoryId?.endsWith(`_${parsed.videoId}`);
    if (story?.objectStoryId && !reelGuess) {
      return packResult(
        { ...story, pageName: story.pageName || page?.name || "" },
        { verified: true, permalink: story.permalink || parsed.url, kind: parsed.kind || "post", videoId: parsed.videoId || "" }
      );
    }
  }

  if (page) {
    const found = await findOnPage(
      page,
      [parsed.pfbid, parsed.postId, parsed.videoId, parsed.photoId, parsed.url],
      userToken
    );
    if (found?.objectStoryId) {
      return packResult(found, {
        verified: true,
        permalink: found.permalink || parsed.url,
        kind: parsed.kind || "post",
        videoId: parsed.videoId || "",
      });
    }
  }

  // ID trên /reel/{id} là video, không phải post id. Ghép pageId_videoId bị Facebook từ chối.
  if (parsed.videoId) {
    const owner = await findVideoOwner(userToken, parsed.videoId, page?.id || "");
    if (!owner) {
      return {
        ok: false,
        error:
          "Không có Page đang kết nối sở hữu reel này. Hãy kết nối đúng Page (bạn phải là quản trị) rồi thử lại.",
        videoId: parsed.videoId,
      };
    }
    return packResult(
      {
        pageId: owner.id,
        pageName: owner.name,
        postId: "",
        objectStoryId: "",
        message: `Reel ${parsed.videoId}`,
        permalink: parsed.url || "",
      },
      {
        verified: false,
        kind: parsed.kind || "reel",
        videoId: parsed.videoId,
        warning: `Reel thuộc Page “${owner.name}”. Quảng cáo dùng video của reel này trên đúng Page đó.`,
        permalink: parsed.url || "",
      }
    );
  }

  if (parsed.videoId || parsed.photoId || parsed.postId || parsed.pfbid) {
    return packResult(
      {
        pageId: page?.id || "",
        pageName: page?.name || "",
        postId: parsed.postId || "",
        message: parsed.videoId ? `Reel / video ${parsed.videoId}` : "Đã nhận link bài",
        permalink: parsed.url || "",
      },
      {
        partial: true,
        needsPage: !page?.id,
        kind: parsed.kind || (parsed.videoId ? "reel" : "post"),
        videoId: parsed.videoId || "",
        warning: page?.id
          ? "Đã nhận ID media trên Page đã chọn."
          : "Link reel không kèm tên Page. Hãy chọn Page sở hữu reel này rồi đăng.",
        permalink: parsed.url || "",
      }
    );
  }

  if (parsed.url) {
    try {
      const data = await graphGet("", userToken, {
        id: parsed.url,
        fields: "og_object{id,title,description}",
      });
      const ogId = data?.og_object?.id;
      if (ogId) {
        const node = await tryRead(ogId, tokens);
        const story = storyFromNode(node || { id: ogId, title: data.og_object.title, description: data.og_object.description }, page);
        if (story?.objectStoryId) {
          return packResult(story, { verified: !!node, permalink: parsed.url });
        }
      }
    } catch {
      /* URL node không dùng được */
    }
  }

  // Đã tách được pageId_postId từ link — vẫn cho đăng dù không đọc được nội dung.
  const fallbackId =
    parsed.objectStoryId ||
    (page && parsed.postId ? `${page.id}_${parsed.postId}` : "");
  if (fallbackId && /^\d{6,}_\d{6,}$/.test(fallbackId)) {
    const [pageId, postId] = fallbackId.split("_");
    return packResult(
      {
        pageId,
        pageName: page?.name || "",
        postId,
        objectStoryId: fallbackId,
        permalink: parsed.url || "",
      },
      {
        verified: false,
        warning: "Không đọc được nội dung bài (thiếu quyền xem), nhưng đã có ID bài. Vẫn đăng được nếu bạn quản trị Page này.",
        permalink: parsed.url || "",
      }
    );
  }

  return { ok: false, error: LINK_HELP, pageId: page?.id || "", pageName: page?.name || "" };
}

export async function listAdAccounts(token) {
  const cached = getCachedAdAccounts(token);
  if (cached) return cached;
  const data = await graphGet("me/adaccounts", token, {
    fields: "id,name,account_id,currency,account_status",
    limit: 200,
  });
  const accounts = (data.data || []).map((a) => ({
    id: String(a.account_id || a.id || "").replace(/^act_/i, ""),
    name: a.name || a.id,
    currency: a.currency || "",
    status: a.account_status ?? "",
  }));
  setCachedAdAccounts(token, accounts);
  return accounts;
}

export function accountUsable(status) {
  if (status === "" || status === null || status === undefined) return true;
  const n = Number(status);
  return n === 1 || n === 9;
}

const localeMem = globalThis;
if (!localeMem.__qcLocaleCache) localeMem.__qcLocaleCache = new Map();

/** Ngôn ngữ quảng cáo (adlocale) — cache 1 giờ theo token. */
export async function listLanguages(token) {
  const key = String(token || "").slice(-12);
  const hit = localeMem.__qcLocaleCache.get(key);
  if (hit && Date.now() - hit.at < 3_600_000) return hit.data;
  const queries = ["Vietnamese", "English", "Thai", "Chinese", "Khmer", "Japanese", "Korean"];
  const rows = [];
  await Promise.all(
    queries.map(async (q) => {
      try {
        const data = await graphGet("search", token, { type: "adlocale", q, limit: 4 });
        for (const row of data.data || []) {
          rows.push({ id: String(row.key), name: row.name || row.key });
        }
      } catch {
        /* một ngôn ngữ lỗi không chặn cả form */
      }
    })
  );
  const uniq = [];
  const seen = new Set();
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    uniq.push(row);
  }
  uniq.sort((a, b) => a.name.localeCompare(b.name, "vi"));
  localeMem.__qcLocaleCache.set(key, { at: Date.now(), data: uniq });
  return uniq;
}

function toMinor(amount, currency) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error("Ngân sách phải lớn hơn 0.");
  }
  if (n > 100_000_000) {
    throw new Error("Ngân sách mỗi ngày quá lớn. Kiểm tra lại số tiền.");
  }
  if (ZERO_DECIMAL.has(String(currency || "").toUpperCase())) return Math.round(n);
  return Math.round(n * 100);
}

function cleanName(s) {
  return String(s || "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 180);
}

function stamp() {
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date());
}

function toMetaTime(value) {
  const s = String(value || "").trim();
  if (!s) return "";
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) return `${s}:00+07:00`;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString();
}

/** Bỏ mốc bắt đầu đã qua — Facebook từ chối start_time trong quá khứ. */
function futureOrEmpty(value) {
  const iso = toMetaTime(value);
  if (!iso) return "";
  if (new Date(iso).getTime() < Date.now() - 30_000) return "";
  return iso;
}

function messagingDestination(apps) {
  const set = new Set(
    (Array.isArray(apps) && apps.length ? apps : ["messenger"]).map((a) => String(a).toLowerCase())
  );
  const m = set.has("messenger");
  const ig = set.has("instagram");
  const wa = set.has("whatsapp");
  if (m && ig && wa) return "MESSAGING_INSTAGRAM_DIRECT_MESSENGER_WHATSAPP";
  if (m && ig) return "MESSAGING_INSTAGRAM_DIRECT_MESSENGER";
  if (m && wa) return "MESSAGING_MESSENGER_WHATSAPP";
  if (ig && wa) return "MESSAGING_INSTAGRAM_DIRECT_WHATSAPP";
  if (ig) return "INSTAGRAM_DIRECT";
  if (wa) return "WHATSAPP";
  return "MESSENGER";
}

function pickList(values, allowed) {
  return [...new Set((Array.isArray(values) ? values : []).map(String).filter((v) => allowed.has(v)))];
}

function buildTargeting(opts) {
  const t = {
    age_min: opts.ageMin,
    age_max: opts.ageMax,
  };
  if (opts.cities?.length) t.geo_locations = { cities: opts.cities };
  else t.geo_locations = { countries: opts.countries };
  if (!opts.special && opts.gender === "male") t.genders = [1];
  if (!opts.special && opts.gender === "female") t.genders = [2];
  if (opts.localeIds?.length) t.locales = opts.localeIds.map((n) => Number(n));
  if (opts.advantageAudience) {
    t.targeting_automation = { advantage_audience: 1 };
  }

  if (opts.placement === "advantage") return t;

  const devices = pickList(opts.devices, new Set(["mobile", "desktop"]));
  t.device_platforms = devices.length ? devices : ["mobile", "desktop"];

  if (opts.placement !== "manual") {
    t.publisher_platforms = ["facebook"];
    t.facebook_positions = ["feed", "story", "facebook_reels", "marketplace"];
    return t;
  }

  const fb = pickList(opts.fbPos, FB_POSITIONS);
  const ig = pickList(opts.igPos, IG_POSITIONS);
  const platforms = [];
  if (fb.length) platforms.push("facebook");
  if (ig.length) platforms.push("instagram");
  if (!platforms.length) {
    t.publisher_platforms = ["facebook"];
    t.facebook_positions = ["feed", "facebook_reels"];
    return t;
  }
  t.publisher_platforms = platforms;
  if (fb.length) t.facebook_positions = fb;
  if (ig.length) t.instagram_positions = ig;
  return t;
}

function isTargetingError(err) {
  const blob = `${err?.message || ""} ${err?.metaError?.error_user_msg || ""} ${JSON.stringify(err?.metaError?.error_data || "")}`.toLowerCase();
  return /targeting|placement|position|advantage_audience|advantage audience|instagram|publisher_platform|facebook_position|device_platform|locale|gender/.test(blob);
}

function isBudgetLevelError(err) {
  const m = `${err?.message || ""} ${err?.metaError?.error_user_msg || ""}`.toLowerCase();
  return /ad set budget|adset budget|campaign budget|budget sharing|is_adset_budget_sharing|ngân sách chiến dịch|chia sẻ ngân sách/.test(m);
}

function isEnhancementError(err) {
  const m = `${err?.message || ""} ${err?.metaError?.error_user_msg || ""}`.toLowerCase();
  return /degrees_of_freedom|standard_enhancements|creative_features|advantage\+ creative|enhancement/.test(m);
}

async function createCampaign({ accountId, token, name, objective, special }) {
  const base = {
    name,
    objective,
    status: "PAUSED",
    special_ad_categories: special ? [special] : [],
    buying_type: "AUCTION",
  };
  try {
    return await graphPost(`${accountId}/campaigns`, token, {
      ...base,
      is_adset_budget_sharing_enabled: false,
    });
  } catch (e) {
    const m = `${e?.message || ""} ${JSON.stringify(e?.metaError || "")}`.toLowerCase();
    if (m.includes("is_adset_budget_sharing_enabled")) {
      return graphPost(`${accountId}/campaigns`, token, base);
    }
    throw e;
  }
}

async function createAdSet(opts) {
  const {
    accountId, token, name, campaignId, goal, pageId, minor, budgetOnAdset, budgetType,
  } = opts;
  const modes = [...new Set([opts.placement || "facebook", "facebook", "advantage"])];
  let last;
  for (let i = 0; i < modes.length; i++) {
    const params = {
      name,
      campaign_id: campaignId,
      billing_event: "IMPRESSIONS",
      optimization_goal: goal.optimization_goal,
      status: "PAUSED",
      targeting: buildTargeting({ ...opts, placement: modes[i] }),
    };
    if (opts.startTime) params.start_time = opts.startTime;
    if (opts.endTime) params.end_time = opts.endTime;
    if (budgetOnAdset) {
      if (budgetType === "lifetime") params.lifetime_budget = String(minor);
      else params.daily_budget = String(minor);
      params.bid_strategy = opts.bidStrategy || "LOWEST_COST_WITHOUT_CAP";
      if (opts.bidAmountMinor) params.bid_amount = String(opts.bidAmountMinor);
    }
    if (opts.destinationType || goal.destination_type) {
      params.destination_type = opts.destinationType || goal.destination_type;
    }
    if (goal.needsPage && pageId) params.promoted_object = { page_id: pageId };
    try {
      return await graphPost(`${accountId}/adsets`, token, params);
    } catch (e) {
      last = e;
      const msg = `${e?.message || ""} ${e?.metaError?.error_user_msg || ""}`.toLowerCase();
      if (params.destination_type && msg.includes("destination")) {
        try {
          const retry = { ...params };
          delete retry.destination_type;
          return await graphPost(`${accountId}/adsets`, token, retry);
        } catch (e2) {
          last = e2;
          if (!isTargetingError(e2) || i === modes.length - 1) throw e2;
          continue;
        }
      }
      if (!isTargetingError(e) || i === modes.length - 1) throw e;
    }
  }
  throw last;
}

/** Ảnh bìa reel/video. Facebook bắt buộc image_hash hoặc image_url trong video_data. */
async function videoCover({ videoId, pageId, userToken, accountId }) {
  let pageToken = "";
  try {
    const pages = await listUserPages(userToken);
    pageToken = pages.find((p) => p.id === String(pageId))?._accessToken || "";
  } catch {
    pageToken = "";
  }
  const tokens = [...new Set([pageToken, userToken].filter(Boolean))];
  let imageUrl = "";
  for (const t of tokens) {
    try {
      const thumbs = await graphGet(`${videoId}/thumbnails`, t, {
        fields: "uri,is_preferred,height,width",
      });
      const list = thumbs.data || [];
      const best =
        list.find((x) => x.is_preferred && x.uri) ||
        [...list].sort((a, b) => (b.height || 0) - (a.height || 0)).find((x) => x.uri);
      if (best?.uri) {
        imageUrl = best.uri;
        break;
      }
    } catch {
      /* thử token khác */
    }
    try {
      const node = await graphGet(videoId, t, { fields: "picture" });
      if (node?.picture && /^https?:/i.test(node.picture)) {
        imageUrl = node.picture;
        break;
      }
    } catch {
      /* chưa đọc được ảnh bìa */
    }
  }
  if (!imageUrl && pageId) {
    try {
      const pic = await graphGet(`${pageId}/picture`, userToken, {
        type: "large",
        redirect: "false",
      });
      if (pic?.data?.url) imageUrl = pic.data.url;
    } catch {
      /* Page không trả ảnh đại diện */
    }
  }
  if (!imageUrl) return {};

  try {
    const img = await fetch(imageUrl, {
      headers: { "User-Agent": "facebookexternalhit/1.1" },
    });
    if (img.ok) {
      const buf = Buffer.from(await img.arrayBuffer());
      if (buf.length > 500) {
        const uploaded = await graphPost(`${accountId}/adimages`, userToken, {
          bytes: buf.toString("base64"),
        });
        const hash = Object.values(uploaded.images || {}).map((x) => x?.hash).find(Boolean);
        if (hash) return { imageHash: hash, imageUrl };
      }
    }
  } catch {
    /* dùng thẳng image_url nếu không tải được hash */
  }
  return { imageUrl };
}

async function createAd(opts) {
  const { accountId, token, name, adsetId, objectStoryId, videoId, pageId, cta, destinationUrl, primaryText, headline } = opts;
  const attempts = [];
  const storyIsReelGuess = !!(videoId && objectStoryId && String(objectStoryId).endsWith(`_${videoId}`));
  if (objectStoryId && !storyIsReelGuess) {
    attempts.push({ object_story_id: objectStoryId });
    attempts.push({
      object_story_id: objectStoryId,
      degrees_of_freedom_spec: {
        creative_features_spec: {
          standard_enhancements: { enroll_status: "OPT_OUT" },
        },
      },
    });
  }
  if (videoId && pageId) {
    const type = CTAS.has(cta) ? cta : "LEARN_MORE";
    const link = destinationUrl || `https://www.facebook.com/reel/${videoId}`;
    const videoData = {
      video_id: String(videoId),
      call_to_action: {
        type,
        value: type === "MESSAGE_PAGE" ? { link: `https://m.me/${pageId}` } : { link },
      },
    };
    if (primaryText) videoData.message = String(primaryText).slice(0, 2000);
    if (headline) videoData.title = String(headline).slice(0, 255);
    const cover = await videoCover({ videoId, pageId, userToken: token, accountId });
    if (cover.imageHash) {
      attempts.push({
        object_story_spec: {
          page_id: String(pageId),
          video_data: { ...videoData, image_hash: cover.imageHash },
        },
      });
    }
    if (cover.imageUrl) {
      attempts.push({
        object_story_spec: {
          page_id: String(pageId),
          video_data: { ...videoData, image_url: cover.imageUrl },
        },
      });
    }
    if (!cover.imageHash && !cover.imageUrl && !objectStoryId) {
      throw new Error(
        "Không lấy được ảnh bìa của reel. Hãy mở reel trên Page, đặt ảnh bìa, rồi đăng lại."
      );
    }
  }
  if (!attempts.length) throw new Error("Chưa có bài viết hoặc video để tạo quảng cáo.");

  let pageToken = "";
  try {
    const pages = await listUserPages(token);
    pageToken = pages.find((p) => p.id === String(pageId))?._accessToken || "";
  } catch {
    pageToken = "";
  }
  const adTokens = [...new Set([pageToken, token].filter(Boolean))];

  let last;
  for (let i = 0; i < attempts.length; i++) {
    let attemptError;
    for (const adToken of adTokens) {
      try {
        return await graphPost(`${accountId}/ads`, adToken, {
          name,
          adset_id: adsetId,
          status: "PAUSED",
          creative: attempts[i],
        });
      } catch (e) {
        attemptError = e;
      }
    }
    last = attemptError;
    const more = i < attempts.length - 1;
    if (!more) throw attemptError;
    if (attempts[i].object_story_id && (videoId || isEnhancementError(attemptError))) continue;
    if (!isEnhancementError(attemptError) && !videoId) throw attemptError;
  }
  throw last;
}

export async function createQuickCampaign({ token, ownerKey, employeeName, input }) {
  const goal = GOALS[input?.goal];
  if (!goal) throw new Error("Hãy chọn mục tiêu chiến dịch.");

  const countries = (Array.isArray(input?.countries) && input.countries.length
    ? input.countries
    : [input?.country || "VN"]
  )
    .map((c) => String(c || "").toUpperCase())
    .filter((c) => COUNTRIES.some(([code]) => code === c));
  if (!countries.length) throw new Error("Hãy chọn ít nhất một quốc gia.");

  const ageMin = Math.min(65, Math.max(18, Number(input?.ageMin) || 18));
  const ageMax = Math.min(65, Math.max(ageMin, Number(input?.ageMax) || 65));
  const budgetType = input?.budgetType === "lifetime" ? "lifetime" : "daily";
  const special = SPECIALS.has(input?.specialCategory) && input.specialCategory !== "NONE"
    ? input.specialCategory
    : "";
  const bidStrategy = BID_STRATEGIES.has(input?.bidStrategy)
    ? input.bidStrategy
    : "LOWEST_COST_WITHOUT_CAP";
  const startTime = futureOrEmpty(input?.startTime);
  const endTime = toMetaTime(input?.endTime);
  if (endTime && new Date(endTime).getTime() < Date.now()) {
    throw new Error("Thời điểm kết thúc đã qua. Hãy chọn ngày kết thúc ở tương lai.");
  }
  if (budgetType === "lifetime" && !endTime) {
    throw new Error("Ngân sách trọn đời cần thời điểm kết thúc.");
  }
  if (startTime && endTime && new Date(startTime) >= new Date(endTime)) {
    throw new Error("Thời điểm kết thúc phải sau thời điểm bắt đầu.");
  }
  if (bidStrategy !== "LOWEST_COST_WITHOUT_CAP" && !(Number(input?.bidAmount) > 0)) {
    throw new Error("Hãy nhập mức trần giá thầu.");
  }

  const accounts = await listAdAccounts(token);
  const accountId = String(input?.accountId || "").replace(/^act_/i, "").trim();
  const account = accounts.find((a) => a.id === accountId);
  if (!account) throw new Error("Tài khoản quảng cáo không thuộc token đang dùng.");
  if (!accountUsable(account.status)) {
    throw new Error("Tài khoản quảng cáo đang không hoạt động. Hãy chọn tài khoản khác.");
  }

  let resolved = { ok: false };
  if (input?.url) resolved = await resolvePost(token, input.url, input.pageId);
  const pageIdInput = String(input?.pageId || resolved.pageId || "").replace(/\D/g, "");
  const videoId = String(resolved.videoId || input?.videoId || "").replace(/\D/g, "");
  let objectStoryId = "";
  const usableStory = (id) =>
    /^\d{6,}_\d{6,}$/.test(String(id || "")) && !(videoId && String(id).endsWith(`_${videoId}`));
  if (usableStory(resolved.objectStoryId)) objectStoryId = resolved.objectStoryId;
  else if (usableStory(input?.objectStoryId)) objectStoryId = String(input.objectStoryId);

  let pageId = pageIdInput;
  let pageName = input?.pageName || resolved.pageName || "";
  if (videoId) {
    const owner = await findVideoOwner(token, videoId, pageId);
    if (owner) {
      pageId = owner.id;
      pageName = owner.name || pageName;
    } else if (!objectStoryId) {
      throw new Error(
        "Không có Page đang kết nối sở hữu reel này. Hãy kết nối đúng Page (bạn phải là quản trị) rồi thử lại."
      );
    }
  }
  if (objectStoryId && pageId && !objectStoryId.startsWith(`${pageId}_`)) objectStoryId = "";
  if (!pageId) throw new Error("Hãy chọn Page sở hữu bài viết.");
  if (!objectStoryId && !videoId) throw new Error(resolved.error || LINK_HELP);

  let cities = null;
  const cityName = cleanName(input?.city);
  if (cityName) {
    const found = await graphGet("search", token, {
      type: "adgeolocation",
      q: cityName,
      location_types: '["city"]',
      country_code: countries[0],
      limit: 3,
    });
    const hit = (found.data || [])[0];
    if (!hit?.key) throw new Error(`Không tìm thấy thành phố "${cityName}".`);
    const radius = Math.min(80, Math.max(17, Number(input?.radius) || 25));
    cities = [{ key: String(hit.key), radius, distance_unit: "kilometer" }];
  }

  const localeIds = String(input?.localeId || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^\d+$/.test(s))
    .slice(0, 5);

  const minor = toMinor(input?.dailyBudget, account.currency);
  const bidAmountMinor = bidStrategy === "LOWEST_COST_WITHOUT_CAP"
    ? 0
    : toMinor(input?.bidAmount, account.currency);
  const name =
    cleanName(input?.name) ||
    cleanName(`${goal.label} · ${pageName || "Page"} · ${stamp()}`);
  const runNow = !!input?.runNow;
  const destinationType =
    goal.optimization_goal === "CONVERSATIONS" || input?.conversion === "messaging"
      ? messagingDestination(input?.messagingApps)
      : goal.destination_type || "";
  const audience = {
    countries,
    ageMin,
    ageMax,
    gender: input?.gender || "all",
    placement: input?.placement || "advantage",
    advantageAudience: input?.advantageAudience !== false,
    fbPos: input?.fbPos,
    igPos: input?.igPos,
    devices: input?.devices,
    localeIds,
    cities,
    special: !!special,
    startTime,
    endTime,
    budgetType,
    bidStrategy,
    bidAmountMinor,
    destinationType,
  };

  let campaignId = "";
  try {
    const campaign = await createCampaign({
      accountId: `act_${account.id}`,
      token,
      name,
      objective: goal.objective,
      special,
    });
    campaignId = campaign.id;

    let adset;
    let budgetOnAdset = true;
    const adsetBase = {
      accountId: `act_${account.id}`,
      token,
      name,
      campaignId,
      goal,
      pageId,
      minor,
      ...audience,
    };
    try {
      adset = await createAdSet({ ...adsetBase, budgetOnAdset: true });
    } catch (e) {
      if (!isBudgetLevelError(e)) throw e;
      const budgetPatch = { bid_strategy: bidStrategy };
      if (budgetType === "lifetime") budgetPatch.lifetime_budget = String(minor);
      else budgetPatch.daily_budget = String(minor);
      await graphPost(campaignId, token, budgetPatch);
      budgetOnAdset = false;
      adset = await createAdSet({ ...adsetBase, budgetOnAdset: false });
    }

    const ad = await createAd({
      accountId: `act_${account.id}`,
      token,
      name,
      adsetId: adset.id,
      objectStoryId,
      videoId,
      pageId,
      cta: input?.cta,
      destinationUrl: String(input?.destinationUrl || "").trim().slice(0, 1000),
      primaryText: input?.primaryText,
      headline: input?.headline,
    });

    let status = "PAUSED";
    let warning = "";
    if (runNow) {
      try {
        await graphPost(ad.id, token, { status: "ACTIVE" });
        await graphPost(adset.id, token, { status: "ACTIVE" });
        await graphPost(campaignId, token, { status: "ACTIVE" });
        status = "ACTIVE";
      } catch (e) {
        warning = `Camp đã tạo nhưng chưa bật được: ${explainMeta(e)}. Camp đang tạm dừng.`;
      }
    }

    const displayBudget = Number(input.dailyBudget);
    const budgetLabel = budgetType === "lifetime" ? "trọn đời" : "/ngày";
    const message = `${status === "ACTIVE" ? "Đang chạy" : "Tạm dừng"} · ${goal.label} · ${displayBudget.toLocaleString("vi-VN")} ${account.currency || ""} ${budgetLabel} · ${countries.join(",")}`;

    try {
      await connectDB();
      await CampLog.create({
        ownerKey,
        employeeName: employeeName || "",
        type: "quick_create",
        adsetId: adset.id,
        adsetName: name,
        campaignName: name,
        accountId: account.id,
        message,
        meta: {
          campaignId,
          adId: ad.id,
          pageId,
          objectStoryId,
          videoId,
          goal: input.goal,
          dailyBudget: displayBudget,
          budgetType,
          currency: account.currency,
          countries,
          country: countries[0],
          status,
          budgetOnAdset,
        },
      });
    } catch (e) {
      console.error("Không ghi được nhật ký lên camp:", e?.message || e);
    }

    return {
      campaignId,
      adsetId: adset.id,
      adId: ad.id,
      name,
      status,
      warning,
      accountId: account.id,
      accountName: account.name,
      currency: account.currency,
      dailyBudget: displayBudget,
      goal: goal.label,
      pageName,
      country: countries[0],
    };
  } catch (e) {
    if (campaignId) {
      const removed = await graphDelete(campaignId, token);
      if (!removed) {
        throw new Error(
          `${explainMeta(e)} Đã tạo dở chiến dịch ${campaignId} và không xoá được — hãy tắt camp đó.`
        );
      }
    }
    throw new Error(explainMeta(e));
  }
}

export async function recentQuickCamps(ownerKey) {
  await connectDB();
  const rows = await CampLog.find({ ownerKey, type: "quick_create" })
    .sort({ createdAt: -1 })
    .limit(8)
    .lean();
  return rows.map((r) => ({
    id: String(r._id),
    name: r.campaignName || r.adsetName || "",
    message: r.message || "",
    at: r.createdAt,
    campaignId: r.meta?.campaignId || "",
    accountId: r.accountId || "",
    status: r.meta?.status || "",
  }));
}
