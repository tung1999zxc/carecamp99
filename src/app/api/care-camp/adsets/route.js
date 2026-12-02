import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import { getUserFromRequest } from "@/lib/auth";
import { getOwnerContext } from "@/lib/carecamp";
import {
  cleanIds,
  getEmployeeSettings,
  getSharedAdItems,
  invalidateAccountSnapshot,
  notifyTelegram,
  recordEmployeeSamples,
  saveEmployeeSettings,
} from "@/lib/careCampService";
import { setAdsetStatus, setCampaignStatus } from "@/lib/meta";
import { bucketAccountTokens, resolveAccountToken } from "@/lib/adAccountAdmin";
import { CampLog } from "@/lib/models";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/*
 * Đọc Meta đi qua getSharedAdItems: cùng một tài khoản chỉ gọi Graph
 * một lần mỗi 50 giây. Cron và tab trình duyệt dùng chung snapshot trong DB.
 */

/**
 * GET /api/care-camp/adsets?ids=123,456&type=adsets
 *   - Lấy nhóm đang phân phối + chỉ số hôm nay của từng nhóm.
 *   - TỰ ĐỘNG ghi snapshot + báo cáo ngày vào DB.
 *
 * POST /api/care-camp/adsets  { adsetId, action: "pause" | "resume" }
 * POST /api/care-camp/adsets  { type: "campaign", campaignId, action: "pause" }
 */
async function __GET(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const url = new URL(req.url);
  const type = url.searchParams.get("type") || "adsets";
  const fresh = url.searchParams.get("fresh") === "1";
  const ids = cleanIds(url.searchParams.get("ids"));
  const ctx = await getOwnerContext(user);

  if (!ids.length) {
    return NextResponse.json({ error: "Thiếu danh sách ID tài khoản" }, { status: 400 });
  }

  let buckets = [];
  try {
    buckets = await bucketAccountTokens(ctx.ownerKey, ids, ctx.token);
    if (!buckets.length && ctx.token) {
      buckets = [{ token: ctx.token, ids, fallbackToken: "" }];
    }
  } catch {
    buckets = ctx.token ? [{ token: ctx.token, ids, fallbackToken: "" }] : [];
  }
  if (!buckets.length) {
    return NextResponse.json(
      {
        error:
          "Chưa cấu hình Access Token. Hãy nhập token ở trang Care Camp hoặc bấm 'Lấy token tự động'.",
      },
      { status: 400 }
    );
  }

  // Mỗi tài khoản dùng token của nick đang giữ nó.
  // fresh=1 là bấm tay "Tải nhóm" — bỏ qua snapshot 50 giây.
  const data = [];
  for (const bucket of buckets) {
    const part = await getSharedAdItems(ctx.ownerKey, bucket.ids, bucket.token, {
      force: fresh,
      type,
      fallbackToken: bucket.fallbackToken || "",
    });
    data.push(...part);
  }

  // ---- TỰ ĐỘNG LƯU BÁO CÁO ----
  let autoSaved = null;
  if (type === "adsets") {
    try {
      const allItems = data.flatMap((acc) =>
        (acc.items || [])
          // Chỉ ghi báo cáo cho nhóm ĐANG PHÂN PHỐI (có tiêu/hiển thị hôm nay).
          // Nhóm ACTIVE mới chưa tiêu vẫn trả về cho UI nhưng không ghi báo cáo.
          .filter((it) => it.delivering !== false)
          .map((it) => ({
            ...it,
            accountId: acc.accountId,
            accountName: acc.accountName,
          }))
      );
      await recordEmployeeSamples(ctx.ownerKey, ctx.employeeName, allItems);
      autoSaved = { totalAdsets: allItems.length };
    } catch (e) {
      console.error("Lỗi tự động lưu báo cáo care camp:", e);
    }
  }

  return NextResponse.json({
    data,
    type,
    date: new Date().toISOString(),
    autoSaved,
  });
}

async function __POST(req) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const body = await req.json();
  const ctx = await getOwnerContext(user);

  /* ---- Lưu danh sách tài khoản QC (trang "Tài khoản") ----
   * KHÔNG nhận `accessToken` ở đây: token chỉ được lưu bởi OAuth callback
   * (/api/care-camp/facebook/callback) — đây là luồng lấy token duy nhất. */
  if (body.action === "save-profile") {
    const accounts = String(body.accountIds || "")
      .split(/[\s,;]+/)
      .map((s) => s.replace(/^act_/i, "").trim())
      .filter(Boolean)
      .map((id) => ({ id, name: id }));

    try {
      await saveEmployeeSettings(ctx.ownerKey, { accounts });
    } catch (e) {
      return NextResponse.json(
        { error: e?.message || "Lỗi lưu tài khoản QC." },
        { status: 400 }
      );
    }
    return NextResponse.json({
      ok: true,
      message: "Đã lưu danh sách tài khoản QC của bạn",
    });
  }

  const isCampaign = body.type === "campaign";
  const id = isCampaign ? body.campaignId : body.adsetId;
  if (!id) return NextResponse.json({ error: "Thiếu ID" }, { status: 400 });

  const status = body.action === "resume" ? "ACTIVE" : "PAUSED";

  // Lấy tên/nhóm từ cấu hình giám sát nếu body không gửi kèm
  let adsetName = body.name || "";
  let campaignName = body.campaignName || "";
  let accountId = body.accountId || "";
  if (!adsetName || !campaignName) {
    try {
      const settings = await getEmployeeSettings(ctx.ownerKey);
      const conf = (settings.monitored || []).find(
        (m) => String(m.adsetId) === String(id)
      );
      if (conf) {
        adsetName = adsetName || conf.name || "";
        campaignName = campaignName || conf.campaignName || "";
        accountId = accountId || conf.accountId || "";
      }
    } catch {
      /* bỏ qua */
    }
  }

  let token = ctx.token;
  if (accountId) {
    try {
      const linked = await resolveAccountToken(ctx.ownerKey, accountId);
      if (linked) token = linked;
    } catch {
      /* dùng token chính */
    }
  }
  if (!token) {
    return NextResponse.json({ error: "Chưa cấu hình Access Token" }, { status: 400 });
  }

  try {
    if (isCampaign) {
      await setCampaignStatus(id, token, status, accountId, {
        ownerKey: ctx.ownerKey,
        token,
      });
    } else {
      await setAdsetStatus(id, token, status, accountId, {
        ownerKey: ctx.ownerKey,
        token,
      });
    }
  } catch (e) {
    const code = e?.metaError?.code;
    const sub = e?.metaError?.error_subcode;
    let msg;
    if (code === 613) {
      msg =
        "Meta Ads API giới hạn 1 thay đổi mỗi 30 giây. Hãy đợi ~30s rồi thử lại.";
    } else if (code === 100 && sub === 3858634) {
      msg =
        "Meta yêu cầu nhà quảng cáo đã xác minh để bật lại nhóm này. Hãy bật 'Quản cáo đã xác minh' trong cấu hình tài khoản QC rồi thử lại.";
    } else {
      msg = e.message || "Lỗi Meta API";
    }
    return NextResponse.json({ error: msg, success: false }, { status: 400 });
  }

  // ---- Ghi lại snapshot + báo cáo sau khi bật/tắt ----
  if (!isCampaign) {
    // Cache đã cũ (trạng thái vừa đổi) -> xoá để lần đọc sau lấy dữ liệu mới
    try {
      await invalidateAccountSnapshot(ctx.ownerKey, accountId);
    } catch {
      /* bỏ qua */
    }
    try {
      await recordEmployeeSamples(ctx.ownerKey, ctx.employeeName, [
        {
          id,
          name: adsetName,
          status,
          accountId,
          accountName: body.accountName || "",
          campaignId: body.campaignId || "",
          campaignName,
          metrics: body.metrics || {},
        },
      ]);
    } catch (e) {
      console.error("Lỗi lưu báo cáo sau khi bật/tắt:", e);
    }

    // Ghi nhật ký thao tác tay
    try {
      await CampLog.create({
        ownerKey: ctx.ownerKey,
        employeeName: ctx.employeeName,
        type: status === "PAUSED" ? "manual_pause" : "manual_resume",
        adsetId: id,
        adsetName,
        campaignName,
        accountId,
        message:
          status === "PAUSED"
            ? `TẮT TAY nhóm "${adsetName || id}"`
            : `BẬT TAY nhóm "${adsetName || id}"`,
      });
    } catch (e) {
      console.error("Lỗi ghi log thao tác tay:", e);
    }

    // Bật tay 1 nhóm đang nằm trong danh sách "tắt tự động" -> gỡ khỏi danh sách,
    // không cần chờ vòng quét bật lại.
    if (status === "ACTIVE") {
      try {
        const { CampSettings } = await import("@/lib/models");
        const doc = await CampSettings.findOne({ ownerKey: ctx.ownerKey })
          .select("autoPaused")
          .lean();
        const list = Array.isArray(doc?.autoPaused) ? doc.autoPaused : [];
        if (list.some((p) => String(p.adsetId) === String(id))) {
          await CampSettings.updateOne(
            { ownerKey: ctx.ownerKey },
            {
              $set: {
                autoPaused: list.filter(
                  (p) => String(p.adsetId) !== String(id),
                ),
              },
            }
          );
        }
      } catch (e) {
        console.error("Lỗi cập nhật danh sách tắt tự động:", e);
      }
    }

    // TẮT nhóm -> gỡ khỏi danh sách "đang được giám sát".
    // Nhóm đã tắt không cần theo dõi nữa (nếu bị tắt tự động thì đã nằm ở
    // bảng "nhóm đã tắt tự động").
    if (status === "PAUSED") {
      try {
        const { CampSettings } = await import("@/lib/models");
        const doc = await CampSettings.findOne({ ownerKey: ctx.ownerKey })
          .select("monitored")
          .lean();
        const list = Array.isArray(doc?.monitored) ? doc.monitored : [];
        const next = list.filter((m) => String(m.adsetId) !== String(id));
        if (next.length !== list.length) {
          await CampSettings.updateOne(
            { ownerKey: ctx.ownerKey },
            { $set: { monitored: next } }
          );
        }
      } catch (e) {
        console.error("Lỗi gỡ nhóm khỏi danh sách giám sát:", e);
      }
    }
  }

  if (status === "PAUSED") {
    try {
      const settings = await getEmployeeSettings(ctx.ownerKey);
      const tk = body.accountName || accountId || "";
      const text = isCampaign
        ? `✂️ <b>TẮT CHIẾN DỊCH</b> ✂️\n- TK: ${tk}\n- Chiến dịch: ${campaignName || id}`
        : `✂️ <b>TẮT NHÓM</b> ✂️\n- TK: ${tk}\n- Nhóm: ${adsetName || id}\n- Chiến dịch: ${campaignName || "—"}`;
      await notifyTelegram(settings, text, user);
    } catch (e) {
      console.error("Lỗi gửi Telegram khi tắt tay:", e);
    }
  }

  return NextResponse.json({ success: true, status });
}

export const GET = withJsonErrors(__GET);
export const POST = withJsonErrors(__POST);
