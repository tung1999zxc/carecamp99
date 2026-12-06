/**
 * Luật chọn ứng viên cho tiếp thị lại (Re-marketing).
 *
 * ⚠️ File này CỐ TÌNH thuần hàm — không import mongoose, không truy cập DB —
 * để:
 *   - Test được bằng script Node (`node scripts/test-chatbot.mjs`).
 *   - Tái sử dụng được ở UI để preview trước khi bật.
 *
 * Bê từ extension `dashboard.js`:
 *   - `inboxMarketingAutoTick()`            (dashboard.js:8929) — điều kiện lọc
 *   - `inboxGetNonLanguageTags()`           (dashboard.js:8090)
 */

/* ------------------------------------------------------------------ *
 *  Helpers ngôn ngữ (bản thuần — không phụ thuộc `languageDetect.js`
 *  vì file đó dùng ESM import không đuôi file, không chạy được trong
 *  script Node thuần).
 * ------------------------------------------------------------------ */

/** Tag ngôn ngữ KHÔNG được tính là "tag hành động". */
export function isLanguageTag(tag) {
  if (!tag || typeof tag !== "string") return false;
  const lower = tag.toLowerCase();
  return (
    lower.includes("tiếng nhật") ||
    lower.includes("tiếng hàn") ||
    lower.includes("tiếng việt") ||
    lower.includes("tiếng anh") ||
    lower.includes("tiếng thái") ||
    lower.includes("tiếng indonesia") ||
    lower.includes("tiếng malaysia") ||
    lower.includes("japan") ||
    lower.includes("korea") ||
    lower.includes("thai") ||
    lower.includes("indo") ||
    lower.includes("malay")
  );
}

/** Lọc các tag HÀNH ĐỘNG (đã mua hàng / đã gửi hàng / đã thanh toán...). */
export function getActionTags(tags = []) {
  const list = Array.isArray(tags) ? tags : [];
  return list.filter((t) => !isLanguageTag(t));
}

/* ------------------------------------------------------------------ *
 *  Luật chính
 * ------------------------------------------------------------------ */

/**
 * Mốc thời gian tin nhắn khách cuối cùng.
 * Ưu tiên field `lastCustomerMsgAt`, fallback quét trong `messages`.
 *
 * @param {object} conv
 * @returns {number} timestamp (ms), 0 nếu không có
 */
export function lastCustomerMessageTime(conv) {
  if (conv?.lastCustomerMsgAt) {
    const t = new Date(conv.lastCustomerMsgAt).getTime();
    if (!Number.isNaN(t)) return t;
  }
  const pageId = String(conv?.pageId || "");
  const msgs = Array.isArray(conv?.messages) ? conv.messages : [];
  const customer = msgs
    .filter((m) => m && !m.isMine && String(m.from || "") !== pageId)
    .sort((a, b) => new Date(a.createdTime || 0) - new Date(b.createdTime || 0));
  if (!customer.length) return 0;
  const t = customer[customer.length - 1]?.createdTime;
  return t ? new Date(t).getTime() : 0;
}

/**
 * Kiểm tra 1 hội thoại có đủ điều kiện nhận tin tiếp thị không.
 *
 * Điều kiện (giữ nguyên như extension):
 *   1. Khách CHƯA opt-out.
 *   2. KHÔNG có tag hành động (đã mua hàng / đã gửi hàng / đã thanh toán).
 *   3. AI không bị tắt (khách đã gửi địa chỉ/SĐT → nhân viên đang xử lý).
 *   4. Tin khách cuối cùng còn trong cửa sổ 24h của Meta.
 *   5. Đã gửi cách đây ≥ `marketingIntervalMs` (mặc định 2 tiếng).
 *   6. Chưa vượt giới hạn `marketingDailyCap` tin/24h.
 *
 * @param {object} opt
 * @param {object} opt.conv
 * @param {object} opt.config  (đã merge cấu hình)
 * @param {object} [opt.log]   (chatbot_marketing_log)
 * @param {number} [opt.now]   (mốc thời gian hiện tại — để test)
 * @returns {{ok:boolean, reason?:string}}
 */
export function checkMarketingEligibility({ conv, config, log, now = Date.now() }) {
  // 1. Opt-out — TUYỆT ĐỐI không gửi
  if (conv?.optedIn === false) return { ok: false, reason: "opted_out" };

  // 2. Tag hành động → dừng tiếp thị
  const actionTags = getActionTags(conv?.tags);
  if (actionTags.length > 0) {
    return { ok: false, reason: `has_action_tag:${actionTags.join(",")}` };
  }

  // 3. AI bị tắt (khách gửi địa chỉ / SĐT)
  if (conv?.aiDisabled) return { ok: false, reason: "ai_disabled" };

  // 4. Cửa sổ 24h của Meta
  const lastTs = lastCustomerMessageTime(conv);
  const windowHours = Number(config?.marketingWindowHours) || 24;
  if (!lastTs) return { ok: false, reason: "no_customer_message" };
  const ageHours = (now - lastTs) / (60 * 60 * 1000);
  if (ageHours >= windowHours) {
    return { ok: false, reason: `outside_window:${ageHours.toFixed(1)}h` };
  }

  // 5. Khoảng cách tối thiểu giữa 2 lần gửi (mặc định 2 tiếng)
  const intervalMs = Number(config?.marketingIntervalMs) || 2 * 60 * 60 * 1000;
  if (log?.lastSentAt) {
    const elapsed = now - new Date(log.lastSentAt).getTime();
    if (elapsed < intervalMs) {
      return { ok: false, reason: "interval_not_elapsed" };
    }
  }

  // 6. Giới hạn số tin / 24h
  const dailyCap = Number(config?.marketingDailyCap) || 0;
  if (dailyCap > 0) {
    const cutoff = now - 24 * 60 * 60 * 1000;
    const recent = (log?.recentSends || []).filter(
      (t) => new Date(t).getTime() >= cutoff
    );
    if (recent.length >= dailyCap) {
      return { ok: false, reason: "daily_cap_reached" };
    }
  }

  return { ok: true };
}

/** Rút gọn: chỉ kiểm tra 2 điều kiện rẻ nhất (dùng để preview nhanh). */
export function isMarketingCandidate(conv) {
  if (conv?.optedIn === false) return false;
  if (getActionTags(conv?.tags).length > 0) return false;
  if (conv?.aiDisabled) return false;
  return true;
}
