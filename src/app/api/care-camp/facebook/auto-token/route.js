import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import { getUserFromRequest } from "@/lib/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Lấy token tự động theo đúng logic của extension:
 *   fetch adsmanager.facebook.com/adsmanager/manage/campaigns (credentials: include)
 *   → regex /(EAAB[a-zA-Z0-9_]+)/ trong HTML
 *
 * Lưu ý: bản extension chạy trong ngữ cảnh extension nên gửi kèm cookie
 * phiên Facebook của trình duyệt. Trên web, server không có cookie đó,
 * nên ta thử nhiều nguồn (adsmanager / business.facebook.com / mbasic)
 * và nếu không tìm thấy thì UI sẽ tự mở popup OAuth (luồng chuẩn).
 *
 * GHI CHÚ: token EAAW… (User token của app trong hệ thống) là loại DUY NHẤT
 * đọc được tài khoản QC. Regex ở đây quét cả EAAB lẫn EAAW.
 */
const SOURCES = [
  "https://adsmanager.facebook.com/adsmanager/manage/campaigns",
  "https://business.facebook.com/adsmanager/manage/campaigns",
  "https://www.facebook.com/ads/manager/",
];

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";

const TOKEN_PATTERNS = [
  /"access_token"\s*:\s*"(EAA[A-Za-z0-9_\-]+)"/g,
  /"(EAA[A-Za-z0-9_\-]{40,})"/g,
  /(EAA[A-Za-z0-9_\-]{40,})/g,
];

function extractToken(html) {
  if (!html) return "";
  for (const re of TOKEN_PATTERNS) {
    const m = html.match(re);
    if (m && m[1]) return m[1];
  }
  return "";
}

async function __POST(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const tried = [];

  for (const url of SOURCES) {
    try {
      const res = await fetch(url, {
        method: "GET",
        redirect: "follow",
        cache: "no-store",
        headers: {
          Accept: "text/html,application/xhtml+xml",
          "Accept-Language": "vi-VN,vi;q=0.9,en;q=0.8",
          "User-Agent": UA,
        },
      });
      const html = await res.text();
      tried.push({ url, status: res.status, len: html.length });

      const token = extractToken(html);
      if (token) {
        return NextResponse.json({
          ok: true,
          token,
          source: url,
          tried,
        });
      }
    } catch (e) {
      tried.push({ url, error: e?.message || "Lỗi mạng" });
    }
  }

  return NextResponse.json({
    ok: false,
    error:
      "Không tìm thấy Token trong Ads Manager. Hãy mở 1 tab Facebook để đảm bảo đã đăng nhập, hoặc dùng nút 'Lấy token tự động' (popup OAuth).",
    tried,
  });
}

export const POST = withJsonErrors(__POST);
