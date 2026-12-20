import crypto from 'node:crypto';
import {
  DEFAULT_EMBEDDING_SETTINGS,
  DEFAULT_MODEL_SLOTS,
  FESTIVALS,
  GIFT_ITEMS,
  LOCATIONS,
  NPC_GIFT_TASTES,
  PLAYER_IDENTITIES,
  PROVIDER_DEFAULTS,
  WEATHER_TYPES,
  WORLD,
} from './data/world.js';
import { NPCS } from './data/npcs.js';
import { EVENTS, STORYLINES } from './data/story.js';
import { generateNpcReply } from './ai.js';
import { retrieveMemorySemantic } from './embeddings.js';
import { SaveStore } from './store.js';
import {
  applyNpcOverrides,
  sanitizeNpcPatch,
} from './npcSettings.js';
import {
  addMinutes,
  dayIndex,
  hashString,
  minutesOfDay,
  parseHHMM,
  pickDeterministic,
  shanghaiParts,
  timeLabel,
  truncate,
  weekdayLabel,
  dateLabel,
} from './util.js';

const LOCATION_BY_ID = new Map(LOCATIONS.map((location) => [location.id, location]));
const NPC_BY_ID = new Map(NPCS.map((npc) => [npc.id, npc]));
const STORY_BY_ID = new Map(STORYLINES.map((line) => [line.id, line]));
const STORY_BY_HEROINE = new Map(
  STORYLINES.filter((line) => line.heroineId).map((line) => [line.heroineId, line]),
);

export class GameError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'GameError';
    this.status = status;
  }
}

function clamp(value, min, max) {
  const n = Number(value) || 0;
  return Math.max(min, Math.min(max, n));
}

function toArray(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function eventDay(event) {
  return Number.isFinite(Number(event.day)) ? Number(event.day) : 0;
}

function eventTime(event) {
  const minute = event.time ? parseHHMM(event.time) : 9 * 60;
  const startMinute = minutesOfDay(WORLD.startDate);
  return addMinutes(WORLD.startDate, eventDay(event) * 1440 + minute - startMinute);
}

export class GameEngine {
  constructor(store) {
    this.store = store;
    this.globalNpcOverrides = SaveStore.getGlobalNpcOverrides();
  }

  allNpcs() {
    const saveOverrides = this.store?.getState?.()?.npcOverrides || {};
    return NPCS.map((npc) =>
      applyNpcOverrides(npc, this.globalNpcOverrides?.[npc.id], saveOverrides[npc.id]),
    );
  }

  getNpc(npcId) {
    const base = NPC_BY_ID.get(npcId);
    if (!base) return null;
    const saveOverrides = this.store?.getState?.()?.npcOverrides || {};
    return applyNpcOverrides(base, this.globalNpcOverrides?.[npcId], saveOverrides[npcId]);
  }

  getCharacterList() {
    const state = this.store?.getState?.() || {};
    const saveOverrides = state.npcOverrides || {};
    const globalOverrides = this.globalNpcOverrides || {};
    return {
      characters: this.allNpcs().map((npc) => ({
        ...npc,
        locationName: npc.homeLocation ? LOCATION_BY_ID.get(npc.homeLocation)?.name || null : null,
        storylineName: npc.storylineId ? STORY_BY_ID.get(npc.storylineId)?.name || null : null,
        overrides: {
          global: Boolean(globalOverrides[npc.id]),
          save: Boolean(saveOverrides[npc.id]),
        },
      })),
      storylines: STORYLINES.map((line) => ({ id: line.id, name: line.name })),
      locations: LOCATIONS.map((location) => ({ id: location.id, name: location.name })),
      models: Object.keys(PROVIDER_DEFAULTS),
      roles: [
        { id: 'heroine', name: '女主' },
        { id: 'support', name: '关键配角' },
      ],
    };
  }

  saveNpcOverride({ id, patch, scope = 'save' } = {}) {
    if (!NPC_BY_ID.has(id)) throw new GameError('角色不存在。', 404);
    let clean;
    try {
      clean = sanitizeNpcPatch(patch);
    } catch (error) {
      throw new GameError(error.message || '角色设定无效。');
    }
    if (!Object.keys(clean).length) throw new GameError('没有可保存的角色设定。');
    if (scope === 'global') {
      const current = SaveStore.getGlobalNpcOverrides();
      current[id] = { ...(current[id] || {}), ...clean };
      SaveStore.setGlobalNpcOverride(id, current[id]);
      this.globalNpcOverrides = SaveStore.getGlobalNpcOverrides();
    } else if (scope === 'save') {
      const state = this.requireState();
      state.npcOverrides = {
        ...(state.npcOverrides || {}),
        [id]: { ...(state.npcOverrides?.[id] || {}), ...clean },
      };
      this.store.setState(state);
    } else {
      throw new GameError('保存范围只能是当前存档或全局。');
    }
    return this.getCharacterList().characters.find((npc) => npc.id === id) || null;
  }

  resetNpcOverride({ id, scope = 'save' } = {}) {
    if (!NPC_BY_ID.has(id)) throw new GameError('角色不存在。', 404);
    if (scope === 'global') {
      SaveStore.setGlobalNpcOverride(id, null);
      this.globalNpcOverrides = SaveStore.getGlobalNpcOverrides();
    } else if (scope === 'save') {
      const state = this.requireState();
      if (state.npcOverrides?.[id]) {
        delete state.npcOverrides[id];
        this.store.setState(state);
      }
    } else {
      throw new GameError('恢复范围只能是当前存档或全局。');
    }
    return this.getCharacterList().characters.find((npc) => npc.id === id) || null;
  }

  requireState() {
    const state = this.store.getState();
    if (!state) throw new GameError('还没有存档，请先开始新游戏。', 409);
    return state;
  }

  getConfig() {
    return {
      world: WORLD,
      locations: LOCATIONS,
      giftItems: GIFT_ITEMS,
      identities: PLAYER_IDENTITIES,
      defaultModelSlots: DEFAULT_MODEL_SLOTS,
      providers: PROVIDER_DEFAULTS,
      embedding: DEFAULT_EMBEDDING_SETTINGS,
      npcs: this.allNpcs().filter((npc) => npc.role !== 'support').map((npc) => this.publicNpcStatic(npc)),
      supportNpcs: this.allNpcs().filter((npc) => npc.role === 'support').map((npc) => this.publicNpcStatic(npc)),
      storylines: STORYLINES.map((line) => ({
        id: line.id,
        name: line.name,
        heroineId: line.heroineId || null,
        color: line.color || null,
        summary: line.summary || '',
        stages: (line.stages || []).map((stage) => ({
          id: stage.id,
          title: stage.title,
          day: stage.day ?? null,
          summary: stage.summary || '',
        })),
      })),
    };
  }

  publicNpcStatic(npc) {
    return {
      id: npc.id,
      name: npc.name,
      role: npc.role,
      gender: npc.gender || null,
      age: npc.age ?? null,
      profession: npc.profession || '',
      homeLocation: npc.homeLocation || null,
      modelSlot: npc.modelSlot || null,
      color: npc.color || null,
      tags: npc.tags || [],
      archetype: npc.archetype || '',
      shortBio: npc.shortBio || '',
    };
  }

  publicNpc(npc, state, npcState) {
    const now = state.time;
    const locationId = this.npcLocation(npc, now);
    const location = locationId ? LOCATION_BY_ID.get(locationId) : null;
    const story = STORY_BY_ID.get(npc.storylineId) || STORY_BY_HEROINE.get(npc.id);
    return {
      ...this.publicNpcStatic(npc),
      locationId,
      locationName: location?.name || '不在这座城市',
      present: locationId === state.location,
      available: Boolean(locationId),
      stats: {
        affinity: npcState?.affinity || 0,
        trust: npcState?.trust || 0,
        tension: npcState?.tension || 0,
        dependence: npcState?.dependence || 0,
        guilt: npcState?.guilt || 0,
      },
      stage: story ? this.getCurrentStage(story, this.store.getFiredEventIds())?.title || '序章' : null,
      voice: npc.voice || '',
      idleSimulationEnabled: !(state.idleSimulationDisabled || []).includes(npc.id),
    };
  }

  getCurrentStage(story, firedIds) {
    const fired = firedIds instanceof Set ? firedIds : new Set(firedIds || []);
    let current = null;
    for (const stage of story.stages || []) {
      if (stage.eventId && fired.has(stage.eventId)) current = stage;
    }
    return current;
  }

  getStorylineHint(npc) {
    const story = STORY_BY_ID.get(npc.storylineId) || STORY_BY_HEROINE.get(npc.id);
    if (!story) return '';
    const current = this.getCurrentStage(story, this.store.getFiredEventIds());
    if (!current) return '序章';
    return `${current.title}${current.summary ? `（${current.summary}）` : ''}`;
  }

  getWeatherForDay(day) {
    return WEATHER_TYPES[hashString(`weather|${day}`) % WEATHER_TYPES.length];
  }

  getFestivalForDay(day) {
    return FESTIVALS.find((item) => item.day === day) || null;
  }

  getStorylineViews() {
    const fired = new Set(this.store.getFiredEventIds());
    return STORYLINES.map((line) => {
      const stages = (line.stages || []).map((stage) => ({
        id: stage.id,
        title: stage.title,
        day: stage.day ?? null,
        summary: stage.summary || '',
        completed: Boolean(stage.eventId && fired.has(stage.eventId)),
      }));
      let current = null;
      for (const stage of stages) if (stage.completed) current = stage;
      const completedCount = stages.filter((stage) => stage.completed).length;
      return {
        id: line.id,
        name: line.name,
        heroineId: line.heroineId || null,
        color: line.color || null,
        summary: line.summary || '',
        stages,
        currentStage: current,
        progress: stages.length ? completedCount / stages.length : 0,
      };
    });
  }

  getGameState() {
    const state = this.store.getState();
    if (!state) return { hasSave: false, saves: this.store.constructor.listSaves() };
    const now = state.time;
    const currentLocation = LOCATION_BY_ID.get(state.location) || LOCATIONS[0];
    const npcStates = this.store.getAllNpcStates();
    const npcs = this.allNpcs().map((npc) => this.publicNpc(npc, state, npcStates[npc.id]));
    const presentNpcs = npcs.filter((npc) => npc.present);
    const storylines = this.getStorylineViews();
    const meta = this.store.getMeta();
    const day = dayIndex(now, WORLD.startDate);
    const weather = this.getWeatherForDay(day);
    const festival = this.getFestivalForDay(day);
    const undo = this.store.getChatUndo();
    const lastChat = undo
      ? {
          npcId: undo.npcId || null,
          at: undo.at || null,
          playerMessageId: undo.playerMessageId || null,
          recallable: this.chatFingerprint(npcStates) === undo.afterFingerprint,
        }
      : null;
    return {
      hasSave: true,
      save: {
        id: this.store.id,
        name: meta.name || '',
        createdAt: meta.createdAt || null,
        updatedAt: meta.updatedAt || null,
      },
      player: {
        name: state.playerName,
        gender: state.playerGender || '未说明',
        identityId: state.identityId,
        identityRole: state.identityRole || '',
        identitySummary: state.identitySummary || '',
        customBackground: state.customBackground || '',
        locationId: currentLocation.id,
        locationName: currentLocation.name,
        money: Number(state.money || 0),
      },
      turn: state.turn || 0,
      time: now,
      timeLabel: timeLabel(now, WORLD.startDate),
      dateLabel: dateLabel(now),
      weekdayLabel: weekdayLabel(now),
      dayIndex: day,
      daysToGala: Math.max(0, WORLD.galaDay - day),
      weather,
      festival,
      mainlineDone: Boolean(state.mainlineDone),
      freePlay: Boolean(state.freePlay),
      softCap: WORLD.softCapPerNpc,
      dailyLivingCost: WORLD.dailyLivingCost,
      interactionCounts: state.interactionCounts || {},
      currentLocation,
      npcs,
      presentNpcs,
      storylines,
      messages: this.store.getMessages(100),
      lastChat,
      ledger: this.store.getLedger(30),
      playerKnowledge: this.store.getPlayerKnowledge(),
      recentEvents: this.store.getRecentEvents(30),
      jobs: currentLocation.jobs || [],
      giftItems: (currentLocation.giftItems || [])
        .map((id) => GIFT_ITEMS[id])
        .filter(Boolean),
      promises: (state.promises || []).map((promise) => ({
        ...promise,
        overdue: Boolean(
          !promise.done &&
            promise.dueDay !== null &&
            promise.dueDay !== undefined &&
            day > Number(promise.dueDay),
        ),
      })),
      rumors: (state.rumors || []).map((rumor) => ({
        ...rumor,
        knownByNames: (rumor.knownBy || []).map((id) => this.getNpc(id)?.name || id),
      })),
      advanceOptions: WORLD.advanceOptions,
      saves: this.store.constructor.listSaves(),
    };
  }

  chatFingerprint(npcStates = null) {
    const payload = {
      state: this.store.getState(),
      npcStates: npcStates || this.store.getAllNpcStates(),
      messageId: this.store.getMaxMessageId(),
      turnEventId: this.store.getMaxTurnEventId(),
      ledgerId: this.store.getMaxLedgerId(),
      eventLogId: this.store.getMaxEventLogId(),
      firedEvents: this.store.getFiredEventIds(),
    };
    return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  }

  initNewGame({
    identityId = 'wensheng',
    playerName = '',
    playerGender = '未说明',
    initialNpcId = null,
    customRole = '',
    customBackground = '',
  } = {}) {
    const identity = PLAYER_IDENTITIES.find((item) => item.id === identityId);
    if (!identity) throw new GameError('身份不存在。');
    const startLocation = LOCATION_BY_ID.get(identity.startLocation);
    if (!startLocation) throw new GameError('身份出生地点不存在。');
    const name = String(playerName || identity.defaultName || identity.name || '闻笙').trim().slice(0, 24);
    const role =
      identity.id === 'custom' && String(customRole || '').trim()
        ? String(customRole).trim().slice(0, 40)
        : identity.role;
    const background =
      identity.id === 'custom' && String(customBackground || '').trim()
        ? String(customBackground).trim().slice(0, 300)
        : identity.summary;
    const state = {
      playerName: name,
      playerGender: String(playerGender || '未说明').slice(0, 12),
      identityId: identity.id,
      identityRole: role,
      identitySummary: background,
      customBackground: identity.id === 'custom' ? background : '',
      turn: 0,
      time: WORLD.startDate,
      location: identity.startLocation,
      money: 0,
      mainlineDone: false,
      freePlay: false,
      interactionCounts: {},
      lastWorkDay: {},
      playerFlags: {},
      turnActivity: false,
      promises: [],
      rumors: [],
      createdAt: new Date().toISOString(),
    };
    this.store.setState(state);
    this.store.addLedger(WORLD.startMoney, '开局资金', WORLD.startDate);
    state.money = WORLD.startMoney;

    for (const [npcId, bonus] of Object.entries(identity.initialBonus || {})) {
      if (!this.getNpc(npcId)) continue;
      this.applyNpcDelta(npcId, bonus, WORLD.startDate);
      this.store.addNpcKnowledge(
        npcId,
        [`玩家${name}已进入江市（身份：${role}）。`],
        WORLD.startDate,
      );
    }
    if (
      initialNpcId &&
      this.getNpc(initialNpcId) &&
      !Object.prototype.hasOwnProperty.call(identity.initialBonus || {}, initialNpcId)
    ) {
      this.applyNpcDelta(initialNpcId, { affinity: 8, trust: 3 }, WORLD.startDate);
      this.store.addNpcKnowledge(
        initialNpcId,
        [`玩家${name}以「${role}」身份进入江市，与你有一段旧识。`],
        WORLD.startDate,
      );
    }

    this.store.addMessage({
      atTime: WORLD.startDate,
      kind: 'system',
      speaker: '系统',
      text: `你以「${identity.name}」的身份来到江市。${identity.summary || ''}`,
    });
    this.store.addMessage({
      atTime: WORLD.startDate,
      kind: 'system',
      speaker: '系统',
      text: `距离「江畔慈善夜」还有 ${WORLD.galaDay} 天。你可以自由行动，每人每回合最多与同一角色有效互动 ${WORLD.softCapPerNpc} 次。`,
    });
    this.store.writeMeta({
      name: `${name}的江市`,
      playerName: name,
      identityId: identity.id,
      turn: 0,
      time: WORLD.startDate,
    });
    this.store.checkpoint('开局');
    return this.getGameState();
  }

  getNpcLocation(npc, iso) {
    const day = dayIndex(iso, WORLD.startDate);
    if (day < (npc.availableFromDay ?? 0)) return null;
    const parts = shanghaiParts(iso);
    const minutes = minutesOfDay(iso);
    for (const entry of npc.schedule || []) {
      const days = entry.days || [0, 1, 2, 3, 4, 5, 6];
      if (!days.includes(parts.weekday)) continue;
      const start = entry.start ? parseHHMM(entry.start) : 0;
      const end = entry.end ? parseHHMM(entry.end) : 24 * 60;
      if (minutes >= start && minutes < end) return entry.location;
    }
    return npc.homeLocation || null;
  }

  npcLocation(npc, iso) {
    return this.getNpcLocation(npc, iso);
  }

  availableNpcsAt(locationId, iso) {
    return this.allNpcs().filter((npc) => this.getNpcLocation(npc, iso) === locationId);
  }

  setIdleSimulation(npcId, enabled) {
    if (!this.getNpc(npcId)) throw new GameError('角色不存在。', 404);
    const state = this.requireState();
    const disabled = new Set(state.idleSimulationDisabled || []);
    if (enabled) disabled.delete(npcId);
    else disabled.add(npcId);
    state.idleSimulationDisabled = [...disabled];
    this.store.setState(state);
    return this.getGameState();
  }

  idleActivityFor(npc, locationId, location, seed) {
    const byLocation = {
      art_museum: ['在美术馆修复室赶工到闭馆', '在美术馆整理即将上拍的画作'],
      hospital: ['在医院连值了一个班', '在医院整理病例档案'],
      law_firm: ['在律所加班整理卷宗', '在律所处理一桩难缠的委托'],
      jiangda: ['在学校上课，下课后去了图书馆', '在校园里处理课题'],
      art_center: ['在艺术中心筹备慈善夜活动', '在艺术中心核对活动流程'],
      financial_street: ['在金融街处理项目', '在金融街开会到很晚'],
      shen_house: ['在沈家老宅处理家事', '在半山别墅区应付家里的应酬'],
      song_hotel: ['在宋氏酒店盯项目', '在酒店宴会厅检查布置'],
      nanqi_alley: ['在南栖巷照看店面', '在南栖巷的店里忙到打烊'],
      media_center: ['在媒体中心赶稿', '在媒体中心整理采访材料'],
    };
    const choices = byLocation[locationId] || [
      `在${location?.name || '江市'}忙自己的事`,
      '在家休息，处理一些私事',
    ];
    return pickDeterministic(choices, seed);
  }

  simulateOffscreen(state, atTime, minutes, daysCrossed) {
    if (WORLD.idleSimulationEnabled === false) return [];
    if (minutes < WORLD.idleSimulationMinMinutes && daysCrossed === 0) return [];
    const disabled = new Set(state.idleSimulationDisabled || []);
    const present = new Set(
      this.availableNpcsAt(state.location, atTime).map((npc) => npc.id),
    );
    const activities = [];
    for (const npc of this.allNpcs()) {
      if (disabled.has(npc.id) || present.has(npc.id)) continue;
      const day = dayIndex(atTime, WORLD.startDate);
      if (day < (npc.availableFromDay ?? 0)) continue;
      const locationId = this.getNpcLocation(npc, atTime);
      const location = LOCATION_BY_ID.get(locationId);
      const seed = `${npc.id}|${day}|${Math.floor(minutesOfDay(atTime) / 360)}`;
      const activity = this.idleActivityFor(npc, locationId, location, seed);
      const text = `${daysCrossed > 1 ? '这段时间里，' : ''}${npc.name}${activity}。`;
      this.store.appendNpcMemory(
        npc.id,
        `- [${timeLabel(atTime, WORLD.startDate)}] （离场动态）${activity}。`,
      );
      this.store.addEventLog({
        atTime,
        id: `idle-${npc.id}-${Number(state.turn || 0) + 1}-${day}`,
        title: '离场动态',
        text,
        location: locationId,
        public: true,
        visibleToPlayer: true,
      });
      activities.push({
        npcId: npc.id,
        name: npc.name,
        locationId,
        locationName: location?.name || '',
        text,
      });
    }
    return activities;
  }

  applyNpcDelta(npcId, delta = {}, atTime = null) {
    const current = this.store.getNpcState(npcId) || {};
    const limits = {
      affinity: [-100, 100],
      trust: [-100, 100],
      tension: [0, 100],
      dependence: [0, 100],
      guilt: [0, 100],
    };
    const next = { ...current };
    for (const [key, [min, max]] of Object.entries(limits)) {
      if (delta[key] === undefined) continue;
      next[key] = clamp(Number(next[key] || 0) + Number(delta[key]), min, max);
    }
    if (delta.flags) next.flags = { ...(current.flags || {}), ...delta.flags };
    if (atTime) next.lastInteractionAt = atTime;
    return this.store.setNpcState(npcId, next);
  }

  computeChatDelta(text, npcState = {}) {
    const value = String(text || '');
    let affinity = 0;
    let trust = 0;
    let tension = 0;
    if (value.length >= 4) {
      if (/谢谢|感谢|辛苦|担心|陪你|等你|想你|喜欢你|对不起|抱歉/.test(value)) affinity += 1;
      if (/你还好吗|发生了什么|愿意说|可以告诉|想听|相信/.test(value)) trust += 1;
      if (/滚|闭嘴|贱|活该|威胁|命令|必须给我|查你/.test(value)) {
        affinity -= 1;
        tension += 1;
      }
      if (/我不想说|别问|算了|随便/.test(value)) tension += 1;
    }
    if (Number(npcState.tension || 0) >= 50) tension = Math.min(1, tension + 1);
    return { affinity, trust, tension };
  }

  chatInput(npcId, text, state) {
    const npc = this.getNpc(npcId);
    if (!npc) throw new GameError('角色不存在。', 404);
    const locationId = this.getNpcLocation(npc, state.time);
    if (locationId !== state.location) {
      const locationName = locationId ? LOCATION_BY_ID.get(locationId)?.name || locationId : '别处';
      throw new GameError(`${npc.name}现在在${locationName}，不在你身边。`, 409);
    }
    const value = String(text || '').trim();
    if (!value) throw new GameError('说点什么再发送。');
    if (value.length > 2000) throw new GameError('一次说的话太长了，请控制在 2000 字以内。');
    return { npc, value };
  }

  async chat({ npcId, text, aiSettings = {} }) {
    const state = this.requireState();
    const { npc, value } = this.chatInput(npcId, text, state);
    const stateBefore = structuredClone(state);
    const npcStateBefore = structuredClone(this.store.getNpcState(npcId) || {});
    const beforeMessageId = this.store.getMaxMessageId();
    const count = Number(state.interactionCounts?.[npcId] || 0) + 1;
    state.interactionCounts = { ...(state.interactionCounts || {}), [npcId]: count };
    const effective = count <= WORLD.softCapPerNpc;
    let npcState = structuredClone(npcStateBefore);
    let delta = { affinity: 0, trust: 0, tension: 0 };
    if (effective) {
      delta = this.computeChatDelta(value, npcState);
      npcState = this.applyNpcDelta(npcId, delta, state.time);
    } else if (count > WORLD.softCapPerNpc + 1) {
      delta = { affinity: 0, trust: 0, tension: 1 };
      npcState = this.applyNpcDelta(npcId, delta, state.time);
    }

    const recent = this.store
      .getMessages(180)
      .filter((message) => message.npcId === npcId && ['player', 'npc'].includes(message.kind))
      .slice(-10)
      .map((message) => ({
        role: message.kind === 'player' ? 'user' : 'assistant',
        content: message.text,
      }));
    const memory = this.store.getNpcMemory(npcId);
    const memoryRecall = await retrieveMemorySemantic({
      memoryText: memory,
      query: value,
      limit: 4,
      scope: `npc:${npcId}`,
      store: this.store,
      aiSettings,
    });
    const result = await generateNpcReply({
      npc,
      state: npcState,
      memory,
      memoryRecall,
      knowledge: this.store.getNpcKnowledge(npcId),
      recentMessages: recent,
      player: {
        name: state.playerName,
        gender: state.playerGender,
        identityRole: state.identityRole,
        identitySummary: state.identitySummary,
        customBackground: state.customBackground,
      },
      locationName: LOCATION_BY_ID.get(state.location)?.name || '',
      timeLabel: timeLabel(state.time, WORLD.startDate),
      storylineHint: this.getStorylineHint(npc),
      query: value,
      aiSettings,
      weather: this.getWeatherForDay(dayIndex(state.time, WORLD.startDate)),
      festival: this.getFestivalForDay(dayIndex(state.time, WORLD.startDate)),
      rumors: (state.rumors || [])
        .filter((rumor) => (rumor.knownBy || []).includes(npcId))
        .slice(-6)
        .map((rumor) => rumor.text),
      promises: (state.promises || [])
        .filter((promise) => promise.npcId === npcId && !promise.done)
        .slice(-5)
        .map((promise) => ({ title: promise.title, dueDay: promise.dueDay })),
    });

    const playerMessageId = this.store.addMessage({
      atTime: state.time,
      kind: 'player',
      speaker: state.playerName,
      npcId,
      text: value,
    });
    this.store.addMessage({
      atTime: state.time,
      kind: 'npc',
      speaker: npc.name,
      npcId,
      text: result.reply,
    });
    const turnEventIds = [];
    turnEventIds.push(this.store.addTurnEvent({
      turn: state.turn,
      atTime: state.time,
      npcId,
      kind: 'chat',
      text: `玩家说：“${truncate(value, 120)}”；${npc.name}回应：“${truncate(result.reply, 150)}”`,
      location: state.location,
    }));
    for (const other of this.availableNpcsAt(state.location, state.time)) {
      if (other.id === npcId) continue;
      turnEventIds.push(this.store.addTurnEvent({
        turn: state.turn,
        atTime: state.time,
        npcId: other.id,
        kind: 'scene',
        text: `在${LOCATION_BY_ID.get(state.location)?.name || '现场'}，你看到玩家与${npc.name}交谈。`,
        location: state.location,
      }));
    }
    state.turnActivity = true;
    this.store.setState(state);
    const autoPromise = this.detectPromise(value, npc, state);
    const rumor = this.detectRumor(value, npc, state);
    const messageIds = this.store.getMessageIdsAfter(beforeMessageId);
    this.store.setChatUndo({
      npcId,
      at: state.time,
      playerMessageId,
      messageIds,
      turnEventIds,
      stateBefore,
      npcStateBefore,
      afterFingerprint: this.chatFingerprint(),
    });
    return {
      reply: result.reply,
      offline: result.offline,
      providerId: result.providerId,
      error: result.error || null,
      effective,
      delta,
      interactionCount: count,
      softCap: WORLD.softCapPerNpc,
      npcState,
      memoryRecall,
      autoPromise,
      rumor,
    };
  }

  recallLastChat() {
    const undo = this.store.getChatUndo();
    if (!undo) throw new GameError('没有可撤回的消息。', 409);
    if (this.chatFingerprint() !== undo.afterFingerprint) {
      throw new GameError('这条消息之后还有其他行动，无法撤回；可以使用存档里的时间点恢复。', 409);
    }
    const messageIds = Array.isArray(undo.messageIds) ? undo.messageIds : [];
    const turnEventIds = Array.isArray(undo.turnEventIds) ? undo.turnEventIds : [];
    this.store.deleteMessages(messageIds);
    this.store.deleteTurnEvents(turnEventIds);
    this.store.setNpcState(undo.npcId, undo.npcStateBefore);
    this.store.setState(undo.stateBefore);
    this.store.clearChatUndo();
    return {
      recalled: true,
      npcId: undo.npcId,
      at: undo.at || null,
      messages: messageIds.length,
    };
  }

  detectPromise(text, npc, state) {
    const value = String(text || '').trim();
    if (!value || value.length > 240) return null;
    if (/不(?:会|要|答应|保证|承诺|去|来|给|帮)/.test(value)) return null;
    const promiseIntent = /我[^，。！？\n]{0,8}(?:会|要|一定|答应|保证|承诺)/.test(value);
    const action = /(?:给你|帮你|带你|还你|请你|见你|找你|陪你|发你|告诉你|来接你|来看你|回去|过去|完成|处理|解决|回复|回电话)/.test(value);
    if (!promiseIntent || !action) return null;
    const currentDay = dayIndex(state.time, WORLD.startDate);
    let dueDay = null;
    if (/明天|明早|明晚/.test(value)) dueDay = currentDay + 1;
    else if (/后天/.test(value)) dueDay = currentDay + 2;
    else if (/下周|周末/.test(value)) dueDay = currentDay + 7;
    const title = `对${npc.name}：${truncate(value, 56)}`;
    if (
      (state.promises || []).some(
        (item) => !item.done && item.title === title && item.npcId === npc.id,
      )
    ) {
      return null;
    }
    return this.addPromise({
      title,
      npcId: npc.id,
      dueDay,
      note: '从玩家对话中自动记录',
    });
  }

  detectRumor(text, npc, state) {
    const value = String(text || '').trim();
    if (!value || value.length < 6 || value.length > 200) return null;
    if (!/(?:听说|据说|有人说|你知不知道|你知道吗)/.test(value)) return null;
    const cleaned = value
      .replace(
        /^(?:我?听说|据说|有人说|你听说(?:了)?(?:吗)?|你知不知道|你知道吗)[，,：:？?\s]*/u,
        '',
      )
      .trim();
    if (cleaned.length < 4) return null;
    return this.addRumor({
      text: cleaned,
      knownBy: [
        npc.id,
        ...this.availableNpcsAt(state.location, state.time).map((item) => item.id),
      ],
      sourceName: state.playerName,
    });
  }

  gift({ npcId, itemId }) {
    const state = this.requireState();
    const npc = this.getNpc(npcId);
    if (!npc) throw new GameError('角色不存在。', 404);
    const item = GIFT_ITEMS[itemId];
    if (!item) throw new GameError('礼物不存在。');
    const location = LOCATION_BY_ID.get(state.location);
    if (!location?.giftItems?.includes(itemId)) throw new GameError('这里买不到这件礼物。');
    if (this.getNpcLocation(npc, state.time) !== state.location) {
      throw new GameError(`${npc.name}现在不在你身边。`, 409);
    }
    if (Number(state.money || 0) < item.cost) throw new GameError(`钱不够，需要 ${item.cost} 元。`);
    const count = Number(state.interactionCounts?.[npcId] || 0) + 1;
    state.interactionCounts = { ...(state.interactionCounts || {}), [npcId]: count };
    const effective = count <= WORLD.softCapPerNpc;
    this.store.setState(state);
    const balance = this.store.addLedger(-item.cost, `送给${npc.name}：${item.name}`, state.time);
    state.money = balance;
    let delta = { affinity: 0, trust: 0, tension: 0 };
    const taste = NPC_GIFT_TASTES[npcId] || {};
    const liked = (taste.likes || []).includes(itemId);
    const disliked = (taste.dislikes || []).includes(itemId);
    if (effective) {
      delta = { ...item.effects };
      if (liked) delta.affinity = Number(delta.affinity || 0) + 1;
      if (disliked) {
        delta = {
          ...delta,
          affinity: Math.min(0, Number(delta.affinity || 0)),
          tension: Number(delta.tension || 0) + 1,
        };
      }
      this.applyNpcDelta(npcId, delta, state.time);
    } else if (count > WORLD.softCapPerNpc + 1) {
      delta = { affinity: 0, trust: 0, tension: 1 };
      this.applyNpcDelta(npcId, delta, state.time);
    }
    this.store.addMessage({
      atTime: state.time,
      kind: 'system',
      speaker: '系统',
      text: `你送给${npc.name}${item.name}。${effective ? '' : '（已超过本回合有效互动上限，没有产生好感收益。）'}`,
    });
    this.store.addTurnEvent({
      turn: state.turn,
      atTime: state.time,
      npcId,
      kind: 'gift',
      text: `玩家送给${npc.name}${item.name}。`,
      location: state.location,
    });
    state.turnActivity = true;
    this.store.setState(state);
    return {
      effective,
      delta,
      fit: effective ? (liked ? 'liked' : disliked ? 'disliked' : 'neutral') : 'overLimit',
      interactionCount: count,
      softCap: WORLD.softCapPerNpc,
      money: balance,
    };
  }

  work({ jobId }) {
    const state = this.requireState();
    const location = LOCATION_BY_ID.get(state.location);
    if (!location) throw new GameError('当前位置异常。');
    const job = (location.jobs || []).find((item) => item.id === jobId);
    if (!job) throw new GameError('这里没有这份工作。');
    const today = dayIndex(state.time, WORLD.startDate);
    const last = state.lastWorkDay?.[job.id];
    const cooldown = Math.max(1, Number(job.cooldownDays || 1));
    if (last !== undefined && today - Number(last) < cooldown) {
      throw new GameError(`「${job.label}」今天已经做过了，${cooldown > 1 ? `要等 ${cooldown} 天` : '明天再来'}。`);
    }
    state.lastWorkDay = { ...(state.lastWorkDay || {}), [job.id]: today };
    state.turnActivity = true;
    this.store.setState(state);
    const balance = this.store.addLedger(job.pay, `兼职：${job.label}`, state.time);
    state.money = balance;
    this.store.addMessage({
      atTime: state.time,
      kind: 'system',
      speaker: '系统',
      text: `你在${location.name}做了「${job.label}」，收入 ${job.pay} 元。`,
    });
    return { pay: job.pay, money: balance };
  }

  travel({ locationId }) {
    const state = this.requireState();
    const target = LOCATION_BY_ID.get(locationId);
    if (!target) throw new GameError('地点不存在。');
    if (state.location === locationId) return { locationId };
    state.location = locationId;
    state.turnActivity = true;
    this.store.setState(state);
    this.store.addMessage({
      atTime: state.time,
      kind: 'system',
      speaker: '系统',
      text: `你来到${target.name}。`,
    });
    return { locationId };
  }

  summarizeTurn(state, offscreenIds = []) {
    const events = this.store.getTurnEvents(state.turn);
    const byNpc = new Map();
    for (const event of events) {
      if (!byNpc.has(event.npcId)) byNpc.set(event.npcId, []);
      byNpc.get(event.npcId).push(event);
    }
    const label = timeLabel(state.time, WORLD.startDate);
    for (const [npcId, list] of byNpc.entries()) {
      const line = `- [${label}] ${list.map((event) => event.text).join(' ')}`;
      this.store.appendNpcMemory(npcId, line);
    }
    if (state.turnActivity) {
      const present = this.availableNpcsAt(state.location, state.time);
      for (const npc of present) {
        if (!byNpc.has(npc.id)) {
          this.store.appendNpcMemory(
            npc.id,
            `- [${label}] 在${LOCATION_BY_ID.get(state.location)?.name || '现场'}与玩家同场，没有发生深入交谈。`,
          );
        }
      }
    }
    for (const npcId of new Set(offscreenIds || [])) {
      if (!this.getNpc(npcId) || byNpc.has(npcId)) continue;
      this.store.appendNpcMemory(
        npcId,
        `- [${label}] （离场摘要）玩家在别处活动，你没有与玩家发生交集。`,
      );
    }
  }

  eventRequiresMet(event, state) {
    const requires = event.requires || {};
    const flags = toArray(requires.flags);
    for (const flag of flags) {
      if (!state.playerFlags?.[flag]) return false;
    }
    for (const [npcId, value] of Object.entries(requires.minAffinity || {})) {
      if (Number(this.store.getNpcState(npcId)?.affinity || 0) < Number(value)) return false;
    }
    for (const [npcId, value] of Object.entries(requires.minTrust || {})) {
      if (Number(this.store.getNpcState(npcId)?.trust || 0) < Number(value)) return false;
    }
    for (const [npcId, flagsForNpc] of Object.entries(requires.npcFlags || {})) {
      const npcFlags = this.store.getNpcState(npcId)?.flags || {};
      for (const flag of toArray(flagsForNpc)) if (!npcFlags[flag]) return false;
    }
    return true;
  }

  applyEventEffects(event, eventAt) {
    const state = this.requireState();
    const effects = event.effects || {};
    if (effects.money) {
      const balance = Number(state.money || 0) + Number(effects.money);
      state.money = balance;
      this.store.setState(state);
      this.store.recordLedger(
        effects.money,
        balance,
        `剧情事件：${event.title || event.id}`,
        eventAt,
      );
    }
    if (effects.flags) {
      state.playerFlags = { ...(state.playerFlags || {}), ...effects.flags };
      this.store.setState(state);
    }
    for (const [npcId, delta] of Object.entries(effects.npc || {})) {
      if (!this.getNpc(npcId)) continue;
      this.applyNpcDelta(npcId, delta, eventAt);
    }
    if (effects.knowledge?.player) {
      this.store.addPlayerKnowledge(effects.knowledge.player, eventAt);
    }
    for (const [npcId, facts] of Object.entries(effects.knowledge?.npc || {})) {
      if (this.getNpc(npcId)) this.store.addNpcKnowledge(npcId, facts, eventAt);
    }
    if (event.endsMainline) {
      state.mainlineDone = true;
      this.store.setState(state);
    }
    return this.requireState();
  }

  fireEvent(event, state) {
    if (this.store.isFired(event.id)) return null;
    if (!this.eventRequiresMet(event, state)) return null;
    const at = eventTime(event);
    this.store.markFired(event.id, at, eventDay(event), event.title || '');
    const summary = event.summary || '';
    this.applyEventEffects(event, at);
    const aware = event.public ? this.allNpcs().map((npc) => npc.id) : toArray(event.knownBy);
    const memoryLine = `- [${timeLabel(at, WORLD.startDate)}] ${event.title || '事件'}：${event.memory || summary}`;
    for (const npcId of new Set(aware)) {
      if (!this.getNpc(npcId)) continue;
      this.store.appendNpcMemory(npcId, memoryLine);
      this.store.addNpcKnowledge(npcId, [`关于“${event.title || '事件'}”：${event.memory || summary}`], at);
    }
    if (event.storyline && STORY_BY_ID.has(event.storyline)) {
      this.store.appendStoryMemory(event.storyline, memoryLine);
    }
    for (const lineId of event.crossLines || []) {
      if (STORY_BY_ID.has(lineId) && lineId !== event.storyline) this.store.appendStoryMemory(lineId, memoryLine);
    }
    this.store.addEventLog({
      atTime: at,
      id: event.id,
      title: event.title || '',
      text: summary,
      location: event.location || null,
      storyline: event.storyline || null,
      stage: event.stage || null,
      crossLines: event.crossLines || [],
      public: Boolean(event.public),
      visibleToPlayer: Boolean(event.visibleToPlayer),
    });
    if (event.visibleToPlayer) {
      this.store.addMessage({
        atTime: at,
        kind: 'event',
        speaker: '世界',
        text: `【${event.title || '事件'}】${summary}`,
      });
    }
    return event;
  }

  eventWindowEnd(event) {
    const absolute = Number(event.windowEnd);
    if (Number.isFinite(absolute)) return absolute;
    const relative = Number(event.windowDays);
    if (Number.isFinite(relative)) return eventDay(event) + relative;
    return null;
  }

  expireEvent(event, at) {
    const expiredId = `expired:${event.id}`;
    if (this.store.isFired(expiredId)) return null;
    const title = `错过：${event.title || event.id}`;
    this.store.markFired(expiredId, at, dayIndex(at, WORLD.startDate), title);
    const onExpire = event.onExpire || {};
    if (onExpire.effects) {
      this.applyEventEffects(
        { ...event, title, effects: onExpire.effects, endsMainline: false },
        at,
      );
    }
    const summary = onExpire.summary || `你错过了「${event.title || event.id}」。`;
    const visible = onExpire.visibleToPlayer ?? Boolean(event.visibleToPlayer);
    this.store.addEventLog({
      atTime: at,
      id: expiredId,
      title,
      text: summary,
      location: event.location || null,
      storyline: event.storyline || null,
      stage: event.stage || null,
      crossLines: event.crossLines || [],
      public: false,
      visibleToPlayer: visible,
    });
    if (visible) {
      this.store.addMessage({
        atTime: at,
        kind: 'event',
        speaker: '世界',
        text: `【${title}】${summary}`,
      });
    }
    return { id: event.id, title: event.title || event.id };
  }

  endTurn({ minutes = 60, offscreenIds = [] } = {}) {
    const state = this.requireState();
    const value = Number(minutes);
    if (!Number.isFinite(value) || value <= 0) throw new GameError('时间推进必须大于 0 分钟。');
    if (value > 60 * 24 * 90) throw new GameError('一次最多推进 90 天。');
    this.summarizeTurn(state, offscreenIds);
    const oldDay = dayIndex(state.time, WORLD.startDate);
    const newTime = addMinutes(state.time, value);
    const newDay = dayIndex(newTime, WORLD.startDate);
    state.time = newTime;
    const daysCrossed = Math.max(0, newDay - oldDay);
    if (daysCrossed > 0) {
      const cost = daysCrossed * WORLD.dailyLivingCost;
      const balance = Number(state.money || 0) - cost;
      state.money = balance;
      this.store.setState(state);
      this.store.recordLedger(-cost, balance, `生活开销（${daysCrossed} 天）`, newTime);
    }
    state.interactionCounts = {};
    state.turnActivity = false;
    this.store.setState(state);
    const sorted = EVENTS.map((event, index) => ({ event, index })).sort(
      (a, b) => eventDay(a.event) - eventDay(b.event) || a.index - b.index,
    );
    const fired = [];
    let latest = this.requireState();
    for (const { event } of sorted) {
      if (eventDay(event) > newDay) continue;
      if (this.store.isFired(event.id)) continue;
      if (!this.eventRequiresMet(event, latest)) continue;
      const firedEvent = this.fireEvent(event, latest);
      if (firedEvent) {
        fired.push(firedEvent);
        latest = this.requireState();
      }
    }
    const missed = [];
    for (const { event } of sorted) {
      if (this.store.isFired(event.id) || this.store.isFired(`expired:${event.id}`)) continue;
      const windowEnd = this.eventWindowEnd(event);
      if (windowEnd === null || newDay <= windowEnd) continue;
      const expiredEvent = this.expireEvent(event, newTime);
      if (expiredEvent) {
        missed.push(expiredEvent);
        latest = this.requireState();
      }
    }
    const idleActivities = this.simulateOffscreen(latest, newTime, value, daysCrossed);
    this.propagateRumors(latest, newTime);
    latest.turn = Number(state.turn || 0) + 1;
    latest.interactionCounts = {};
    latest.turnActivity = false;
    this.store.setState(latest);
    this.store.checkpoint(`turn-${latest.turn}`);
    return {
      minutes: value,
      daysCrossed,
      firedEvents: fired.filter((event) => event.visibleToPlayer).map((event) => ({ id: event.id, title: event.title, summary: event.summary })),
      hiddenFired: fired.filter((event) => !event.visibleToPlayer).length,
      missedEvents: missed,
      idleActivities,
    };
  }

  enableFreePlay() {
    const state = this.requireState();
    if (!state.mainlineDone) throw new GameError('主线尚未结束，暂时不能进入自由续写。', 409);
    state.freePlay = true;
    state.playerFlags = { ...(state.playerFlags || {}), freePlay: true };
    this.store.setState(state);
    this.store.addMessage({
      atTime: state.time,
      kind: 'system',
      speaker: '系统',
      text: '主线已结束。你可以在分支存档中自由续写这座城市的故事。',
    });
    return this.getGameState();
  }

  addPromise({ title = '', npcId = null, dueDay = null, note = '' } = {}) {
    const state = this.requireState();
    const cleanTitle = String(title || '').trim().slice(0, 80);
    if (!cleanTitle) throw new GameError('约定内容不能为空。');
    if (npcId && !this.getNpc(npcId)) throw new GameError('角色不存在。', 404);
    let due = null;
    if (dueDay !== null && dueDay !== undefined && String(dueDay).trim() !== '') {
      const parsed = Number(dueDay);
      if (!Number.isFinite(parsed)) throw new GameError('截止天数无效。');
      due = Math.max(0, Math.floor(parsed));
      const currentDay = dayIndex(state.time, WORLD.startDate);
      if (due < currentDay) throw new GameError('截止天数不能早于当前时间。');
    }
    const promise = {
      id: `promise-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      title: cleanTitle,
      npcId: npcId || null,
      dueDay: due,
      note: String(note || '').trim().slice(0, 200),
      done: false,
      createdAt: state.time,
      completedAt: null,
    };
    state.promises = [...(state.promises || []), promise];
    this.store.setState(state);
    this.store.addMessage({
      atTime: state.time,
      kind: 'system',
      speaker: '约定',
      text: `已记录约定：${promise.title}${due !== null ? `（第 ${due} 天前）` : ''}`,
    });
    return promise;
  }

  completePromise(id) {
    const state = this.requireState();
    const promise = (state.promises || []).find((item) => item.id === id);
    if (!promise) throw new GameError('约定不存在。', 404);
    promise.done = true;
    promise.completedAt = state.time;
    this.store.setState(state);
    this.store.addMessage({
      atTime: state.time,
      kind: 'system',
      speaker: '约定',
      text: `已完成约定：${promise.title}`,
    });
    return promise;
  }

  deletePromise(id) {
    const state = this.requireState();
    const before = (state.promises || []).length;
    state.promises = (state.promises || []).filter((item) => item.id !== id);
    if (state.promises.length === before) throw new GameError('约定不存在。', 404);
    this.store.setState(state);
    return true;
  }

  addRumor({ text = '', knownBy = [], sourceName = '玩家' } = {}) {
    const state = this.requireState();
    const cleanText = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (cleanText.length < 4) throw new GameError('传闻内容太短。');
    const ids = [...new Set((knownBy || []).filter((id) => this.getNpc(id)))];
    const normalized = cleanText.replace(/\s+/g, '');
    const existing = (state.rumors || []).find(
      (rumor) => String(rumor.text || '').replace(/\s+/g, '') === normalized,
    );
    if (existing) {
      existing.knownBy = [...new Set([...(existing.knownBy || []), ...ids])];
      this.store.setState(state);
      return existing;
    }
    const rumor = {
      id: `rumor-${hashString(`${cleanText}|${state.time}`).toString(36)}-${(state.rumors || []).length}`,
      text: cleanText,
      sourceName: String(sourceName || '玩家').slice(0, 40),
      day: dayIndex(state.time, WORLD.startDate),
      knownBy: ids,
      createdAt: state.time,
    };
    state.rumors = [...(state.rumors || []), rumor].slice(-80);
    this.store.setState(state);
    return rumor;
  }

  propagateRumors(state, at = state?.time, chance = 0.35) {
    if (!Array.isArray(state?.rumors) || state.rumors.length === 0) return 0;
    const locations = new Map();
    for (const npc of this.allNpcs()) locations.set(npc.id, this.getNpcLocation(npc, at));
    const currentDay = dayIndex(at, WORLD.startDate);
    let changes = 0;
    for (const rumor of state.rumors) {
      const known = new Set(rumor.knownBy || []);
      for (const npc of this.allNpcs()) {
        if (known.has(npc.id)) continue;
        const location = locations.get(npc.id);
        if (!location) continue;
        const heardNearby = [...known].some((id) => locations.get(id) === location);
        if (!heardNearby) continue;
        const roll = hashString(`${rumor.id}|${npc.id}|${currentDay}`) % 100;
        if (roll < chance * 100) {
          known.add(npc.id);
          changes += 1;
        }
      }
      rumor.knownBy = [...known];
    }
    if (changes) this.store.setState(state);
    return changes;
  }

  getNpcMemory(npcId) {
    if (!this.getNpc(npcId)) throw new GameError('角色不存在。', 404);
    return { npcId, memory: this.store.getNpcMemory(npcId) };
  }

  getMemoryOverview() {
    return {
      npcs: this.allNpcs().map((npc) => ({ id: npc.id, name: npc.name, memory: this.store.getNpcMemory(npc.id) })),
      stories: STORYLINES.map((line) => ({ id: line.id, name: line.name, memory: this.store.getStoryMemory(line.id) })),
    };
  }
}
