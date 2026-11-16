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
    useCpl: { type: Boolean, default: false },
    useCpc: { type: Boolean, default: false },
    pauseCampaignToo: { type: Boolean, default: false },
    isRunning: { type: Boolean, default: false },
    adsetIds: { type: [String], default: [] }, // nhóm đang được giám sát
    monitored: { type: Array, default: [] }, // cấu hình riêng từng nhóm đang giám sát
    // Nhóm đã bị hệ thống tắt tự động — chờ FB cập nhật lại chỉ số,
    // nếu vẫn nằm trong ngưỡng cho phép thì bật lại.
    autoPaused: { type: Array, default: [] },
    prevResults: { type: Schema.Types.Mixed, default: {} }, // số KQ lần quét trước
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
    prevResults: { type: Number, default: 0 },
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
  },
  { timestamps: true }
);
InboxConversationSchema.index(
  { ownerKey: 1, conversationId: 1, folder: 1 },
  { unique: true }
);
InboxConversationSchema.index({ ownerKey: 1, updatedTime: -1 });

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
    // Cookie phiên Facebook (c_user, xs, datr) do extension lấy từ trình duyệt.
    // Dùng để gọi Graph API kèm header Cookie — cần cho token app1 (EAAB…).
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
}
export const CampDailyStat =
  mongoose.models.CampDailyStat ||
  mongoose.model("CampDailyStat", DailyStatSchema);
export const InboxPage =
  mongoose.models.InboxPage || mongoose.model("InboxPage", InboxPageSchema);
export const InboxConversation =
  mongoose.models.InboxConversation ||
  mongoose.model("InboxConversation", InboxConversationSchema);
export const FbToken =
  mongoose.models.FbToken || mongoose.model("FbToken", FbTokenSchema);
export const AdGroup =
  mongoose.models.AdGroup || mongoose.model("AdGroup", AdGroupSchema);
export const AdAccountProfile =
  mongoose.models.AdAccountProfile ||
  mongoose.model("AdAccountProfile", AdAccountProfileSchema);
