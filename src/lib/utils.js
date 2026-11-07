export function todayKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function fmtMoney(v) {
  const n = Number(v) || 0;
  return n.toLocaleString("vi-VN") + " đ";
}

export function fmtNum(v) {
  return (Number(v) || 0).toLocaleString("vi-VN");
}

export function fmtTime(d) {
  if (!d) return "—";
  return new Date(d).toLocaleString("vi-VN");
}

export function fmtDuration(start, end) {
  if (!start) return "—";
  const s = new Date(start).getTime();
  const e = end ? new Date(end).getTime() : Date.now();
  const mins = Math.max(0, Math.round((e - s) / 60000));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h}h ${m}p` : `${m}p`;
}

export function safeJson(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}
