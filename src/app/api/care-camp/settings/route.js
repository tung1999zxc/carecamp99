import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import { getUserFromRequest } from "@/lib/auth";
import { getOwnerContext } from "@/lib/carecamp";
import { getSettings, saveSettings } from "@/lib/careService";

async function __GET(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });
  const { ownerKey } = await getOwnerContext(user);
  const s = await getSettings(ownerKey);
  return NextResponse.json({
    ok: true,
    settings: {
      maxSpend: s.maxSpend,
      maxPrice: s.maxPrice,
      maxCpm: s.maxCpm,
      maxCpc: s.maxCpc,
      useCpl: s.useCpl,
      useCpc: s.useCpc,
      useCpcCombo: s.useCpcCombo,
      useCpmCombo: s.useCpmCombo,
      isRunning: s.isRunning,
      adsetIds: s.adsetIds,
      lastRunAt: s.lastRunAt,
    },
  });
}

async function __PUT(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });
  const { ownerKey } = await getOwnerContext(user);
  const body = await req.json();

  const patch = {};
  if (body.maxSpend !== undefined) patch.maxSpend = Number(body.maxSpend) || 0;
  if (body.maxPrice !== undefined) patch.maxPrice = Number(body.maxPrice) || 0;
  if (body.maxCpm !== undefined) patch.maxCpm = Number(body.maxCpm) || 0;
  if (body.maxCpc !== undefined) patch.maxCpc = Number(body.maxCpc) || 0;
  if (body.useCpl !== undefined) patch.useCpl = !!body.useCpl;
  if (body.useCpc !== undefined) patch.useCpc = !!body.useCpc;
  if (body.useCpcCombo !== undefined) patch.useCpcCombo = !!body.useCpcCombo;
  if (body.useCpmCombo !== undefined) patch.useCpmCombo = !!body.useCpmCombo;
  if (body.isRunning !== undefined) patch.isRunning = !!body.isRunning;
  if (body.adsetIds !== undefined)
    patch.adsetIds = Array.isArray(body.adsetIds) ? body.adsetIds.map(String) : [];

  const s = await saveSettings(ownerKey, patch);
  return NextResponse.json({ ok: true, settings: s });
}

export const GET = withJsonErrors(__GET);
export const PUT = withJsonErrors(__PUT);
