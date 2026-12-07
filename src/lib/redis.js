/**
 * TẦNG REDIS TRỪU TƯỢNG
 * ==================================================================
 * Một API duy nhất, hoạt động được trên 3 môi trường:
 *
 *   1. Vercel Serverless  → Upstash Redis (REST) + @upstash/realtime
 *   2. VPS tự host       → ioredis (Redis thật, có pub/sub native)
 *   3. Dev / không Redis → in-memory Map (fallback, KHÔNG dùng được khi
 *                           deploy nhiều instance — nhưng không crash)
 *
 * Mục đích (với 100.000 người dùng):
 *   - Pub/Sub realtime: thay EventEmitter in-memory (chết trên serverless)
 *   - Cache: config, Page Access Token, template marketing
 *   - Lock: thay lock trong MongoDB (1 round-trip thay vì 2)
 *   - Rate limit: token bucket chống vượt giới hạn Meta API
 *
 * Tất cả hàm đều **fail-safe**: nếu Redis lỗi hoặc không có, hàm trả về
 * giá trị mặc định hợp lý thay vì ném lỗi — vì hệ thống phải chạy được
 * dù Redis chết.
 */

import { Redis } from "@upstash/redis";
import { Realtime } from "@upstash/realtime";

/* ------------------------------------------------------------------ *
 *  Cấu hình & phát hiện backend
 * ------------------------------------------------------------------ */

const UPSTASH_URL = String(process.env.UPSTASH_REDIS_REST_URL || "").trim();
const UPSTASH_TOKEN = String(process.env.UPSTASH_REDIS_REST_TOKEN || "").trim();
const REALTIME_URL = String(process.env.UPSTASH_REDIS_REALTIME_URL || "").trim();
const REDIS_URL = String(process.env.REDIS_URL || "").trim();

/** "upstash" | "ioredis" | "memory" */
let backend = "memory";
let upstash = null;
let ioredisClient = null;
let realtime = null;
let ioredisReady = null;

/**
 * Chọn backend 1 lần, cache trong globalThis để không khởi tạo lại
 * mỗi request (Next.js dev HMR + mỗi lambda của Vercel).
 */
function detectBackend() {
  const g = globalThis;
  if (g.__redisBackend) return g.__redisBackend;

  if (UPSTASH_URL && UPSTASH_TOKEN) {
    try {
      upstash = new Redis({ url: UPSTASH_URL, token: UPSTASH_TOKEN });
      backend = "upstash";
    } catch {
      backend = "memory";
    }
  } else if (REDIS_URL) {
    backend = "ioredis";
  } else {
    backend = "memory";
  }

  g.__redisBackend = backend;
  return backend;
}

/** Lấy client ioredis (lazy, chỉ 1 kết nối cho cả process). */
async function getIoredis() {
  if (ioredisClient) return ioredisClient;
  if (!ioredisReady) {
    ioredisReady = (async () => {
      const { default: RedisIORedis } = await import("ioredis");
      const client = new RedisIORedis(REDIS_URL, {
        maxRetriesPerRequest: 2,
        enableReadyCheck: true,
        lazyConnect: false,
        // Pub/Sub cần kết nối riêng (Redis không cho subscribe trên
        // connection đang dùng cho lệnh thường).
        maxRetriesPerRequest: null,
      });
      client.on("error", (e) => {
        console.warn("[redis] ioredis error:", e?.message);
      });
      ioredisClient = client;
      return client;
    })().catch((e) => {
      console.warn("[redis] Không kết nối được ioredis:", e?.message);
      return null;
    });
  }
  return ioredisReady;
}

/** Lấy client Upstash realtime (chỉ dùng cho pub/sub). */
function getRealtime() {
  if (realtime) return realtime;
  if (!REALTIME_URL) return null;
  try {
    realtime = new Realtime({ url: REALTIME_URL, token: UPSTASH_TOKEN });
  } catch {
    realtime = null;
  }
  return realtime;
}

/** Có hỗ trợ pub/sub thật hay không? */
export function supportsPubSub() {
  const b = detectBackend();
  return b === "ioredis" || (b === "upstash" && !!REALTIME_URL);
}

export function redisBackend() {
  return detectBackend();
}

/* ------------------------------------------------------------------ *
 *  Fallback in-memory (chỉ dùng cho dev / khi không có Redis)
 * ------------------------------------------------------------------ */

const g = globalThis;
if (!g.__redisMemory) {
  g.__redisMemory = new Map();
  // Dọn mỗi 60s để tránh rò rỉ bộ nhớ khi dev lâu.
  if (typeof setInterval !== "undefined") {
    const timer = setInterval(() => {
      const now = Date.now();
      for (const [k, v] of g.__redisMemory) {
        if (v.expiresAt && v.expiresAt <= now) g.__redisMemory.delete(k);
      }
    }, 60_000);
    if (typeof timer.unref === "function") timer.unref();
  }
}

function memGet(key) {
  const hit = g.__redisMemory.get(key);
  if (!hit) return null;
  if (hit.expiresAt && hit.expiresAt <= Date.now()) {
    g.__redisMemory.delete(key);
    return null;
  }
  return hit.value;
}

function memSet(key, value, ttlSec) {
  g.__redisMemory.set(key, {
    value,
    expiresAt: ttlSec ? Date.now() + ttlSec * 1000 : 0,
  });
}

/* ------------------------------------------------------------------ *
 *  API: Cache (GET/SET/DEL)
 * ------------------------------------------------------------------ */

/**
 * Đọc giá trị từ cache.
 * @returns {Promise<any>} null nếu không có
 */
export async function cacheGet(key) {
  try {
    const b = detectBackend();
    if (b === "upstash") return await upstash.get(key);
    if (b === "ioredis") {
      const c = await getIoredis();
      if (!c) return memGet(key);
      const raw = await c.get(key);
      if (raw == null) return null;
      try {
        return JSON.parse(raw);
      } catch {
        return raw;
      }
    }
  } catch (e) {
    console.warn("[redis] cacheGet lỗi:", e?.message);
  }
  return memGet(key);
}

/**
 * Ghi giá trị vào cache.
 * @param {number} ttlSec  TTL (0 = không hết hạn)
 */
export async function cacheSet(key, value, ttlSec = 0) {
  try {
    const b = detectBackend();
    if (b === "upstash") {
      if (ttlSec > 0) await upstash.set(key, value, { ex: ttlSec });
      else await upstash.set(key, value);
      return true;
    }
    if (b === "ioredis") {
      const c = await getIoredis();
      if (c) {
        const raw = JSON.stringify(value);
        if (ttlSec > 0) await c.set(key, raw, "EX", ttlSec);
        else await c.set(key, raw);
        return true;
      }
    }
  } catch (e) {
    console.warn("[redis] cacheSet lỗi:", e?.message);
  }
  memSet(key, value, ttlSec);
  return false;
}

export async function cacheDel(key) {
  try {
    const b = detectBackend();
    if (b === "upstash") {
      await upstash.del(key);
      return true;
    }
    if (b === "ioredis") {
      const c = await getIoredis();
      if (c) {
        await c.del(key);
        return true;
      }
    }
  } catch (e) {
    console.warn("[redis] cacheDel lỗi:", e?.message);
  }
  g.__redisMemory.delete(key);
  return false;
}

/**
 * Lấy nhiều key cùng lúc (1 round-trip thay vì N).
 * @param {string[]} keys
 * @returns {Promise<Record<string, any>>}
 */
export async function cacheMGet(keys) {
  if (!keys?.length) return {};
  try {
    const b = detectBackend();
    if (b === "upstash") {
      const vals = await upstash.mget(...keys);
      const out = {};
      keys.forEach((k, i) => {
        out[k] = vals?.[i] ?? null;
      });
      return out;
    }
    if (b === "ioredis") {
      const c = await getIoredis();
      if (c) {
        const vals = await c.mget(...keys);
        const out = {};
        keys.forEach((k, i) => {
          if (vals?.[i] == null) {
            out[k] = null;
            return;
          }
          try {
            out[k] = JSON.parse(vals[i]);
          } catch {
            out[k] = vals[i];
          }
        });
        return out;
      }
    }
  } catch (e) {
    console.warn("[redis] cacheMGet lỗi:", e?.message);
  }
  const out = {};
  for (const k of keys) out[k] = memGet(k);
  return out;
}

/* ------------------------------------------------------------------ *
 *  API: Lock phân tán
 * ------------------------------------------------------------------ */

/**
 * Khoá phân tán (thay cho lock trong MongoDB).
 *
 * Dùng `SET key token NX EX ttl` — chỉ 1 round-trip, atomic.
 *
 * @param {string} key
 * @param {number} ttlSec
 * @returns {Promise<string|null>} token nếu khoá được, null nếu đã có người giữ
 */
export async function acquireLock(key, ttlSec = 60) {
  const token = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  try {
    const b = detectBackend();
    if (b === "upstash") {
      const res = await upstash.set(`lock:${key}`, token, { nx: true, ex: ttlSec });
      return res === "OK" ? token : null;
    }
    if (b === "ioredis") {
      const c = await getIoredis();
      if (c) {
        const res = await c.set(`lock:${key}`, token, "EX", ttlSec, "NX");
        return res === "OK" ? token : null;
      }
    }
  } catch (e) {
    console.warn("[redis] acquireLock lỗi:", e?.message);
  }
  // Fallback in-memory: dùng Set (KHÔNG an toàn khi nhiều instance).
  if (!g.__redisLocks) g.__redisLocks = new Set();
  if (g.__redisLocks.has(key)) return null;
  g.__redisLocks.add(key);
  setTimeout(() => g.__redisLocks.delete(key), ttlSec * 1000).unref?.();
  return token;
}

/**
 * Nhả khoá (chỉ nhả nếu token khớp — tránh xoá nhầm khoá của người khác).
 */
export async function releaseLock(key, token) {
  if (!token) return false;
  try {
    const b = detectBackend();
    if (b === "upstash") {
      // Lua script: so token rồi xoá — atomic.
      await upstash.eval(
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
        ["lock:" + key],
        [token]
      );
      return true;
    }
    if (b === "ioredis") {
      const c = await getIoredis();
      if (c) {
        await c.eval(
          "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
          1,
          "lock:" + key,
          token
        );
        return true;
      }
    }
  } catch (e) {
    console.warn("[redis] releaseLock lỗi:", e?.message);
  }
  g.__redisLocks?.delete(key);
  return false;
}

/* ------------------------------------------------------------------ *
 *  API: Rate limit (token bucket / fixed window)
 * ------------------------------------------------------------------ */

/**
 * Chống vượt rate limit của Meta.
 *
 * Dùng cơ chế fixed-window với INCR + EXPIRE (2 lệnh nhưng chạy song song
 * qua pipeline, vẫn nhanh hơn nhiều so với lock MongoDB).
 *
 * @param {string} key     ví dụ "ratelimit:graph:page_123"
 * @param {number} limit   số lần tối đa trong window
 * @param {number} windowSec
 * @returns {Promise<{allowed:boolean, remaining:number, resetIn:number}>}
 */
export async function rateLimit(key, limit, windowSec = 60) {
  const fullKey = `rl:${key}`;
  try {
    const b = detectBackend();
    if (b === "upstash") {
      const count = await upstash.incr(fullKey);
      if (count === 1) await upstash.expire(fullKey, windowSec);
      const allowed = Number(count) <= limit;
      return {
        allowed,
        remaining: Math.max(0, limit - Number(count)),
        resetIn: windowSec,
      };
    }
    if (b === "ioredis") {
      const c = await getIoredis();
      if (c) {
        const count = await c.incr(fullKey);
        if (count === 1) await c.expire(fullKey, windowSec);
        const allowed = Number(count) <= limit;
        return {
          allowed,
          remaining: Math.max(0, limit - Number(count)),
          resetIn: windowSec,
        };
      }
    }
  } catch (e) {
    console.warn("[redis] rateLimit lỗi:", e?.message);
  }
  // Fallback: cho phép (không chặn người dùng vì Redis chết).
  return { allowed: true, remaining: limit, resetIn: windowSec };
}

/* ------------------------------------------------------------------ *
 *  API: Pub/Sub (realtime)
 * ------------------------------------------------------------------ */

/**
 * Phát sự kiện realtime tới mọi subscriber của channel.
 *
 * ⚠️ Trên Vercel, Upstash REST `publish` KHÔNG đảm bảo subscriber nhận
 * được nếu subscriber dùng kết nối khác — nên với Upstash ta dùng
 * `@upstash/realtime` (WebSocket). Trên VPS, ioredis pub/sub native.
 */
export async function publishEvent(channel, payload) {
  const data = typeof payload === "string" ? payload : JSON.stringify(payload);
  try {
    const b = detectBackend();
    if (b === "ioredis") {
      const c = await getIoredis();
      if (c) {
        await c.publish(channel, data);
        return true;
      }
    }
    if (b === "upstash") {
      const rt = getRealtime();
      if (rt) {
        await rt.publish(channel, data);
        return true;
      }
      // Không có realtime endpoint -> dùng REST publish (best effort).
      await upstash.publish(channel, data);
      return true;
    }
  } catch (e) {
    console.warn("[redis] publishEvent lỗi:", e?.message);
  }
  return false;
}

/**
 * Đăng ký lắng nghe channel.
 *
 * @param {string} channel
 * @param {(payload: any) => void} handler
 * @returns {Promise<() => void>} hàm huỷ đăng ký
 */
export async function subscribeEvent(channel, handler) {
  const b = detectBackend();

  if (b === "ioredis") {
    const c = await getIoredis();
    if (c) {
      // Redis yêu cầu connection riêng cho subscribe.
      const sub = c.duplicate();
      await sub.connect().catch(() => {});
      await sub.subscribe(channel);
      sub.on("message", (ch, raw) => {
        if (ch !== channel) return;
        try {
          handler(JSON.parse(raw));
        } catch {
          /* ignore */
        }
      });
      return () => {
        try {
          sub.unsubscribe(channel);
          sub.disconnect();
        } catch {
          /* ignore */
        }
      };
    }
  }

  if (b === "upstash") {
    const rt = getRealtime();
    if (rt) {
      const channel$ = rt.channel(channel);
      const onMessage = (msg) => {
        try {
          handler(msg?.payload ?? msg);
        } catch {
          /* ignore */
        }
      };
      await channel$.subscribe(onMessage);
      return () => {
        try {
          channel$.unsubscribe(onMessage);
        } catch {
          /* ignore */
        }
      };
    }
  }

  // Fallback in-memory (chỉ hoạt động khi 1 instance).
  if (!g.__redisSubs) g.__redisSubs = new Map();
  if (!g.__redisSubs.has(channel)) g.__redisSubs.set(channel, new Set());
  g.__redisSubs.get(channel).add(handler);
  return () => {
    g.__redisSubs?.get(channel)?.delete(handler);
  };
}

/**
 * Phát event tới subscriber in-memory (dùng bởi fallback).
 */
export function emitLocal(channel, payload) {
  const set = g.__redisSubs?.get(channel);
  if (!set) return;
  for (const h of set) {
    try {
      h(payload);
    } catch {
      /* ignore */
    }
  }
}

/* ------------------------------------------------------------------ *
 *  API: Queue đơn giản (dùng cho webhook fast-path)
 * ------------------------------------------------------------------ */

/**
 * Đẩy 1 job vào hàng đợi (Redis LIST).
 *
 * Worker đọc bằng `brpop` (blocking) — không cần thư viện queue phức tạp.
 *
 * @param {string} queue
 * @param {object} job
 * @returns {Promise<boolean>}
 */
export async function enqueueJob(queue, job) {
  const data = typeof job === "string" ? job : JSON.stringify(job);
  try {
    const b = detectBackend();
    if (b === "upstash") {
      await upstash.rpush(queue, data);
      return true;
    }
    if (b === "ioredis") {
      const c = await getIoredis();
      if (c) {
        await c.rpush(queue, data);
        return true;
      }
    }
  } catch (e) {
    console.warn("[redis] enqueueJob lỗi:", e?.message);
  }
  if (!g.__redisQueues) g.__redisQueues = new Map();
  if (!g.__redisQueues.has(queue)) g.__redisQueues.set(queue, []);
  g.__redisQueues.get(queue).push(data);
  return false;
}

/**
 * Lấy 1 job từ hàng đợi (không chặn).
 * @returns {Promise<object|null>}
 */
export async function dequeueJob(queue) {
  try {
    const b = detectBackend();
    if (b === "upstash") {
      const res = await upstash.lpop(queue);
      return res ? safeParse(res) : null;
    }
    if (b === "ioredis") {
      const c = await getIoredis();
      if (c) {
        const res = await c.lpop(queue);
        return res ? safeParse(res) : null;
      }
    }
  } catch (e) {
    console.warn("[redis] dequeueJob lỗi:", e?.message);
  }
  const arr = g.__redisQueues?.get(queue);
  if (!arr?.length) return null;
  return safeParse(arr.shift());
}

/**
 * Số job đang chờ trong hàng đợi.
 */
export async function queueLength(queue) {
  try {
    const b = detectBackend();
    if (b === "upstash") return await upstash.llen(queue);
    if (b === "ioredis") {
      const c = await getIoredis();
      if (c) return await c.llen(queue);
    }
  } catch {
    /* ignore */
  }
  return g.__redisQueues?.get(queue)?.length || 0;
}

function safeParse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ *
 *  Tiện ích
 * ------------------------------------------------------------------ */

/**
 * Gộp nhiều lần gọi cùng key trong 1 khoảng thời gian (cache stampede).
 *
 * Khi 100 request cùng lúc cần 1 config, chỉ 1 request thực sự gọi
 * MongoDB, 99 request còn lại chờ và dùng chung kết quả.
 */
const inflight = new Map();

export function singleFlight(key, fn) {
  if (inflight.has(key)) return inflight.get(key);
  const p = Promise.resolve()
    .then(fn)
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/**
 * Lấy cache theo "stale-while-revalidate":
 *   - Có cache còn hạn -> trả ngay.
 *   - Cache hết hạn nhưng còn giá trị cũ -> trả ngay, refresh nền.
 *   - Chưa có -> chờ fetch (single-flight).
 *
 * @param {string} key
 * @param {number} ttlSec      TTL cache
 * @param {number} staleSec    thêm bao lâu thì coi là stale (dùng làm fallback)
 * @param {() => Promise<any>} fetcher
 */
export async function cached(key, ttlSec, staleSec, fetcher) {
  const hit = await cacheGet(key);
  if (hit !== null && hit !== undefined) {
    const meta = hit?.__meta || {};
    const age = Date.now() - (meta.at || 0);
    if (age < ttlSec * 1000) return hit.__val !== undefined ? hit.__val : hit;
    // Stale: trả ngay + refresh nền.
    if (age < (ttlSec + staleSec) * 1000) {
      singleFlight(`sfr:${key}`, async () => {
        const fresh = await fetcher();
        await cacheSet(key, wrap(fresh), ttlSec);
        return fresh;
      }).catch(() => {});
      return hit.__val !== undefined ? hit.__val : hit;
    }
  }
  const fresh = await singleFlight(`sf:${key}`, fetcher);
  await cacheSet(key, wrap(fresh), ttlSec);
  return fresh;
}

function wrap(val) {
  return { __meta: { at: Date.now() }, __val: val };
}

/** Xoá cache theo pattern (dùng khi config đổi). */
export async function cacheDelPattern(pattern) {
  try {
    const b = detectBackend();
    if (b === "upstash") {
      // Upstash dùng SCAN — hơi chậm nhưng cron chạy nền, không sao.
      let cursor = 0;
      do {
        const [next, keys] = await upstash.scan(cursor, pattern, 200);
        cursor = next;
        if (keys?.length) await upstash.del(...keys);
      } while (cursor !== 0);
      return true;
    }
    if (b === "ioredis") {
      const c = await getIoredis();
      if (c) {
        let cursor = "0";
        do {
          const [next, keys] = await c.scan(cursor, "MATCH", pattern, "COUNT", 200);
          cursor = next;
          if (keys?.length) await c.del(...keys);
        } while (cursor !== "0");
        return true;
      }
    }
  } catch (e) {
    console.warn("[redis] cacheDelPattern lỗi:", e?.message);
  }
  return false;
}

export default {
  cacheGet,
  cacheSet,
  cacheDel,
  cacheMGet,
  acquireLock,
  releaseLock,
  rateLimit,
  publishEvent,
  subscribeEvent,
  enqueueJob,
  dequeueJob,
  queueLength,
  cached,
  singleFlight,
  cacheDelPattern,
  supportsPubSub,
  redisBackend,
};
