import { connectDB } from "./db";
import {
  AdAccountProfile,
  AdGroup,
  CareCampEmployee,
  FbToken,
  User,
} from "./models";
import { GRAPH_BASE } from "./meta";
import { buildCookieHeader, CHROME_UA, baseHeaders, resolveFbCookies } from "./metaFetch";
import {
  formatMetaError,
  isLikelyMetaToken,
  sanitizeMetaToken,
} from "./metaToken";
import { toObjectId } from "./objectId";

const ZERO_DECIMAL = new Set([
  "VND", "JPY", "KRW", "CLP", "PYG", "VUV",
  "XAF", "XOF", "XPF", "BIF", "DJF", "GNF", "KMF", "MGA", "RWF", "UGX",
]);

const FIELD_SETS = [
  "id,name,account_id,account_status,disable_reason,currency,timezone_name,timezone_offset_hours_utc,balance,amount_spent,spend_cap,is_prepay_account,user_tasks,business{id,name},insights.date_preset(today){spend}",
  "id,name,account_id,account_status,disable_reason,currency,timezone_name,balance,amount_spent,spend_cap,is_prepay_account,user_tasks,business{id,name}",
  "id,name,account_id,account_status,disable_reason,currency,timezone_name,balance,amount_spent,spend_cap,is_prepay_account,business{id,name},insights.date_preset(today){spend}",
  "id,name,account_id,account_status,disable_reason,currency,timezone_name,balance,amount_spent,spend_cap,is_prepay_account,business{id,name}",
  "id,name,account_id,account_status,currency,timezone_name",
];

const STATUS = {
  1: ["Đang chạy", "green"],
  2: ["Tạm khóa", "red"],
  3: ["Nợ thanh toán", "orange"],
  7: ["Chờ xét duyệt", "orange"],
  8: ["Chờ tất toán", "orange"],
  9: ["Ân hạn", "orange"],
  100: ["Chờ đóng", "gray"],
  101: ["Đã đóng", "gray"],
  201: ["Đang chạy", "green"],
  202: ["Đã đóng", "gray"],
};

const DISABLE = {
  1: "Vi phạm chính sách quảng cáo",
  2: "Đang xét duyệt bản quyền",
  3: "Rủi ro thanh toán",
  4: "Tài khoản bị đóng do rủi ro",
  5: "Đang xét duyệt tài chính",
  6: "Vi phạm chính sách Business Manager",
  7: "Đóng vĩnh viễn",
  8: "Tài khoản đại lý không dùng",
  9: "Tài khoản không sử dụng",
  10: "Tài khoản dạng umbrella",
  11: "BM vi phạm chính sách toàn vẹn",
  12: "Thông tin tài khoản không đúng",
  13: "Gỡ chia sẻ pháp nhân",
  14: "Đang xét duyệt nội dung",
  15: "Tài khoản có dấu hiệu bị xâm phạm",
};

const RELATION = {
  owned: "BM sở hữu",
  client: "BM khách",
  direct: "Gắn với nick",
};

function cleanId(value) {
  return String(value || "").replace(/^act_/i, "").replace(/\D/g, "");
}

function majorUnits(raw, currency) {
  if (raw == null || raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  const major = ZERO_DECIMAL.has(String(currency || "").toUpperCase()) ? n : n / 100;
  return Math.round(major * 100) / 100;
}

function fmtMoney(n, currency) {
  if (n == null || !Number.isFinite(Number(n))) return "—";
  const cur = String(currency || "").toUpperCase();
  const digits = !cur || ZERO_DECIMAL.has(cur) ? 0 : 2;
  const num = Number(n).toLocaleString("vi-VN", {
    maximumFractionDigits: digits,
    minimumFractionDigits: 0,
  });
  return cur ? `${num} ${cur}` : num;
}

function taskList(raw) {
  if (Array.isArray(raw)) return raw.map((t) => String(t || "").toUpperCase()).filter(Boolean);
  if (typeof raw === "string" && raw.trim()) return [raw.trim().toUpperCase()];
  return [];
}

function permissionRank(tasks) {
  const set = new Set(taskList(tasks));
  if (set.has("MANAGE")) return 3;
  if (set.has("ADVERTISE")) return 2;
  if (set.has("ANALYZE") || set.has("AA_ANALYZE")) return 1;
  return 0;
}

export function permissionLabel(tasks) {
  const rank = permissionRank(tasks);
  if (rank >= 3) return "Quản trị — bật/tắt, tăng ngân sách";
  if (rank === 2) return "Được bật/tắt, tăng ngân sách";
  if (rank === 1) return "Chỉ xem";
  if (taskList(tasks).includes("DRAFT")) return "Chỉ soạn nháp";
  return "Chưa rõ quyền";
}

function moneyLines(doc) {
  const cur = doc.currency || "";
  const lines = [];
  if (doc.isPrepay) lines.push(`Số dư: ${fmtMoney(doc.balance, cur)}`);
  else if (doc.balance > 0) lines.push(`Dư nợ: ${fmtMoney(doc.balance, cur)}`);
  const cap = Number(doc.spendCap) || 0;
  if (cap > 0) {
    const left = cap - (Number(doc.amountSpent) || 0);
    lines.push(`Hạn mức: ${fmtMoney(cap, cur)}`);
    lines.push(`Còn: ${fmtMoney(left, cur)}`);
  } else {
    lines.push("Hạn mức: không giới hạn");
  }
  return lines;
}

function healthFlags(doc) {
  const status = Number(doc.accountStatus);
  const alive = status === 1 || status === 9 || status === 201;
  const dead = [2, 3, 7, 8, 100, 101, 202].includes(status);
  const cap = Number(doc.spendCap) || 0;
  const spent = Number(doc.amountSpent) || 0;
  const remaining = cap > 0 ? cap - spent : null;
  const th = String(doc.currency || "").toUpperCase() === "VND" ? 100000 : 20;
  const lowRemaining = remaining != null && remaining < th;
  const lowPrepaid = !!doc.isPrepay && doc.balance != null && Number(doc.balance) < th;
  const lowBalance = !dead && (lowRemaining || lowPrepaid);
  const nearCap = !dead && cap > 0 && spent / cap >= 0.8;
  return { alive, dead, lowBalance, nearCap };
}

export function adsManagerUrl(accountId, bmId) {
  const id = cleanId(accountId);
  const url = new URL("https://adsmanager.facebook.com/adsmanager/manage/campaigns");
  url.searchParams.set("act", id);
  if (bmId) url.searchParams.set("business_id", String(bmId));
  return url.toString();
}

function toView(doc, groupName, holderName) {
  const flags = healthFlags(doc);
  const status = STATUS[Number(doc.accountStatus)] || ["Chưa có số liệu", "gray"];
  const reasonCode = Number(doc.disableReason);
  const disableLabel =
    reasonCode > 0 ? DISABLE[reasonCode] || `Mã lý do ${reasonCode}` : "—";
  return {
    id: String(doc._id),
    ownerKey: doc.ownerKey,
    holderName: holderName || doc.ownerKey,
    accountId: doc.accountId,
    fbName: doc.fbName || doc.accountId,
    nickname: doc.nickname || "",
    note: doc.note || "",
    assigneeKey: doc.assigneeKey || "",
    assigneeName: doc.assigneeName || "",
    groupId: doc.groupId || "",
    groupName: groupName || "",
    bmId: doc.bmId || "",
    bmName: doc.bmName || "",
    relation: doc.relation || "",
    relationLabel: RELATION[doc.relation] || "",
    currency: doc.currency || "",
    timezoneName: doc.timezoneName || "",
    zoneLabel: [doc.currency || "—", doc.timezoneName || "Chưa rõ múi giờ"].join(" · "),
    statusLabel: status[0],
    statusTone: status[1],
    disableLabel,
    moneyLines: moneyLines(doc),
    spentTodayLabel: doc.spentToday == null ? "—" : fmtMoney(doc.spentToday, doc.currency),
    permLabel: permissionLabel(doc.tasks),
    canManage: permissionRank(doc.tasks) >= 2,
    isPrepay: !!doc.isPrepay,
    missing: !!doc.missing,
    syncError: doc.syncError || "",
    syncedAt: doc.syncedAt || null,
    adsUrl: adsManagerUrl(doc.accountId, doc.bmId),
    ...flags,
  };
}

async function graphOnce(pathOrUrl, token, params = {}, cookies = "") {
  const absolute = /^https?:/i.test(pathOrUrl);
  const url = absolute
    ? new URL(pathOrUrl)
    : new URL(`${GRAPH_BASE}/${String(pathOrUrl).replace(/^\//, "")}`);
  if (!absolute) {
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        url.searchParams.set(key, String(value));
      }
    });
    url.searchParams.set("access_token", token);
  }

  // Token app1 (EAAB…) của Meta được kiểm tra ở tầng phiên đăng nhập:
  // thiếu cookie `c_user`/`xs` thì Meta trả code 1 "Invalid request.".
  const headers = baseHeaders(cookies);
  if (!headers.Cookie) {
    // Không truyền cookie → tra theo token trong DB.
    const auto = buildCookieHeader(await resolveFbCookies("", token));
    if (auto) headers.Cookie = auto;
  }

  const res = await fetch(url.toString(), { headers, cache: "no-store" });
  const data = await res.json();
  if (data?.error) {
    const err = new Error(data.error.message || "Lỗi Meta API");
    err.metaError = data.error;
    throw err;
  }
  return data;
}

function isFieldError(error) {
  const code = error?.metaError?.code;
  const message = String(error?.message || "");
  return code === 100 || /unknown field|nonexisting field|tried accessing nonexisting field/i.test(message);
}

async function graphAll(path, token, params, cap = 400, cookies = "") {
  const fieldSets = params.fieldSets || [params.fields];
  let last;
  for (const fields of fieldSets) {
    try {
      const rows = [];
      let page = await graphOnce(path, token, {
        ...params,
        fields,
        fieldSets: undefined,
        limit: params.limit || 50,
      }, cookies);
      rows.push(...(page.data || []));
      let guard = 0;
      while (page?.paging?.next && rows.length < cap && guard < 20) {
        guard += 1;
        page = await graphOnce(page.paging.next, token, {}, cookies);
        rows.push(...(page.data || []));
      }
      return rows.slice(0, cap);
    } catch (e) {
      last = e;
      if (!isFieldError(e)) throw e;
    }
  }
  throw last || new Error("Không đọc được dữ liệu Meta");
}

function readHealth(node, extra = {}) {
  const currency = node.currency || "";
  const spendRaw = node.insights?.data?.[0]?.spend;
  return {
    fbName: node.name || "",
    currency,
    timezoneName: node.timezone_name || "",
    accountStatus: node.account_status == null ? null : Number(node.account_status),
    disableReason: node.disable_reason == null ? null : Number(node.disable_reason),
    balance: majorUnits(node.balance, currency),
    spendCap: majorUnits(node.spend_cap, currency),
    amountSpent: majorUnits(node.amount_spent, currency),
    spentToday:
      spendRaw == null || spendRaw === "" || !Number.isFinite(Number(spendRaw))
        ? null
        : Number(spendRaw),
    isPrepay: !!node.is_prepay_account,
    tasks: taskList(node.user_tasks),
    bmId: extra.bmId || node.business?.id || "",
    bmName: extra.bmName || node.business?.name || "",
    relation: extra.relation || (node.business?.id ? "owned" : "direct"),
  };
}

async function defaultAssignee(ownerKey) {
  await connectDB();
  if (ownerKey === "global") {
    const admin = await User.findOne({ role: "admin", active: true }).select("name email").lean();
    return { key: admin?.email || "", name: admin?.name || "Admin" };
  }
  const user = await User.findOne({
    $or: [{ email: ownerKey }, { employeeKey: ownerKey }],
  })
    .select("name email")
    .lean();
  return { key: user?.email || ownerKey, name: user?.name || ownerKey };
}

async function holderNames() {
  const [emps, users] = await Promise.all([
    CareCampEmployee.find({}).select("employeeKey name").lean(),
    User.find({ active: true }).select("name email employeeKey role").lean(),
  ]);
  const map = new Map();
  for (const emp of emps) map.set(emp.employeeKey, emp.name);
  for (const user of users) {
    map.set(user.email, user.name);
    if (user.employeeKey) map.set(user.employeeKey, user.name);
    if (user.role === "admin" && !map.get("global")) map.set("global", user.name);
  }
  return map;
}

export async function ensureLegacyToken(ownerKey) {
  await connectDB();
  const emp = await CareCampEmployee.findOne({ employeeKey: ownerKey }).lean();
  const accessToken = String(emp?.accessToken || "").trim();
  if (!accessToken) return null;

  // Không tạo bản ghi token từ giá trị rác (mật khẩu, "123456", ...)
  if (!isLikelyMetaToken(accessToken)) return null;

  let row = await FbToken.findOne({ ownerKey, accessToken });
  if (!row) {
    await FbToken.updateMany({ ownerKey, isPrimary: true }, { $set: { isPrimary: false } });
    try {
      row = await FbToken.create({
        ownerKey,
        label: "Token chính",
        accessToken,
        isPrimary: true,
      });
    } catch {
      row = await FbToken.findOne({ ownerKey, accessToken });
    }
  } else if (!row.isPrimary) {
    await FbToken.updateMany({ ownerKey, isPrimary: true }, { $set: { isPrimary: false } });
    row.isPrimary = true;
    await row.save();
  }
  return row;
}
async function setPrimaryToken(row) {
  await FbToken.updateMany({ ownerKey: row.ownerKey }, { $set: { isPrimary: false } });
  row.isPrimary = true;
  await row.save();
  await CareCampEmployee.findOneAndUpdate(
    { employeeKey: row.ownerKey },
    {
      $set: { accessToken: row.accessToken },
      $setOnInsert: { employeeKey: row.ownerKey, name: row.fbUserName || row.ownerKey },
    },
    { upsert: true }
  );
}
export async function accountTokenMap(ownerKey) {
  await connectDB();
  const profiles = await AdAccountProfile.find({
    ownerKey,
    missing: { $ne: true },
    tokenId: { $ne: "" },
  })
    .select("accountId tokenId")
    .lean();
  const tokenIds = [...new Set(profiles.map((row) => row.tokenId).filter(Boolean))];
  if (!tokenIds.length) return new Map();

  // `tokenId` lưu dạng STRING trong DB, còn `FbToken._id` là ObjectId.
  // Mongoose KHÔNG tự cast string → ObjectId trong `$in`, nên phải tự ép.
  const tokens = await FbToken.find({
    _id: { $in: tokenIds.map((id) => toObjectId(id)).filter(Boolean) },
  })
    .select("accessToken")
    .lean();

  const byId = new Map(tokens.map((row) => [String(row._id), row.accessToken]));
  const map = new Map();
  for (const row of profiles) {
    const token = byId.get(String(row.tokenId));
    if (token) map.set(row.accountId, token);
  }
  return map;
}

export async function bucketAccountTokens(ownerKey, ids, fallback = "") {
  const map = await accountTokenMap(ownerKey);
  const groups = new Map();
  for (const raw of ids) {
    const id = cleanId(raw);
    if (!id) continue;
    const token = map.get(id) || fallback || "";
    if (!token) continue;
    if (!groups.has(token)) groups.set(token, []);
    groups.get(token).push(id);
  }
  return [...groups.entries()].map(([token, accIds]) => ({ token, ids: accIds }));
}

export async function resolveAccountToken(ownerKey, accountId) {
  const map = await accountTokenMap(ownerKey);
  return map.get(cleanId(accountId)) || "";
}

export async function syncToken(row) {
  const token = row.accessToken;
  let me;
  // Cookie phiên Facebook do extension lấy giúp — cần cho token app1 (EAAB…).
  const cookies = row.fbCookies || "";
  try {
    me = await graphOnce("me", token, { fields: "id,name" }, cookies);
  } catch (e) {
    row.lastError = e.message || "Token không dùng được";
    row.lastSyncAt = new Date();
    await row.save();
    throw new Error(row.lastError);
  }
  row.fbUserId = me.id || "";
  row.fbUserName = me.name || "";

  const warnings = [];
  const found = new Map();
  const take = (nodes, extra) => {
    for (const node of nodes) {
      const id = cleanId(node.account_id || node.id);
      if (!id || found.has(id)) continue;
      found.set(id, readHealth(node, extra));
    }
  };

  let businesses = [];
  try {
    businesses = await graphAll("me/businesses", token, { fields: "id,name", limit: 50 }, 80, cookies);
  } catch (e) {
    warnings.push(`Không đọc được Business Manager: ${e.message}`);
  }

  // Đọc TẤT CẢ edge của MỌI BM SONG SONG. Trước đây vòng lặp tuần tự:
  // mỗi cặp (BM × 2 edge) ~0.4-1s, với nhiều BM là vài giây chờ.
  const bmJobs = [];
  for (const bm of businesses) {
    for (const [edge, relation] of [
      ["owned_ad_accounts", "owned"],
      ["client_ad_accounts", "client"],
    ]) {
      bmJobs.push(
        graphAll(
          `${bm.id}/${edge}`,
          token,
          { fieldSets: FIELD_SETS, limit: 50 },
          400,
          cookies
        )
          .then((nodes) => ({ ok: true, nodes, bm, relation }))
          .catch((e) => ({ ok: false, error: e.message, bm }))
      );
    }
  }
  const bmResults = await Promise.all(bmJobs);
  for (const r of bmResults) {
    if (r.ok) {
      take(r.nodes, { bmId: r.bm.id, bmName: r.bm.name || "", relation: r.relation });
    } else {
      warnings.push(`${r.bm.name || r.bm.id}: ${r.error}`);
    }
  }

  // `me/adaccounts` chạy SONG SONG với vòng BM (không phụ thuộc nhau).
  const directAccountsJob = graphAll(
    "me/adaccounts",
    token,
    { fieldSets: FIELD_SETS, limit: 100 },
    400,
    cookies
  )
    .then((nodes) => ({ ok: true, nodes }))
    .catch((e) => ({ ok: false, error: e.message }));

  const directResult = await directAccountsJob;
  if (directResult.ok) {
    take(directResult.nodes, { relation: "direct" });
  } else {
    if (!found.size)
      throw new Error(directResult.error || "Không lấy được tài khoản quảng cáo");
    warnings.push(directResult.error);
  }

  const assignee = await defaultAssignee(row.ownerKey);
  const tokenId = String(row._id);
  const ids = [...found.keys()];

  // Đọc TẤT CẢ profile hiện có trong 1 lần truy vấn (thay vì 128 lần
  // findOne tuần tự — mỗi lần ~70ms vì MongoDB Atlas ở Singapore).
  const existingRows = await AdAccountProfile.find({
    ownerKey: row.ownerKey,
    accountId: { $in: ids },
  })
    .select("accountId tokenId tasks missing")
    .lean();
  const existingMap = new Map(existingRows.map((e) => [e.accountId, e]));

  // Gom tất cả thao tác ghi vào 1 bulkWrite — nhanh hơn nhiều so với
  // updateOne tuần tự (128 tài khoản: ~17s -> ~2s).
  const ops = [];
  for (const [accountId, health] of found) {
    const existing = existingMap.get(accountId);
    const keepToken =
      existing?.tokenId &&
      existing.tokenId !== tokenId &&
      !existing.missing &&
      permissionRank(existing.tasks) > permissionRank(health.tasks);
    const patch = {
      ...health,
      tokenId: keepToken ? existing.tokenId : tokenId,
      tasks: keepToken ? existing.tasks : health.tasks,
      missing: false,
      syncError: "",
      syncedAt: new Date(),
    };
    ops.push({
      updateOne: {
        filter: { ownerKey: row.ownerKey, accountId },
        update: {
          $set: patch,
          $setOnInsert: {
            ownerKey: row.ownerKey,
            accountId,
            nickname: "",
            note: "",
            groupId: "",
            assigneeKey: assignee.key,
            assigneeName: assignee.name,
          },
        },
        upsert: true,
      },
    });
  }

  if (ops.length) {
    // Chunk 100 để không vượt giới hạn 16MB/lệnh của MongoDB.
    for (let i = 0; i < ops.length; i += 100) {
      await AdAccountProfile.bulkWrite(ops.slice(i, i + 100), { ordered: false });
    }
  }

  await AdAccountProfile.updateMany(
    { ownerKey: row.ownerKey, tokenId, accountId: { $nin: ids } },
    {
      $set: {
        missing: true,
        syncError: "Không còn thấy tài khoản này qua token vừa đồng bộ.",
      },
    }
  );

  row.lastError = "";
  row.warning = warnings.slice(0, 3).join(" · ");
  row.lastSyncAt = new Date();
  await row.save();
  return { count: found.size, warnings };
}

export async function addToken(ownerKey, { label, accessToken, makePrimary }) {
  const token = sanitizeMetaToken(accessToken);
  if (!isLikelyMetaToken(token)) {
    throw new Error(
      "Token không hợp lệ: định dạng không giống Access Token của Facebook (phải bắt đầu bằng EAA… và dài >= 40 ký tự)."
    );
  }
  let me;
  try {
    me = await graphOnce("me", token, { fields: "id,name" });
  } catch (e) {
    const code = e?.metaError?.code;
    throw new Error(
      `${formatMetaError(e?.metaError?.message || e.message, code, "verify")}`
    );
  }

  await connectDB();
  let row = await FbToken.findOne({ ownerKey, accessToken: token });
  if (!row) {
    const count = await FbToken.countDocuments({ ownerKey });
    row = await FbToken.create({
      ownerKey,
      label: String(label || "").trim() || `Nick ${count + 1}`,
      accessToken: token,
      fbUserId: me.id || "",
      fbUserName: me.name || "",
      isPrimary: false,
    });
  } else {
    row.label = String(label || "").trim() || row.label;
    row.fbUserId = me.id || row.fbUserId;
    row.fbUserName = me.name || row.fbUserName;
    row.lastError = "";
    await row.save();
  }

  const hasPrimary = await FbToken.exists({ ownerKey, isPrimary: true, _id: { $ne: row._id } });
  if (makePrimary || !hasPrimary) await setPrimaryToken(row);

  try {
    const result = await syncToken(row);
    let message = `Đã lưu token của ${row.fbUserName || "nick này"}, kéo được ${result.count} tài khoản.`;
    if (result.warnings.length) message += ` Một số BM báo: ${result.warnings[0]}`;
    return { message };
  } catch (e) {
    return { message: `Đã lưu token nhưng chưa đồng bộ được: ${e.message}` };
  }
}

export async function deleteToken(row) {
  const ownerKey = row.ownerKey;
  const wasPrimary = !!row.isPrimary;
  const tokenId = String(row._id);
  await AdAccountProfile.updateMany(
    { ownerKey, tokenId },
    { $set: { missing: true, syncError: "Token đã gỡ. Bấm Gỡ khỏi danh sách nếu không còn dùng." } }
  );
  await FbToken.deleteOne({ _id: row._id });
  if (wasPrimary) {
    const next = await FbToken.findOne({ ownerKey }).sort({ updatedAt: -1 });
    if (next) await setPrimaryToken(next);
    else await CareCampEmployee.updateOne({ employeeKey: ownerKey }, { $set: { accessToken: "" } });
  }
}

export async function markPrimary(row) {
  await setPrimaryToken(row);
}

export async function saveGroup({ id, ownerKey, name, note, isAdmin }) {
  await connectDB();
  const clean = String(name || "").trim().slice(0, 80);
  if (!clean) throw new Error("Hãy nhập tên nhóm.");
  const noteText = String(note || "").trim().slice(0, 300);
  if (id) {
    const query = { _id: id };
    if (!isAdmin) query.ownerKey = ownerKey;
    const group = await AdGroup.findOne(query);
    if (!group) throw new Error("Không tìm thấy nhóm.");
    const dup = await AdGroup.findOne({
      ownerKey: group.ownerKey,
      name: clean,
      _id: { $ne: group._id },
    }).lean();
    if (dup) throw new Error("Đã có nhóm trùng tên.");
    group.name = clean;
    group.note = noteText;
    await group.save();
    return group;
  }
  const dup = await AdGroup.findOne({ ownerKey, name: clean }).lean();
  if (dup) throw new Error("Đã có nhóm trùng tên.");
  return AdGroup.create({ ownerKey, name: clean, note: noteText });
}

export async function removeGroup(id, ownerKey, isAdmin) {
  await connectDB();
  const query = { _id: id };
  if (!isAdmin) query.ownerKey = ownerKey;
  const group = await AdGroup.findOne(query);
  if (!group) throw new Error("Không tìm thấy nhóm.");
  await AdGroup.deleteOne({ _id: group._id });
  await AdAccountProfile.updateMany({ groupId: String(group._id) }, { $set: { groupId: "" } });
}

async function peopleList() {
  const users = await User.find({ active: true }).select("name email").sort({ name: 1 }).lean();
  return users.map((user) => ({ key: user.email, name: user.name || user.email }));
}

export async function updateAccounts(ids, patch, { ownerKey, isAdmin, lenient }) {
  await connectDB();
  const rows = await AdAccountProfile.find({ _id: { $in: ids } });
  let updated = 0;
  let skipped = 0;
  const people = patch.assigneeKey !== undefined ? await peopleList() : [];
  const assignee = people.find((person) => person.key === patch.assigneeKey);

  for (const row of rows) {
    if (!isAdmin && row.ownerKey !== ownerKey) {
      skipped += 1;
      continue;
    }
    const next = {};
    if (patch.nickname !== undefined) next.nickname = String(patch.nickname || "").trim().slice(0, 120);
    if (patch.note !== undefined) next.note = String(patch.note || "").trim().slice(0, 500);
    if (patch.groupId !== undefined) {
      const groupId = String(patch.groupId || "");
      if (groupId) {
        const group = await AdGroup.findById(groupId).lean();
        if (!group || group.ownerKey !== row.ownerKey) {
          if (lenient) {
            skipped += 1;
            continue;
          }
          throw new Error("Nhóm không thuộc người đang giữ tài khoản này.");
        }
      }
      next.groupId = groupId;
    }
    if (patch.assigneeKey !== undefined) {
      next.assigneeKey = patch.assigneeKey ? String(patch.assigneeKey) : "";
      next.assigneeName = patch.assigneeKey ? assignee?.name || "" : "";
    }
    await AdAccountProfile.updateOne({ _id: row._id }, { $set: next });
    updated += 1;
  }
  return { updated, skipped };
}

export async function removeProfiles(ids, { ownerKey, isAdmin }) {
  await connectDB();
  const query = { _id: { $in: ids } };
  if (!isAdmin) query.ownerKey = ownerKey;
  const result = await AdAccountProfile.deleteMany(query);
  return result.deletedCount || 0;
}

export async function loadToken(id, ownerKey, isAdmin) {
  await connectDB();
  const row = await FbToken.findById(id);
  if (!row) throw new Error("Không tìm thấy token.");
  if (!isAdmin && row.ownerKey !== ownerKey) throw new Error("Không có quyền với token này.");
  return row;
}

function maskToken(token) {
  const value = String(token || "");
  if (!value) return "";
  return value.length <= 8 ? "••••" : `••••${value.slice(-6)}`;
}

export async function pickerData(ownerKey) {
  await connectDB();
  const [groups, rows] = await Promise.all([
    AdGroup.find({ ownerKey }).sort({ name: 1 }).lean(),
    AdAccountProfile.find({ ownerKey, missing: { $ne: true } }).sort({ fbName: 1 }).lean(),
  ]);
  const groupName = new Map(groups.map((group) => [String(group._id), group.name]));
  const accounts = rows.map((row) => ({
    accountId: row.accountId,
    name: row.fbName || row.accountId,
    nickname: row.nickname || "",
    groupId: row.groupId || "",
    groupName: groupName.get(row.groupId) || "",
    currency: row.currency || "",
    status: row.accountStatus ?? "",
  }));
  const count = {};
  for (const account of accounts) {
    if (account.groupId) count[account.groupId] = (count[account.groupId] || 0) + 1;
  }
  return {
    groups: groups.map((group) => ({
      id: String(group._id),
      name: group.name,
      note: group.note || "",
      ownerKey,
      count: count[String(group._id)] || 0,
    })),
    accounts,
  };
}

export async function dashboard(ownerKey, { isAdmin }) {
  await connectDB();
  if (isAdmin) {
    const emps = await CareCampEmployee.find({ accessToken: { $ne: "" } }).select("employeeKey").lean();
    for (const emp of emps) {
      try {
        await ensureLegacyToken(emp.employeeKey);
      } catch {
        /* một nick lỗi không chặn cả bảng */
      }
    }
  } else {
    await ensureLegacyToken(ownerKey);
  }

  const tokenQuery = isAdmin ? {} : { ownerKey };
  const [tokens, groups, profiles, names, people] = await Promise.all([
    FbToken.find(tokenQuery).sort({ isPrimary: -1, updatedAt: -1 }).lean(),
    AdGroup.find(tokenQuery).sort({ name: 1 }).lean(),
    AdAccountProfile.find(tokenQuery).sort({ fbName: 1 }).lean(),
    holderNames(),
    peopleList(),
  ]);

  const groupName = new Map(groups.map((group) => [String(group._id), group.name]));
  const accounts = profiles.map((row) =>
    toView(row, groupName.get(row.groupId) || "", names.get(row.ownerKey) || row.ownerKey)
  );
  const count = {};
  for (const account of accounts) {
    if (!account.missing && account.groupId) {
      count[account.groupId] = (count[account.groupId] || 0) + 1;
    }
  }

  return {
    isAdmin: !!isAdmin,
    people,
    tokens: tokens.map((row) => ({
      id: String(row._id),
      ownerKey: row.ownerKey,
      holderName: names.get(row.ownerKey) || row.ownerKey,
      label: row.label || "Token",
      fbUserName: row.fbUserName || "",
      fbUserId: row.fbUserId || "",
      isPrimary: !!row.isPrimary,
      masked: maskToken(row.accessToken),
      lastError: row.lastError || "",
      warning: row.warning || "",
      lastSyncAt: row.lastSyncAt || null,
    })),
    groups: groups.map((group) => ({
      id: String(group._id),
      ownerKey: group.ownerKey,
      ownerName: names.get(group.ownerKey) || group.ownerKey,
      name: group.name,
      note: group.note || "",
      count: count[String(group._id)] || 0,
    })),
    accounts,
  };
}
