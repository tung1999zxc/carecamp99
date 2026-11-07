/**
 * Gửi tin nhắn Telegram. Mỗi người dùng có 1 cấu hình riêng
 * (telegramBotToken / telegramChatId trong bảng users).
 * Fallback về biến môi trường nếu user chưa cấu hình.
 */
export async function sendTelegram(user, text) {
  const botToken = user?.telegramBotToken || process.env.TELEGRAM_BOT_TOKEN;
  const chatId = user?.telegramChatId || process.env.TELEGRAM_CHAT_ID;
  if (!botToken || !chatId) return { ok: false, error: "Chưa cấu hình Telegram" };
  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML" }),
    });
    const data = await res.json();
    if (!data.ok) return { ok: false, error: data.description || "Telegram lỗi" };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/** Gửi cho nhiều user (dùng khi admin nhận báo cáo tổng) */
export async function sendTelegramToMany(users, text) {
  const results = [];
  for (const u of users) {
    results.push({ email: u.email, ...(await sendTelegram(u, text)) });
  }
  return results;
}
