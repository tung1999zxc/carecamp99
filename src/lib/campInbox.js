/**
 * CAMP INBOX — đếm hội thoại Inbox THẬT theo tag [N1] (giống extension).
 *
 * Extension đếm hội thoại Inbox thật (theo tag [N1] trong tên nhóm, chỉ
 * trong ngày) thay vì dùng `messaging_conversation_started` của Meta.
 *
 * Ở đây dữ liệu nằm trong MongoDB (`inbox_conversations`) nên ta dựng
 * 1 index tag → Set(conversationId) trong RAM (TTL 60s), đọc từ DB 1 lần
 * rồi tra cứu O(1) cho mọi nhóm.
 *
 * ⭐ CHỈ tính tin nhắn HÔM NAY (đồng hồ local) — đúng logic extension.
 */

import { connectDB } from "./db";
import { InboxConversation } from "./models";
import { extractTag } from "./campCore";

const INBOX_INDEX_TTL_MS = 60_000;

const g = globalThis;
if (!g.__campInboxIndex) g.__campInboxIndex = null;
if (!g.__campInboxList) g.__campInboxList = [];

const TAG_RE = /\[([A-Za-z0-9_\-]+)\]/g;

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

/**
 * Dựng index tag từ danh sách hội thoại inbox.
 * @returns {Map<string, Set<string>>} tag -> Set(conversationId)
 */
export function buildInboxTagIndex(conversations) {
  const index = new Map();
  const today = startOfToday();

  for (const conv of conversations || []) {
    if (!conv?.conversationId) continue;
    const convId = String(conv.conversationId);
    const messages = Array.isArray(conv.messages) ? conv.messages : [];
    for (const msg of messages) {
      const msgTime = msg?.createdTime ? new Date(msg.createdTime) : null;
      // Chỉ tính tin nhắn HÔM NAY.
      if (!msgTime || Number.isNaN(msgTime.getTime()) || msgTime < today) continue;
      const msgText = String(msg?.message || "").toUpperCase();
      const haystacks = [msgText];
      for (const hay of haystacks) {
        if (!hay) continue;
        TAG_RE.lastIndex = 0;
        let m;
        while ((m = TAG_RE.exec(hay)) !== null) {
          const tag = m[1].trim().toUpperCase();
          if (!tag) continue;
          let set = index.get(tag);
          if (!set) {
            set = new Set();
            index.set(tag, set);
          }
          set.add(convId);
        }
      }
    }
  }
  return index;
}

/**
 * Lấy index tag của inbox (đọc DB 1 lần, cache RAM 60s).
 * @param {string} ownerKey
 * @param {boolean} force bỏ qua TTL
 */
export async function getInboxTagIndex(ownerKey, force = false) {
  const fresh =
    g.__campInboxIndex &&
    !force &&
    Date.now() - (g.__campInboxIndex.at || 0) < INBOX_INDEX_TTL_MS &&
    g.__campInboxIndex.ownerKey === ownerKey;
  if (fresh) return g.__campInboxIndex.index;

  await connectDB();
  // Chỉ lấy hội thoại có tin nhắn trong hộp thư "inbox".
  const rows = await InboxConversation.find({
    ownerKey,
    folder: "inbox",
  })
    .select("conversationId messages")
    .limit(500)
    .lean();

  const index = buildInboxTagIndex(rows);
  g.__campInboxIndex = { at: Date.now(), ownerKey, index };
  g.__campInboxList = rows;
  return index;
}

/** Xoá cache index (gọi khi cache inbox trong DB bị thay đổi). */
export function invalidateInboxTagIndex() {
  g.__campInboxIndex = null;
  g.__campInboxList = [];
}

/**
 * Đếm hội thoại Inbox khớp tag trong tên nhóm.
 *
 * @param {string} adsetName
 * @param {Map<string, Set<string>>|null} preloaded index dùng chung cho cả vòng quét
 * @returns {number|null} số hội thoại, hoặc null nếu KHÔNG xác định được
 *   (nhóm không có tag [N1] → không thể đo; cache inbox chưa sẵn sàng → null)
 */
export function countInboxConversationsByTag(adsetName, preloaded) {
  try {
    const tag = extractTag(adsetName);
    // Không có tag → KHÔNG xác định được KQ theo kênh Inbox.
    if (!tag) return null;
    if (!preloaded) return null;
    const set = preloaded.get(tag);
    // Index đã quét TOÀN BỘ tin nhắn hôm nay → không có tag ⇒ chắc chắn 0.
    return set ? set.size : 0;
  } catch {
    return null;
  }
}
