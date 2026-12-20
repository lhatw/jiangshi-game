export const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const CHINA_OFFSET = 8 * HOUR;

export function nowIso() {
  return new Date().toISOString();
}

export function addMinutes(iso, minutes) {
  return new Date(Date.parse(iso) + minutes * MINUTE).toISOString();
}

export function shanghaiParts(iso) {
  const d = new Date(Date.parse(iso) + CHINA_OFFSET);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    weekday: d.getUTCDay(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
  };
}

export function dayIndex(iso, startIso) {
  const a = shanghaiParts(startIso);
  const b = shanghaiParts(iso);
  return Math.round(
    (Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / DAY,
  );
}

export function minutesOfDay(iso) {
  const p = shanghaiParts(iso);
  return p.hour * 60 + p.minute;
}

export function parseHHMM(text) {
  const [h, m] = String(text || '00:00').split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

export function timeLabel(iso, startIso) {
  const p = shanghaiParts(iso);
  const day = dayIndex(iso, startIso) + 1;
  return `第 ${day} 天 ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

export function dateLabel(iso) {
  const p = shanghaiParts(iso);
  return `${p.year} 年 ${p.month} 月 ${p.day} 日`;
}

export function weekdayLabel(iso) {
  return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][shanghaiParts(iso).weekday];
}

export function hashString(text) {
  let h = 2166136261;
  for (let i = 0; i < String(text).length; i += 1) {
    h ^= String(text).charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function pickDeterministic(list, seed) {
  if (!Array.isArray(list) || list.length === 0) return null;
  return list[hashString(seed) % list.length];
}

export function truncate(text, max = 200) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

export function normalizeText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ');
}

export function textTokens(text) {
  const normalized = normalizeText(text);
  const chunks = normalized.split(/\s+/).filter(Boolean);
  const tokens = new Set();
  for (const chunk of chunks) {
    if (chunk.length <= 2) {
      tokens.add(chunk);
      continue;
    }
    for (let i = 0; i < chunk.length - 1; i += 1) tokens.add(chunk.slice(i, i + 2));
  }
  return [...tokens];
}

export function safeJsonParse(text, fallback = null) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function formatMoney(value) {
  const n = Number(value) || 0;
  return n < 0 ? `-¥${Math.abs(n).toLocaleString('zh-CN')}` : `¥${n.toLocaleString('zh-CN')}`;
}
