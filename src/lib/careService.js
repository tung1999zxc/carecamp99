import { connectDB } from "./db";
import {
  CampAdsetConfig,
  CampDailyStat,
  CampLog,
  CampSettings,
} from "./models";
import { fetchAdsets, setAdsetStatus } from "./meta";
import { todayKey } from "./utils";

export const DEFAULT_SETTINGS = {
  maxSpend: 10000,
  maxPrice: 12000,
  maxCpm: 50000,
  maxCpc: 800,
  useCpl: false,
  useCpc: false,
  useCpcCombo: false,
  useCpmCombo: false,
  isRunning: false,
  adsetIds: [],
};

export async function getSettings(ownerKey) {
  await connectDB();
  let s = await CampSettings.findOne({ ownerKey });
  if (!s) {
    s = await CampSettings.create({ ownerKey, ...DEFAULT_SETTINGS });
  }
  return s;
}

export async function saveSettings(ownerKey, patch) {
  await connectDB();
  const s = await getSettings(ownerKey);
  const allowed = ["maxSpend", "maxPrice", "maxCpm", "maxCpc", "useCpl", "useCpc", "useCpcCombo", "useCpmCombo", "isRunning", "adsetIds"];
  for (const k of allowed) {
    if (patch[k] !== undefined) s[k] = patch[k];
  }
  await s.save();
  return s;
}

/**
 * Lấy chỉ số giá theo chế độ đang chọn:
 *  - CPC : chi phí / click link
 *  - CPL : chi phí / hội thoại (messaging_conversation_started)
 *  - CPR : chi phí / kết quả quảng cáo
 */
export function priceMetricOf(row, useCpl, useCpc) {
  if (useCpc) {
    return {
      label: "CPC",
      value: row.clicks > 0 ? Math.round(row.spend / row.clicks) : 0,
      hasData: row.clicks > 0,
    };
  }
  if (useCpl) {
    return {
      label: "CPL",
      value: row.pricePerResult, // results = messaging_conversation_started khi có
      hasData: row.results > 0,
    };
  }
  return {
    label: "CPR",
    value: row.pricePerResult,
    hasData: row.results > 0,
  };
}

/** Đồng bộ snapshot từng nhóm + lưu báo cáo ngày vào DB */
export async function syncSnapshots({ ownerKey, employeeName, token, accountIds }) {
  await connectDB();
  // Lấy TẤT CẢ nhóm (kể cả đã tắt) để biết nhóm nào ngừng chạy → cập nhật endedAt
  const { adsets, errors } = await fetchAdsets({
    accountIds,
    token,
    status: null,
    ownerKey,
  });
  const date = todayKey();

  for (const row of adsets) {
    const existing = await CampDailyStat.findOne({
      ownerKey,
      date,
      adsetId: row.adsetId,
    });
    const isActive = (row.effectiveStatus || "").toUpperCase() === "ACTIVE";
    const startedAt = existing?.startedAt || new Date();
    const endedAt = isActive ? null : existing?.endedAt || new Date();

    await CampDailyStat.findOneAndUpdate(
      { ownerKey, date, adsetId: row.adsetId },
      {
        $set: {
          ownerKey,
          employeeName,
          date,
          accountId: row.accountId,
          accountName: row.accountName,
          adsetId: row.adsetId,
          adsetName: row.adsetName,
          campaignName: row.campaignName,
          spend: row.spend,
          results: row.results,
          pricePerResult: row.pricePerResult,
          cpm: row.cpm,
          cpc: row.cpc,
          clicks: row.clicks,
          status: row.effectiveStatus || row.status,
          startedAt,
          endedAt,
        },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true }
    );
  }

  return { adsets, errors, date };
}

/** Gộp cấu hình riêng từng nhóm vào kết quả */
export async function attachConfigs(ownerKey, adsets) {
  await connectDB();
  const configs = await CampAdsetConfig.find({ ownerKey }).lean();
  const map = new Map(configs.map((c) => [c.adsetId, c]));
  const settings = await getSettings(ownerKey);

  return adsets.map((a) => {
    const c = map.get(a.adsetId);
    return {
      ...a,
      maxSpend: c?.maxSpend || settings.maxSpend,
      maxPrice: c?.maxPrice || settings.maxPrice,
      maxCpm: c?.maxCpm || settings.maxCpm,
      prevResults: c?.prevResults ?? 0,
      hasOwnConfig: !!c,
    };
  });
}

export async function upsertAdsetConfig(ownerKey, adsetId, patch) {
  await connectDB();
  return CampAdsetConfig.findOneAndUpdate(
    { ownerKey, adsetId },
    {
      $set: { ...patch, updatedAt: new Date() },
      $setOnInsert: { ownerKey, adsetId },
    },
    { upsert: true, new: true }
  );
}

export async function addLog(entry) {
  await connectDB();
  return CampLog.create(entry);
}

/**
 * Logic tự động tắt + tự nâng ngưỡng (dùng cho cron / nút bấm tay)
 */
export async function runAutoPause({ ownerKey, employeeName, token, accountIds, user }) {
  await connectDB();
  const settings = await getSettings(ownerKey);
  const result = { paused: [], raised: [], skipped: [], errors: [] };

  if (!settings.isRunning) {
    result.skipped.push("Giám sát đang TẮT");
    return result;
  }
  if (!token || accountIds.length === 0) {
    result.skipped.push("Chưa có token / danh sách tài khoản");
    return result;
  }

  const { adsets } = await syncSnapshots({ ownerKey, employeeName, token, accountIds });
  const watched = new Set(settings.adsetIds || []);

  for (const row of adsets) {
    if (!watched.has(row.adsetId)) continue;
    if (row.spend <= 0) continue;

    let cfg = await CampAdsetConfig.findOne({ ownerKey, adsetId: row.adsetId });
    const limitSpend = cfg?.maxSpend > 0 ? cfg.maxSpend : settings.maxSpend;
    const limitPrice = cfg?.maxPrice > 0 ? cfg.maxPrice : settings.maxPrice;
    const limitCpm = cfg?.maxCpm > 0 ? cfg.maxCpm : settings.maxCpm;

    const metric = priceMetricOf(row, settings.useCpl, settings.useCpc);

    /* ---- TỰ NÂNG NGƯỠNG TIÊU: maxSpend mới = maxSpend cũ + maxPrice × số KQ tăng ---- */
    const prevResults = cfg?.prevResults ?? 0;
    if (prevResults > 0 && row.results > prevResults) {
      const diff = row.results - prevResults;
      const newMaxSpend = limitSpend + limitPrice * diff;
      await upsertAdsetConfig(ownerKey, row.adsetId, {
        adsetName: row.adsetName,
        accountId: row.accountId,
        maxSpend: newMaxSpend,
        maxPrice: limitPrice,
        maxCpm: limitCpm,
        prevResults: row.results,
      });
      await addLog({
        ownerKey,
        employeeName,
        type: "raise_threshold",
        adsetId: row.adsetId,
        adsetName: row.adsetName,
        accountId: row.accountId,
        message: `Nâng ngưỡng tiêu: ${limitSpend.toLocaleString("vi-VN")}đ → ${Math.round(newMaxSpend).toLocaleString("vi-VN")}đ (+${diff} ${metric.label})`,
        meta: { diff, oldMaxSpend: limitSpend, newMaxSpend, metric: metric.label },
      });
      result.raised.push({ row, oldMaxSpend: limitSpend, newMaxSpend, diff, metric: metric.label });
      continue; // vừa nâng ngưỡng → không tắt ngay lượt này
    }

    if (!cfg) {
      await upsertAdsetConfig(ownerKey, row.adsetId, {
        adsetName: row.adsetName,
        accountId: row.accountId,
        maxSpend: limitSpend,
        maxPrice: limitPrice,
        maxCpm: limitCpm,
        prevResults: row.results,
      });
    } else if (cfg.prevResults !== row.results) {
      cfg.prevResults = row.results;
      await cfg.save();
    }

    /* ---- TỰ ĐỘNG TẮT ---- */
    const priceBreached = !metric.hasData || metric.value > limitPrice;
    if (row.spend > limitSpend && priceBreached && row.cpm > limitCpm) {
      try {
        await setAdsetStatus(row.adsetId, token, "PAUSED", undefined, {
          ownerKey,
          token,
        });
        settings.adsetIds = (settings.adsetIds || []).filter((id) => id !== row.adsetId);
        await settings.save();
        await CampDailyStat.updateOne(
          { ownerKey, date: todayKey(), adsetId: row.adsetId },
          { $set: { endedAt: new Date(), status: "PAUSED" } }
        );
        await addLog({
          ownerKey,
          employeeName,
          type: "auto_pause",
          adsetId: row.adsetId,
          adsetName: row.adsetName,
          accountId: row.accountId,
          message: `Tự động tắt: chi tiêu ${Math.round(row.spend).toLocaleString("vi-VN")}đ > ${limitSpend.toLocaleString("vi-VN")}đ, ${metric.label} ${metric.value.toLocaleString("vi-VN")}đ > ${limitPrice.toLocaleString("vi-VN")}đ, CPM ${Math.round(row.cpm).toLocaleString("vi-VN")}đ > ${limitCpm.toLocaleString("vi-VN")}đ`,
          meta: {
            spend: row.spend,
            limitSpend,
            metric: metric.label,
            metricValue: metric.value,
            limitPrice,
            cpm: row.cpm,
            limitCpm,
          },
        });
        result.paused.push({ row, metric, limits: { limitSpend, limitPrice, limitCpm } });
      } catch (e) {
        result.errors.push({ adsetId: row.adsetId, error: e.message });
      }
    }
  }

  settings.lastRunAt = new Date();
  await settings.save();
  return result;
}
