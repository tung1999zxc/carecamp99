/**
 * Auto-reply AI — pipeline xử lý tin nhắn khách hàng.
 *
 * Bê từ extension `dashboard.js`:
 *   - `inboxMaybeAutoReplyAll()`          (dashboard.js:5853) → dispatcher
 *   - `inboxAutoReplyConversation()`      (dashboard.js:6743) → gọi LLM + gửi
 *   - `inboxHandleCustomerAddressOrder()` (dashboard.js:5670) → OCR + tag + Telegram
 *   - `inboxSendAiReply()`                (dashboard.js:5037) → gửi tin
 *   - `inboxDetectAndTagLanguage()`       (dashboard.js:5814) → gắn tag ngôn ngữ
 *
 * Khác biệt so với extension:
 *   - Chạy trên SERVER, kích hoạt từ webhook (realtime) thay vì poll 60s.
 *   - State lưu trong MongoDB nên không mất khi restart.
 *   - Dedupe bằng bảng `chatbot_processed` thay vì Set in-memory.
 */

import { connectDB } from "./db";
import {
  ChatbotProcessed,
  InboxConversation,
  User,
} from "./models";
import { sendTelegram } from "./telegram";
import { getChatbotConfig, logRun } from "./chatbotService";
import { sendViaPageToken } from "./inboxService";
import {
  callLlm,
  extractAddressAndAmount,
  extractPhoneNumber,
  isPriceInquiry,
  aiReplyMentionsPrice,
} from "./llm";
import {
  detectLanguage,
  LANG_TAGS,
  resolveConversationLang,
} from "./languageDetect";

/** Số tin nhắn gần nhất đưa vào context cho LLM. */
const HISTORY_LIMIT = 10;

/**
 * Đánh dấu msgId đã xử lý (idempotent).
 * @returns {Promise<boolean>} true = lần này mới xử lý (được chạy)
 */
async function claimMessage(ownerKey, msgId, meta = {}) {
  await connectDB();
  try {
    await ChatbotProcessed.create({
      ownerKey,
      msgId: String(msgId),
      conversationId: String(meta.conversationId || ""),
      pageId: String(meta.pageId || ""),
      result: String(meta.result || "processing"),
    });
    return true;
  } catch (e) {
    if (e?.code === 11000) return false; // đã xử lý rồi
    console.warn("[autoReply] Không ghi được processed:", e?.message);
    return true; // lỗi DB -> vẫn cho chạy để không bỏ rơi tin nhắn
  }
}

/** Bỏ đánh dấu (để thử lại ở lần sau khi lỗi tạm thời). */
async function releaseMessage(ownerKey, msgId) {
  await connectDB();
  try {
    await ChatbotProcessed.deleteOne({ ownerKey, msgId: String(msgId) });
  } catch {
    /* ignore */
  }
}

/** Gắn tag vào hội thoại (không trùng). */
async function addTags(ownerKey, conversationId, tags = []) {
  if (!tags.length) return;
  await connectDB();
  await InboxConversation.updateOne(
    { ownerKey, conversationId: String(conversationId) },
    { $addToSet: { tags: { $each: tags } } }
  );
}

/**
 * Tìm tin nhắn khách hàng mới nhất trong hội thoại.
 * @returns {object|null}
 */
function lastCustomerMessage(conv) {
  const pageId = String(conv?.pageId || "");
  const msgs = Array.isArray(conv?.messages) ? conv.messages : [];
  const customer = msgs
    .filter((m) => m && !m.isMine && String(m.from || "") !== pageId)
    .sort((a, b) => new Date(a.createdTime || 0) - new Date(b.createdTime || 0));
  return customer.length ? customer[customer.length - 1] : null;
}

/**
 * Bước 1: tự động gắn tag ngôn ngữ + lưu `language`.
 * (Bê `inboxDetectAndTagLanguage`)
 */
export async function detectAndTagLanguage(ownerKey, conv) {
  const last = lastCustomerMessage(conv);
  const text =
    last?.message ||
    conv?.snippet ||
    "";

  // Đã có tag ngôn ngữ → không gắn lại
  const tags = Array.isArray(conv?.tags) ? conv.tags : [];
  const hasLangTag = tags.some((t) => LANG_TAGS[conv.language] === t);

  const detected = detectLanguage(text);
  if (!detected) return conv?.language || "";

  if (conv?.language !== detected) {
    await connectDB();
    await InboxConversation.updateOne(
      { ownerKey, conversationId: String(conv.conversationId) },
      { $set: { language: detected } }
    );
  }

  if (!hasLangTag) {
    await addTags(ownerKey, conv.conversationId, [LANG_TAGS[detected]]);
  }

  return detected;
}

/**
 * Bước 2: phát hiện đơn hàng (địa chỉ + số tiền) → gắn tag + báo Telegram.
 * (Bê `inboxHandleCustomerAddressOrder`)
 *
 * @returns {Promise<{detected:boolean, address?:string, amount?:string}>}
 */
export async function handleCustomerAddressOrder({
  ownerKey,
  conv,
  message,
  config,
}) {
  if (!message) return { detected: false };

  // Đã phát hiện đơn rồi → không gọi LLM lại
  if (conv.orderDetected) {
    return {
      detected: true,
      address: conv.orderAddress || "",
      amount: conv.orderAmount || "",
    };
  }

  const apiKey = config?.apiKey || config?.globalApiKey || "";
  if (!apiKey) return { detected: false };

  const pageId = String(conv.pageId || "");
  const msgs = Array.isArray(conv.messages) ? conv.messages : [];
  const recentTexts = msgs
    .filter((m) => m && !m.isMine && String(m.from || "") !== pageId)
    .map((m) => m.message || "");

  const imageUrls = (message.attachments || [])
    .map((a) => a.image_url || a.url || "")
    .filter(Boolean);

  const extracted = await extractAddressAndAmount({
    text: message.message || "",
    imageUrls,
    recentTexts,
    llm: {
      baseUrl: config.baseUrl,
      apiKey,
      model: config.model,
    },
  });

  if (!extracted.hasAddress) return { detected: false };

  // Lưu thông tin đơn hàng vào hội thoại
  await connectDB();
  await InboxConversation.updateOne(
    { ownerKey, conversationId: String(conv.conversationId) },
    {
      $set: {
        orderDetected: true,
        orderAddress: extracted.address || "",
        orderAmount: extracted.amount || "",
      },
    }
  );

  // Gắn tag "đã mua hàng" → khách sẽ KHÔNG còn nhận tin tiếp thị lại
  await addTags(ownerKey, conv.conversationId, ["đã mua hàng"]);

  // Báo Telegram cho user
  await notifyOrderToTelegram({
    ownerKey,
    conv,
    address: extracted.address || message.message || "Đã gửi thông tin địa chỉ",
    amount: extracted.amount || "Chưa xác định",
    rawMsg: message.message || "[Ảnh / Tệp đính kèm]",
  });

  return {
    detected: true,
    address: extracted.address || "",
    amount: extracted.amount || "",
  };
}

/** Gửi thông báo đơn hàng về Telegram. */
async function notifyOrderToTelegram({
  ownerKey,
  conv,
  address,
  amount,
  rawMsg,
}) {
  try {
    const admins = await User.find({
      active: true,
      $or: [{ role: "admin" }, { employeeKey: ownerKey }],
    }).lean();
    if (!admins.length) return;

    const customerName = conv.customerName || "Khách hàng";
    const pageName = conv.pageName || "Fanpage";
    const text =
      `🛒 <b>ĐƠN HÀNG MỚI (PHÁT HIỆN ĐỊA CHỈ)</b>\n\n` +
      `🏢 <b>Page:</b> ${escapeHtml(pageName)}\n` +
      `👤 <b>Khách hàng:</b> ${escapeHtml(customerName)}\n` +
      `📍 <b>Địa chỉ:</b> ${escapeHtml(address)}\n` +
      `💰 <b>Số tiền:</b> ${escapeHtml(amount)}\n\n` +
      `💬 <b>Tin nhắn:</b> <code>${escapeHtml(rawMsg)}</code>`;

    for (const u of admins) {
      await sendTelegram(u, text).catch(() => {});
    }
  } catch (e) {
    console.warn("[autoReply] Lỗi gửi Telegram:", e?.message);
  }
}

/** Escape HTML cho Telegram. */
function escapeHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Bước 3: tự động trả lời bằng AI.
 * (Bê `inboxAutoReplyConversation`)
 *
 * @returns {Promise<{replied:boolean, reason?:string}>}
 */
export async function autoReplyConversation({ ownerKey, conv, config }) {
  if (!conv) return { replied: false, reason: "no_conversation" };

  // Khách đã opt-out → KHÔNG gửi
  if (conv.optedIn === false) {
    return { replied: false, reason: "opted_out" };
  }

  // AI đã bị tắt cho hội thoại này (khách gửi địa chỉ / SĐT)
  if (conv.aiDisabled) {
    return { replied: false, reason: `ai_disabled:${conv.aiDisabledReason || ""}` };
  }

  const apiKey = config?.apiKey || config?.globalApiKey || "";
  if (!apiKey) return { replied: false, reason: "no_api_key" };

  const last = lastCustomerMessage(conv);
  if (!last) return { replied: false, reason: "no_customer_message" };

  const lastId = String(last.id || "");
  if (!lastId) return { replied: false, reason: "no_msg_id" };

  // Đã trả lời tin này rồi
  if (conv.aiRepliedMsgId === lastId) {
    return { replied: false, reason: "already_replied" };
  }

  const pageId = String(conv.pageId || "");
  const msgs = (Array.isArray(conv.messages) ? conv.messages : [])
    .slice()
    .sort((a, b) => new Date(a.createdTime || 0) - new Date(b.createdTime || 0));

  // Tự tắt AI khi khách gửi địa chỉ
  if (config.autoOffOnAddress) {
    const order = await handleCustomerAddressOrder({
      ownerKey,
      conv,
      message: last,
      config,
    });
    if (order.detected) {
      await connectDB();
      await InboxConversation.updateOne(
        { ownerKey, conversationId: String(conv.conversationId) },
        { $set: { aiDisabled: true, aiDisabledReason: "address" } }
      );
      return { replied: false, reason: "auto_off_address" };
    }
  }

  // Tự tắt AI khi khách gửi số điện thoại
  if (config.autoOffOnPhone) {
    const phone = extractPhoneNumber(last.message || "");
    if (phone) {
      await connectDB();
      await InboxConversation.updateOne(
        { ownerKey, conversationId: String(conv.conversationId) },
        { $set: { aiDisabled: true, aiDisabledReason: "phone" } }
      );
      return { replied: false, reason: "auto_off_phone" };
    }
  }

  // Dựng context hội thoại
  const history = msgs.slice(-HISTORY_LIMIT).map((m) => ({
    role: m.isMine ? "assistant" : "user",
    content:
      m.message || (m.attachments?.length ? "[đã gửi tệp]" : ""),
  }));

  const combinedSystem = [
    config.globalSystem,
    config.system,
    config.replyStyle || config.globalReplyStyle,
  ]
    .filter(Boolean)
    .join("\n\n---\n\n");

  let aiReply = "";
  try {
    aiReply = await callLlm({
      baseUrl: config.baseUrl,
      apiKey,
      model: config.model,
      system: combinedSystem,
      messages: history,
    });
  } catch (e) {
    // Lỗi Nhật Bản / EU — yêu cầu chat trực tiếp trên Meta Suite
    const msg = String(e?.message || "");
    if (
      msg.includes("2018336") ||
      msg.includes("châu Âu và Nhật Bản") ||
      msg.includes("Europe and Japan")
    ) {
      await handleJapanEuRestriction({ ownerKey, conv, last });
      return { replied: true, reason: "japan_eu_restriction" };
    }
    return { replied: false, reason: `llm_error:${e?.message || ""}` };
  }

  if (!aiReply) return { replied: false, reason: "empty_reply" };

  // Ảnh báo giá: luôn gửi khi tin đầu tiên / khách hỏi giá / AI báo giá
  const previousBotMsgs = msgs.filter((m) => m.isMine);
  const isFirstBotReply = previousBotMsgs.length === 0;
  const isCustomerAskingPrice = isPriceInquiry(last.message || "");
  const isAiGivingPrice = aiReplyMentionsPrice(aiReply);
  const priceImages = Array.isArray(config.priceImages) ? config.priceImages : [];
  const shouldAttach =
    (isFirstBotReply || isCustomerAskingPrice || isAiGivingPrice) &&
    priceImages.length > 0;

  const sent = await sendViaPageToken({
    ownerKey,
    conversationId: conv.conversationId,
    text: aiReply,
    images: shouldAttach ? priceImages : [],
  });

  if (!sent.ok) {
    return { replied: false, reason: `send_failed:${sent.error || ""}` };
  }

  // Ghi nhớ đã trả lời
  await connectDB();
  await InboxConversation.updateOne(
    { ownerKey, conversationId: String(conv.conversationId) },
    { $set: { aiRepliedMsgId: lastId } }
  );

  return { replied: true, reason: "", reply: aiReply };
}

/**
 * Xử lý trường hợp luật riêng tư Nhật Bản / EU chặn Bot API.
 * Gắn tag + báo Telegram kèm link Meta Suite.
 */
async function handleJapanEuRestriction({ ownerKey, conv, last }) {
  await addTags(ownerKey, conv.conversationId, ["🇯🇵 Mở Meta Suite"]);

  const pageId = String(conv.pageId || "");
  const metaSuiteUrl =
    `https://business.facebook.com/latest/inbox/messenger?asset_id=${pageId}` +
    `&mailbox_id=${pageId}&selected_item_id=${encodeURIComponent(
      String(conv.conversationId || "")
    )}`;

  try {
    const admins = await User.find({
      active: true,
      $or: [{ role: "admin" }, { employeeKey: ownerKey }],
    }).lean();
    const text =
      `⚠️ <b>[KHÁCH NHẬT BẢN] CẦN CHAT TRÊN META SUITE</b>\n` +
      `👤 <b>Khách:</b> ${escapeHtml(conv.customerName || "")}\n` +
      `📄 <b>Page:</b> ${escapeHtml(conv.pageName || "")}\n` +
      `💬 <b>Khách nhắn:</b> <code>${escapeHtml(last?.message || "")}</code>\n` +
      `💡 <b>Lý do:</b> Luật riêng tư APPI/ePrivacy Nhật Bản chặn Bot API.\n` +
      `🔗 <a href="${metaSuiteUrl}">👉 VÀO CHAT NGAY</a>`;
    for (const u of admins) await sendTelegram(u, text).catch(() => {});
  } catch {
    /* ignore */
  }
}

/**
 * DISPATCHER — xử lý 1 tin nhắn inbound.
 *
 * Đây là hàm được gọi từ webhook. Thực hiện đầy đủ pipeline:
 *   1. Claim msgId (chống xử lý trùng).
 *   2. Lấy config của Page.
 *   3. Gắn tag ngôn ngữ.
 *   4. Phát hiện đơn hàng (OCR) → tag + Telegram.
 *   5. Gọi LLM → gửi trả lời.
 *
 * @param {object} opt
 * @param {string} opt.ownerKey
 * @param {string} opt.pageId
 * @param {string} opt.conversationId
 * @param {string} opt.msgId
 * @returns {Promise<{ok:boolean, reason?:string}>}
 */
export async function dispatchAutoReply({
  ownerKey,
  pageId,
  conversationId,
  msgId,
}) {
  await connectDB();

  const conv = await InboxConversation.findOne({
    ownerKey,
    conversationId: String(conversationId),
  }).lean();
  if (!conv) return { ok: false, reason: "no_conversation" };

  const config = await getChatbotConfig(ownerKey, pageId);

  // Auto-reply không bật cho Page này
  if (!config.enabled) return { ok: false, reason: "disabled" };

  // Khách opt-out → không gọi LLM (tiết kiệm token)
  if (conv.optedIn === false) return { ok: false, reason: "opted_out" };

  // AI đã tắt cho hội thoại này
  if (conv.aiDisabled) return { ok: false, reason: "ai_disabled" };

  // Chống xử lý trùng
  const claimed = await claimMessage(ownerKey, msgId, {
    conversationId,
    pageId,
    result: "processing",
  });
  if (!claimed) return { ok: false, reason: "duplicate" };

  try {
    // Gắn tag ngôn ngữ
    await detectAndTagLanguage(ownerKey, conv);

    // Phát hiện đơn hàng (nếu có ảnh/text địa chỉ)
    const last = lastCustomerMessage(conv);
    if (last) {
      const order = await handleCustomerAddressOrder({
        ownerKey,
        conv,
        message: last,
        config,
      });
      if (order.detected) {
        await connectDB();
        await InboxConversation.updateOne(
          { ownerKey, conversationId: String(conversationId) },
          { $set: { aiDisabled: true, aiDisabledReason: "address" } }
        );
        await logRun({
          ownerKey,
          type: "auto_reply",
          conversationId,
          pageId,
          customerName: conv.customerName,
          status: "skipped",
          reason: "auto_off_address",
        });
        await releaseMessage(ownerKey, msgId);
        return { ok: true, reason: "auto_off_address" };
      }
    }

    // Gọi LLM và gửi
    const result = await autoReplyConversation({ ownerKey, conv, config });

    if (result.replied) {
      await logRun({
        ownerKey,
        type: "auto_reply",
        conversationId,
        pageId,
        customerName: conv.customerName,
        status: "sent",
        reason: "",
        content: result.reply || "",
        language: resolveConversationLang(conv),
      });
      // Giữ dấu "đã xử lý" — tin đã trả lời thành công.
      return { ok: true, reason: "replied" };
    }

    // Lỗi tạm thời (mạng / rate limit) → bỏ dấu để thử lại lần sau
    if (String(result.reason || "").startsWith("llm_error")) {
      await releaseMessage(ownerKey, msgId);
    }

    await logRun({
      ownerKey,
      type: "auto_reply",
      conversationId,
      pageId,
      customerName: conv.customerName,
      status: result.replied ? "sent" : "skipped",
      reason: result.reason || "",
    });

    return { ok: true, reason: result.reason || "" };
  } catch (e) {
    console.error("[autoReply] Lỗi pipeline:", e?.message);
    await releaseMessage(ownerKey, msgId);
    await logRun({
      ownerKey,
      type: "auto_reply",
      conversationId,
      pageId,
      customerName: conv.customerName,
      status: "error",
      reason: e?.message || "",
    });
    return { ok: false, reason: e?.message || "error" };
  }
}
