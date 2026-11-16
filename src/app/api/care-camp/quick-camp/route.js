import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import { getUserFromRequest } from "@/lib/auth";
import { getOwnerContext } from "@/lib/carecamp";
import { getEmployeeSettings } from "@/lib/careCampService";
import { listUserPages, publicPageList } from "@/lib/inboxService";
import {
  accountUsable,
  createQuickCampaign,
  explainMeta,
  listAdAccounts,
  listLanguages,
  recentQuickCamps,
  resolvePost,
} from "@/lib/quickCamp";
import { pickerData, resolveAccountToken } from "@/lib/adAccountAdmin";

export const dynamic = "force-dynamic";

function campToken(settings) {
  return (process.env.TOKENCAMP || "").trim() || settings.token || "";
}

function mergeAccounts(live, picker) {
  const meta = new Map((picker.accounts || []).map((account) => [account.accountId, account]));
  const seen = new Set();
  const accounts = (live || []).map((account) => {
    seen.add(account.id);
    const extra = meta.get(account.id);
    if (!extra) return account;
    const nickname = extra.nickname || "";
    return {
      ...account,
      name: nickname ? `${nickname} (${account.name})` : account.name,
      groupId: extra.groupId || "",
      groupName: extra.groupName || "",
      nickname,
    };
  });
  for (const extra of meta.values()) {
    if (seen.has(extra.accountId)) continue;
    accounts.push({
      id: extra.accountId,
      name: extra.nickname ? `${extra.nickname} (${extra.name})` : extra.name,
      currency: extra.currency || "",
      status: extra.status ?? "",
      groupId: extra.groupId || "",
      groupName: extra.groupName || "",
      nickname: extra.nickname || "",
    });
  }
  return accounts;
}

async function context(req) {
  const user = await getUserFromRequest(req);
  if (!user) return { error: NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 }) };
  const ctx = await getOwnerContext(user);
  const settings = await getEmployeeSettings(ctx.ownerKey);
  return { user, ctx, settings };
}

/** GET — tài khoản QC, Page và các camp vừa tạo */
async function __GET(req) {
  const bag = await context(req);
  if (bag.error) return bag.error;
  const { ctx, settings } = bag;
  const token = campToken(settings);

  let picker = { groups: [], accounts: [] };
  try {
    picker = await pickerData(ctx.ownerKey);
  } catch {
    picker = { groups: [], accounts: [] };
  }

  if (!token) {
    const accounts = mergeAccounts([], picker);
    return NextResponse.json({
      ok: true,
      hasToken: accounts.length > 0,
      accounts,
      groups: picker.groups,
      pages: [],
      recent: [],
    });
  }

  let accounts = [];
  let accountError = "";
  try {
    accounts = await listAdAccounts(token);
  } catch (e) {
    accountError = explainMeta(e);
  }

  let pages = [];
  let languages = [];
  try {
    pages = publicPageList(await listUserPages(token));
  } catch {
    pages = [];
  }
  try {
    languages = await listLanguages(token);
  } catch {
    languages = [];
  }

  let recent = [];
  try {
    recent = await recentQuickCamps(ctx.ownerKey);
  } catch {
    recent = [];
  }

  accounts = mergeAccounts(accounts, picker);
  const saved = (settings.accounts || []).map((a) => String(a.id).replace(/^act_/i, ""));
  const preferred =
    accounts.find((a) => saved.includes(a.id) && accountUsable(a.status)) ||
    accounts.find((a) => accountUsable(a.status)) ||
    null;

  return NextResponse.json({
    ok: true,
    hasToken: true,
    accountError,
    accounts,
    groups: picker.groups,
    pages,
    languages,
    recent,
    defaultAccountId: preferred?.id || "",
  });
}

/**
 * POST
 *  { action: "resolve", url, pageId? }
 *  { action: "create", url, objectStoryId?, accountId, goal, dailyBudget, country, ageMin, ageMax, runNow, name }
 */
async function __POST(req) {
  const bag = await context(req);
  if (bag.error) return bag.error;
  const { ctx, settings } = bag;
  let body = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Dữ liệu không hợp lệ." }, { status: 400 });
  }

  let token = campToken(settings);
  if (body.action === "create" && body.accountId) {
    const id = String(body.accountId).replace(/^act_/i, "");
    let onPrimary = false;
    if (token) {
      try {
        const list = await listAdAccounts(token);
        onPrimary = list.some((account) => account.id === id);
      } catch {
        onPrimary = false;
      }
    }
    if (!onPrimary) {
      try {
        const linked = await resolveAccountToken(ctx.ownerKey, id);
        if (linked) token = linked;
      } catch {
        /* giữ token chính */
      }
    }
  }
  if (!token) {
    return NextResponse.json(
      { ok: false, error: "Chưa có token Facebook. Hãy lấy token ở mục Cấu Hình." },
      { status: 400 }
    );
  }

  try {
    if (body.action === "resolve") {
      const data = await resolvePost(token, body.url, body.pageId);
      return NextResponse.json(data, { status: data.ok ? 200 : 400 });
    }
    if (body.action === "create") {
      const data = await createQuickCampaign({
        token,
        ownerKey: ctx.ownerKey,
        employeeName: ctx.employeeName,
        input: body,
      });
      return NextResponse.json({ ok: true, ...data });
    }
    return NextResponse.json({ ok: false, error: "Thao tác không hợp lệ." }, { status: 400 });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: explainMeta(e) },
      { status: 400 }
    );
  }
}

export const GET = withJsonErrors(__GET);
export const POST = withJsonErrors(__POST);
