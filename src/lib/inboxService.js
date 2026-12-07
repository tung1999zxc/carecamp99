/**
 * Chatbot — Hộp thư gộp các Page.
 *
 * Mọi dữ liệu người dùng (Page đã chọn, hội thoại, tag, tin nhắn) được lưu
 * vào MongoDB theo `ownerKey` (employeeKey | "global"), nên mỗi nhân viên
 * có dữ liệu riêng.
 */

import { connectDB } from "./db";
import {
  InboxConversation,
  InboxConversationInsight,
  InboxConversationMap,
  InboxLabel,
  InboxMessage,
  InboxMessageReaction,
  InboxMessageStatus,
  InboxPage,
  InboxPostback,
  WebhookEvent,
} from "./models";
import { baseHeaders, buildCookieHeader, resolveFbCookies } from "./metaFetch";
import { emitInboxEvent } from "./inboxBus";
import { webhookCallbackUrl, webhookVerifyToken } from "./webhookVerify";

/**
 * Version Graph API cho phần hộp thư Messenger.
 * Mặc định v25.0.
 * (đọc conversations + gửi messages). Có thể override bằng biến môi trường.
 */
const INBOX_GRAPH_VERSION = process.env.META_INBOX_GRAPH_VERSION || "v25.0";
const INBOX_GRAPH_BASE = `https://graph.facebook.com/${INBOX_GRAPH_VERSION}`;



const CONV_FIELDS =
  "id,updated_time,unread_count,participants{id,name},snippet";

/**
 * Số tin nhắn tải mỗi lần (lazy-load).
 * Mỗi khách chỉ tải 10 tin gần nhất, lướt lên mới tải tiếp 10 tin cũ hơn.
 */
export const MESSAGES_PAGE_SIZE = Number(
  process.env.CARECAMP_INBOX_MESSAGES_PAGE_SIZE || 10
);

/** Fields lấy cho 1 tin nhắn (gọn nhất có thể). */
const MSG_FIELDS =
  "id,created_time,from,to,message,attachments{mime_type,name,file_url,image_url,url}";

/* ------------------------------------------------------------------ *
 *  Cache in-memory: danh sách Page + Page Access Token
 * ------------------------------------------------------------------ */

const PAGES_TTL_MS = Number(process.env.CARECAMP_INBOX_PAGES_TTL_MS || 60_000);
const PAGE_TOKEN_TTL_MS = Number(
  process.env.CARECAMP_INBOX_PAGE_TOKEN_TTL_MS || 10 * 60 * 1000
);

const g = globalThis;
if (!g.__inboxPagesCache) g.__inboxPagesCache = new Map();
if (!g.__inboxPageTokenCache) g.__inboxPageTokenCache = new Map();

function cacheGet(cache, key, ttl) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > ttl) {
    cache.delete(key);
    return null;
  }
  return hit.data;
}

function cacheSet(cache, key, data) {
  cache.set(key, { at: Date.now(), data });
  if (cache.size > 60) {
    const now = Date.now();
    for (const [k, v] of cache) {
      if (now - v.at > PAGES_TTL_MS) cache.delete(k);
    }
  }
}

/* ------------------------------------------------------------------ *
 *  Helpers Graph API
 * ------------------------------------------------------------------ */

/**
 * Rate limit Graph API theo Page Access Token.
 *
 * Meta giới hạn theo token, không theo app. Ở quy mô lớn, 1 Page có
 * thể bị gọi từ nhiều nơi cùng lúc (cron marketing + auto-reply + UI).
 * Token bucket trong Redis giữ cho mọi instance dùng chung 1 hạn mức.
 *
 * Số lần gọi mỗi 60 giây (có thể chỉnh qua env).
 */
const GRAPH_RATE_LIMIT = Number(
  process.env.META_GRAPH_RATE_LIMIT_PER_MIN || 60
);

/**
 * Khoá chống gọi trùng cùng endpoint trong 1 giây (cache stampede).
 * Quan trọng khi 100 tab cùng mở 1 hội thoại → 100 request giống nhau.
 */
const graphInflight = new Map();

export async function graphGet(path, token, params = {}) {
  // 1. Chống vượt rate limit Meta (dùng Redis nếu có).
  try {
    const { rateLimit } = await import("./redis");
    const rl = await rateLimit(
      `graph:${String(token).slice(-16)}`,
      GRAPH_RATE_LIMIT,
      60
    );
    if (!rl.allowed) {
      const err = new Error(
        "Vượt giới hạn gọi Meta API — thử lại sau ít phút."
      );
      err.metaRateLimited = true;
      throw err;
    }
  } catch (e) {
    // Không chặn nếu chính rateLimit lỗi (fail-safe).
    if (e?.metaRateLimited) throw e;
  }

  // 2. Gộp request trùng trong 1 giây (100 tab → 1 request Meta).
  const inflightKey = `get:${String(path)}:${JSON.stringify(params || {})}`;
  if (graphInflight.has(inflightKey)) {
    return graphInflight.get(inflightKey);
  }

  const p = (async () => {
    const url = new URL(`${INBOX_GRAPH_BASE}/${String(path).replace(/^\//, "")}`);
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, v);
    });
    url.searchParams.set("access_token", token);
    const res = await fetch(url.toString(), {
      headers: baseHeaders(buildCookieHeader(await resolveFbCookies("", token))),
      cache: "no-store",
    });
    const data = await res.json().catch(() => ({}));
    if (data?.error) {
      const err = new Error(data.error.message || "Lỗi Meta API");
      err.metaError = data.error;
      throw err;
    }
    return data;
  })();

  graphInflight.set(inflightKey, p);
  try {
    return await p;
  } finally {
    graphInflight.delete(inflightKey);
  }
}

export async function graphPost(path, token, body) {
  // Rate limit giống GET (Meta giới hạn chung theo token).
  try {
    const { rateLimit } = await import("./redis");
    const rl = await rateLimit(
      `graph:${String(token).slice(-16)}`,
      GRAPH_RATE_LIMIT,
      60
    );
    if (!rl.allowed) {
      const err = new Error(
        "Vượt giới hạn gọi Meta API — thử lại sau ít phút."
      );
      err.metaRateLimited = true;
      throw err;
    }
  } catch (e) {
    if (e?.metaRateLimited) throw e;
  }

  const url = new URL(`${INBOX_GRAPH_BASE}/${String(path).replace(/^\//, "")}`);
  const params = new URLSearchParams({ ...body, access_token: token });
  const res = await fetch(url.toString(), {
    method: "POST",
    headers: {
      ...baseHeaders(buildCookieHeader(await resolveFbCookies("", token))),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: params.toString(),
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  if (data?.error) {
    const err = new Error(data.error.message || "Lỗi Meta API");
    err.metaError = data.error;
    throw err;
  }
  return data;
}

/* ------------------------------------------------------------------ *
 *  Page: danh sách + Page Access Token
 * ------------------------------------------------------------------ */

/**
 * Lấy danh sách Page mà User Token có quyền (cache 60s).
 *
 * `me/accounts?fields=access_token` trả về Page Access Token sẵn cho mọi Page
 * -> đây là nguồn token duy nhất cần dùng (endpoint `/{page-id}?fields=access_token`
 * đòi `pages_read_engagement` mà app thường không có).
 *
 * @returns {Promise<Array<{id,name,picture,hasToken}>>} — KHÔNG gửi accessToken
 *   xuống trình duyệt; server tự lo phần token.
 */
export async function listUserPages(userToken) {
  if (!userToken) return [];
  const cacheKey = `pages|${String(userToken).slice(-12)}`;
  const cached = cacheGet(g.__inboxPagesCache, cacheKey, PAGES_TTL_MS);
  if (cached) return cached;

  const data = await graphGet("me/accounts", userToken, {
    fields: "id,name,access_token,picture.type(large)",
    limit: 100,
  });
  const pages = (data.data || []).map((p) => ({
    id: String(p.id),
    name: p.name || p.id,
    picture: p.picture?.data?.url || "",
    hasToken: !!p.access_token,
    // Token nội bộ (không gửi xuống client)
    _accessToken: p.access_token || "",
  }));
  cacheSet(g.__inboxPagesCache, cacheKey, pages);
  return pages;
}

/** Bản trả về cho client — bỏ token ra khỏi payload. */
export function publicPageList(pages) {
  return (pages || []).map((p) => ({
    id: p.id,
    name: p.name,
    picture: p.picture,
    hasToken: p.hasToken,
  }));
}

/**
 * Lấy Page Access Token cho 1 Page.
 *
 * Thứ tự ưu tiên:
 *   1. `manualToken` — token user dán tay (luôn ưu tiên cao nhất).
 *   2. Token lấy từ `me/accounts` (cache 60s) → token mới nhất từ Meta.
 *   3. `storedToken` — token đã lưu trong DB (fallback khi cache hết hạn).
 *
 * KHÔNG dùng `GET /{page-id}?fields=access_token`: endpoint đó yêu cầu scope
 * `pages_read_engagement` và sẽ lỗi #100 nếu app chưa được duyệt quyền đó.
 */
export async function resolvePageToken(
  pageId,
  userToken,
  manualToken = "",
  storedToken = ""
) {
  if (manualToken) return manualToken;
  if (!pageId) return "";

  const key = String(pageId);

  // 1. Cache RAM (nhanh nhất, dùng trong cùng instance).
  const hit = cacheGet(g.__inboxPageTokenCache, key, PAGE_TOKEN_TTL_MS);
  if (hit) return hit;

  // 2. Cache Redis (dùng chung giữa các instance — quan trọng khi
  //    deploy nhiều container: tránh mỗi instance gọi `me/accounts`).
  try {
    const { cacheGet: rget, cacheSet: rset } = await import("./redis");
    const cachedToken = await rget(`inbox:pat:${key}`);
    if (cachedToken) {
      cacheSet(g.__inboxPageTokenCache, key, cachedToken);
      return cachedToken;
    }
  } catch {
    /* ignore */
  }

  // 3. Lấy token từ me/accounts (có sẵn access_token cho từng Page)
  if (userToken) {
    try {
      const pages = await listUserPages(userToken);
      const found = pages.find((p) => String(p.id) === String(pageId));
      if (found?._accessToken) {
        cacheSet(g.__inboxPageTokenCache, key, found._accessToken);
        try {
          const { cacheSet: rset } = await import("./redis");
          await rset(`inbox:pat:${key}`, found._accessToken, PAGE_TOKEN_TTL_MS / 1000);
        } catch {
          /* ignore */
        }
        return found._accessToken;
      }
    } catch (e) {
      // Meta chặn 368 -> dùng token cache/trong DB thay vì lỗi
      if (Number(e?.metaError?.code) === 368) {
        const stale = g.__inboxPageTokenCache.get(key);
        return stale?.data || storedToken || "";
      }
      throw e;
    }
  }

  return storedToken || "";
}

/* ------------------------------------------------------------------ *
 *  Đọc / ghi Page đã chọn (DB)
 * ------------------------------------------------------------------ */

export async function listSelectedPages(ownerKey) {
  await connectDB();
  const rows = await InboxPage.find({ ownerKey }).sort({ createdAt: 1 }).lean();
  return rows.map((r) => ({
    id: r.pageId,
    name: r.pageName || r.pageId,
    // KHÔNG gửi Page Access Token xuống trình duyệt (chỉ server dùng).
    hasToken: !!r.pageToken,
    manualToken: !!r.manualToken,
    selected: r.selected !== false,
    lastSyncAt: r.lastSyncAt || null,
  }));
}

/** Lưu danh sách Page đã chọn + token vào DB. */
export async function saveSelectedPages(ownerKey, pages = []) {
  await connectDB();
  const ids = [];

  for (const p of pages) {
    const pageId = String(p.id || p.pageId || "").trim();
    if (!pageId) continue;
    ids.push(pageId);

    const isManual = p.manualToken === true;
    const newToken = String(p.pageToken || "").trim();

    const patch = {
      pageName: String(p.name || p.pageName || "").trim(),
      selected: p.selected !== false,
    };

    if (newToken) {
      // Token mới (manual hoặc auto) -> ghi đè
      patch.pageToken = newToken;
      patch.manualToken = isManual;
    } else {
      // Client không gửi token -> giữ nguyên token đang có trong DB
      // (đặc biệt là token manual đã dán tay).
      const exists = await InboxPage.findOne({ ownerKey, pageId })
        .select("pageToken manualToken")
        .lean();
      if (!exists) {
        patch.pageToken = "";
        patch.manualToken = isManual;
      }
    }

    await InboxPage.findOneAndUpdate(
      { ownerKey, pageId },
      { $set: patch, $setOnInsert: { ownerKey, pageId } },
      { upsert: true }
    );
  }

  // Xoá các Page đã bị bỏ khỏi danh sách
  await InboxPage.deleteMany({ ownerKey, pageId: { $nin: ids } });
  return listSelectedPages(ownerKey);
}

/* ------------------------------------------------------------------ *
 *  Hội thoại (DB)
 * ------------------------------------------------------------------ */

function normalizeMessages(rawMessages, pageId, pageName) {
  const list = Array.isArray(rawMessages?.data) ? rawMessages.data : [];
  return list
    .map((m) => {
      const fromId = String(m.from?.id || "");
      return {
        id: String(m.id || ""),
        from: fromId,
        fromName: m.from?.name || (fromId === String(pageId) ? pageName : "Khách"),
        message: m.message || "",
        createdTime: m.created_time || null,
        isMine: fromId === String(pageId),
      };
    })
    .sort((a, b) => new Date(a.createdTime || 0) - new Date(b.createdTime || 0));
}

function customerNameOf(conv, pageId) {
  const participants = conv.participants?.data || [];
  const other = participants.find((p) => String(p.id) !== String(pageId));
  return other?.name || participants[0]?.name || "Khách";
}

/**
 * Đồng bộ danh sách hội thoại từ các Page đã chọn vào DB.
 *
 * KHÔNG tải messages ở bước này — tin nhắn được tải lazily khi user mở
 * cuộc trò chuyện (xem `fetchConversationMessages`), mỗi lần 10 tin.
 * Giữ nguyên tag đã gắn.
 */
export async function syncConversations({ ownerKey, userToken, pages, folder = "inbox" }) {
  await connectDB();

  // Đọc token + cờ manual trực tiếp từ DB (listSelectedPages không trả token
  // xuống trình duyệt, nên không dùng được ở đây).
  const pageRows = await InboxPage.find({
    ownerKey,
    pageId: { $in: pages.map((p) => String(p.id)) },
  }).lean();
  const rowMap = new Map(pageRows.map((r) => [String(r.pageId), r]));

  const results = await Promise.all(
    pages.map(async (page) => {
      const row = rowMap.get(String(page.id));
      try {
        const pageToken = await resolvePageToken(
          page.id,
          userToken,
          row?.manualToken ? row.pageToken || "" : "",
          row?.pageToken || ""
        );
        if (!pageToken) {
          return { page, error: `${page.name}: chưa có Page Access Token` };
        }
        const data = await graphGet(`${page.id}/conversations`, pageToken, {
          platform: "messenger",
          folder: String(folder).toUpperCase(),
          fields: CONV_FIELDS,
          limit: 50,
        });
        return {
          page,
          pageToken,
          isManual: !!row?.manualToken,
          conversations: data.data || [],
        };
      } catch (e) {
        return { page, error: `${page.name}: ${e.message}` };
      }
    })
  );

  const errors = [];
  let saved = 0;
  const folderKey = String(folder).toLowerCase();

  for (const r of results) {
    if (r.error) {
      errors.push(r.error);
      continue;
    }
    for (const conv of r.conversations) {
      const conversationId = String(conv.id);
      const payload = {
        pageId: String(r.page.id),
        pageName: r.page.name || "",
        customerName: customerNameOf(conv, r.page.id),
        snippet: conv.snippet || "",
        updatedTime: conv.updated_time ? new Date(conv.updated_time) : new Date(),
        unreadCount: Number(conv.unread_count) || 0,
        participants: (conv.participants?.data || []).map((p) => ({
          id: String(p.id || ""),
          name: p.name || "",
        })),
        lastSyncedAt: new Date(),
      };
      // ownerKey/conversationId/folder nằm trong filter -> không đưa vào $set
      // (MongoDB báo "would create a conflict" nếu upsert vừa lọc vừa set).
      await InboxConversation.findOneAndUpdate(
        { ownerKey, conversationId, folder: folderKey },
        {
          $set: payload,
          $setOnInsert: { ownerKey, conversationId, folder: folderKey },
        },
        { upsert: true }
      );
      saved += 1;
    }
    await InboxPage.updateOne(
      { ownerKey, pageId: String(r.page.id) },
      {
        $set: {
          lastSyncAt: new Date(),
          // Lưu token vừa dùng thành công (fallback khi cache hết hạn).
          // Token manual không bị ghi đè.
          ...(r.pageToken && !r.isManual ? { pageToken: r.pageToken } : {}),
        },
      }
    );
  }

  return { saved, errors };
}

/** Lấy hội thoại đã lưu trong DB (đã gộp nhiều Page). */
export async function listConversations(
  ownerKey,
  { search = "", tag = "", folder = "" } = {}
) {
  await connectDB();
  const filter = { ownerKey };
  if (folder) filter.folder = String(folder).toLowerCase();
  if (tag === "__none__") filter.tags = { $size: 0 };
  else if (tag) filter.tags = tag;

  // ⭐ Projection: chỉ lấy field cần cho danh sách.
  //   Bản cũ `.lean()` không projection → tải TOÀN BỘ document (kể cả mảng
  //   `messages` 800 tin!) rồi mới map sang object nhỏ. Ở 100k user đây là
  //   nguồn băng thông + đọc DB lớn nhất.
  //   `messages` bị loại khỏi kết quả → document nhẹ hàng trăm lần.
  let rows = await InboxConversation.find(filter)
    .sort({ updatedTime: -1 })
    .limit(300)
    .select(
      "-messages -messageCursor -orderAddress -aiDisabledReason -marketingMessagesByLang"
    )
    .lean();

  if (search) {
    const q = search.toLowerCase();
    rows = rows.filter(
      (r) =>
        (r.customerName || "").toLowerCase().includes(q) ||
        (r.pageName || "").toLowerCase().includes(q) ||
        (r.snippet || "").toLowerCase().includes(q)
    );
  }

  return rows.map((r) => ({
    id: r.conversationId,
    folder: r.folder || "inbox",
    pageId: r.pageId,
    pageName: r.pageName,
    customerName: r.customerName,
    snippet: r.snippet,
    updatedTime: r.updatedTime,
    unreadCount: r.unreadCount,
    tags: r.tags || [],
    participants: r.participants || [],
    // --- Dữ liệu bổ sung từ webhook ---
    optedIn: r.optedIn !== false,
    referralSource: r.referralSource || "",
    referralSourceId: r.referralSourceId || "",
    referralRefType: r.referralRefType || "",
    metaLabels: r.metaLabels || [],
  }));
}

/**
 * Tìm 1 hội thoại trong DB.
 * Nếu có trùng conversationId giữa 2 folder, ưu tiên folder đang lọc.
 */
export async function getConversation(ownerKey, conversationId, folder = "") {
  await connectDB();
  const base = { ownerKey, conversationId: String(conversationId) };
  let r = null;
  if (folder) {
    r = await InboxConversation.findOne({
      ...base,
      folder: String(folder).toLowerCase(),
    }).lean();
  }
  if (!r) r = await InboxConversation.findOne(base).lean();
  if (!r) return null;

  // ⭐ ƯU TIÊN đọc tin nhắn từ bảng `inbox_messages` (1 doc/tin).
  //   Bản cũ trả mảng `messages` nhúng (tối đa 800 tin ≈ 160KB) →
  //   payload nặng, chậm, tốn băng thông. Bảng mới có projection gọn.
  let messages = r.messages || [];
  try {
    const { InboxMessage } = await import("./models");
    const rows = await InboxMessage.find({
      ownerKey,
      conversationId: String(conversationId),
    })
      .sort({ createdTime: -1 })
      .limit(50)
      .lean();
    if (rows.length) {
      messages = rows
        .map((m) => ({
          id: m.messageId,
          from: m.from,
          fromName: m.fromName,
          message: m.message,
          createdTime: m.createdTime,
          isMine: !!m.isMine,
        }))
        .reverse();
    }
  } catch (e) {
    console.warn("[inbox] getConversation lỗi đọc tin nhắn:", e?.message);
  }

  return {
    id: r.conversationId,
    folder: r.folder || "inbox",
    pageId: r.pageId,
    pageName: r.pageName,
    customerName: r.customerName,
    snippet: r.snippet,
    updatedTime: r.updatedTime,
    tags: r.tags || [],
    messages,
    participants: r.participants || [],
    messageCursor: r.messageCursor || "",
    hasMoreMessages: r.hasMoreMessages !== false,
    // --- Dữ liệu bổ sung từ webhook ---
    optedIn: r.optedIn !== false,
    referralSource: r.referralSource || "",
    referralSourceId: r.referralSourceId || "",
    referralRefType: r.referralRefType || "",
    metaLabels: r.metaLabels || [],
    lastDeliveredMid: r.lastDeliveredMid || "",
    lastReadMid: r.lastReadMid || "",
  };
}

/**
 * Lấy chi tiết sự kiện bổ sung của 1 hội thoại (nguồn khách, optin/out,
 * handover) + trạng thái giao/đọc của các tin đã gửi.
 *
 * @returns {Promise<object|null>}
 */
export async function getConversationInsights(ownerKey, conversationId) {
  await connectDB();
  const cid = String(conversationId || "");
  if (!cid) return null;

  const conv = await InboxConversation.findOne({
    ownerKey,
    conversationId: cid,
  })
    .select("pageId optedIn referralSource referralSourceId referralRefType metaLabels")
    .lean();
  if (!conv) return null;

  const insights = await InboxConversationInsight.find({ ownerKey, conversationId: cid })
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();

  const statuses = await InboxMessageStatus.find({ ownerKey, conversationId: cid })
    .sort({ updatedAt: -1 })
    .limit(200)
    .lean();

  const reactions = await InboxMessageReaction.find({ ownerKey, conversationId: cid })
    .sort({ updatedAt: -1 })
    .limit(200)
    .lean();

  const postbacks = await InboxPostback.find({ ownerKey, conversationId: cid })
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();

  return {
    conversationId: cid,
    pageId: conv.pageId || "",
    optedIn: conv.optedIn !== false,
    referralSource: conv.referralSource || "",
    referralSourceId: conv.referralSourceId || "",
    referralRefType: conv.referralRefType || "",
    metaLabels: conv.metaLabels || [],
    insights: insights.map((i) => ({
      kind: i.kind,
      source: i.source || "",
      sourceId: i.sourceId || "",
      sourceUrl: i.sourceUrl || "",
      refType: i.refType || "",
      headline: i.headline || "",
      action: i.action || "",
      detail: i.detail || "",
      eventTime: i.eventTime || i.createdAt,
    })),
    statuses: statuses.map((s) => ({
      messageId: s.messageId,
      delivered: !!s.delivered,
      deliveredAt: s.deliveredAt,
      read: !!s.read,
      readAt: s.readAt,
    })),
    reactions: reactions.map((r) => ({
      messageId: r.messageId,
      reaction: r.reaction || "",
      action: r.action || "",
    })),
    postbacks: postbacks.map((p) => ({
      payload: p.payload,
      title: p.title || "",
      kind: p.kind || "",
      createdAt: p.createdAt,
    })),
  };
}

/* ------------------------------------------------------------------ *
 *  Tin nhắn (lazy-load: mỗi lần 10 tin, lướt lên mới tải tiếp)
 * ------------------------------------------------------------------ */

/**
 * Tải tin nhắn của 1 hội thoại từ Meta.
 *
 * - `cursor` rỗng  -> lấy 10 tin MỚI NHẤT (đồng bộ lần đầu).
 * - `cursor` có    -> lấy 10 tin CŨ HƠN (nhờ cursor `after` của Meta).
 *
 * Cursor của Meta dùng tham số `after` (không phải `before`): sau khi lấy
 * batch đầu, `paging.cursors.after` trỏ tới batch cũ hơn tiếp theo.
 * Tin nhắn mới được merge vào DB (không trùng), rồi trả về cho client.
 */
export async function loadConversationMessages({
  ownerKey,
  conversationId,
  folder = "",
  userToken,
  cursor = "",
}) {
  await connectDB();

  const base = { ownerKey, conversationId: String(conversationId) };
  let conv = null;
  if (folder) {
    conv = await InboxConversation.findOne({
      ...base,
      folder: String(folder).toLowerCase(),
    });
  }
  if (!conv) conv = await InboxConversation.findOne(base);
  if (!conv) throw new Error("Không tìm thấy hội thoại");

  const pageRow = await InboxPage.findOne({
    ownerKey,
    pageId: String(conv.pageId),
  }).lean();

  const pageToken = await resolvePageToken(
    conv.pageId,
    userToken,
    pageRow?.manualToken ? pageRow?.pageToken || "" : "",
    pageRow?.pageToken || ""
  );
  if (!pageToken) throw new Error("Chưa có Page Access Token để tải tin nhắn");

  let raw = null;
  let nextCursor = "";

  if (cursor) {
    // Batch cũ hơn: /{conversation-id}/messages?after=<cursor>
    raw = await graphGet(
      `${conv.conversationId}/messages`,
      pageToken,
      {
        after: cursor,
        limit: MESSAGES_PAGE_SIZE,
        fields: MSG_FIELDS,
      }
    );
    nextCursor = raw?.paging?.cursors?.after || "";
  } else {
    // Batch mới nhất: /{conversation-id}?fields=messages.limit(10)
    raw = await graphGet(conv.conversationId, pageToken, {
      fields: `messages.limit(${MESSAGES_PAGE_SIZE}){${MSG_FIELDS}}`,
    });
    nextCursor = raw?.messages?.paging?.cursors?.after || "";
  }

  const incoming = normalizeMessages(
    cursor ? { data: raw?.data } : raw?.messages,
    conv.pageId,
    conv.pageName
  );

  // Merge với tin nhắn đang có trong DB (giữ thứ tự thời gian tăng dần)
  const map = new Map();
  for (const m of conv.messages || []) map.set(m.id, m);
  for (const m of incoming) map.set(m.id, m);
  const merged = [...map.values()].sort(
    (a, b) => new Date(a.createdTime || 0) - new Date(b.createdTime || 0)
  );

  // Còn tin cũ hơn không? Nếu batch trả về ít hơn limit => đã hết
  const hasMore = incoming.length >= MESSAGES_PAGE_SIZE && !!nextCursor;

  // Cursor phải luôn trỏ tới batch NÀY CŨ HƠN tin nhắn cũ nhất đang lưu.
  // Khi mở lại hội thoại đã có tin trong DB, giữ cursor cũ (trỏ sâu hơn)
  // để lướt lên vẫn nạp tiếp đúng chỗ, không phải nạp lại batch đã xem.
  const existingOldest = (conv.messages || []).reduce(
    (min, m) => (!min || new Date(m.createdTime || 0) < new Date(min)) ? m : min,
    null
  );
  const incomingOldest = incoming.reduce(
    (min, m) => (!min || new Date(m.createdTime || 0) < new Date(min)) ? m : min,
    null
  );
  const keepOldCursor =
    !cursor &&
    existingOldest &&
    incomingOldest &&
    new Date(existingOldest.createdTime || 0) < new Date(incomingOldest.createdTime || 0);

  const finalCursor = keepOldCursor ? conv.messageCursor || "" : nextCursor;
  const finalHasMore = keepOldCursor
    ? conv.hasMoreMessages !== false
    : incoming.length >= MESSAGES_PAGE_SIZE && !!nextCursor;

  await InboxConversation.updateOne(
    { _id: conv._id },
    {
      $set: {
        messages: merged,
        messageCursor: finalCursor,
        hasMoreMessages: finalHasMore,
        lastSyncedAt: new Date(),
      },
    }
  );

  return {
    conversationId: conv.conversationId,
    messages: merged,
    added: incoming.length,
    cursor: finalCursor,
    hasMore: finalHasMore,
  };
}

/* ------------------------------------------------------------------ *
 *  Tag
 * ------------------------------------------------------------------ */

export async function updateConversationTags(
  ownerKey,
  conversationId,
  tags,
  mode = "add",
  folder = ""
) {
  await connectDB();
  const base = { ownerKey, conversationId: String(conversationId) };
  let conv = null;
  if (folder) {
    conv = await InboxConversation.findOne({
      ...base,
      folder: String(folder).toLowerCase(),
    });
  }
  if (!conv) conv = await InboxConversation.findOne(base);
  if (!conv) return null;

  let next = Array.isArray(conv.tags) ? [...conv.tags] : [];
  if (mode === "clear") next = [];
  else if (mode === "remove") next = next.filter((t) => !tags.includes(t));
  else next = [...new Set([...next, ...tags])];

  conv.tags = next;
  await conv.save();
  return next;
}

/* ------------------------------------------------------------------ *
 *  Gửi tin nhắn trả lời (qua Page Token)
 * ------------------------------------------------------------------ */

/** Xác định người nhận (PSID của khách) từ tin nhắn inbound gần nhất. */
export function resolveRecipientId(conv) {
  const pageId = String(conv.pageId || "");
  const messages = [...(conv.messages || [])].sort(
    (a, b) => new Date(b.createdTime || 0) - new Date(a.createdTime || 0)
  );
  const inbound = messages.find((m) => m.from && String(m.from) !== pageId);
  if (inbound?.from) return String(inbound.from);

  // Fallback: lấy participant không phải Page (giống extension)
  const participants = conv.participants || [];
  const other = participants.find((p) => String(p.id) !== pageId);
  return other?.id ? String(other.id) : "";
}

/**
 * Gửi tin nhắn trả lời cho khách và lưu vào DB.
 */
export async function sendReply({
  ownerKey,
  conversationId,
  text,
  userToken,
  folder = "",
}) {
  await connectDB();
  const base = { ownerKey, conversationId: String(conversationId) };
  let conv = null;
  if (folder) {
    conv = await InboxConversation.findOne({
      ...base,
      folder: String(folder).toLowerCase(),
    });
  }
  if (!conv) conv = await InboxConversation.findOne(base);
  if (!conv) throw new Error("Không tìm thấy hội thoại");

  // ⚠️ Từ chối gửi cho khách đã opt-out.
  // Khách bấm "Stop" / chặn Page -> Meta gửi `messaging_optouts` -> ta đánh
  // dấu `optedIn = false`. Gửi tiếp sẽ vi phạm chính sách Meta và có thể
  // bị hạn chế app. Nên chặn ngay tại đây.
  if (conv.optedIn === false) {
    throw new Error(
      "Khách này đã từ chối nhận tin (opt-out) — không được gửi tiếp. " +
        "Hãy vào Messenger để xác nhận lại trước khi gửi."
    );
  }

  const pageRow = await InboxPage.findOne({
    ownerKey,
    pageId: String(conv.pageId),
  }).lean();

  const pageToken = await resolvePageToken(
    conv.pageId,
    userToken,
    pageRow?.manualToken ? pageRow?.pageToken || "" : "",
    pageRow?.pageToken || ""
  );
  if (!pageToken) throw new Error("Chưa có Page Access Token để gửi tin nhắn");

  const recipientId = resolveRecipientId(conv);
  if (!recipientId) throw new Error("Không xác định được người nhận");

  const data = await graphPost(`${conv.pageId}/messages`, pageToken, {
    recipient: JSON.stringify({ id: recipientId }),
    messaging_type: "RESPONSE",
    message: JSON.stringify({ text }),
  });

  const sent = {
    id: String(data?.message_id || `local-${Date.now()}`),
    from: String(conv.pageId),
    fromName: conv.pageName || "Page",
    message: text,
    createdTime: new Date().toISOString(),
    isMine: true,
  };

  await InboxConversation.updateOne(
    { _id: conv._id },
    {
      $push: { messages: sent },
      $set: { updatedTime: new Date(), snippet: text },
    }
  );

  return { ok: true, messageId: sent.id, message: sent };
}

/* ================================================================== *
 *  GỬI TIN NHẮN QUA PAGE TOKEN (dùng chung cho auto-reply + tiếp thị)
 *
 *  Khác `sendReply()`: hàm này KHÔNG cần `userToken` của request → dùng
 *  được từ webhook (auto-reply) và từ cron (tiếp thị lại).
 * ================================================================== */

/**
 * Gửi 1 tin nhắn (text + ảnh) cho khách qua Page Access Token.
 *
 * ⚠️ Tự động chặn khách đã opt-out — bắt buộc theo chính sách Meta.
 *
 * @param {object} opt
 * @param {string} opt.ownerKey
 * @param {string} opt.conversationId
 * @param {string} opt.text
 * @param {string[]} [opt.images]  danh sách URL ảnh (gửi song song)
 * @param {string} [opt.messagingType]  RESPONSE (mặc định) | MESSAGE_TAG
 * @param {string} [opt.tag]  message tag (khi messagingType = MESSAGE_TAG)
 * @param {boolean} [opt.saveToDb=true]  lưu tin đã gửi vào hội thoại
 * @returns {Promise<{ok:boolean, messageId?:string, error?:string}>}
 */
export async function sendViaPageToken({
  ownerKey,
  conversationId,
  text = "",
  images = [],
  messagingType = "RESPONSE",
  tag = "",
  saveToDb = true,
}) {
  await connectDB();

  const conv = await InboxConversation.findOne({
    ownerKey,
    conversationId: String(conversationId),
  }).lean();
  if (!conv) return { ok: false, error: "Không tìm thấy hội thoại" };

  // ⚠️ Chặn khách đã opt-out (bắt buộc — Meta sẽ hạn chế app nếu gửi tiếp).
  if (conv.optedIn === false) {
    return {
      ok: false,
      error:
        "Khách đã từ chối nhận tin (opt-out) — không được gửi tiếp.",
      optedOut: true,
    };
  }

  const pageRow = await InboxPage.findOne({
    ownerKey,
    pageId: String(conv.pageId),
  }).lean();

  const pageToken = await resolvePageToken(
    conv.pageId,
    "",
    pageRow?.manualToken ? pageRow?.pageToken || "" : "",
    pageRow?.pageToken || ""
  );
  if (!pageToken) return { ok: false, error: "Chưa có Page Access Token để gửi tin" };

  const recipientId = resolveRecipientId(conv);
  if (!recipientId) return { ok: false, error: "Không xác định được người nhận (PSID)" };

  const imgList = (images || []).filter((x) => typeof x === "string" && x.trim());
  const cleanText = String(text || "").trim();
  if (!cleanText && imgList.length === 0) {
    return { ok: false, error: "Nội dung rỗng" };
  }

  const pageId = String(conv.pageId);
  let lastMsgId = "";

  try {
    // 1. Gửi ảnh (song song — giống extension)
    if (imgList.length > 0) {
      const results = await Promise.all(
        imgList.map(async (image) => {
          try {
            const body = new URLSearchParams({
              recipient: JSON.stringify({ id: recipientId }),
              messaging_type: messagingType,
              message: JSON.stringify({
                attachment: {
                  type: "image",
                  payload: { url: image, is_reusable: true },
                },
              }),
              access_token: pageToken,
            });
            if (tag) body.set("tag", tag);
            const res = await fetch(
              `${INBOX_GRAPH_BASE}/${pageId}/messages`,
              {
                method: "POST",
                headers: {
                  ...baseHeaders(buildCookieHeader(await resolveFbCookies("", pageToken))),
                  "Content-Type": "application/x-www-form-urlencoded",
                },
                body: body.toString(),
                cache: "no-store",
              }
            );
            const data = await res.json().catch(() => ({}));
            if (!res.ok || data?.error) {
              console.warn(
                `[send] Gửi ảnh thất bại:`,
                data?.error?.message || `HTTP ${res.status}`
              );
              return "";
            }
            return data.message_id || "";
          } catch (e) {
            console.warn("[send] Lỗi gửi ảnh:", e?.message);
            return "";
          }
        })
      );
      const valid = results.filter(Boolean);
      if (valid.length) lastMsgId = valid[valid.length - 1];
    }

    // 2. Gửi text
    if (cleanText) {
      const body = new URLSearchParams({
        recipient: JSON.stringify({ id: recipientId }),
        messaging_type: messagingType,
        message: JSON.stringify({ text: cleanText }),
        access_token: pageToken,
      });
      if (tag) body.set("tag", tag);

      const res = await fetch(
        `${INBOX_GRAPH_BASE}/${pageId}/messages`,
        {
          method: "POST",
          headers: {
            ...baseHeaders(buildCookieHeader(await resolveFbCookies("", pageToken))),
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: body.toString(),
          cache: "no-store",
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.error) {
        if (!lastMsgId) {
          const err = new Error(
            data?.error?.message || `HTTP ${res.status}`
          );
          err.metaError = data?.error;
          throw err;
        }
      } else {
        lastMsgId = data.message_id || lastMsgId;
      }
    }

    // 3. Lưu vào hội thoại
    if (saveToDb && (cleanText || imgList.length)) {
      const sent = {
        id: String(lastMsgId || `local-${Date.now()}`),
        from: pageId,
        fromName: conv.pageName || "Page",
        message: cleanText || (imgList.length ? "[Hình ảnh]" : ""),
        createdTime: new Date().toISOString(),
        isMine: true,
      };
      await InboxConversation.updateOne(
        { ownerKey, conversationId: String(conversationId) },
        {
          $push: { messages: sent },
          $set: {
            updatedTime: new Date(),
            ...(cleanText ? { snippet: cleanText } : {}),
          },
        }
      );
    }

    return { ok: true, messageId: lastMsgId };
  } catch (e) {
    return { ok: false, error: e?.message || "Lỗi gửi tin nhắn" };
  }
}

/* ================================================================== *
 *  PHẦN WEBHOOK — nhận tin nhắn PUSH từ Meta
 * ================================================================== */

/** Số tin nhắn tối đa giữ lại trong 1 hội thoại (chống phình DB). */
const MAX_MESSAGES = 800;

function nowIso() {
  return new Date().toISOString();
}

/**
 * Tra conversationId cho 1 PSID.
 *
 * Thứ tự ưu tiên:
 *   1. `conversationId` có sẵn trong payload webhook (Messenger/IG mới).
 *   2. Cache trong `inbox_conversation_map` (đã tra 1 lần trước đó).
 *   3. Gọi Graph API: `/{page-id}/conversations?user_id={PSID}`.
 *   4. Fallback: id tổng hợp `w_{pageId}_{psid}`.
 *
 * @returns {Promise<string>} conversationId
 */
export async function resolveConversationId({
  ownerKey,
  pageId,
  psid,
  fromPayload = "",
}) {
  const pid = String(pageId || "");
  const ps = String(psid || "");
  if (!pid || !ps) return "";

  if (fromPayload) return String(fromPayload);

  await connectDB();

  // 2. Cache
  const cached = await InboxConversationMap.findOne({
    ownerKey,
    pageId: pid,
    psid: ps,
  })
    .select("conversationId")
    .lean();
  if (cached?.conversationId) return String(cached.conversationId);

  // 3. Gọi Graph API
  const pageRow = await InboxPage.findOne({ ownerKey, pageId: pid }).lean();
  const token = pageRow?.pageToken || "";
  if (token) {
    try {
      const data = await graphGet(`${pid}/conversations`, token, {
        user_id: ps,
        fields: "id",
        limit: 5,
      });
      const found = Array.isArray(data?.data) ? data.data[0] : null;
      if (found?.id) {
        const cid = String(found.id);
        await InboxConversationMap.findOneAndUpdate(
          { ownerKey, pageId: pid, psid: ps },
          { $set: { conversationId: cid }, $setOnInsert: { ownerKey, pageId: pid, psid: ps } },
          { upsert: true }
        );
        return cid;
      }
    } catch (e) {
      console.warn("[webhook] Không tra được conversationId qua API:", e?.message);
    }
  }

  // 4. Fallback
  return `w_${pid}_${ps}`;
}

/**
 * Ghi 1 tin nhắn từ webhook vào DB.
 *
 * - Dedupe theo `message.mid` (Meta retry webhook rất nhiều lần).
 * - Upsert hội thoại + push tin nhắn + cập nhật snippet/updatedTime.
 * - Emit sự kiện để đẩy xuống client đang mở SSE.
 *
 * @returns {Promise<{ok:boolean, duplicated?:boolean, conversationId?:string, reason?:string}>}
 */
export async function ingestWebhookMessage({
  ownerKey,
  pageId,
  pageName = "",
  psid,
  message,
  conversationId: convIdFromPayload = "",
}) {
  await connectDB();

  const pid = String(pageId || "");
  const ps = String(psid || "");
  const mid = String(message?.mid || "");
  if (!pid || !ps || !mid) {
    return { ok: false, reason: "Thiếu pageId / psid / mid" };
  }

  const conversationId = await resolveConversationId({
    ownerKey,
    pageId: pid,
    psid: ps,
    fromPayload: convIdFromPayload,
  });
  if (!conversationId) return { ok: false, reason: "Không xác định được conversationId" };

  const existing = await InboxConversation.findOne({
    ownerKey,
    conversationId,
    folder: "inbox",
  }).lean();

  // Dedupe: tin đã có trong DB -> bỏ qua
  if ((existing?.messages || []).some((m) => String(m.id) === mid)) {
    return { ok: true, duplicated: true, conversationId };
  }

  const isEcho = message?.is_echo === true;
  const text = extractWebhookText(message);
  const attachments = extractWebhookAttachments(message);
  const createdTime = message?.timestamp
    ? new Date(Number(message.timestamp) * 1000).toISOString()
    : nowIso();

  // Tin echo = tin do CHÍNH Page gửi -> `sender.id` là Page ID, khách là
  // `recipient.id`. Đánh dấu isMine = true để hiển thị đúng bên (bubble phải).
  const doc = {
    id: mid,
    from: isEcho ? pid : ps,
    fromName: isEcho ? pageName || "Page" : "Khách",
    message: text,
    createdTime,
    isMine: isEcho,
    ...(attachments.length ? { attachments } : {}),
  };

  const participants = Array.isArray(existing?.participants) ? existing.participants : [];
  const hasPsid = participants.some((p) => String(p?.id) === ps);
  // Thêm PSID vào participants nếu chưa có (dùng để resolve người nhận khi reply)
  const nextParticipants = hasPsid
    ? participants
    : [...participants, { id: ps, name: "Khách" }];

  await InboxConversation.findOneAndUpdate(
    { ownerKey, conversationId, folder: "inbox" },
    {
      $set: {
        pageId: pid,
        pageName: pageName || existing?.pageName || "",
        customerName: existing?.customerName || "",
        snippet: text || existing?.snippet || "",
        updatedTime: createdTime,
        // Tin echo không phải tin chưa đọc
        unreadCount: isEcho
          ? Number(existing?.unreadCount) || 0
          : (Number(existing?.unreadCount) || 0) + 1,
        source: "webhook",
        lastSyncedAt: new Date(),
        // Mốc tin khách cuối cùng — dùng tính cửa sổ 24h của Meta cho
        // tiếp thị lại. Tin echo (Page tự gửi) không cập nhật.
        ...(isEcho
          ? {}
          : { lastCustomerMsgAt: new Date(createdTime) }),
      },
      $setOnInsert: {
        ownerKey,
        conversationId,
        folder: "inbox",
        participants: nextParticipants,
        // KHÔNG khai báo `messages` ở đây — `$push messages` sẽ tự tạo
        // mảng nếu chưa có. Khai báo cả hai sẽ gây lỗi MongoDB
        // "Updating the path 'messages' would create a conflict".
        messageCursor: "",
        hasMoreMessages: true,
        tags: [],
      },
      $push: { messages: doc },
    },
    { upsert: true }
  );

  // Cắt bớt tin cũ nếu mảng quá dài (chống phình DB)
  await trimConversationMessages(ownerKey, conversationId);

  // ⭐ Ghi vào bảng `inbox_messages` (1 doc = 1 tin) — nguồn sự thật mới.
  //   - Cho phép Delta API trả tin mới mà KHÔNG cần gọi Meta Graph API.
  //   - Cho phép TTL tự dọn tin cũ (giảm storage ~85%).
  //   Mảng `messages` trong InboxConversation vẫn giữ để tương thích.
  try {
    await InboxMessage.create({
      ownerKey,
      conversationId,
      pageId: pid,
      messageId: mid,
      from: isEcho ? pid : ps,
      fromName: isEcho ? pageName || "Page" : "Khách",
      message: text,
      createdTime: new Date(createdTime),
      isMine: isEcho,
      direction: isEcho ? "echo" : "customer",
      hasAttachment: attachments.length > 0,
      attachments,
    });
  } catch (e) {
    // Trùng mid (webhook retry) -> bỏ qua, không phải lỗi nghiêm trọng.
    if (e?.code !== 11000) {
      console.warn("[inbox] Không ghi được inbox_messages:", e?.message);
    }
  }

  // ⭐ Đặt mốc "đến hạn" cho tiếp thị lại (2 tiếng sau tin khách cuối).
  //   Nhờ index này, cron chỉ query đúng các hội thoại cần gửi thay vì
  //   quét toàn bộ user — khác biệt rất lớn ở quy mô 100k user.
  if (!isEcho) {
    try {
      const { scheduleMarketingFor } = await import("./scheduleService");
      const { getChatbotConfig } = await import("./chatbotService");
      const cfg = await getChatbotConfig(ownerKey, pid);
      const intervalMs =
        Number(cfg.marketingIntervalMs) || 2 * 60 * 60 * 1000;
      await scheduleMarketingFor(ownerKey, conversationId, intervalMs);
    } catch (e) {
      console.warn("[inbox] Không đặt được mốc tiếp thị:", e?.message);
    }
  }

  // Đẩy xuống client đang mở SSE
  emitInboxEvent({
    ownerKey,
    conversationId,
    pageId: pid,
    pageName: pageName || existing?.pageName || "",
    message: doc,
    isEcho,
  });

  return { ok: true, conversationId };
}

/** Giữ tối đa MAX_MESSAGES tin mới nhất trong 1 hội thoại. */
async function trimConversationMessages(ownerKey, conversationId) {
  const doc = await InboxConversation.findOne({
    ownerKey,
    conversationId,
    folder: "inbox",
  })
    .select("messages")
    .lean();
  const msgs = doc?.messages || [];
  if (msgs.length <= MAX_MESSAGES) return;

  const keep = msgs.slice(msgs.length - MAX_MESSAGES);
  await InboxConversation.updateOne(
    { ownerKey, conversationId, folder: "inbox" },
    { $set: { messages: keep } }
  );
}

/** Lấy text hiển thị từ message của Meta. */
function extractWebhookText(msg) {
  if (typeof msg?.text === "string" && msg.text.trim()) return msg.text;
  const atts = Array.isArray(msg?.attachments) ? msg.attachments : [];
  if (atts.length) {
    const first = atts[0] || {};
    const label = first.title || first.name || first.mime_type || "file";
    return `[${first.mime_type || "file"}] ${label}`;
  }
  if (msg?.quick_reply?.payload) return `[quick reply] ${msg.quick_reply.payload}`;
  if (msg?.sticker_id) return "[sticker]";
  return "";
}

/** Lấy attachments để UI hiển thị ảnh/file. */
function extractWebhookAttachments(msg) {
  const atts = Array.isArray(msg?.attachments) ? msg.attachments : [];
  return atts
    .map((a) => ({
      mime_type: a?.mime_type || "",
      title: a?.title || a?.name || "",
      url: a?.url || "",
      image_url: a?.image_url || "",
    }))
    .filter((a) => a.mime_type || a.title || a.url);
}

/**
 * Dịch lỗi Meta thành thông báo tiếng Việt + gợi ý cách khắc phục.
 *
 * Bản thông báo gốc của Meta rất khó hiểu (ví dụ "(#200) User does not have
 * sufficient administrative permission...") và không nói rõ phải làm gì,
 * nên UI chỉ hiện một dòng lỗi vô nghĩa.
 *
 * @param {Error}  e   lỗi do graphPost ném ra (có `e.metaError`)
 * @param {object} opt { pageName } để ghép tên Page vào thông báo
 * @returns {string}
 */
export function explainMetaError(e, opt = {}) {
  const me = e?.metaError || {};
  const code = Number(me.code);
  const sub = Number(me.error_subcode);
  const raw = String(e?.message || "").trim();
  const who = opt.pageName ? `Page "${opt.pageName}"` : "Page";
  const low = raw.toLowerCase();

  // Token bị vô hiệu hoá (đổi mật khẩu, Meta chặn phiên...)
  if (code === 190) {
    return `${who}: token không còn hợp lệ (${raw}). Hãy lấy lại Access Token mới.`;
  }

  // Thiếu quyền quản lý Page (cần cho subscribed_apps)
  if (
    (code === 200 || code === 10) &&
    (low.includes("administrative permission") ||
      low.includes("pages_manage_metadata") ||
      low.includes("manage the object"))
  ) {
    return `${who}: token chưa có quyền quản lý Page (pages_manage_metadata). Cần cấp lại token với scope pages_manage_metadata và quyền truy cập đầy đủ vào Page.`;
  }

  // Phải dùng Page Access Token (không dùng được User Token)
  if (code === 210) {
    return `${who}: cần Page Access Token để đăng ký webhook (đang dùng User Token).`;
  }

  // Phải dùng User Access Token
  if (code === 102) {
    return `${who}: cần User Access Token để đăng ký webhook.`;
  }

  // Rate limit
  if (code === 4 || code === 17 || code === 32 || code === 613) {
    return `${who}: bị Meta giới hạn tần suất gọi API. Vui lòng thử lại sau vài phút.`;
  }

  // Sai tham số / endpoint không hỗ trợ
  if (code === 100 || code === 2 || code === 1) {
    return `${who}: Meta từ chối yêu cầu — ${raw || "kiểm tra lại Page ID và quyền của app"}.`;
  }

  return `${who}: ${raw || "Lỗi không xác định từ Meta"}`;
}

/**
 * Đăng ký webhook ở CẤP APP (POST /{app-id}/subscriptions).
 *
 * Subscribe từng Page (`/{page-id}/subscribed_apps`) là chưa đủ: Meta chỉ
 * gửi event về callback URL khi app đã đăng ký callback trước ở cấp app.
 * Đây là bước hay bị bỏ sót nên webhook "bật" nhưng không nhận được tin.
 *
 * Cần APP ACCESS TOKEN (`{app_id}|{app_secret}`) chứ không phải user token.
 *
 * @returns {Promise<{ok:boolean, error?:string}>}
 */
export async function subscribeAppToWebhook() {
  const appId = String(process.env.FB_APP_ID || "").trim();
  const appSecret = String(process.env.FB_APP_SECRET || "").trim();
  if (!appId || !appSecret) {
    return { ok: false, error: "Thiếu FB_APP_ID/FB_APP_SECRET trong .env" };
  }

  const appToken = appId + "|" + appSecret;
  try {
    await graphPost(appId + "/subscriptions", appToken, {
      object: "page",
      callback_url: webhookCallbackUrl(),
      verify_token: webhookVerifyToken(),
      fields: WEBHOOK_SUBSCRIBED_FIELDS.join(","),
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: explainMetaError(e) };
  }
}

/**
 * Gỡ đăng ký webhook ở cấp app.
 *
 * @returns {Promise<{ok:boolean, error?:string}>}
 */
export async function unsubscribeAppFromWebhook() {
  const appId = String(process.env.FB_APP_ID || "").trim();
  const appSecret = String(process.env.FB_APP_SECRET || "").trim();
  if (!appId || !appSecret) {
    return { ok: false, error: "Thiếu FB_APP_ID/FB_APP_SECRET trong .env" };
  }

  const appToken = appId + "|" + appSecret;
  try {
    // Meta yêu cầu DELETE (không phải POST) và cần callback_url để biết
    // cần gỡ subscription nào.
    const url = new URL(
      `${INBOX_GRAPH_BASE}/${appId}/subscriptions`
    );
    url.searchParams.set("object", "page");
    url.searchParams.set("callback_url", webhookCallbackUrl());
    url.searchParams.set("access_token", appToken);

    const res = await fetch(url.toString(), {
      method: "DELETE",
      headers: baseHeaders(buildCookieHeader(await resolveFbCookies("", appToken))),
      cache: "no-store",
    });
    const data = await res.json().catch(() => ({}));
    if (data?.error) {
      const err = new Error(data.error.message || "Lỗi Meta API");
      err.metaError = data.error;
      throw err;
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: explainMetaError(e) };
  }
}

/**
 * Đọc trạng thái đăng ký webhook ở cấp app.
 *
 * Dùng APP ACCESS TOKEN vì endpoint này không chấp nhận user token
 * (Meta trả #15 "This method must be called with an app access_token").
 *
 * @returns {Promise<{ok:boolean, active:boolean, callbackUrl:string, fields:string[], error?:string}>}
 */
export async function getAppWebhookStatus() {
  const appId = String(process.env.FB_APP_ID || "").trim();
  const appSecret = String(process.env.FB_APP_SECRET || "").trim();
  if (!appId || !appSecret) {
    return {
      ok: false,
      active: false,
      callbackUrl: "",
      fields: [],
      error: "Thiếu FB_APP_ID/FB_APP_SECRET trong .env",
    };
  }

  const appToken = appId + "|" + appSecret;
  try {
    const url = new URL(`${INBOX_GRAPH_BASE}/${appId}/subscriptions`);
    url.searchParams.set("access_token", appToken);
    const res = await fetch(url.toString(), {
      headers: baseHeaders(buildCookieHeader(await resolveFbCookies("", appToken))),
      cache: "no-store",
    });
    const data = await res.json().catch(() => ({}));
    if (data?.error) {
      const err = new Error(data.error.message || "Lỗi Meta API");
      err.metaError = data.error;
      throw err;
    }
    const sub = (data?.data || [])[0] || null;
    return {
      ok: true,
      active: !!sub?.active,
      callbackUrl: sub?.callback_url || "",
      fields: (sub?.fields || []).map((f) => f.name),
      error: "",
    };
  } catch (e) {
    return {
      ok: false,
      active: false,
      callbackUrl: "",
      fields: [],
      error: explainMetaError(e),
    };
  }
}

/**
 * Subscribe 1 Page vào webhook của app.
 *
 * Gọi `POST /{page-id}/subscribed_apps` với danh sách field cần theo dõi.
 * Phải làm cho TỪNG Page — subscribe ở cấp app là chưa đủ.
 *
 * @returns {Promise<{ok:boolean, error?:string}>}
 */
export async function subscribePageToWebhook(pageId, token) {
  const pid = String(pageId || "");
  if (!pid) return { ok: false, error: "Thiếu Page ID" };
  if (!token) return { ok: false, error: "Thiếu Page Access Token" };

  try {
    await graphPost(`${pid}/subscribed_apps`, token, {
      subscribed_fields: WEBHOOK_SUBSCRIBED_FIELDS.join(","),
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: explainMetaError(e) };
  }
}

/** Unsubscribe 1 Page khỏi webhook. */
export async function unsubscribePageFromWebhook(pageId, token) {
  const pid = String(pageId || "");
  if (!pid) return { ok: false, error: "Thiếu Page ID" };
  if (!token) return { ok: false, error: "Thiếu Page Access Token" };
  try {
    await graphPost(`${pid}/subscribed_apps`, token, {});
    return { ok: true };
  } catch (e) {
    return { ok: false, error: explainMetaError(e) };
  }
}

/**
 * Các field webhook đang theo dõi.
 *
 * ⚠️ Meta chỉ gửi event nếu field được subscribe ở CẢ HAI cấp:
 *    - cấp app  : POST /{app-id}/subscriptions      (app access token)
 *    - cấp page : POST /{page-id}/subscribed_apps   (page access token)
 *  Nên danh sách này dùng chung cho cả hai (xem subscribeAppToWebhook
 *  và subscribePageToWebhook).
 *
 * Giải thích từng field:
 *   messages            - khách nhắn tin vào Page (event có `message`)
 *   message_echoes      - tin do CHÍNH Page gửi (event có `message` + is_echo)
 *   message_deliveries  - tin đã giao tới khách (event có `delivery`)
 *   message_reads       - khách đã đọc tin (event có `read`)
 *   message_reactions   - khách react tin (event có `reaction`)
 *   messaging_postbacks - bấm nút / Get Started / menu (event có `postback`)
 *   messaging_referrals - khách đến từ quảng cáo / m.me (event có `referral`)
 *   messaging_handovers - bàn giao hội thoại (event có `handover`)
 *   messaging_optins    - khách đồng ý nhận tin (event có `optin`)
 *   messaging_optouts   - khách từ chối / chặn (event có `optout`)
 *   inbox_labels        - gắn/gỡ nhãn khách (event ở `entry.changes[]`)
 */
export const WEBHOOK_SUBSCRIBED_FIELDS = [
  "messages",
  "message_echoes",
  "message_deliveries",
  "message_reads",
  "message_reactions",
  "messaging_postbacks",
  "messaging_referrals",
  "messaging_handovers",
  "messaging_optins",
  "messaging_optouts",
  "inbox_labels",
];

/**
 * Subscribe/Unsubscribe nhiều Page đã chọn vào webhook.
 *
 * Dùng token trong DB (manual trước, sau đó token tự lấy từ `me/accounts`).
 *
 * @param {object} opts
 * @param {string} opts.ownerKey
 * @param {string} opts.userToken   token user để lấy Page token nếu DB chưa có
 * @param {Array}  opts.pages       [{ id, name }]
 * @param {boolean} opts.unsubscribe
 */
export async function setWebhookSubscription({
  ownerKey,
  userToken = "",
  pages = [],
  unsubscribe = false,
}) {
  await connectDB();

  const ids = pages.map((p) => String(p.id || "")).filter(Boolean);
  if (!ids.length) return { ok: true, results: [], errors: ["Chưa chọn Page nào"] };

  const rows = await InboxPage.find({
    ownerKey,
    pageId: { $in: ids },
  }).lean();
  const rowMap = new Map(rows.map((r) => [String(r.pageId), r]));

  const results = [];
  const errors = [];

  for (const p of pages) {
    const pid = String(p.id || "");
    if (!pid) continue;
    const row = rowMap.get(pid);
    const name = p.name || row?.pageName || pid;

    let token = "";
    try {
      // Ưu tiên token do user dán tay (manual) — token này luôn mới nhất.
      const manual = row?.manualToken ? row?.pageToken || "" : "";
      token = await resolvePageToken(pid, userToken, manual, row?.pageToken || "");
    } catch (e) {
      errors.push(`${name}: ${explainMetaError(e, { pageName: name })}`);
      continue;
    }

    if (!token) {
      errors.push(
        `${name}: chưa có Page Access Token. Bấm "Tải danh sách Page" rồi tick Page này, hoặc dán Page Access Token thủ công.`
      );
      continue;
    }

    const r = unsubscribe
      ? await unsubscribePageFromWebhook(pid, token)
      : await subscribePageToWebhook(pid, token);

    if (r.ok) {
      results.push({ id: pid, name, ok: true });
    } else {
      errors.push(`${name}: ${r.error}`);
    }
  }

  // Gợi ý chung khi nhiều Page cùng lỗi do thiếu quyền.
  const permissionErrors = errors.filter((e) =>
    /pages_manage_metadata|quyền quản lý Page|token không còn hợp lệ/i.test(e)
  );
  if (permissionErrors.length && permissionErrors.length === errors.length) {
    errors.push(
      "💡 Gợi ý: cấp lại Access Token với scope `pages_manage_metadata` và bảo đảm bạn có quyền truy cập đầy đủ (Full Control) vào Page."
    );
  }

  // Kiểm tra app của token có khớp app trong .env không.
  // Đây là nguyên nhân hay gặp nhất: token lấy từ app A (chatboxHKT) nhưng
  // .env trỏ FB_APP_ID của app B (AI ADS CARE) -> Meta chặn mọi thao tác
  // quản lý Page của app B.
  const mismatch = await checkAppMismatch(userToken);
  if (mismatch) errors.push(mismatch);

  return { ok: errors.length === 0, results, errors };
}

/**
 * So app của token đang dùng với `FB_APP_ID` trong .env.
 *
 * @returns {Promise<string>} chuỗi cảnh báo (rỗng nếu khớp / không kiểm tra được)
 */
async function checkAppMismatch(userToken) {
  if (!userToken) return "";
  const envAppId = String(process.env.FB_APP_ID || "").trim();
  if (!envAppId) return "";

  try {
    const info = await graphGet("debug_token", userToken, {
      input_token: userToken,
    }).catch(() => null);
    const tokenAppId = String(info?.data?.app_id || "").trim();
    if (!tokenAppId || tokenAppId === envAppId) return "";

    return (
      `⚠️ Token đang dùng thuộc app ID ${tokenAppId}, nhưng .env đang cấu hình ` +
      `FB_APP_ID=${envAppId}. Phải dùng CÙNG một app thì mới đăng ký webhook được. ` +
      `Hãy lấy lại Access Token từ app ${envAppId} (nút "Lấy token tự động") ` +
      `hoặc sửa FB_APP_ID/FB_APP_SECRET trong .env cho khớp.`
    );
  } catch {
    return "";
  }
}

/**
 * Tìm ownerKey của Page — dùng để map webhook event vào đúng nhân viên.
 *
 * Một Page có thể thuộc nhiều owner (nhiều nhân viên cùng chăm 1 Page)
 * → trả về mảng ownerKey.
 */
export async function findOwnersByPage(pageId) {
  await connectDB();
  const pid = String(pageId || "");
  if (!pid) return [];
  const rows = await InboxPage.find({ pageId: pid })
    .select("ownerKey pageName pageToken")
    .lean();
  return rows.map((r) => ({
    ownerKey: r.ownerKey,
    pageName: r.pageName || "",
    pageToken: r.pageToken || "",
  }));
}

/* ================================================================== *
 *  HANDLER CÁC LOẠI EVENT WEBHOOK MỚI
 *
 *  Meta gửi mỗi loại event với một "hình dạng" khác nhau trong
 *  `entry.messaging[]`. Hàm cũ chỉ xử lý `evt.message` nên mọi event
 *  còn lại bị `continue` vứt đi.
 *
 *  Bảng mapping:
 *    evt.message   -> messages / message_echoes   (đã xử lý ở trên)
 *    evt.delivery  -> message_deliveries
 *    evt.read      -> message_reads
 *    evt.reaction  -> message_reactions
 *    evt.postback  -> messaging_postbacks
 *    evt.referral  -> messaging_referrals
 *    evt.handover  -> messaging_handovers
 *    evt.optin     -> messaging_optins
 *    evt.optout    -> messaging_optouts
 *    entry.changes -> inbox_labels (và feed nếu bật)
 * ================================================================== */

/**
 * Ghi trạng thái giao/đọc của 1 tin Page đã gửi.
 *
 * `message_deliveries` -> evt.delivery.mid
 * `message_reads`      -> evt.read.mid
 */
async function handleDeliveryOrRead({
  ownerKey,
  pageId,
  psid,
  mid,
  delivered = false,
  read = false,
  eventTime = null,
}) {
  await connectDB();
  const messageId = String(mid || "").trim();
  if (!messageId) return false;

  // Tra conversationId từ cache map (không gọi API để giữ webhook nhanh).
  const map = await InboxConversationMap.findOne({ ownerKey, pageId, psid })
    .select("conversationId")
    .lean();

  const set = { pageId, psid, conversationId: map?.conversationId || "" };
  const now = eventTime || new Date();

  // ⚠️ `ownerKey` nằm trong filter nên KHÔNG được đưa vào `$set`/`$setOnInsert`
  // cùng lúc — MongoDB báo "Updating the path 'ownerKey' would create a conflict".
  await InboxMessageStatus.findOneAndUpdate(
    { ownerKey, messageId },
    {
      $set: {
        ...set,
        ...(delivered ? { delivered: true, deliveredAt: now } : {}),
        ...(read ? { read: true, readAt: now } : {}),
      },
      $setOnInsert: { ownerKey, messageId },
    },
    { upsert: true }
  );

  // Đánh dấu trực tiếp trên tin nhắn trong hội thoại để UI hiển thị
  // tick "đã giao"/"đã đọc" mà không cần join bảng riêng.
  if (map?.conversationId) {
    await InboxConversation.updateOne(
      { ownerKey, conversationId: map.conversationId, folder: "inbox" },
      {
        $set: delivered
          ? { lastDeliveredMid: messageId }
          : { lastReadMid: messageId },
      }
    );
  }

  return true;
}

/**
 * Ghi cảm xúc của khách với tin Page đã gửi.
 *
 * Payload: evt.reaction = { mid, action, reaction, emoji }
 *   action = "react" | "unreact"
 */
async function handleReaction({ ownerKey, pageId, psid, reaction }) {
  await connectDB();
  const mid = String(reaction?.mid || "").trim();
  if (!mid) return false;

  const action = String(reaction?.action || "react").trim();
  const emoji = String(reaction?.reaction || reaction?.emoji || "").trim();

  const map = await InboxConversationMap.findOne({ ownerKey, pageId, psid })
    .select("conversationId")
    .lean();

  if (action === "unreact") {
    await InboxMessageReaction.deleteOne({ ownerKey, messageId: mid, psid });
  } else {
    // ⚠️ `ownerKey`/`psid`/`messageId` nằm trong filter -> không được set lại
    // trong `$set` (MongoDB báo "Updating the path ... would create a conflict").
    await InboxMessageReaction.findOneAndUpdate(
      { ownerKey, messageId: mid, psid },
      {
        $set: {
          pageId,
          conversationId: map?.conversationId || "",
          reaction: emoji,
          action,
        },
        $setOnInsert: { ownerKey, messageId: mid, psid },
      },
      { upsert: true }
    );
  }

  return true;
}

/**
 * Ghi postback (bấm nút).
 *
 * Payload: evt.postback = { title, payload }
 */
async function handlePostback({ ownerKey, pageId, psid, postback, conversationId = "" }) {
  await connectDB();
  const payload = String(postback?.payload || "").trim();
  if (!payload) return false;

  const map = await InboxConversationMap.findOne({ ownerKey, pageId, psid })
    .select("conversationId")
    .lean();

  await InboxPostback.create({
    ownerKey,
    pageId,
    conversationId: conversationId || map?.conversationId || "",
    psid,
    title: String(postback?.title || "").slice(0, 200),
    payload: payload.slice(0, 500),
    kind: String(postback?.kind || "postback").slice(0, 50),
  });

  return true;
}

/**
 * Ghi nguồn khách (messaging_referrals).
 *
 * Payload: evt.referral = { source, source_id, ref, source_url, ad_id, ... }
 *   source = "ad" | "post" | "m.me" ...
 *
 * Đây là dữ liệu quan trọng nhất trong nhóm này: biết khách đến từ
 * quảng cáo nào → đo được ROI từng chiến dịch.
 */
async function handleReferral({
  ownerKey,
  pageId,
  psid,
  referral,
  conversationId = "",
}) {
  await connectDB();
  const source = String(referral?.source || "").trim();
  const sourceId = String(
    referral?.source_id || referral?.ad_id || referral?.post_id || ""
  ).trim();

  const map = await InboxConversationMap.findOne({ ownerKey, pageId, psid })
    .select("conversationId")
    .lean();
  const cid = conversationId || map?.conversationId || "";

  await InboxConversationInsight.create({
    ownerKey,
    pageId,
    conversationId: cid,
    psid,
    kind: "referral",
    source,
    sourceId,
    sourceUrl: String(referral?.source_url || "").slice(0, 500),
    refType: String(referral?.ref || "").slice(0, 50),
    headline: String(referral?.headline || "").slice(0, 300),
    body: String(referral?.body || "").slice(0, 300),
    eventTime: new Date(),
  });

  // Ghi nguồn vào hội thoại để UI hiển thị nhanh.
  if (cid) {
    await InboxConversation.updateOne(
      { ownerKey, conversationId: cid, folder: "inbox" },
      {
        $set: {
          referralSource: source,
          referralSourceId: sourceId,
          referralRefType: String(referral?.ref || "").slice(0, 50),
          referralAt: new Date(),
        },
      }
    );
  }

  return true;
}

/**
 * Ghi sự kiện opt-in / opt-out.
 *
 * ⚠️ `messaging_optouts` là thông tin BẮT BUỘC phải xử lý: nếu khách
 * đã từ chối nhận tin mà bạn vẫn gửi → vi phạm chính sách Meta,
 * có thể bị hạn chế app. Hệ thống sẽ từ chối gửi cho khách optedOut.
 *
 * Payload: evt.optin  = { ref, ... }
 *           evt.optout = { type: "messaging" }
 */
async function handleOptEvent({
  ownerKey,
  pageId,
  psid,
  kind,
  payload,
  conversationId = "",
}) {
  await connectDB();
  const map = await InboxConversationMap.findOne({ ownerKey, pageId, psid })
    .select("conversationId")
    .lean();
  const cid = conversationId || map?.conversationId || "";

  // "optout" -> optedIn = false ; "optin" -> optedIn = true
  const optedIn = kind === "optin";

  await InboxConversationInsight.create({
    ownerKey,
    pageId,
    conversationId: cid,
    psid,
    kind,
    action: String(payload?.type || payload?.ref || "").slice(0, 50),
    eventTime: new Date(),
  });

  if (cid) {
    await InboxConversation.updateOne(
      { ownerKey, conversationId: cid, folder: "inbox" },
      { $set: { optedIn, optInUpdatedAt: new Date() } }
    );
  }

  return true;
}

/**
 * Ghi sự kiện bàn giao hội thoại (messaging_handovers).
 *
 * Payload: evt.handover = { target: { type, id }, ... }
 */
async function handleHandover({ ownerKey, pageId, psid, handover, conversationId = "" }) {
  await connectDB();
  const map = await InboxConversationMap.findOne({ ownerKey, pageId, psid })
    .select("conversationId")
    .lean();
  const cid = conversationId || map?.conversationId || "";

  await InboxConversationInsight.create({
    ownerKey,
    pageId,
    conversationId: cid,
    psid,
    kind: "handover",
    action: String(handover?.target?.type || handover?.target?.id || "").slice(0, 100),
    detail: JSON.stringify(handover || {}).slice(0, 1000),
    eventTime: new Date(),
  });

  return true;
}

/**
 * Ghi nhãn khách hàng (inbox_labels).
 *
 * ⚠️ Field này KHÔNG nằm trong `entry.messaging[]` mà nằm ở
 * `entry.changes[]` với shape:
 *   { field: "inbox_labels",
 *     value: { user: { id: PSID }, action: "add"|"remove",
 *              label: { id: LABEL_ID, page_label_name: "VIP" } } }
 */
async function handleInboxLabel({ ownerKey, pageId, change }) {
  await connectDB();
  const value = change?.value || {};
  const psid = String(value?.user?.id || "").trim();
  if (!psid) return false;

  const labelId = String(value?.label?.id || "").trim();
  const labelName = String(value?.label?.page_label_name || "").trim();
  const action = String(value?.action || "").trim();

  const map = await InboxConversationMap.findOne({ ownerKey, pageId, psid })
    .select("conversationId")
    .lean();
  const cid = map?.conversationId || "";

  if (labelId) {
    // ⚠️ `ownerKey`/`pageId`/`psid`/`labelId` nằm trong filter -> không được
    // set lại trong `$set` (MongoDB báo conflict).
    await InboxLabel.findOneAndUpdate(
      { ownerKey, pageId, psid, labelId },
      {
        $set: {
          labelName,
          action,
          conversationId: cid,
        },
        $setOnInsert: { ownerKey, pageId, psid, labelId },
      },
      { upsert: true }
    );
  }

  // Đồng bộ danh sách nhãn vào hội thoại.
  if (cid) {
    const labels = await InboxLabel.find({ ownerKey, pageId, psid })
      .select("labelId labelName")
      .lean();
    await InboxConversation.updateOne(
      { ownerKey, conversationId: cid, folder: "inbox" },
      {
        $set: {
          metaLabels: labels.map((l) => ({ id: l.labelId, name: l.labelName })),
        },
      }
    );
  }

  return true;
}

/**
 * Xử lý các event webhook KHÔNG kèm `evt.message`.
 *
 * Mỗi loại event có 1 key riêng trong `evt`, nên ta dò lần lượt:
 *   evt.delivery / evt.read / evt.reaction / evt.postback /
 *   evt.referral / evt.handover / evt.optin / evt.optout
 *
 * @returns {Promise<boolean>} true nếu event đã được xử lý
 */
async function handleNonMessageEvent({ owners, pageId, evt, result }) {
  const senderId = String(evt?.sender?.id || "");
  const convIdPayload = String(evt?.conversation?.id || "");

  // Xác định loại event và dữ liệu đi kèm.
  let kind = "";
  let payload = null;
  if (evt?.delivery) {
    kind = "message_deliveries";
    payload = evt.delivery;
  } else if (evt?.read) {
    kind = "message_reads";
    payload = evt.read;
  } else if (evt?.reaction) {
    kind = "message_reactions";
    payload = evt.reaction;
  } else if (evt?.postback) {
    kind = "messaging_postbacks";
    payload = evt.postback;
  } else if (evt?.referral) {
    kind = "messaging_referrals";
    payload = evt.referral;
  } else if (evt?.handover) {
    kind = "messaging_handovers";
    payload = evt.handover;
  } else if (evt?.optin) {
    kind = "messaging_optins";
    payload = evt.optin;
  } else if (evt?.optout) {
    kind = "messaging_optouts";
    payload = evt.optout;
  } else {
    return false;
  }

  // PSID: khách là người gửi, trừ handover (không có sender).
  const psid = senderId;

  // Dedupe: 1 event chỉ xử lý 1 lần cho mọi owner.
  // ⚠️ Phải kèm `kind` vào eventId: `message_deliveries` và `message_reads`
  // cùng dùng `mid` của 1 tin, nếu không có `kind` thì event "đã đọc" sẽ bị
  // coi là trùng với event "đã giao" và bị bỏ qua.
  const eventId = String(
    `${pageId}_${kind}_${
      payload?.mid ||
      payload?.payload ||
      payload?.source_id ||
      `${psid}_${evt?.timestamp || ""}`
    }`
  );
  const fresh = await markWebhookEvent(eventId);
  if (!fresh) {
    result.skipped += 1;
    return true;
  }

  const eventTime = evt?.timestamp ? new Date(Number(evt.timestamp) * 1000) : null;

  for (const owner of owners) {
    try {
      const base = {
        ownerKey: owner.ownerKey,
        pageId,
        psid,
        conversationId: convIdPayload,
        eventTime,
      };

      if (kind === "message_deliveries") {
        await handleDeliveryOrRead({ ...base, mid: payload?.mid, delivered: true });
      } else if (kind === "message_reads") {
        await handleDeliveryOrRead({ ...base, mid: payload?.mid, read: true });
      } else if (kind === "message_reactions") {
        await handleReaction({ ...base, reaction: payload });
      } else if (kind === "messaging_postbacks") {
        await handlePostback({ ...base, postback: payload });
      } else if (kind === "messaging_referrals") {
        await handleReferral({ ...base, referral: payload });
      } else if (kind === "messaging_handovers") {
        await handleHandover({ ...base, handover: payload });
      } else if (kind === "messaging_optins") {
        await handleOptEvent({ ...base, kind: "optin", payload });
      } else if (kind === "messaging_optouts") {
        await handleOptEvent({ ...base, kind: "optout", payload });
      }

      result.processed += 1;
    } catch (e) {
      result.errors.push(`${pageId}/${owner.ownerKey} [${kind}]: ${e?.message}`);
    }
  }

  return true;
}

/**
 * Xử lý toàn bộ payload webhook của Meta.
 *
 * @param {object} body payload đã parse JSON
 * @returns {Promise<{ok:boolean, processed:number, skipped:number, errors:string[]}>}
 */
export async function handleWebhookPayload(body) {
  const result = { ok: true, processed: 0, skipped: 0, autoReplied: 0, errors: [] };
  const entries = Array.isArray(body?.entry) ? body.entry : [];

  for (const entry of entries) {
    const pageId = String(entry?.id || "");
    if (!pageId) continue;

    const owners = await findOwnersByPage(pageId);
    if (!owners.length) {
      result.skipped += 1;
      result.errors.push(`Page ${pageId}: chưa có ai theo dõi (chưa lưu vào DB)`);
      continue;
    }

    const messaging = Array.isArray(entry?.messaging) ? entry.messaging : [];
    for (const evt of messaging) {
      // Tin do chính Page gửi (is_echo) -> thường đã lưu lúc bấm GỬI,
      // nhưng vẫn nên ghi để không mất tin gửi từ thiết bị/điện thoại khác.
      const message = evt?.message;

      // --- Các event KHÔNG có `evt.message` ---
      // Handler cũ `if (!message) continue` vứt sạch các event này.
      if (!message) {
        const handled = await handleNonMessageEvent({
          owners,
          pageId,
          evt,
          result,
        });
        if (handled) continue;
        result.skipped += 1;
        continue;
      }

      const eventId = String(message.mid || `${pageId}_${evt.timestamp || ""}`);

      // Dedupe toàn cục: cùng 1 event -> chỉ xử lý 1 lần cho mọi owner
      const fresh = await markWebhookEvent(eventId);
      if (!fresh) {
        result.skipped += 1;
        continue;
      }

      const isEcho = message?.is_echo === true;
      // Tin inbound: sender = khách. Tin echo: sender = Page, recipient = khách.
      const psid = isEcho
        ? String(evt?.recipient?.id || "")
        : String(evt?.sender?.id || "");
      const convIdPayload = String(evt?.conversation?.id || "");

      if (!psid) {
        result.skipped += 1;
        result.errors.push(`${pageId}: thiếu sender.id (${message.mid || "?"})`);
        continue;
      }

      for (const owner of owners) {
        try {
          const r = await ingestWebhookMessage({
            ownerKey: owner.ownerKey,
            pageId,
            pageName: owner.pageName,
            psid,
            message,
            conversationId: convIdPayload,
          });
          if (r.ok && !r.duplicated) result.processed += 1;
          else if (r.duplicated) result.skipped += 1;
          else if (r.reason) result.errors.push(`${pageId}: ${r.reason}`);

          // --- Auto-reply AI (FAST PATH) ---
          // ⚠️ KHÔNG chạy pipeline đồng bộ trong webhook!
          //   Pipeline gồm: gọi LLM (2-8s) + OCR ảnh + gửi tin qua Meta
          //   (1-3s) → tổng có thể > 20s (timeout của Meta).
          //   Khi vượt timeout, Meta RETRY → chạy lại → tốn GẤP ĐÔI LLM +
          //   gửi tin trùng. Ở 100k user đây là lãng phí lớn nhất.
          //
          //   Nay: chỉ enqueue job (<10ms) → worker xử lý nền.
          //   Xem `src/lib/jobQueue.js`.
          if (r.ok && !r.duplicated && !isEcho && r.conversationId) {
            try {
              const { enqueueAutoReply } = await import("./jobQueue");
              const jr = await enqueueAutoReply({
                ownerKey: owner.ownerKey,
                pageId,
                conversationId: r.conversationId,
                msgId: String(message.mid || ""),
              });
              if (jr.ok) result.autoReplied += 1;
              else if (jr.reason && jr.reason !== "duplicate") {
                result.errors.push(
                  `${pageId}/${owner.ownerKey} [auto-reply]: ${jr.reason}`
                );
              }
            } catch (e) {
              result.errors.push(
                `${pageId}/${owner.ownerKey} [auto-reply]: ${e?.message}`
              );
            }
          }
        } catch (e) {
          result.errors.push(`${pageId}/${owner.ownerKey}: ${e?.message}`);
        }
      }
    }

    // --- `entry.changes[]` ---
    // `inbox_labels` (và `feed` nếu sau này bật) KHÔNG nằm trong
    // `entry.messaging[]` mà nằm ở đây, với shape khác hẳn.
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes) {
      const field = String(change?.field || "").trim();
      if (field !== "inbox_labels") {
        result.skipped += 1;
        continue;
      }

      const labelEventId = String(
        `${pageId}_inbox_labels_${change?.value?.user?.id || ""}_` +
          `${change?.value?.label?.id || ""}_${change?.value?.action || ""}`
      );
      const fresh = await markWebhookEvent(labelEventId);
      if (!fresh) {
        result.skipped += 1;
        continue;
      }

      for (const owner of owners) {
        try {
          await handleInboxLabel({
            ownerKey: owner.ownerKey,
            pageId,
            change,
          });
          result.processed += 1;
        } catch (e) {
          result.errors.push(
            `${pageId}/${owner.ownerKey} [inbox_labels]: ${e?.message}`
          );
        }
      }
    }
  }

  return result;
}

/** Ghi 1 dòng log webhook (dùng cho dedupe toàn cục + audit). */
async function markWebhookEvent(eventId) {
  await connectDB();
  try {
    await WebhookEvent.create({ eventId: String(eventId) });
    return true;
  } catch (e) {
    if (e?.code === 11000) return false;
    console.error("[webhook] markWebhookEvent lỗi:", e?.message);
    return true;
  }
}
