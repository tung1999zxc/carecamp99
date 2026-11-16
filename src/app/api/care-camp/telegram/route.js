import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import { getUserFromRequest } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import { User } from "@/lib/models";
import { sendTelegram } from "@/lib/telegram";

export const dynamic = "force-dynamic";

async function __GET(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  return NextResponse.json({
    ok: true,
    telegram: {
      botToken: user.telegramBotToken || "",
      chatId: user.telegramChatId || "",
      hasConfig: !!(user.telegramBotToken && user.telegramChatId),
      envFallback: {
        botToken: !!process.env.TELEGRAM_BOT_TOKEN,
        chatId: !!process.env.TELEGRAM_CHAT_ID,
      },
    },
  });
}

async function __POST(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const body = await req.json();
  await connectDB();

  if (body.action === "save") {
    await User.updateOne(
      { _id: user._id },
      {
        $set: {
          telegramBotToken: String(body.botToken || "").trim(),
          telegramChatId: String(body.chatId || "").trim(),
        },
      }
    );
    return NextResponse.json({ ok: true });
  }

  if (body.action === "test") {
    const res = await sendTelegram(user, body.text || "✅ <b>Care Camp</b> đã kết nối thành công!");
    return NextResponse.json({ ok: res.ok, error: res.error });
  }

  return NextResponse.json({ error: "Action không hợp lệ" }, { status: 400 });
}

export const GET = withJsonErrors(__GET);
export const POST = withJsonErrors(__POST);
