import { GIFT_ITEMS, LOCATIONS, NPC_GIFT_TASTES } from '../src/data/world.js';
import { NPCS } from '../src/data/npcs.js';
import { EVENTS, STORYLINES } from '../src/data/story.js';

const errors = [];
const warnings = [];
const locationIds = new Set(LOCATIONS.map((location) => location.id));
const npcIds = new Set(NPCS.map((npc) => npc.id));
const storyIds = new Set(STORYLINES.map((story) => story.id));
const storyStages = new Map(
  STORYLINES.map((story) => [story.id, new Set((story.stages || []).map((stage) => stage.id))]),
);
const eventIds = new Set(EVENTS.map((event) => event.id));
const giftIds = new Set(Object.keys(GIFT_ITEMS));

function check(condition, message) {
  if (!condition) errors.push(message);
}

function checkUnique(items, label) {
  const seen = new Set();
  for (const item of items) {
    check(Boolean(item.id), `${label} 缺少 id`);
    check(!seen.has(item.id), `${label} id 重复：${item.id}`);
    seen.add(item.id);
  }
}

checkUnique(NPCS, 'NPC');
checkUnique(STORYLINES, '剧情线');
checkUnique(EVENTS, '事件');

for (const npc of NPCS) {
  check(['heroine', 'support', 'antagonist'].includes(npc.role), `NPC ${npc.id} 的 role 无效：${npc.role}`);
  check(Boolean(npc.name), `NPC ${npc.id} 缺少 name`);
  check(Boolean(npc.profession), `NPC ${npc.id} 缺少 profession`);
  check(npc.homeLocation === null || locationIds.has(npc.homeLocation), `NPC ${npc.id} 的 homeLocation 不存在：${npc.homeLocation}`);
  check(Boolean(npc.modelSlot), `NPC ${npc.id} 缺少 modelSlot`);
  check(Array.isArray(npc.fallback) && npc.fallback.length > 0, `NPC ${npc.id} 缺少 fallback 组`);
  for (const [index, group] of (npc.fallback || []).entries()) {
    check(Array.isArray(group.keys), `NPC ${npc.id} 的 fallback[${index}].keys 应为数组`);
    check(Array.isArray(group.replies) && group.replies.length > 0, `NPC ${npc.id} 的 fallback[${index}].replies 应为非空数组`);
  }
  for (const [key, value] of Object.entries(npc.initial || {})) {
    check(Number.isFinite(Number(value)), `NPC ${npc.id} 的 initial.${key} 不是数字`);
  }
  for (const entry of npc.schedule || []) {
    check(locationIds.has(entry.location), `NPC ${npc.id} 的日程地点不存在：${entry.location}`);
    check(/^\d{2}:\d{2}$/.test(entry.start), `NPC ${npc.id} 的日程开始时间格式错误：${entry.start}`);
    check(/^\d{2}:\d{2}$/.test(entry.end), `NPC ${npc.id} 的日程结束时间格式错误：${entry.end}`);
    check(Array.isArray(entry.days) && entry.days.length > 0, `NPC ${npc.id} 的日程缺少 days`);
  }
}

for (const story of STORYLINES) {
  check(Boolean(story.name), `剧情线 ${story.id} 缺少 name`);
  const stageIds = new Set();
  for (const stage of story.stages || []) {
    check(Boolean(stage.id), `剧情线 ${story.id} 的 stage 缺少 id`);
    check(!stageIds.has(stage.id), `剧情线 ${story.id} 的 stage 重复：${stage.id}`);
    stageIds.add(stage.id);
    if (stage.eventId) {
      check(eventIds.has(stage.eventId), `剧情线 ${story.id} 的 stage ${stage.id} 指向不存在的事件：${stage.eventId}`);
    }
  }
}

for (const event of EVENTS) {
  check(Number.isInteger(event.day) && event.day >= 0, `事件 ${event.id} 的 day 无效：${event.day}`);
  check(Boolean(event.title), `事件 ${event.id} 缺少 title`);
  check(Boolean(event.summary), `事件 ${event.id} 缺少 summary`);
  check(storyIds.has(event.storyline), `事件 ${event.id} 的 storyline 不存在：${event.storyline}`);
  if (event.stage) {
    check(
      storyStages.get(event.storyline)?.has(event.stage),
      `事件 ${event.id} 的 stage 不属于剧情线 ${event.storyline}：${event.stage}`,
    );
  }
  check(event.location === null || event.location === undefined || locationIds.has(event.location), `事件 ${event.id} 的 location 不存在：${event.location}`);
  check(!event.windowEnd || event.windowEnd >= event.day, `事件 ${event.id} 的 windowEnd 早于 day`);
  check(!event.windowDays || event.windowDays > 0, `事件 ${event.id} 的 windowDays 必须大于 0`);
  for (const npcId of event.knownBy || []) {
    check(npcIds.has(npcId), `事件 ${event.id} 的 knownBy 含不存在 NPC：${npcId}`);
  }
  for (const lineId of event.crossLines || []) {
    check(storyIds.has(lineId), `事件 ${event.id} 的 crossLines 含不存在剧情线：${lineId}`);
  }
  for (const [npcId, flags] of Object.entries(event.requires?.npcFlags || {})) {
    check(npcIds.has(npcId), `事件 ${event.id} 的 requires.npcFlags 含不存在 NPC：${npcId}`);
    check(Array.isArray(flags) && flags.length > 0, `事件 ${event.id} 的 requires.npcFlags.${npcId} 应为非空数组`);
  }
  for (const [npcId, delta] of Object.entries(event.effects?.npc || {})) {
    check(npcIds.has(npcId), `事件 ${event.id} 的 effects.npc 含不存在 NPC：${npcId}`);
    for (const [key, value] of Object.entries(delta || {})) {
      check(Number.isFinite(Number(value)), `事件 ${event.id} 的 effects.npc.${npcId}.${key} 不是数字`);
    }
  }
  for (const [npcId, delta] of Object.entries(event.onExpire?.effects?.npc || {})) {
    check(npcIds.has(npcId), `事件 ${event.id} 的 onExpire.effects.npc 含不存在 NPC：${npcId}`);
    for (const [key, value] of Object.entries(delta || {})) {
      check(Number.isFinite(Number(value)), `事件 ${event.id} 的 onExpire.effects.npc.${npcId}.${key} 不是数字`);
    }
  }
}

for (const [npcId, likes] of Object.entries(NPC_GIFT_TASTES)) {
  check(npcIds.has(npcId), `NPC_GIFT_TASTES 含不存在 NPC：${npcId}`);
  for (const giftId of [...(likes.liked || []), ...(likes.disliked || [])]) {
    check(giftIds.has(giftId), `NPC_GIFT_TASTES.${npcId} 含不存在礼物：${giftId}`);
  }
}

const requireFlagSet = new Set();
for (const event of EVENTS) {
  for (const flag of event.effects?.flags ? Object.keys(event.effects.flags) : []) requireFlagSet.add(flag);
  for (const flag of event.onExpire?.effects?.flags ? Object.keys(event.onExpire.effects.flags) : []) requireFlagSet.add(flag);
}
for (const event of EVENTS) {
  for (const flag of event.requires?.flags || []) {
    if (!requireFlagSet.has(flag)) warnings.push(`事件 ${event.id} 的 requires.flags 含未被任何事件设置的 flag：${flag}`);
  }
}

if (errors.length) {
  console.error(`内容校验失败，共 ${errors.length} 个错误：`);
  for (const message of errors) console.error(`- ${message}`);
  process.exitCode = 1;
} else {
  console.log(`内容校验通过：${NPCS.length} 个 NPC、${STORYLINES.length} 条剧情线、${EVENTS.length} 个事件、${LOCATIONS.length} 个地点。`);
  for (const message of warnings) console.warn(`警告：${message}`);
}
