import crypto from "crypto";
import { authSecret } from "@/lib/auth";

/** Tên cookie lưu state OAuth (dùng để so khớp chống CSRF). */
export const FB_OAUTH_STATE_COOKIE = "fb_oauth_state";

export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

export function createSignedState(payload) {
  const data = Buffer.from(
    JSON.stringify({ ...payload, ts: Date.now() })
  ).toString("base64url");
  const sig = crypto
    .createHmac("sha256", authSecret())
    .update(data)
    .digest("base64url");
  return `${data}.${sig}`;
}

export function verifySignedState(state) {
  if (!state || typeof state !== "string") return null;
  const idx = state.lastIndexOf(".");
  if (idx <= 0) return null;
  const data = state.slice(0, idx);
  const sig = state.slice(idx + 1);
  const expect = crypto
    .createHmac("sha256", authSecret())
    .update(data)
    .digest("base64url");
  if (sig.length !== expect.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(data, "base64url").toString());
  } catch {
    return null;
  }
  if (!payload || typeof payload !== "object") return null;
  const ts = Number(payload.ts || 0);
  if (!ts || Date.now() - ts > OAUTH_STATE_TTL_MS) return null;
  return payload;
}