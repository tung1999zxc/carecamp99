/**
 * DELTA SERVICE — API chỉ trả phần thay đổi
 * ==================================================================
 *
 * VẤN ĐỀ GIẢI QUYẾT:
 *
 *   Client hiện poll `?mode=conversations` mỗi 5 giây → trả TOÀN BỘ
 *   danh sách hội thoại (~80KB) dù không có gì thay đổi.
 *
 *   Ở 100.000 user:
 *     - Băng thông: 12 lần/phút × 80KB × 100k = ~1,4 TB/tháng
 *     - Vercel invocation: 28,8 triệu/ngày (vượt quota Hobby 100k/ngày)
 *     - MongoDB: 1,2 triệu `find` 300 doc/ngày
 *
 * GIẢI PHÁP:
 *   `?mode=deltas&since=<ISO timestamp>` → chỉ trả conversation có
 *   `updatedTime > since`, kèm LUÔN nội dung tin nhắn mới (đã có sẵn
 *   trong DB do webhook ghi).
 *
 *   → Không cần gọi Meta Graph API ở tầng trình duyệt nữa (giảm 100%
 *     Meta call phía client).
 *   → Payload giảm từ ~80KB xuống ~1-3KB (chỉ phần đổi).
 *
 *   Client vẫn có SSE làm đường tắt (khi có Redis pub/sub).
 */

import { connectDB } from "./db";
import { InboxConversation, InboxMessage } from "./models";

/** Payload tối đa cho 1 lần delta (tránh response quá lớn). */
const MAX_DELTA_CONVS = 200;
/** Số tin nhắn mới tối đa trả về cho 1 hội thoại. */
const MAX_NEW_MESSAGES = 20;

/**
 * Lấy các hội thoại đã thay đổi kể từ mốc thời gian.
 *
 * @param {object} opt
 * @param {string} opt.ownerKey
 * @param {string} opt.folder
 * @param {string} opt.since   ISO timestamp (rỗng = lấy tất cả, giới hạn)
 * @param {number} opt.limit
 * @returns {Promise<{conversations: Array, serverTime: string, hasMore: boolean}>}
 */
export async function listDeltas({
  ownerKey,
  folder = "inbox",
  since = "",
  limit = MAX_DELTA_CONVS,
} = {}) {
  await connectDB();

  const filter = { ownerKey: String(ownerKey || "") };
  if (folder) filter.folder = String(folder).toLowerCase();

  const sinceTs = since ? new Date(since).getTime() : 0;
  if (sinceTs) {
    filter.updatedTime = { $gt: new Date(sinceTs) };
  }

  const max = Math.min(Number(limit) || MAX_DELTA_CONVS, 500);

  let rows = [];
  try {
    rows = await InboxConversation.find(filter)
      .sort({ updatedTime: -1 })
      .limit(max)
      .lean();
  } catch (e) {
    console.warn("[delta] listDeltas lỗi:", e?.message);
    return { conversations: [], serverTime: new Date().toISOString(), hasMore: false };
  }

  // Lấy tin nhắn mới cho các hội thoại trong delta.
  const convIds = rows.map((r) => r.conversationId);
  const newMessages = await loadNewMessages(ownerKey, convIds, sinceTs);

  const conversations = rows.map((r) => ({
    id: r.conversationId,
    folder: r.folder || "inbox",
    pageId: r.pageId,
    pageName: r.pageName,
    customerName: r.customerName,
    snippet: r.snippet,
    updatedTime: r.updatedTime,
    unreadCount: r.unreadCount,
    tags: r.tags || [],
    optedIn: r.optedIn !== false,
    aiDisabled: !!r.aiDisabled,
    language: r.language || "",
    orderDetected: !!r.orderDetected,
    referralSource: r.referralSource || "",
    metaLabels: r.metaLabels || [],
    // ⭐ Tin nhắn mới (từ bảng inbox_messages) — client không cần gọi Meta.
    messages: newMessages.get(String(r.conversationId)) || [],
  }));

  return {
    conversations,
    serverTime: new Date().toISOString(),
    hasMore: rows.length >= max,
  };
}

/**
 * Lấy tin nhắn mới (createdTime > since) cho danh sách hội thoại.
 *
 * @returns {Promise<Map<string, Array>>} conversationId -> messages[]
 */
export async function loadNewMessages(ownerKey, conversationIds, sinceTs = 0) {
  const out = new Map();
  if (!conversationIds?.length) return out;

  await connectDB();
  const filter = {
    ownerKey: String(ownerKey || ""),
    conversationId: { $in: conversationIds.map(String) },
  };
  if (sinceTs) filter.createdTime = { $gt: new Date(sinceTs) };

  try {
    const rows = await InboxMessage.find(filter)
      .sort({ createdTime: 1 })
      .limit(MAX_NEW_MESSAGES * Math.min(conversationIds.length, 20))
      .lean();

    for (const m of rows) {
      const cid = String(m.conversationId);
      if (!out.has(cid)) out.set(cid, []);
      const arr = out.get(cid);
      if (arr.length < MAX_NEW_MESSAGES) {
        arr.push({
          id: m.messageId,
          from: m.from,
          fromName: m.fromName,
          message: m.message,
          createdTime: m.createdTime,
          isMine: !!m.isMine,
        });
      }
    }
  } catch (e) {
    console.warn("[delta] loadNewMessages lỗi:", e?.message);
  }
  return out;
}

/**
 * Đọc N tin nhắn mới nhất của 1 hội thoại (từ bảng inbox_messages).
 *
 * Thay cho `?mode=messages` gọi Meta — dùng cho mở hội thoại lần đầu.
 * Nếu bảng mới chưa có dữ liệu (migrate chưa chạy) → trả null để client
 * fallback sang API cũ.
 */
export async function loadConversationMessagesFromDb(
  ownerKey,
  conversationId,
  limit = 10
) {
  await connectDB();
  try {
    const rows = await InboxMessage.find({
      ownerKey: String(ownerKey || ""),
      conversationId: String(conversationId),
    })
      .sort({ createdTime: -1 })
      .limit(Math.min(Number(limit) || 10, 100))
      .lean();

    if (!rows.length) return null;

    const messages = rows
      .map((m) => ({
        id: m.messageId,
        from: m.from,
        fromName: m.fromName,
        message: m.message,
        createdTime: m.createdTime,
        isMine: !!m.isMine,
      }))
      .reverse();

    return {
      messages,
      // Còn tin cũ hơn không (bảng có đủ lịch sử thì luôn có).
      hasMore: rows.length >= limit,
    };
  } catch (e) {
    console.warn("[delta] loadConversationMessagesFromDb lỗi:", e?.message);
    return null;
  }
}
