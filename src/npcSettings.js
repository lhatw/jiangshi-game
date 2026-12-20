import { LOCATIONS, PROVIDER_DEFAULTS } from './data/world.js';
import { STORYLINES } from './data/story.js';

const LOCATION_IDS = new Set(LOCATIONS.map((location) => location.id));
const STORY_IDS = new Set(STORYLINES.map((line) => line.id));
const MODEL_IDS = new Set(Object.keys(PROVIDER_DEFAULTS));

export const NPC_EDITABLE_FIELDS = [
  'name',
  'role',
  'gender',
  'age',
  'profession',
  'homeLocation',
  'availableFromDay',
  'modelSlot',
  'color',
  'storylineId',
  'tags',
  'archetype',
  'shortBio',
  'publicPersona',
  'privateSecret',
  'voice',
  'birthday',
  'height',
  'appearance',
  'personality',
  'background',
  'goals',
  'fears',
  'boundaries',
  'habits',
  'likes',
  'dislikes',
  'relationships',
  'characterArc',
  'voiceExamples',
  'quote',
  'aiPrompt',
  'initial',
  'flags',
  'schedule',
  'fallback',
  'initialKnowledge',
];

const STRING_LIMITS = {
  name: 40,
  gender: 12,
  profession: 100,
  color: 20,
  archetype: 100,
  shortBio: 400,
  publicPersona: 2000,
  privateSecret: 2500,
  voice: 1200,
  birthday: 40,
  height: 40,
  appearance: 1200,
  personality: 2500,
  background: 3500,
  characterArc: 2500,
  quote: 300,
  aiPrompt: 5000,
};

const STRING_ARRAY_LIMITS = {
  tags: 30,
  goals: 15,
  fears: 15,
  boundaries: 15,
  habits: 20,
  likes: 20,
  dislikes: 20,
  voiceExamples: 10,
  initialKnowledge: 40,
};

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cleanText(value, max = 2000) {
  return String(value ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
}

function cleanStringArray(value, maxItems = 30, maxLength = 500) {
  if (!Array.isArray(value)) throw new Error('需要是字符串数组。');
  if (value.length > maxItems) throw new Error(`最多允许 ${maxItems} 项。`);
  return value.map((item) => cleanText(item, maxLength)).filter(Boolean);
}

function cleanNumber(value, min, max, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function cleanInteger(value, min, max, fallback = min) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function cleanInitial(value) {
  if (!isPlainObject(value)) throw new Error('initial 需要是对象。');
  return {
    affinity: cleanNumber(value.affinity, -100, 100, 0),
    trust: cleanNumber(value.trust, -100, 100, 0),
    tension: cleanNumber(value.tension, 0, 100, 0),
    dependence: cleanNumber(value.dependence, 0, 100, 0),
    guilt: cleanNumber(value.guilt, 0, 100, 0),
  };
}

function cleanFlags(value) {
  if (!isPlainObject(value)) throw new Error('flags 需要是对象。');
  const entries = Object.entries(value);
  if (entries.length > 80) throw new Error('flags 最多 80 项。');
  const out = {};
  for (const [key, raw] of entries) {
    const name = cleanText(key, 80);
    if (!name) continue;
    if (typeof raw === 'boolean' || typeof raw === 'number' || typeof raw === 'string') {
      out[name] = typeof raw === 'string' ? cleanText(raw, 400) : raw;
    }
  }
  return out;
}

function cleanSchedule(value) {
  if (!Array.isArray(value)) throw new Error('schedule 需要是数组。');
  if (value.length > 30) throw new Error('schedule 最多 30 段。');
  return value.map((entry) => {
    if (!isPlainObject(entry)) throw new Error('schedule 的每一项都需要是对象。');
    const days = Array.isArray(entry.days)
      ? [...new Set(entry.days.map((day) => Number(day)).filter((day) => Number.isInteger(day) && day >= 0 && day <= 6))].sort()
      : [];
    if (!days.length) throw new Error('schedule 的 days 至少需要一个 0–6 的数字。');
    if (!LOCATION_IDS.has(entry.location)) throw new Error(`schedule 地点不存在：${entry.location}`);
    const start = cleanText(entry.start, 5);
    const end = cleanText(entry.end, 5);
    if (!/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(end)) {
      throw new Error('schedule 的 start/end 需要是 HH:MM。');
    }
    const [startHour, startMinute] = start.split(':').map(Number);
    const [endHour, endMinute] = end.split(':').map(Number);
    if (
      startHour > 23 ||
      endHour > 23 ||
      startMinute > 59 ||
      endMinute > 59 ||
      startHour * 60 + startMinute >= endHour * 60 + endMinute
    ) {
      throw new Error('schedule 的开始/结束时间无效，结束时间必须晚于开始时间。');
    }
    return { days, start, end, location: entry.location };
  });
}

function cleanFallback(value) {
  if (!Array.isArray(value)) throw new Error('fallback 需要是数组。');
  if (value.length > 60) throw new Error('fallback 最多 60 组。');
  return value.map((group) => {
    if (!isPlainObject(group)) throw new Error('fallback 的每一项都需要是对象。');
    return {
      keys: cleanStringArray(group.keys || [], 30, 80),
      replies: cleanStringArray(group.replies || [], 30, 500),
    };
  });
}

function cleanRelationships(value) {
  if (!Array.isArray(value)) throw new Error('relationships 需要是数组。');
  if (value.length > 40) throw new Error('relationships 最多 40 条。');
  return value.map((item) => {
    if (!isPlainObject(item)) throw new Error('relationships 的每一项都需要是对象。');
    return {
      name: cleanText(item.name, 80),
      npcId: item.npcId ? cleanText(item.npcId, 80) : null,
      relation: cleanText(item.relation, 120),
      note: cleanText(item.note, 600),
    };
  });
}

export function sanitizeNpcPatch(patch = {}) {
  if (!isPlainObject(patch)) throw new Error('角色设定需要是对象。');
  const unknown = Object.keys(patch).filter((key) => !NPC_EDITABLE_FIELDS.includes(key));
  if (unknown.length) throw new Error(`不可修改的字段：${unknown.join('、')}`);

  const clean = {};
  for (const [key, value] of Object.entries(patch)) {
    if (STRING_LIMITS[key] !== undefined) {
      clean[key] = cleanText(value, STRING_LIMITS[key]);
    } else if (STRING_ARRAY_LIMITS[key] !== undefined) {
      clean[key] = cleanStringArray(value, STRING_ARRAY_LIMITS[key]);
    } else if (key === 'age') {
      clean.age = cleanInteger(value, 1, 99, 18);
    } else if (key === 'availableFromDay') {
      clean.availableFromDay = cleanInteger(value, 0, 365, 0);
    } else if (key === 'role') {
      if (!['heroine', 'support'].includes(value)) throw new Error('role 只能是 heroine 或 support。');
      clean.role = value;
    } else if (key === 'homeLocation') {
      if (value && !LOCATION_IDS.has(value)) throw new Error(`常去地点不存在：${value}`);
      clean.homeLocation = value || null;
    } else if (key === 'modelSlot') {
      if (value && !MODEL_IDS.has(value)) throw new Error(`模型槽位不存在：${value}`);
      clean.modelSlot = value || null;
    } else if (key === 'storylineId') {
      if (value && !STORY_IDS.has(value)) throw new Error(`剧情线不存在：${value}`);
      clean.storylineId = value || null;
    } else if (key === 'initial') {
      clean.initial = cleanInitial(value);
    } else if (key === 'flags') {
      clean.flags = cleanFlags(value);
    } else if (key === 'schedule') {
      clean.schedule = cleanSchedule(value);
    } else if (key === 'fallback') {
      clean.fallback = cleanFallback(value);
    } else if (key === 'relationships') {
      clean.relationships = cleanRelationships(value);
    }
  }
  return clean;
}

function mergeValue(base, override) {
  if (override === undefined) return base;
  if (Array.isArray(override)) return override;
  if (isPlainObject(override) && isPlainObject(base)) {
    const out = { ...base };
    for (const [key, value] of Object.entries(override)) out[key] = mergeValue(base[key], value);
    return out;
  }
  return override;
}

export function applyNpcOverrides(base, globalOverride = null, saveOverride = null) {
  const cloned = structuredClone(base);
  const withGlobal = globalOverride ? mergeValue(cloned, globalOverride) : cloned;
  return saveOverride ? mergeValue(withGlobal, saveOverride) : withGlobal;
}
