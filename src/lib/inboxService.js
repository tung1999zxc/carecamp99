/**
 * Chatbot — Hộp thư gộp các Page (thay thế chrome.storage.local của extension).
 *
 * Mọi dữ liệu người dùng (Page đã chọn, hội thoại, tag, tin nhắn) được lưu
 * vào MongoDB theo `ownerKey` (employeeKey | "global"), nên mỗi nhân viên
 * có dữ liệu riêng và không còn phụ thuộc vào máy/extension.
 */

import { connectDB } from "./db";
import { InboxConversation, InboxPage } from "./models";
import { baseHeaders, buildCookieHeader, resolveFbCookies } from "./metaFetch";

/**
 * Version Graph API cho phần hộp thư Messenger.
 * Mặc định v25.0 — khớp với bản extension đang chạy ổn định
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

async function graphGet(path, token, params = {}) {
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
}

async function graphPost(path, token, body) {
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
  const hit = cacheGet(g.__inboxPageTokenCache, key, PAGE_TOKEN_TTL_MS);
  if (hit) return hit;

  // Lấy token từ me/accounts (có sẵn access_token cho từng Page)
  if (userToken) {
    try {
      const pages = await listUserPages(userToken);
      const found = pages.find((p) => String(p.id) === String(pageId));
      if (found?._accessToken) {
        cacheSet(g.__inboxPageTokenCache, key, found._accessToken);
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

  let rows = await InboxConversation.find(filter)
    .sort({ updatedTime: -1 })
    .limit(300)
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
    // Không trả messages ở list (rất nặng) — client gọi /messages khi mở hội thoại
    messageCount: Array.isArray(r.messages) ? r.messages.length : 0,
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
  return {
    id: r.conversationId,
    folder: r.folder || "inbox",
    pageId: r.pageId,
    pageName: r.pageName,
    customerName: r.customerName,
    snippet: r.snippet,
    updatedTime: r.updatedTime,
    tags: r.tags || [],
    messages: r.messages || [],
    participants: r.participants || [],
    messageCursor: r.messageCursor || "",
    hasMoreMessages: r.hasMoreMessages !== false,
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
