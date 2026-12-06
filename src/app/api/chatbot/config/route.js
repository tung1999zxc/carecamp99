import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import { getUserFromRequest } from "@/lib/auth";
import { getOwnerContext } from "@/lib/carecamp";
import {
  AI_DEFAULTS,
  DEFAULT_MARKETING_INTERVAL_MS,
  MARKETING_DEFAULTS,
  getChatbotConfig,
  listChatbotConfigs,
  saveChatbotConfig,
} from "@/lib/chatbotService";
import { listSelectedPages } from "@/lib/inboxService";

export const dynamic = "force-dynamic";

/**
 * GET /api/chatbot/config
 *   ?pageId=xxx  -> cấu hình hiệu lực của 1 Page (đã merge global)
 *   (không có)   -> danh sách cấu hình đã lưu + mặc định
 */
async function __GET(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const ctx = await getOwnerContext(user);
  const url = new URL(req.url);
  const pageId = url.searchParams.get("pageId") || "";

  if (pageId) {
    const config = await getChatbotConfig(ctx.ownerKey, pageId);
    return NextResponse.json({
      ok: true,
      config: {
        ...config,
        // KHÔNG gửi API key xuống trình duyệt — chỉ báo có/không
        apiKey: undefined,
        globalApiKey: undefined,
        hasApiKey: !!config.apiKey || !!config.globalApiKey,
      },
    });
  }

  const [configs, pages] = await Promise.all([
    listChatbotConfigs(ctx.ownerKey),
    listSelectedPages(ctx.ownerKey),
  ]);

  return NextResponse.json({
    ok: true,
    configs,
    pages,
    defaults: {
      ai: AI_DEFAULTS,
      marketingMessagesByLang: MARKETING_DEFAULTS,
      marketingIntervalMs: DEFAULT_MARKETING_INTERVAL_MS,
    },
  });
}

/**
 * POST /api/chatbot/config
 *   { pageId, patch: {...} }  -> lưu cấu hình
 */
async function __POST(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const ctx = await getOwnerContext(user);
  const body = await req.json().catch(() => ({}));
  const pageId = String(body.pageId || "");
  const patch = body.patch && typeof body.patch === "object" ? body.patch : {};

  // Chỉ cho phép sửa các field đã biết (chống ghi đè bừa)
  const allowed = new Set([
    "enabled",
    "autoOffOnAddress",
    "autoOffOnPhone",
    "system",
    "baseUrl",
    "model",
    "apiKey",
    "priceImages",
    "replyStyle",
    "globalSystem",
    "globalReplyStyle",
    "globalApiKey",
    "marketingEnabled",
    "marketingIntervalMs",
    "marketingWindowHours",
    "marketingMessagesByLang",
    "marketingPageIds",
    "marketingDailyCap",
  ]);

  const clean = {};
  for (const [k, v] of Object.entries(patch)) {
    if (!allowed.has(k)) continue;
    clean[k] = v;
  }

  // Chuẩn hoá marketingMessagesByLang: mỗi ngôn ngữ là mảng {text, images[]}
  if (clean.marketingMessagesByLang) {
    const byLang = {};
    for (const [lang, list] of Object.entries(clean.marketingMessagesByLang)) {
      if (!Array.isArray(list)) continue;
      byLang[lang] = list
        .map((it) => {
          if (typeof it === "string") return { text: it, images: [] };
          const images = Array.isArray(it.images)
            ? it.images.filter((x) => typeof x === "string" && x.trim())
            : typeof it.image === "string" && it.image.trim()
              ? [it.image]
              : [];
          return { text: String(it.text || ""), images };
        })
        .filter((t) => t.text.trim() || t.images.length);
    }
    clean.marketingMessagesByLang = byLang;
  }

  if (typeof clean.marketingIntervalMs === "number") {
    // Tối thiểu 5 phút, tối đa 7 ngày
    clean.marketingIntervalMs = Math.max(
      5 * 60 * 1000,
      Math.min(clean.marketingIntervalMs, 7 * 24 * 60 * 60 * 1000)
    );
  }

  const doc = await saveChatbotConfig(ctx.ownerKey, pageId, clean, {
    pageName: body.pageName || "",
  });

  return NextResponse.json({
    ok: true,
    saved: true,
    pageId: doc.pageId || pageId,
  });
}

export const GET = withJsonErrors(__GET);
export const POST = withJsonErrors(__POST);
