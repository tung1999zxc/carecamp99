/**
 * CAMP STATE — trạng thái lõi của cơ chế "Tắt Camp" (giống extension).
 *
 * Gồm 4 phần:
 *  1. Mốc so sánh TÁCH THEO KÊNH SỐ (inbox / messages / click) + migrate 1 lần.
 *  2. "SANG NGÀY MỚI": reset mốc so sánh, đưa ngưỡng riêng về ngưỡng chung,
 *     xoá khoá nâng.
 *  3. Khoá chống nâng 2 lần (dùng chung cho cron + tab trình duyệt).
 *  4. Cấu hình ngưỡng riêng từng nhóm + cờ `__custom` (user tự đặt).
 */

import { connectDB } from "./db";
import { CampAdsetConfig, CampSettings } from "./models";
import {
  CHANNEL_INBOX,
  CHANNEL_UNKNOWN,
  DEFAULT_MAX_CPC,
  MAX_AUTO_PAUSED,
  PREV_CHANNELS,
  PREV_FIELDS,
  RAISE_LOCK_TTL_MS,
} from "./campCore";
import { todayKey } from "./utils";

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** Ngưỡng chung chuẩn hoá. */
export function normalizeGlobal(globalCfg = {}) {
  return {
    maxSpend: num(globalCfg.maxSpend, 10000),
    maxPrice: num(globalCfg.maxPrice, 12000),
    maxCpm: num(globalCfg.maxCpm, 50000),
    maxCpc: num(globalCfg.maxCpc, DEFAULT_MAX_CPC),
  };
}

/** Ngày thực tế của 1 bản ghi "đã tắt tự động". */
export function dayKeyOf(p) {
  if (!p) return "";
  if (p.pausedAt) {
    const d = new Date(p.pausedAt);
    if (!Number.isNaN(d.getTime())) return todayKey(d);
  }
  if (p.dayStamp) return String(p.dayStamp);
  return "";
}

/**
 * Lọc bỏ các nhóm đã tắt tự động của hôm qua.
 * KHÔNG bật lại các nhóm này (chỉ số ngày mới đã reset về 0).
 */
export function purgeStaleAutoPaused(autoPaused, today = todayKey()) {
  const list = Array.isArray(autoPaused) ? autoPaused : [];
  return {
    // Nhóm KHÔNG có dấu ngày (ghi từ phiên bản cũ) → giữ lại, chỉ xoá khi
    // đã sang ngày mới (lúc đó reset tổng).
    kept: list.filter((p) => {
      const d = dayKeyOf(p);
      return !d || d === today;
    }),
    removed: list.filter((p) => {
      const d = dayKeyOf(p);
      return !!d && d !== today;
    }).length,
  };
}

/* ------------------------------------------------------------------ *
 *  1. Mốc so sánh theo kênh số
 * ------------------------------------------------------------------ */

/**
 * Đọc cả 3 map mốc so sánh.
 * @returns {Promise<{inbox:object, messages:object, click:object}>}
 */
export async function getPrevMaps(ownerKey) {
  await connectDB();
  const doc = await CampSettings.findOne({ ownerKey })
    .select(
      "prevInbox prevMessages prevClick prevResults prevMigrated dayKey"
    )
    .lean();
  return {
    inbox: doc?.prevInbox || {},
    messages: doc?.prevMessages || {},
    click: doc?.prevClick || {},
    legacy: doc?.prevResults || {},
    migrated: !!doc?.prevMigrated,
    dayKey: doc?.dayKey || "",
  };
}

/**
 * Ghi mốc so sánh của 1 nhóm vào đúng kênh.
 * @param {string} channel "inbox" | "messages" | "click"
 */
export async function setPrevForAdset(ownerKey, channel, adsetId, value) {
  const field = PREV_FIELDS[channel];
  if (!field) return;
  await connectDB();
  await CampSettings.updateOne(
    { ownerKey },
    {
      $set: {
        [`${field}.${String(adsetId)}`]: num(value, 0),
      },
      $setOnInsert: { ownerKey },
    },
    { upsert: true, strict: false }
  );
}

/**
 * Migrate mốc legacy (1 map chung) sang map của kênh — CHỈ 1 LẦN.
 *
 * ⚠️ KHÔNG migrate sang kênh "inbox" — mốc legacy là số "Tin nhắn" của Meta,
 *    khác hoàn toàn số hội thoại Inbox. Kênh inbox dùng cơ chế "seed"
 *    (thiết lập mốc nền, không nâng) ở lần quan sát đầu tiên.
 */
export async function migrateLegacyPrevMap(ownerKey, channel) {
  if (!channel || channel === CHANNEL_INBOX) return false;
  const field = PREV_FIELDS[channel];
  if (!field) return false;

  await connectDB();
  const doc = await CampSettings.findOne({ ownerKey })
    .select(`${field} prevResults prevMigrated`)
    .lean();

  // Map kênh đã có dữ liệu → không migrate (tránh ghi đè mốc đúng).
  const cur = doc?.[field];
  if (cur && typeof cur === "object" && Object.keys(cur).length) return false;

  const legacy = doc?.prevResults;
  if (!legacy || typeof legacy !== "object" || !Object.keys(legacy).length)
    return false;

  const copy = { ...legacy };
  await CampSettings.updateOne(
    { ownerKey },
    { $set: { [field]: copy }, $setOnInsert: { ownerKey } },
    { upsert: true, strict: false }
  );
  return true;
}

/* ------------------------------------------------------------------ *
 *  3. Khoá chống nâng 2 lần
 * ------------------------------------------------------------------ */

/**
 * Giành khoá nâng ngưỡng cho 1 nhóm + kênh.
 * Khoá nằm trong DB (CampSettings.raiseLocks) để dùng chung giữa
 * cron server và tab trình duyệt (RAM không dùng chung được).
 *
 * @returns {Promise<boolean>} true nếu giành được khoá.
 */
export async function acquireRaiseLock(ownerKey, channel, adsetId) {
  const key = `${channel || "legacy"}:${String(adsetId)}`;
  const cutoff = new Date(Date.now() - RAISE_LOCK_TTL_MS);
  await connectDB();
  const res = await CampSettings.findOneAndUpdate(
    {
      ownerKey,
      $or: [
        { [`raiseLocks.${key}`]: { $exists: false } },
        { [`raiseLocks.${key}.ts`]: { $exists: false } },
        { [`raiseLocks.${key}.ts`]: { $lt: cutoff } },
      ],
    },
    { $set: { [`raiseLocks.${key}.ts`]: new Date() } },
    { new: true, strict: false }
  );
  return !!res;
}

/** Nhả khoá nâng (sau khi đã ghi mốc so sánh). */
export async function releaseRaiseLock(ownerKey, channel, adsetId) {
  const key = `${channel || "legacy"}:${String(adsetId)}`;
  await connectDB();
  await CampSettings.updateOne(
    { ownerKey },
    { $unset: { [`raiseLocks.${key}`]: "" } },
    { strict: false }
  );
}

/** Xoá toàn bộ khoá nâng (khi sang ngày mới). */
export async function clearRaiseLocks(ownerKey) {
  await connectDB();
  await CampSettings.updateOne(
    { ownerKey },
    { $set: { raiseLocks: {} } },
    { upsert: true, strict: false }
  );
}

/* ------------------------------------------------------------------ *
 *  4. Cấu hình ngưỡng riêng từng nhóm + cờ `__custom`
 * ------------------------------------------------------------------ */

/**
 * Đọc cấu hình ngưỡng riêng của tất cả nhóm (dạng map).
 * @returns {Promise<Object<string, object>>}
 */
export async function getAdsetConfigs(ownerKey) {
  await connectDB();
  const rows = await CampAdsetConfig.find({ ownerKey }).lean();
  const map = {};
  for (const r of rows) map[String(r.adsetId)] = r;
  return map;
}

/**
 * Lưu cấu hình ngưỡng riêng của 1 nhóm.
 */
export async function setAdsetConfig(ownerKey, adsetId, patch) {
  await connectDB();
  await CampAdsetConfig.findOneAndUpdate(
    { ownerKey, adsetId: String(adsetId) },
    {
      $set: { ...patch, updatedAt: new Date() },
      $setOnInsert: { ownerKey, adsetId: String(adsetId) },
    },
    { upsert: true, strict: false }
  );
}

/**
 * Đưa toàn bộ ngưỡng riêng từng nhóm về NGƯỠNG CHUNG (sang ngày mới).
 *
 * ⚠️ IDEMPOTENT: mỗi cấu hình được đánh dấu `__day` = ngày đã reset.
 *    Nếu đã reset hôm nay rồi → GIỮ NGUYÊN (tránh xoá nâng ngưỡng vừa
 *    thực hiện trong cùng ngày).
 *
 * Đồng thời reset luôn danh sách nhóm đang giám sát (`monitored`) về ngưỡng
 * chung — vì đó mới là nơi hệ thống đọc ngưỡng khi quét.
 *
 * @returns {Promise<number>} số nhóm đã reset
 */
export async function resetConfigsToGlobal(ownerKey, globalCfg = {}) {
  const g = normalizeGlobal(globalCfg);
  const today = todayKey();
  await connectDB();
  const rows = await CampAdsetConfig.find({ ownerKey }).lean();

  // Nhóm đã reset hôm nay → giữ nguyên (kể cả ngưỡng đã được nâng).
  const alreadyReset = new Set(
    rows.filter((r) => String(r.__day || "") === today).map((r) => String(r.adsetId))
  );

  let count = 0;
  for (const row of rows) {
    if (alreadyReset.has(String(row.adsetId))) continue;
    await CampAdsetConfig.updateOne(
      { _id: row._id },
      {
        $set: {
          maxSpend: g.maxSpend,
          maxPrice: g.maxPrice,
          maxCpm: g.maxCpm,
          maxCpc: g.maxCpc,
          __day: today,
        },
        // Đã đưa về NGƯỠNG CHUNG → không còn là "tự đặt riêng".
        $unset: { __custom: "" },
      }
    );
    count++;
  }

  // Danh sách nhóm đang giám sát → đưa về ngưỡng chung (trừ nhóm đã reset
  // hôm nay thì giữ nguyên để không xoá nâng ngưỡng trong ngày).
  const cur = await CampSettings.findOne({ ownerKey })
    .select("monitored")
    .lean();
  const monitored = Array.isArray(cur?.monitored) ? cur.monitored : [];
  if (monitored.length) {
    const next = monitored.map((m) => {
      const id = String(m.adsetId || "");
      if (alreadyReset.has(id)) return m;
      return {
        ...m,
        maxSpend: g.maxSpend,
        maxPrice: g.maxPrice,
        maxCpm: g.maxCpm,
        maxCpc: g.maxCpc,
      };
    });
    await CampSettings.updateOne(
      { ownerKey },
      { $set: { monitored: next } },
      { upsert: true, strict: false }
    );
  }

  return count;
}

/**
 * (K) LAN NGƯỠNG CHUNG xuống các nhóm CHƯA TỰ ĐẶT NGƯỠNG RIÊNG.
 *
 * - Nhóm có cờ `__custom = true` (user đã TAY đặt ngưỡng riêng) → GIỮ NGUYÊN.
 * - Nhóm còn lại → đồng bộ ngưỡng GIÁ / CPM / CPC theo ngưỡng chung mới.
 *   ⚠️ KHÔNG ghi đè maxSpend (nó được hệ thống nâng tự động theo số KQ mới).
 *
 * @returns {Promise<{updated:number, kept:number}>}
 */
export async function applyGlobalThresholdsToGroups(ownerKey, globalCfg = {}) {
  const g = normalizeGlobal(globalCfg);
  await connectDB();
  const rows = await CampAdsetConfig.find({ ownerKey }).lean();
  if (!rows.length) return { updated: 0, kept: 0 };

  const customIds = new Set(
    rows.filter((r) => r.__custom).map((r) => String(r.adsetId))
  );

  let updated = 0;
  let kept = 0;
  for (const row of rows) {
    if (row.__custom) {
      kept++;
      continue;
    }
    await CampAdsetConfig.updateOne(
      { _id: row._id },
      {
        $set: {
          maxPrice: g.maxPrice,
          maxCpm: g.maxCpm,
          maxCpc: g.maxCpc,
        },
      }
    );
    updated++;
  }

  // Danh sách nhóm đang giám sát → đồng bộ theo ngưỡng chung (trừ nhóm
  // đã tự đặt ngưỡng riêng).
  const cur = await CampSettings.findOne({ ownerKey })
    .select("monitored")
    .lean();
  const monitored = Array.isArray(cur?.monitored) ? cur.monitored : [];
  if (monitored.length) {
    const next = monitored.map((m) => {
      if (customIds.has(String(m.adsetId || ""))) return m;
      return {
        ...m,
        maxPrice: g.maxPrice,
        maxCpm: g.maxCpm,
        maxCpc: g.maxCpc,
      };
    });
    await CampSettings.updateOne(
      { ownerKey },
      { $set: { monitored: next } },
      { upsert: true, strict: false }
    );
  }

  return { updated, kept };
}

/* ------------------------------------------------------------------ *
 *  2. "SANG NGÀY MỚI"
 * ------------------------------------------------------------------ */

/**
 * Xử lý SANG NGÀY MỚI (gọi 1 lần / vòng quét).
 *
 * - LẦN CHẠY ĐẦU (chưa có khoá ngày) → chỉ ghi nhận ngày, KHÔNG reset
 *   (tránh xoá cấu hình user đã tự thiết lập).
 * - NGÀY ĐỔI → reset mốc so sánh (mốc cũ = 0), đưa ngưỡng riêng về ngưỡng
 *   chung, xoá khoá nâng.
 *
 * @returns {Promise<{dayChanged:boolean, resetPrev:boolean, resetConfigs:number, firstRun:boolean}>}
 */
export async function rolloverDayIfNeeded(ownerKey, globalCfg = {}) {
  const today = todayKey();
  await connectDB();
  const doc = await CampSettings.findOne({ ownerKey })
    .select("dayKey")
    .lean();
  const lastDay = String(doc?.dayKey || "");

  if (!lastDay) {
    // ⭐ Lần chạy đầu tiên → chỉ ghi nhận ngày, KHÔNG reset gì.
    await CampSettings.updateOne(
      { ownerKey },
      { $set: { dayKey: today }, $setOnInsert: { ownerKey } },
      { upsert: true, strict: false }
    );
    return { dayChanged: false, resetPrev: false, resetConfigs: 0, firstRun: true };
  }
  if (lastDay === today) {
    return { dayChanged: false, resetPrev: false, resetConfigs: 0, firstRun: false };
  }

  // 1. Xoá mốc so sánh của TẤT CẢ kênh số (inbox/messages/click)
  //    → ngày mới coi mốc cũ = 0 → nâng ngưỡng theo toàn bộ KQ ngày mới.
  const resetPrev = await resetAllPrevMaps(ownerKey);

  // 2. Đưa ngưỡng riêng từng nhóm về ngưỡng chung
  const resetConfigs = await resetConfigsToGlobal(ownerKey, globalCfg);

  // 3. Xoá khoá chống nâng 2 lần (để ngày mới có thể nâng lại từ đầu)
  await clearRaiseLocks(ownerKey);

  await CampSettings.updateOne(
    { ownerKey },
    { $set: { dayKey: today }, $setOnInsert: { ownerKey } },
    { upsert: true, strict: false }
  );

  return { dayChanged: true, resetPrev, resetConfigs, firstRun: false };
}

/**
 * Xoá mốc so sánh của TẤT CẢ kênh số (inbox / messages / click) + legacy.
 * → lần quét kế tiếp coi mốc cũ = 0 (giống "lần đầu bật CPL").
 */
export async function resetAllPrevMaps(ownerKey) {
  await connectDB();
  const unset = {};
  for (const ch of PREV_CHANNELS) {
    unset[PREV_FIELDS[ch]] = "";
  }
  unset.prevResults = "";
  await CampSettings.updateOne(
    { ownerKey },
    { $unset: unset, $setOnInsert: { ownerKey } },
    { upsert: true, strict: false }
  );
  return true;
}

