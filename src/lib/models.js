import mongoose from "mongoose";

const { Schema } = mongoose;

/* ------------------------------------------------------------------ *
 *  USER (tài khoản đăng nhập) — mỗi user có 1 bản cấu hình Telegram riêng
 * ------------------------------------------------------------------ */
const UserSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    name: { type: String, required: true, trim: true },
    role: { type: String, enum: ["admin", "mkt"], default: "mkt" },
    // Cấu hình Telegram riêng của từng người dùng
    telegramBotToken: { type: String, default: "" },
    telegramChatId: { type: String, default: "" },
    // Liên kết tới bản ghi nhân viên trong careCampEmployees
    employeeKey: { type: String, default: "" },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

/* ------------------------------------------------------------------ *
 *  careCampEmployees — nhân viên MKT + token + ID tài khoản QC của họ
 * ------------------------------------------------------------------ */
const EmployeeSchema = new Schema(
  {
    employeeKey: { type: String, required: true, unique: true }, // email hoặc username
    name: { type: String, required: true },
    accessToken: { type: String, default: "" },
    accountIds: { type: [String], default: [] }, // dạng act_xxx
    note: { type: String, default: "" },
    lastSyncAt: { type: Date, default: null },
  },
  { timestamps: true }
);

/* ------------------------------------------------------------------ *
 *  camp_settings — cấu hình auto-pause (chung hoặc riêng theo ownerKey)
 * ------------------------------------------------------------------ */
const CampSettingsSchema = new Schema(
  {
    ownerKey: { type: String, required: true, unique: true }, // employeeKey | "global"
    maxSpend: { type: Number, default: 10000 }, // ngưỡng tiêu
    maxPrice: { type: Number, default: 12000 }, // ngưỡng giá/KQ (CPR|CPL|CPC)
    maxCpm: { type: Number, default: 50000 }, // ngưỡng CPM
    maxCpc: { type: Number, default: 800 }, // ngưỡng CPC (chỉ dùng ở chế độ "Kết hợp CPC")
    useCpl: { type: Boolean, default: false },
    useCpc: { type: Boolean, default: false },
    // ⭐ Chế độ "Kết hợp CPC" (giống extension): CPC là điều kiện RIÊNG so với
    //   maxCpc → tắt nhóm khi đồng thời: tiêu > maxSpend VÀ giá > maxPrice
    //   VÀ CPC > maxCpc VÀ CPM > maxCpm (4 điều kiện).
    useCpcCombo: { type: Boolean, default: false },
    // ⭐ Chế độ "Kết hợp CPM": MẶC ĐỊNH KHÔNG xét CPM khi tắt nhóm.
    //   - Tắt (mặc định):  tiêu > maxSpend VÀ giá > maxPrice
    //                      (+ CPC > maxCpc nếu bật "Kết hợp CPC")
    //   - Kết hợp CPM:    thêm điều kiện CPM > maxCpm
    //   Bật cờ này → CPM trở thành điều kiện BẮT BUỘC khi tắt nhóm.
    useCpmCombo: { type: Boolean, default: false },
    pauseCampaignToo: { type: Boolean, default: false },
    isRunning: { type: Boolean, default: false },
    adsetIds: { type: [String], default: [] }, // nhóm đang được giám sát
    monitored: { type: Array, default: [] }, // cấu hình riêng từng nhóm đang giám sát
    // Nhóm đã bị hệ thống tắt tự động — chờ FB cập nhật lại chỉ số,
    // nếu vẫn nằm trong ngưỡng cho phép thì bật lại.
    autoPaused: { type: Array, default: [] },
    // Số KQ lần quét trước — TÁCH THEO KÊNH SỐ (giống extension).
    //   prevInbox   : số hội thoại Inbox thật (chế độ CPL)
    //   prevMessages : số "Tin nhắn" của Meta insights (chế độ CPR/mặc định)
    //   prevClick   : số Click Link (chế độ CPC)
    // Tách riêng để đổi chế độ (CPR ↔ CPL ↔ CPC) không sinh "diff oan".
    prevInbox: { type: Schema.Types.Mixed, default: {} },
    prevMessages: { type: Schema.Types.Mixed, default: {} },
    prevClick: { type: Schema.Types.Mixed, default: {} },
    prevResults: { type: Schema.Types.Mixed, default: {} }, // LEGACY — chỉ dùng để migrate 1 lần
    prevMigrated: { type: Boolean, default: false }, // đã migrate prevResults → kênh số chưa
    // ⭐ Khoá chống nâng 2 lần (dùng chung cron + tab trình duyệt).
    //   Key = `${channel}:${adsetId}`, value = { ts: Date }
    raiseLocks: { type: Schema.Types.Mixed, default: {} },
    // ⭐ Khoá ngày của cơ chế "sang ngày mới" (reset mốc so sánh + đưa
    //   ngưỡng riêng về ngưỡng chung + xoá danh sách đã tắt tự động của hôm qua).
    dayKey: { type: String, default: "" }, // YYYY-MM-DD
    lastRunAt: { type: Date, default: null },
    // Lần đọc Graph gần nhất và snapshot nhóm, theo accountId.
    // Dùng để cron và tab trình duyệt không gọi trùng Meta.
    metaReads: { type: Schema.Types.Mixed, default: {} },
    adsetSnapshot: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true }
);

/* ------------------------------------------------------------------ *
 *  camp_adset_configs — ngưỡng riêng từng nhóm + số KQ lần trước
 * ------------------------------------------------------------------ */
const AdsetConfigSchema = new Schema(
  {
    ownerKey: { type: String, required: true },
    adsetId: { type: String, required: true },
    adsetName: { type: String, default: "" },
    accountId: { type: String, default: "" },
    maxSpend: { type: Number, default: 0 },
    maxPrice: { type: Number, default: 0 },
    maxCpm: { type: Number, default: 0 },
    maxCpc: { type: Number, default: 0 },
    prevResults: { type: Number, default: 0 },
    // ⭐ Cờ "user đã tự đặt ngưỡng riêng" — cơ chế "lan ngưỡng chung" sẽ
    //   KHÔNG ghi đè maxPrice/maxCpm/maxCpc của nhóm này.
    //   maxSpend KHÔNG tính vào cờ này (hệ thống tự nâng theo số KQ mới).
    __custom: { type: Boolean, default: false },
    // Ngày đã reset về ngưỡng chung (idempotent khi sang ngày mới).
    __day: { type: String, default: "" },
    updatedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);
AdsetConfigSchema.index({ ownerKey: 1, adsetId: 1 }, { unique: true });

/* ------------------------------------------------------------------ *
 *  camp_logs — nhật ký tự động tắt / nâng ngưỡng / thao tác tay
 * ------------------------------------------------------------------ */
const CampLogSchema = new Schema(
  {
    ownerKey: { type: String, required: true },
    employeeName: { type: String, default: "" },
    type: {
      type: String,
      enum: [
        "auto_pause",
        "raise_threshold",
        "manual_pause",
        "manual_resume",
        "auto_enable",
        "quick_create",
        "info",
        "error",
        "removed",
      ],
      required: true,
    },
    adsetId: { type: String, default: "" },
    adsetName: { type: String, default: "" },
    campaignName: { type: String, default: "" },
    accountId: { type: String, default: "" },
    message: { type: String, default: "" },
    meta: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true }
);
CampLogSchema.index({ ownerKey: 1, createdAt: -1 });

/* ------------------------------------------------------------------ *
 *  camp_daily_stats — snapshot mỗi nhóm mỗi ngày (phục vụ Báo cáo)
 * ------------------------------------------------------------------ */
const DailyStatSchema = new Schema(
  {
    ownerKey: { type: String, required: true },
    employeeName: { type: String, default: "" },
    date: { type: String, required: true }, // YYYY-MM-DD
    accountId: { type: String, default: "" },
    accountName: { type: String, default: "" },
    adsetId: { type: String, required: true },
    adsetName: { type: String, default: "" },
    campaignName: { type: String, default: "" },
    spend: { type: Number, default: 0 },
    results: { type: Number, default: 0 },
    pricePerResult: { type: Number, default: 0 },
    cpm: { type: Number, default: 0 },
    cpc: { type: Number, default: 0 },
    clicks: { type: Number, default: 0 },
    status: { type: String, default: "ACTIVE" },
    startedAt: { type: Date, default: null },
    endedAt: { type: Date, default: null },
  },
  { timestamps: true }
);
DailyStatSchema.index({ ownerKey: 1, date: 1, adsetId: 1 }, { unique: true });

/* ------------------------------------------------------------------ *
 *  inbox_pages — các Page mà người dùng đã chọn quản lý hộp thư
 *  (thay cho chrome.storage.local của extension)
 * ------------------------------------------------------------------ */
const InboxPageSchema = new Schema(
  {
    ownerKey: { type: String, required: true },
    pageId: { type: String, required: true },
    pageName: { type: String, default: "" },
    // Token riêng của Page (nếu người dùng dán tay) — lưu để gửi tin nhắn
    pageToken: { type: String, default: "" },
    // true = token do user dán tay (ưu tiên cao nhất, không bị ghi đè)
    manualToken: { type: Boolean, default: false },
    selected: { type: Boolean, default: true },
    lastSyncAt: { type: Date, default: null },
  },
  { timestamps: true }
);
InboxPageSchema.index({ ownerKey: 1, pageId: 1 }, { unique: true });

/* ------------------------------------------------------------------ *
 *  inbox_conversations — hội thoại gộp từ nhiều Page + tag + tin nhắn
 * ------------------------------------------------------------------ */
const InboxConversationSchema = new Schema(
  {
    ownerKey: { type: String, required: true },
    conversationId: { type: String, required: true }, // id hội thoại của Meta
    folder: { type: String, default: "inbox" }, // inbox | other
    pageId: { type: String, default: "" },
    pageName: { type: String, default: "" },
    customerName: { type: String, default: "" },
    snippet: { type: String, default: "" },
    updatedTime: { type: Date, default: null },
    unreadCount: { type: Number, default: 0 },
    tags: { type: [String], default: [] },
    messages: { type: Array, default: [] }, // [{ id, from, fromName, message, createdTime, isMine }]
    // [{ id, name }] — dùng làm fallback để xác định người nhận khi chưa có tin nhắn
    participants: { type: Array, default: [] },
    // Cursor của Meta để tải tiếp 10 tin nhắn cũ hơn (lazy-load khi lướt lên)
    messageCursor: { type: String, default: "" },
    // Còn tin nhắn cũ hơn để tải không
    hasMoreMessages: { type: Boolean, default: true },
    lastSyncedAt: { type: Date, default: null },
    // Nguồn tạo hội thoại: "pull" (đồng bộ qua Graph API) | "webhook" (push)
    source: { type: String, default: "pull" },
    // --- Trạng thái quyền gửi tin (cập nhật từ messaging_optins/optouts) ---
    // true = khách đã đồng ý nhận tin; false = khách đã từ chối/chặn.
    // Rất quan trọng: KHÔNG được gửi tin cho khách đã opt-out.
    optedIn: { type: Boolean, default: true },
    optInUpdatedAt: { type: Date, default: null },
    // --- Nguồn khách (cập nhật từ messaging_referrals) ---
    // "ad" | "post" | "m.me" ... — biết khách đến từ quảng cáo nào.
    referralSource: { type: String, default: "" },
    referralSourceId: { type: String, default: "" },
    referralRefType: { type: String, default: "" },
    referralAt: { type: Date, default: null },
    // --- Nhãn khách hàng (cập nhật từ inbox_labels) ---
    metaLabels: { type: Array, default: [] }, // [{ id, name }]
    // Tin nhắn mới nhất đã giao / đã đọc (cập nhật từ message_deliveries
    // và message_reads) — dùng để UI hiển thị tick xanh.
    lastDeliveredMid: { type: String, default: "" },
    lastReadMid: { type: String, default: "" },
    // --- Trạng thái Auto-reply AI ---
    // true = đã tự tắt AI cho hội thoại này (khách gửi địa chỉ / SĐT
    // -> nhân viên thật phải xử lý tay). Người dùng có thể bật lại tay.
    aiDisabled: { type: Boolean, default: false },
    aiDisabledReason: { type: String, default: "" },
    // msgId cuối cùng AI đã trả lời (chống trả lời trùng)
    aiRepliedMsgId: { type: String, default: "" },
    // Ngôn ngữ tự nhận diện: vi | ja | en | ko | th | id | ms
    language: { type: String, default: "" },
    // Mốc thời gian tin khách cuối cùng — dùng tính cửa sổ 24h của Meta
    lastCustomerMsgAt: { type: Date, default: null },
    // Thông tin đơn hàng phát hiện tự động (OCR ảnh / rule-based)
    orderDetected: { type: Boolean, default: false },
    orderAddress: { type: String, default: "" },
    orderAmount: { type: String, default: "" },
    // --- Mốc "đến hạn" cho cron (thay vì quét toàn bộ user) ---
    // Mốc gửi tiếp thị tới hạn cho hội thoại này. Cron query đúng index
    // này → ở 100k user, chi phí = số hội thoại THỰC SỰ cần gửi.
    nextMarketingAt: { type: Date, default: null },
    // Số tin đã gửi tiếp thị trong cửa sổ 24h (đếm nhanh, không cần đọc log)
    marketingSent24h: { type: Number, default: 0 },
    marketingSentDay: { type: String, default: "" }, // YYYY-MM-DD
    // Số tin trong mảng `messages` đã đồng bộ sang bảng inbox_messages
    // (dùng cho migrate 1 lần, không bắt buộc)
    messagesMigrated: { type: Boolean, default: false },
  },
  { timestamps: true }
);
InboxConversationSchema.index(
  { ownerKey: 1, conversationId: 1, folder: 1 },
  { unique: true }
);
InboxConversationSchema.index({ ownerKey: 1, updatedTime: -1 });
// ⭐ Index due-date cho cron tiếp thị (chỉ query đúng cái đến hạn).
//   Dùng cặp (ownerKey, nextMarketingAt) vì query luôn lọc theo owner
//   TRƯỚC khi lọc theo mốc đến hạn (equality + range → index tối ưu).
InboxConversationSchema.index({ nextMarketingAt: 1 });
InboxConversationSchema.index({ ownerKey: 1, nextMarketingAt: 1 });

/* ------------------------------------------------------------------ *
 *  inbox_conversation_map — cache ánh xạ Page + PSID -> conversationId
 *  Webhook Messenger không luôn gửi kèm conversation.id, nên cần tra
 *  1 lần qua Graph API rồi cache lại để lần sau khỏi gọi API.
 * ------------------------------------------------------------------ */
const InboxConversationMapSchema = new Schema(
  {
    ownerKey: { type: String, required: true },
    pageId: { type: String, required: true },
    psid: { type: String, required: true },
    conversationId: { type: String, required: true },
    updatedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);
InboxConversationMapSchema.index(
  { ownerKey: 1, pageId: 1, psid: 1 },
  { unique: true }
);

/* ------------------------------------------------------------------ *
 *  webhook_events — nhật ký event webhook đã xử lý (dedupe + audit)
 * ------------------------------------------------------------------ */
const WebhookEventSchema = new Schema(
  {
    eventId: { type: String, required: true }, // mid / postback id
    ownerKey: { type: String, default: "" },
    pageId: { type: String, default: "" },
    type: { type: String, default: "" }, // message | postback | echo
    createdAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);
WebhookEventSchema.index({ eventId: 1 }, { unique: true });
WebhookEventSchema.index({ createdAt: -1 });
// TTL: log webhook tự xoá sau 30 ngày (giữ đủ để audit, không phình DB).
WebhookEventSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: 60 * 60 * 24 * 30 }
);

/* ------------------------------------------------------------------ *
 *  inbox_message_status — trạng thái tin nhắn đã gửi: đã giao / đã đọc
 *
 *  Bảng này tra theo `messageId` (mid) chứ không theo conversationId vì
 *  mỗi tin có 1 trạng thái riêng (khách có thể đọc tin này nhưng chưa
 *  đọc tin sau). Lưu kèm PSID để tra nhanh theo khách.
 * ------------------------------------------------------------------ */
const InboxMessageStatusSchema = new Schema(
  {
    ownerKey: { type: String, required: true },
    pageId: { type: String, default: "" },
    messageId: { type: String, required: true }, // mid của tin do Page gửi
    conversationId: { type: String, default: "" },
    psid: { type: String, default: "" }, // khách nhận tin
    delivered: { type: Boolean, default: false },
    deliveredAt: { type: Date, default: null },
    read: { type: Boolean, default: false },
    readAt: { type: Date, default: null },
  },
  { timestamps: true }
);
InboxMessageStatusSchema.index(
  { ownerKey: 1, messageId: 1 },
  { unique: true }
);
InboxMessageStatusSchema.index({ ownerKey: 1, psid: 1 });

/* ------------------------------------------------------------------ *
 *  inbox_message_reactions — cảm xúc của khách với tin Page gửi
 * ------------------------------------------------------------------ */
const InboxMessageReactionSchema = new Schema(
  {
    ownerKey: { type: String, required: true },
    pageId: { type: String, default: "" },
    messageId: { type: String, required: true }, // mid của tin bị react
    conversationId: { type: String, default: "" },
    psid: { type: String, default: "" },
    reaction: { type: String, default: "" }, // emoji: 😀 ❤️ ...
    action: { type: String, default: "" }, // react | unreact
  },
  { timestamps: true }
);
InboxMessageReactionSchema.index(
  { ownerKey: 1, messageId: 1, psid: 1 },
  { unique: true }
);

/* ------------------------------------------------------------------ *
 *  inbox_conversation_insights — dữ liệu vòng đời khách hàng
 *
 *  Gom 4 loại sự kiện vào 1 bảng vì chúng đều gắn với 1 hội thoại:
 *    - referral : khách đến từ quảng cáo / m.me (nguồn khách)
 *    - optin    : khách đồng ý nhận tin
 *    - optout   : khách từ chối / chặn (bắt buộc dừng gửi)
 *    - handover : bàn giao hội thoại sang nhân viên thật
 * ------------------------------------------------------------------ */
const InboxConversationInsightSchema = new Schema(
  {
    ownerKey: { type: String, required: true },
    pageId: { type: String, default: "" },
    conversationId: { type: String, default: "" },
    psid: { type: String, default: "" },
    kind: { type: String, required: true }, // referral | optin | optout | handover
    // referral
    source: { type: String, default: "" }, // ad | post | m.me ...
    sourceId: { type: String, default: "" }, // ad_id / post_id
    sourceUrl: { type: String, default: "" },
    refType: { type: String, default: "" }, // ADS | RESELLER ...
    headline: { type: String, default: "" },
    body: { type: String, default: "" },
    // optin / optout / handover
    action: { type: String, default: "" }, // add | remove | ...
    detail: { type: String, default: "" },
    eventTime: { type: Date, default: null },
  },
  { timestamps: true }
);
InboxConversationInsightSchema.index(
  { ownerKey: 1, kind: 1, psid: 1, eventTime: -1 }
);
InboxConversationInsightSchema.index({ ownerKey: 1, conversationId: 1 });

/* ------------------------------------------------------------------ *
 *  inbox_labels — nhãn khách hàng trong hộp thư Meta (Custom Labels)
 *
 *  Meta gửi event khi gắn/gỡ nhãn cho 1 PSID. Đồng bộ 2 chiều:
 *  nhãn trong hệ thống này  <->  nhãn trong Meta Page Inbox.
 * ------------------------------------------------------------------ */
const InboxLabelSchema = new Schema(
  {
    ownerKey: { type: String, required: true },
    pageId: { type: String, default: "" },
    psid: { type: String, required: true },
    conversationId: { type: String, default: "" },
    labelId: { type: String, required: true }, // ID nhãn phía Meta
    labelName: { type: String, default: "" }, // page_label_name
    action: { type: String, default: "" }, // add | remove
  },
  { timestamps: true }
);
InboxLabelSchema.index(
  { ownerKey: 1, pageId: 1, psid: 1, labelId: 1 },
  { unique: true }
);

/* ------------------------------------------------------------------ *
 *  inbox_postbacks — sự kiện người dùng bấm nút (postback)
 *
 *  Gồm: nút Get Started, nút trong template, persistent menu,
 *  quick reply, và phản hồi nút feedback.
 * ------------------------------------------------------------------ */
const InboxPostbackSchema = new Schema(
  {
    ownerKey: { type: String, required: true },
    pageId: { type: String, default: "" },
    conversationId: { type: String, default: "" },
    psid: { type: String, default: "" },
    title: { type: String, default: "" },
    payload: { type: String, required: true },
    // Loại postback để phân biệt nguồn gửi sự kiện
    kind: { type: String, default: "" }, // quick_reply | postback | ...
  },
  { timestamps: true }
);
InboxPostbackSchema.index({ ownerKey: 1, payload: 1, createdAt: -1 });

/* ------------------------------------------------------------------ *
 *  fb_tokens — nhiều token Facebook trên một người (nhiều nick / BM)
 * ------------------------------------------------------------------ */
const FbTokenSchema = new Schema(
  {
    ownerKey: { type: String, required: true },
    label: { type: String, default: "Token" },
    accessToken: { type: String, required: true },
    fbUserId: { type: String, default: "" },
    fbUserName: { type: String, default: "" },
    isPrimary: { type: Boolean, default: false },
    lastError: { type: String, default: "" },
    warning: { type: String, default: "" },
    lastSyncAt: { type: Date, default: null },
    // Cookie phiên Facebook (c_user, xs, datr) — dùng để gọi Graph API
    // kèm header Cookie (cần cho token app1 EAAB…).
    fbCookies: { type: String, default: "" },
    fbCookieAt: { type: Date, default: null },
  },
  { timestamps: true }
);
FbTokenSchema.index({ ownerKey: 1, accessToken: 1 }, { unique: true });

/* ------------------------------------------------------------------ *
 *  ad_groups — nhóm tài khoản theo mục đích (Mess khách A, Backup...)
 * ------------------------------------------------------------------ */
const AdGroupSchema = new Schema(
  {
    ownerKey: { type: String, required: true },
    name: { type: String, required: true },
    note: { type: String, default: "" },
  },
  { timestamps: true }
);
AdGroupSchema.index({ ownerKey: 1, name: 1 }, { unique: true });

/* ------------------------------------------------------------------ *
 *  ad_account_profiles — metadata + snapshot sức khỏe từng TKQC
 * ------------------------------------------------------------------ */
const AdAccountProfileSchema = new Schema(
  {
    ownerKey: { type: String, required: true },
    accountId: { type: String, required: true },
    tokenId: { type: String, default: "" },
    fbName: { type: String, default: "" },
    nickname: { type: String, default: "" },
    note: { type: String, default: "" },
    assigneeKey: { type: String, default: "" },
    assigneeName: { type: String, default: "" },
    groupId: { type: String, default: "" },
    bmId: { type: String, default: "" },
    bmName: { type: String, default: "" },
    relation: { type: String, default: "" }, // owned | client | direct
    currency: { type: String, default: "" },
    timezoneName: { type: String, default: "" },
    accountStatus: { type: Number, default: null },
    disableReason: { type: Number, default: null },
    balance: { type: Number, default: null },
    spendCap: { type: Number, default: null },
    amountSpent: { type: Number, default: null },
    spentToday: { type: Number, default: null },
    isPrepay: { type: Boolean, default: false },
    tasks: { type: [String], default: [] },
    missing: { type: Boolean, default: false },
    syncError: { type: String, default: "" },
    syncedAt: { type: Date, default: null },
  },
  { timestamps: true }
);
AdAccountProfileSchema.index({ ownerKey: 1, accountId: 1 }, { unique: true });

/* ------------------------------------------------------------------ *
 *  chatbot_configs — cấu hình Auto-reply AI + Tiếp thị lại (Re-marketing)
 *
 *  Mỗi bản ghi = 1 cấu hình cho 1 Page (pageId) hoặc cho TẤT CẢ Page
 *  của owner (pageId = ""). Cấu hình per-Page ghi đè cấu hình global.
 * ------------------------------------------------------------------ */
const ChatbotConfigSchema = new Schema(
  {
    ownerKey: { type: String, required: true },
    pageId: { type: String, default: "" }, // "" = áp dụng cho mọi Page
    pageName: { type: String, default: "" },

    // ===== Auto-reply AI =====
    enabled: { type: Boolean, default: false },
    autoOffOnAddress: { type: Boolean, default: true },
    autoOffOnPhone: { type: Boolean, default: true },
    system: { type: String, default: "" },
    baseUrl: { type: String, default: "https://api.openai.com/v1" },
    model: { type: String, default: "gpt-4o-mini" },
    apiKey: { type: String, default: "" },
    priceImages: { type: [String], default: [] }, // ảnh báo giá đính kèm
    replyStyle: { type: String, default: "" }, // gợi ý về giọng điệu

    // ===== Cấu hình dùng chung cho MỌI bot =====
    globalSystem: { type: String, default: "" },
    globalReplyStyle: { type: String, default: "" },
    globalApiKey: { type: String, default: "" },

    // ===== Tiếp thị lại (Re-marketing) =====
    marketingEnabled: { type: Boolean, default: false },
    // Khoảng cách tối thiểu giữa 2 lần gửi cho cùng 1 khách (ms).
    // Mặc định 2 tiếng — giống extension.
    marketingIntervalMs: { type: Number, default: 2 * 60 * 60 * 1000 },
    // Cửa sổ 24h của Meta: chỉ gửi cho khách còn trong cửa sổ này.
    marketingWindowHours: { type: Number, default: 24 },
    // map ngôn ngữ -> danh sách câu. Mỗi câu: { text, images[] }
    marketingMessagesByLang: { type: Schema.Types.Mixed, default: {} },
    // Danh sách Page áp dụng (rỗng = tất cả Page đã chọn)
    marketingPageIds: { type: [String], default: [] },
    marketingTotalSent: { type: Number, default: 0 },
    // Số tin tối đa gửi cho 1 khách trong 24h (chống spam) — 0 = không giới hạn
    marketingDailyCap: { type: Number, default: 0 },
  },
  { timestamps: true }
);
ChatbotConfigSchema.index({ ownerKey: 1, pageId: 1 }, { unique: true });

/* ------------------------------------------------------------------ *
 *  chatbot_marketing_log — trạng thái gửi tiếp thị cho từng hội thoại
 *
 *  Tương đương `inboxState.marketing.sentLog` của extension:
 *    lastSentAt  — mốc lần gửi cuối (để so với marketingIntervalMs)
 *    usedIndexes — index câu đã dùng (để không lặp lại câu)
 * ------------------------------------------------------------------ */
const ChatbotMarketingLogSchema = new Schema(
  {
    ownerKey: { type: String, required: true },
    conversationId: { type: String, required: true },
    pageId: { type: String, default: "" },
    customerName: { type: String, default: "" },
    language: { type: String, default: "vi" },
    lastSentAt: { type: Date, default: null },
    usedIndexes: { type: [Number], default: [] },
    sentCount: { type: Number, default: 0 },
    // Đếm số tin đã gửi trong 24h gần nhất (chống spam)
    recentSends: { type: Array, default: [] }, // [timestamp]
  },
  { timestamps: true }
);
ChatbotMarketingLogSchema.index(
  { ownerKey: 1, conversationId: 1 },
  { unique: true }
);

/* ------------------------------------------------------------------ *
 *  chatbot_processed — msgId đã xử lý qua pipeline auto-reply
 *
 *  Chống gọi LLM lặp lại cho cùng 1 tin nhắn (thay cho Set in-memory
 *  của extension). Bền vững qua restart server.
 * ------------------------------------------------------------------ */
const ChatbotProcessedSchema = new Schema(
  {
    ownerKey: { type: String, required: true },
    msgId: { type: String, required: true },
    conversationId: { type: String, default: "" },
    pageId: { type: String, default: "" },
    // ok | skip | error — lưu để debug vì sao tin nhắn không được trả lời
    result: { type: String, default: "" },
    createdAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);
ChatbotProcessedSchema.index({ ownerKey: 1, msgId: 1 }, { unique: true });
// TTL: dấu "đã xử lý" chỉ cần giữ 30 ngày (sau đó tin cũ không còn gọi lại).
ChatbotProcessedSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: 60 * 60 * 24 * 30 }
);

/* ------------------------------------------------------------------ *
 *  chatbot_runs — nhật ký mọi lần chạy (auto-reply + tiếp thị)
 * ------------------------------------------------------------------ */
const ChatbotRunSchema = new Schema(
  {
    ownerKey: { type: String, required: true },
    type: { type: String, default: "" }, // auto_reply | marketing
    conversationId: { type: String, default: "" },
    pageId: { type: String, default: "" },
    customerName: { type: String, default: "" },
    status: { type: String, default: "" }, // sent | skipped | error
    reason: { type: String, default: "" },
    content: { type: String, default: "" },
    language: { type: String, default: "" },
    createdAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);
ChatbotRunSchema.index({ ownerKey: 1, type: 1, createdAt: -1 });
// TTL: nhật ký chạy tự xoá sau 90 ngày.
ChatbotRunSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: 60 * 60 * 24 * 90 }
);

/* ================================================================== *
 *  PHẦN MỞ RỘNG CHO QUY MÔ 100.000 NGƯỜI DÙNG
 *
 *  Các bảng dưới đây giải quyết 3 vấn đề kiến trúc:
 *
 *  1. `InboxMessage` — tách tin nhắn ra khỏi document hội thoại.
 *     Trước: mảng `messages` nhúng trong `inbox_conversations` tối đa 800
 *     tin (~160KB/doc) → `$push` phải ghi lại toàn bộ document (write
 *     amplification) và list conversation phải đọc doc nặng.
 *     Sau: 1 doc/tin, index gọn, phân trang sạch, TTL tự dọn.
 *
 *  2. `ChatbotJob` — hàng đợi bền vững cho webhook fast-path.
 *     Webhook ghi DB + enqueue job rồi trả 200 ngay cho Meta (trong <1s),
 *     worker xử lý LLM/gửi tin sau → không còn timeout + retry nhân đôi.
 *
 *  3. Due-index (`nextMarketingAt`, `nextScanAt`) — cron chỉ quét cái
 *     ĐẾN HẠN thay vì quét toàn bộ user.
 * ================================================================== */

/* ------------------------------------------------------------------ *
 *  inbox_messages — tin nhắn tách riêng (thay cho mảng nhúng)
 *
 *  1 doc = 1 tin nhắn. Giữ `messages` trong InboxConversation để tương
 *  thích ngược (đọc fallback), nhưng nguồn sự thật mới là bảng này.
 * ------------------------------------------------------------------ */
const InboxMessageSchema = new Schema(
  {
    ownerKey: { type: String, required: true },
    conversationId: { type: String, required: true },
    pageId: { type: String, default: "" },
    // mid của Meta — khóa chống ghi trùng
    messageId: { type: String, required: true },
    from: { type: String, default: "" },
    fromName: { type: String, default: "" },
    message: { type: String, default: "" },
    createdTime: { type: Date, default: Date.now },
    isMine: { type: Boolean, default: false },
    // Loại tin: customer | echo | page
    direction: { type: String, default: "customer" },
    // Tin nhắn có đính kèm ảnh (dùng cho OCR)
    hasAttachment: { type: Boolean, default: false },
    attachments: { type: Array, default: [] },
    // Tin đã xử lý qua pipeline auto-reply (tránh gọi LLM lặp)
    processedAt: { type: Date, default: null },
  },
  { timestamps: true }
);
// Chống ghi trùng cùng 1 mid.
InboxMessageSchema.index(
  { ownerKey: 1, messageId: 1 },
  { unique: true }
);
// Truy vấn chính: tin của 1 hội thoại, mới nhất trước.
InboxMessageSchema.index({ ownerKey: 1, conversationId: 1, createdTime: -1 });
// Tìm tin chưa xử lý (worker auto-reply).
InboxMessageSchema.index({ processedAt: 1, createdTime: 1 });
// TTL: tin nhắn tự xoá sau 180 ngày (giữ 6 tháng lịch sử chat).
InboxMessageSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: 60 * 60 * 24 * 180 }
);

/* ------------------------------------------------------------------ *
 *  chatbot_jobs — hàng đợi bền vững (webhook fast-path)
 *
 *  Webhook Meta có timeout ~20s. Nếu ta làm LLM + gửi tin đồng bộ thì
 *  khi nhiều tin đến cùng lúc sẽ timeout → Meta retry → chạy lại →
 *  tốn gấp đôi LLM + gửi trùng.
 *
 *  Giải pháp: webhook chỉ ghi DB + enqueue (fast, <500ms), worker chạy
 *  nền xử lý job sau.
 * ------------------------------------------------------------------ */
const ChatbotJobSchema = new Schema(
  {
    ownerKey: { type: String, required: true },
    type: { type: String, default: "auto_reply" }, // auto_reply | marketing
    pageId: { type: String, default: "" },
    conversationId: { type: String, default: "" },
    msgId: { type: String, default: "" },
    payload: { type: Schema.Types.Mixed, default: {} },
    // queued | running | done | failed
    status: { type: String, default: "queued" },
    attempts: { type: Number, default: 0 },
    // Số lần thử lại tối đa (tránh kẹt job hỏng vĩnh viễn)
    maxAttempts: { type: Number, default: 3 },
    runAt: { type: Date, default: Date.now }, // thời điểm được xử lý
    lastError: { type: String, default: "" },
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
  },
  { timestamps: true }
);
// Worker lấy job đến hạn.
ChatbotJobSchema.index({ status: 1, runAt: 1 });
// Chống enqueue trùng cùng 1 tin.
ChatbotJobSchema.index(
  { ownerKey: 1, type: 1, msgId: 1 },
  { unique: true, partialFilterExpression: { msgId: { $type: "string" }, status: { $in: ["queued", "running"] } } }
);
// TTL: job xong xoá sau 3 ngày.
ChatbotJobSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: 60 * 60 * 24 * 3 }
);

/* ------------------------------------------------------------------ *
 *  chatbot_schedules — mốc "đến hạn" cho cron (thay vì quét toàn bộ)
 *
 *  Mỗi owner có 1 bản ghi cho mỗi loại việc:
 *    - type "marketing": mốc gửi tiếp thị tới hạn
 *    - type "scan":      mốc quét chỉ số Ads tới hạn
 *
 *  Cron query `{ type, nextRunAt: { $lte: now } }` → chỉ trả về đúng
 *  những việc cần làm. Ở 100k user, chi phí = số việc thực sự phát
 *  sinh, KHÔNG phải số user.
 * ------------------------------------------------------------------ */
const ChatbotScheduleSchema = new Schema(
  {
    ownerKey: { type: String, required: true },
    type: { type: String, default: "marketing" }, // marketing | scan
    nextRunAt: { type: Date, default: Date.now },
    // Số lần chạy gần nhất (debug)
    lastRunAt: { type: Date, default: null },
    lastResult: { type: Schema.Types.Mixed, default: {} },
    // Khoá phân tán để không chạy trùng khi cron overlap
    lockUntil: { type: Date, default: null },
  },
  { timestamps: true }
);
ChatbotScheduleSchema.index({ ownerKey: 1, type: 1 }, { unique: true });
// Index chính cho cron.
ChatbotScheduleSchema.index({ type: 1, nextRunAt: 1 });


export const User =
  mongoose.models.User || mongoose.model("User", UserSchema);
export const CareCampEmployee =
  mongoose.models.CareCampEmployee ||
  mongoose.model("CareCampEmployee", EmployeeSchema);
export const CampSettings =
  mongoose.models.CampSettings ||
  mongoose.model("CampSettings", CampSettingsSchema);
export const CampAdsetConfig =
  mongoose.models.CampAdsetConfig ||
  mongoose.model("CampAdsetConfig", AdsetConfigSchema);
export const CampLog =
  mongoose.models.CampLog || mongoose.model("CampLog", CampLogSchema);
// Dev server giữ model cũ trong mongoose.models — bổ sung enum mới nếu thiếu.
{
  const typePath = CampLog.schema.path("type");
  if (typePath?.enumValues && !typePath.enumValues.includes("quick_create")) {
    typePath.enumValues.push("quick_create");
  }
  if (typePath?.enumValues && !typePath.enumValues.includes("info")) {
    typePath.enumValues.push("info");
  }
}
export const CampDailyStat =
  mongoose.models.CampDailyStat ||
  mongoose.model("CampDailyStat", DailyStatSchema);
export const InboxPage =
  mongoose.models.InboxPage || mongoose.model("InboxPage", InboxPageSchema);
export const InboxConversation =
  mongoose.models.InboxConversation ||
  mongoose.model("InboxConversation", InboxConversationSchema);
export const InboxConversationMap =
  mongoose.models.InboxConversationMap ||
  mongoose.model("InboxConversationMap", InboxConversationMapSchema);
export const WebhookEvent =
  mongoose.models.WebhookEvent ||
  mongoose.model("WebhookEvent", WebhookEventSchema);
export const InboxMessageStatus =
  mongoose.models.InboxMessageStatus ||
  mongoose.model("InboxMessageStatus", InboxMessageStatusSchema);
export const InboxMessageReaction =
  mongoose.models.InboxMessageReaction ||
  mongoose.model("InboxMessageReaction", InboxMessageReactionSchema);
export const InboxConversationInsight =
  mongoose.models.InboxConversationInsight ||
  mongoose.model("InboxConversationInsight", InboxConversationInsightSchema);
export const InboxLabel =
  mongoose.models.InboxLabel || mongoose.model("InboxLabel", InboxLabelSchema);
export const InboxPostback =
  mongoose.models.InboxPostback || mongoose.model("InboxPostback", InboxPostbackSchema);
export const FbToken =
  mongoose.models.FbToken || mongoose.model("FbToken", FbTokenSchema);
export const AdGroup =
  mongoose.models.AdGroup || mongoose.model("AdGroup", AdGroupSchema);
export const AdAccountProfile =
  mongoose.models.AdAccountProfile ||
  mongoose.model("AdAccountProfile", AdAccountProfileSchema);
export const ChatbotConfig =
  mongoose.models.ChatbotConfig ||
  mongoose.model("ChatbotConfig", ChatbotConfigSchema);
export const ChatbotMarketingLog =
  mongoose.models.ChatbotMarketingLog ||
  mongoose.model("ChatbotMarketingLog", ChatbotMarketingLogSchema);
export const ChatbotProcessed =
  mongoose.models.ChatbotProcessed ||
  mongoose.model("ChatbotProcessed", ChatbotProcessedSchema);
export const ChatbotRun =
  mongoose.models.ChatbotRun ||
  mongoose.model("ChatbotRun", ChatbotRunSchema);
export const InboxMessage =
  mongoose.models.InboxMessage ||
  mongoose.model("InboxMessage", InboxMessageSchema);
export const ChatbotJob =
  mongoose.models.ChatbotJob ||
  mongoose.model("ChatbotJob", ChatbotJobSchema);
export const ChatbotSchedule =
  mongoose.models.ChatbotSchedule ||
  mongoose.model("ChatbotSchedule", ChatbotScheduleSchema);
