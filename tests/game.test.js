import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

// Set the data directory before importing modules that read it at module load time.
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jiangshi-test-'));
process.env.JIANGSHI_DATA_DIR = tempRoot;

const { SaveStore } = await import('../src/store.js');
const { GameEngine } = await import('../src/engine.js');
const { NPCS } = await import('../src/data/npcs.js');
const { EVENTS, STORYLINES } = await import('../src/data/story.js');
const { retrieveMemorySemantic } = await import('../src/embeddings.js');
const { buildNpcMessages } = await import('../src/ai.js');

function createGame(identityId = 'wensheng', initialNpcId = null) {
  const store = SaveStore.create({
    identityId,
    playerName: '测试者',
    name: '测试存档',
  });
  const engine = new GameEngine(store);
  engine.initNewGame({
    identityId,
    playerName: '测试者',
    playerGender: '女',
    initialNpcId,
  });
  return { store, engine };
}

function closeQuietly(store) {
  try {
    store?.close();
  } catch {
    // ignore cleanup failures
  }
}

after(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

test('content data loads with the expected scope', () => {
  assert.equal(NPCS.length, 17);
  assert.equal(STORYLINES.length, 6);
  assert.equal(EVENTS.length, 35);
  assert.equal(STORYLINES.find((line) => line.id === 'city')?.heroineId, null);
  assert.ok(EVENTS.some((event) => event.id === 'gala_finale' && event.endsMainline));
  const heroines = NPCS.filter((npc) => npc.role === 'heroine');
  assert.equal(heroines.length, 5);
  for (const npc of heroines) {
    for (const field of ['appearance', 'personality', 'background', 'characterArc', 'quote']) {
      assert.ok(String(npc[field] || '').length > 10, `${npc.name} 缺少扩充字段 ${field}`);
    }
    for (const field of ['goals', 'fears', 'boundaries', 'habits', 'likes', 'dislikes', 'relationships', 'voiceExamples']) {
      assert.ok(Array.isArray(npc[field]) && npc[field].length > 0, `${npc.name} 缺少扩充列表 ${field}`);
    }
  }
});

test('bge-m3 retrieval uses the configured endpoint, caches vectors, and ranks by similarity', async () => {
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const data = JSON.parse(body);
    const inputs = Array.isArray(data.input) ? data.input : [data.input];
    const vectors = inputs.map((text, index) => {
      let embedding = [0.7, 0.7];
      if (/草莓|甜点|喜欢/.test(text)) embedding = [1, 0];
      else if (/钢琴|曲/.test(text)) embedding = [0, 1];
      return { index, embedding };
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: vectors }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const { store } = createGame('wensheng');
  try {
    store.appendNpcMemory('wen_yining', '- 她喜欢草莓蛋糕。');
    store.appendNpcMemory('wen_yining', '- 她练钢琴到深夜。');
    const aiSettings = {
      embedding: {
        enabled: true,
        mode: 'local',
        local: {
          baseUrl: `http://127.0.0.1:${port}/v1`,
          model: 'bge-m3',
          apiKey: '',
        },
        timeoutMs: 5000,
        minScore: 0.1,
      },
    };
    const first = await retrieveMemorySemantic({
      memoryText: store.getNpcMemory('wen_yining'),
      query: '她喜欢甜点吗',
      limit: 2,
      scope: 'npc:wen_yining',
      store,
      aiSettings,
    });
    assert.equal(first.mode, 'bge-m3');
    assert.equal(first.fallback, false);
    assert.match(first.lines[0], /草莓/);
    assert.equal(first.cache.embedded, 2);
    assert.ok(store.countMemoryVectors('npc:wen_yining', `local:http://127.0.0.1:${port}/v1`, 'bge-m3') >= 2);

    const second = await retrieveMemorySemantic({
      memoryText: store.getNpcMemory('wen_yining'),
      query: '她弹钢琴吗',
      limit: 1,
      scope: 'npc:wen_yining',
      store,
      aiSettings,
    });
    assert.equal(second.mode, 'bge-m3');
    assert.equal(second.cache.embedded, 0);
    assert.match(second.lines[0], /钢琴/);
  } finally {
    closeQuietly(store);
    await new Promise((resolve) => server.close(resolve));
  }
});

test('new game starts with money, 17 NPCs, and an optional initial relationship', () => {
  const baseline = createGame('custom');
  const baseAffinity = baseline.store.getNpcState('wen_yining').affinity;
  const baseTrust = baseline.store.getNpcState('wen_yining').trust;
  closeQuietly(baseline.store);

  const { store, engine } = createGame('custom', 'wen_yining');
  try {
    const state = engine.getGameState();
    assert.equal(state.hasSave, true);
    assert.equal(state.player.money, 5000);
    assert.equal(state.npcs.length, 17);
    assert.equal(state.storylines.length, 6);
    assert.equal(store.getNpcState('wen_yining').affinity, baseAffinity + 8);
    assert.equal(store.getNpcState('wen_yining').trust, baseTrust + 3);
  } finally {
    closeQuietly(store);
  }
});

test('chat applies the soft cap and adds tension after exceeding it', async () => {
  const { store, engine } = createGame('wensheng');
  try {
    const state = engine.getGameState();
    const npc = state.presentNpcs[0];
    assert.ok(npc, 'there should be an NPC at the starting location');

    for (let i = 1; i <= 3; i += 1) {
      const result = await engine.chat({
        npcId: npc.id,
        text: '谢谢你，我想听听你的故事。',
        aiSettings: { enabled: false },
      });
      assert.equal(result.effective, true);
      assert.equal(result.interactionCount, i);
    }

    const fourth = await engine.chat({
      npcId: npc.id,
      text: '谢谢你，我想听听你的故事。',
      aiSettings: { enabled: false },
    });
    assert.equal(fourth.effective, false);
    assert.deepEqual(fourth.delta, { affinity: 0, trust: 0, tension: 0 });

    const fifth = await engine.chat({
      npcId: npc.id,
      text: '谢谢你，我想听听你的故事。',
      aiSettings: { enabled: false },
    });
    assert.equal(fifth.effective, false);
    assert.equal(fifth.delta.tension, 1);
  } finally {
    closeQuietly(store);
  }
});

test('gifts cost money and daily work has a cooldown', () => {
  const { store, engine } = createGame('wensheng');
  try {
    const state = engine.getGameState();
    const npc = state.presentNpcs[0];

    const gift = engine.gift({ npcId: npc.id, itemId: 'coffee' });
    assert.equal(gift.effective, true);
    assert.equal(gift.money, 4968);
    assert.equal(gift.delta.affinity, 1);
    assert.equal(engine.getGameState().player.money, 4968);

    const job = state.jobs.find((item) => item.id === 'cafe_shift');
    assert.ok(job);
    const work = engine.work({ jobId: job.id });
    assert.equal(work.money, 5088);
    assert.throws(() => engine.work({ jobId: job.id }), /今天已经做过了/);
  } finally {
    closeQuietly(store);
  }
});

test('travel changes the current location', () => {
  const { store, engine } = createGame('wensheng');
  try {
    engine.travel({ locationId: 'art_museum' });
    assert.equal(engine.getGameState().player.locationId, 'art_museum');
    assert.equal(engine.getGameState().currentLocation.name, '江城市美术馆');
  } finally {
    closeQuietly(store);
  }
});

test('offscreen idle simulation is on by default and can be disabled per NPC', () => {
  const { store, engine } = createGame('wensheng');
  try {
    const first = engine.endTurn({ minutes: 24 * 60 });
    assert.ok(first.idleActivities.length > 0);
    assert.equal(engine.getGameState().npcs.find((npc) => npc.id === 'wen_yining').idleSimulationEnabled, true);
    const before = (store.getNpcMemory('wen_yining').match(/离场动态/g) || []).length;
    assert.ok(before > 0);

    engine.setIdleSimulation('wen_yining', false);
    const second = engine.endTurn({ minutes: 24 * 60 });
    assert.equal(second.idleActivities.some((item) => item.npcId === 'wen_yining'), false);
    assert.equal((store.getNpcMemory('wen_yining').match(/离场动态/g) || []).length, before);
    assert.equal(engine.getGameState().npcs.find((npc) => npc.id === 'wen_yining').idleSimulationEnabled, false);
    assert.ok(second.idleActivities.some((item) => item.npcId !== 'wen_yining'));
  } finally {
    closeQuietly(store);
  }
});

test('advancing 31 days fires every event and enables a branchable free-play mode', () => {
  const { store, engine } = createGame('wensheng');
  let saveId;
  try {
    const result = engine.endTurn({ minutes: 31 * 24 * 60 });
    assert.equal(result.daysCrossed, 31);
    assert.equal(store.getFiredEventIds().length, 35);
    assert.equal(result.firedEvents.length, 32);
    assert.equal(result.hiddenFired, 2);
    assert.equal(result.missedEvents.length, 1);
    assert.equal(result.missedEvents[0].id, 'city_nanqi_photos');
    assert.ok(store.getFiredEventIds().includes('expired:city_nanqi_photos'));

    const state = engine.getGameState();
    assert.equal(state.mainlineDone, true);
    assert.equal(state.freePlay, false);
    assert.equal(state.player.money, 350);

    engine.enableFreePlay();
    assert.equal(engine.getGameState().freePlay, true);
    saveId = store.id;
  } finally {
    closeQuietly(store);
  }

  const branchId = SaveStore.branch(saveId, '测试分支');
  const branch = new SaveStore(branchId);
  try {
    assert.equal(branch.getState().freePlay, true);
    assert.ok(SaveStore.listSaves().some((save) => save.id === branchId));
  } finally {
    branch.close();
  }
});

test('a checkpoint can restore money to its earlier value', () => {
  const { store, engine } = createGame('wensheng');
  try {
    store.checkpoint('money-before');
    store.addLedger(-100, '测试消费', engine.getGameState().time);
    assert.equal(store.getState().money, 4900);
    const saveId = store.id;
    closeQuietly(store);
    SaveStore.restoreCheckpoint(saveId, 'money-before');
    SaveStore.setActiveId(saveId);
    const restored = new SaveStore(saveId);
    try {
      assert.equal(restored.getState().money, 5000);
    } finally {
      restored.close();
    }
  } finally {
    // createGame's store may already be closed above; closeQuietly is idempotent.
    closeQuietly(store);
  }
});

test('an event window expires a missed event and applies its consequences', () => {
  const windowEvent = {
    id: 'test_window_event',
    day: 0,
    title: '限时测试事件',
    storyline: 'city',
    stage: 'test',
    location: 'nanqi_alley',
    public: false,
    visibleToPlayer: true,
    summary: '这是只存在于测试中的限时事件。',
    requires: { flags: ['window_test_never_set'] },
    windowEnd: 1,
    onExpire: {
      summary: '测试事件已经错过，留下一条后果。',
      effects: {
        flags: { window_test_missed: true },
        money: -5,
      },
    },
    effects: { flags: { window_test_fired: true } },
  };
  EVENTS.push(windowEvent);
  const { store, engine } = createGame('wensheng');
  try {
    const result = engine.endTurn({ minutes: 2 * 24 * 60 });
    assert.ok(result.missedEvents.some((event) => event.id === 'test_window_event'));
    const state = store.getState();
    assert.equal(state.playerFlags.window_test_missed, true);
    assert.equal(state.playerFlags.window_test_fired, undefined);
    assert.ok(store.getFiredEventIds().includes('expired:test_window_event'));
  } finally {
    closeQuietly(store);
    const index = EVENTS.indexOf(windowEvent);
    if (index >= 0) EVENTS.splice(index, 1);
  }
});

test('promises can be recorded, completed, and deleted', () => {
  const { store, engine } = createGame('wensheng');
  try {
    const promise = engine.addPromise({
      title: '周五前把修复方案发给温以宁',
      npcId: 'wen_yining',
      dueDay: 5,
      note: '美术馆库房',
    });
    let state = engine.getGameState();
    assert.equal(state.promises.length, 1);
    assert.equal(state.promises[0].title, '周五前把修复方案发给温以宁');
    assert.equal(state.promises[0].npcId, 'wen_yining');
    assert.equal(state.promises[0].done, false);
    assert.equal(state.promises[0].overdue, false);

    engine.endTurn({ minutes: 6 * 24 * 60, offscreenIds: NPCS.map((npc) => npc.id) });
    state = engine.getGameState();
    assert.equal(state.promises[0].overdue, true);

    engine.completePromise(promise.id);
    state = engine.getGameState();
    assert.equal(state.promises[0].done, true);
    assert.equal(state.promises[0].overdue, false);

    engine.deletePromise(promise.id);
    assert.equal(engine.getGameState().promises.length, 0);
  } finally {
    closeQuietly(store);
  }
});

test('explicit commitments in chat are captured as promises', async () => {
  const { store, engine } = createGame('wensheng');
  try {
    const npc = engine.getGameState().presentNpcs[0];
    assert.ok(npc);
    const result = await engine.chat({
      npcId: npc.id,
      text: '我明天会给你带一盒点心。',
      aiSettings: { enabled: false },
    });
    assert.equal(result.autoPromise?.npcId, npc.id);
    assert.equal(result.autoPromise?.dueDay, 1);
    assert.ok(result.autoPromise?.title.includes('带一盒点心'));
    const state = engine.getGameState();
    assert.equal(state.promises.length, 1);
    assert.equal(state.promises[0].note, '从玩家对话中自动记录');
  } finally {
    closeQuietly(store);
  }
});

test('rumors are stored separately and spread among co-located NPCs', async () => {
  const { store, engine } = createGame('wensheng');
  try {
    const npc = engine.getGameState().presentNpcs[0];
    const chat = await engine.chat({
      npcId: npc.id,
      text: '听说许辞这次回国不只是为了音乐会。',
      aiSettings: { enabled: false },
    });
    assert.equal(chat.rumor?.text, '许辞这次回国不只是为了音乐会。');
    assert.ok(chat.rumor?.knownBy.includes(npc.id));

    engine.addRumor({
      text: '今晚江畔慈善夜会有大新闻。',
      knownBy: [npc.id],
      sourceName: '测试',
    });
    const before = engine.getGameState().rumors.find((item) => item.text.includes('大新闻'));
    assert.equal(before.knownBy.length, 1);
    const spread = engine.propagateRumors(engine.store.getState(), engine.store.getState().time, 1);
    assert.ok(spread > 0);
    const after = engine.getGameState().rumors.find((item) => item.text.includes('大新闻'));
    assert.ok(after.knownBy.length > 1);
  } finally {
    closeQuietly(store);
  }
});

test('character settings hot-apply to current save and global scope with reset', () => {
  const { store, engine } = createGame('wensheng');
  let globalSaved = false;
  try {
    const before = engine.getNpc('su_mian');
    assert.equal(before.name, '苏眠');
    assert.ok(before.appearance);

    engine.saveNpcOverride({
      id: 'su_mian',
      patch: {
        name: '苏眠·改',
        voice: '更慢、更轻的测试语音。',
        modelSlot: 'gemini',
        appearance: '测试用外貌设定。',
        goals: ['测试目标'],
        initial: { affinity: 50, trust: 3, tension: 0, dependence: 1, guilt: 0 },
      },
      scope: 'save',
    });
    assert.equal(engine.getNpc('su_mian').name, '苏眠·改');
    assert.equal(engine.getGameState().npcs.find((npc) => npc.id === 'su_mian').name, '苏眠·改');
    assert.equal(engine.getNpc('su_mian').modelSlot, 'gemini');
    assert.equal(store.getNpcState('su_mian').affinity, 5, '初始关系不改当前存档进度');
    assert.equal(engine.getCharacterList().characters.find((npc) => npc.id === 'su_mian').overrides.save, true);

    engine.saveNpcOverride({
      id: 'wen_yining',
      patch: { name: '温以宁·全局' },
      scope: 'global',
    });
    globalSaved = true;
    assert.equal(engine.getNpc('wen_yining').name, '温以宁·全局');
    assert.equal(engine.getNpc('su_mian').name, '苏眠·改', '存档覆盖优先于全局');

    engine.resetNpcOverride({ id: 'su_mian', scope: 'save' });
    assert.equal(engine.getNpc('su_mian').name, '苏眠');
    engine.resetNpcOverride({ id: 'wen_yining', scope: 'global' });
    globalSaved = false;
    assert.equal(engine.getNpc('wen_yining').name, '温以宁');
    assert.throws(
      () => engine.saveNpcOverride({ id: 'su_mian', patch: { id: 'hack' }, scope: 'save' }),
      /不可修改/,
    );
  } finally {
    if (globalSaved) {
      try {
        engine.resetNpcOverride({ id: 'wen_yining', scope: 'global' });
      } catch {
        // ignore cleanup failures
      }
    }
    closeQuietly(store);
  }
});

test('expanded profile and overrides are included in the next NPC prompt', () => {
  const { store, engine } = createGame('wensheng');
  try {
    engine.saveNpcOverride({
      id: 'su_mian',
      patch: {
        appearance: '测试用新外貌：长发，手里总拿着花剪。',
        voiceExamples: ['“今天的白玫瑰刚剪好。”'],
        goals: ['守住花店'],
        boundaries: ['不接受未经同意的定位共享'],
      },
      scope: 'save',
    });
    const npc = engine.getNpc('su_mian');
    const messages = buildNpcMessages({
      npc,
      state: { affinity: 5, trust: 2, tension: 0, dependence: 1, guilt: 0 },
      memory: '',
      knowledge: [],
      recentMessages: [],
      player: { name: '测试者', identityRole: '记录者' },
      query: '你好',
    });
    const system = messages[0].content;
    assert.match(system, /测试用新外貌/);
    assert.match(system, /今天的白玫瑰刚剪好/);
    assert.match(system, /守住花店/);
    assert.match(system, /不接受未经同意的定位共享/);
  } finally {
    closeQuietly(store);
  }
});

test('the last chat can be recalled with its message, promise, and relation changes', async () => {
  const { store, engine } = createGame('wensheng');
  try {
    const npc = engine.getGameState().presentNpcs[0];
    const beforeState = structuredClone(store.getState());
    const beforeNpc = structuredClone(store.getNpcState(npc.id));
    const beforeMessages = store.getMessages(100).length;

    const result = await engine.chat({
      npcId: npc.id,
      text: '我明天会给你带一盒点心。',
      aiSettings: { enabled: false },
    });
    assert.equal(result.autoPromise?.npcId, npc.id);
    assert.ok(store.getMessages(100).length > beforeMessages);
    assert.equal(engine.getGameState().lastChat?.recallable, true);

    const recalled = engine.recallLastChat();
    assert.equal(recalled.recalled, true);
    assert.equal(store.getMessages(100).length, beforeMessages);
    assert.deepEqual(store.getState(), beforeState);
    assert.deepEqual(store.getNpcState(npc.id), beforeNpc);
    assert.equal(engine.getGameState().lastChat, null);
    assert.equal(store.getChatUndo(), null);
  } finally {
    closeQuietly(store);
  }
});

test('chat recall is refused after another action and save import creates a new save', async () => {
  const { store, engine } = createGame('wensheng');
  let importedId = null;
  try {
    const npc = engine.getGameState().presentNpcs[0];
    await engine.chat({
      npcId: npc.id,
      text: '今天的天气很好。',
      aiSettings: { enabled: false },
    });
    engine.travel({ locationId: 'art_museum' });
    assert.equal(engine.getGameState().lastChat?.recallable, false);
    assert.throws(() => engine.recallLastChat(), /之后还有其他行动/);

    const bundle = SaveStore.exportSave(store.id);
    const exportedName = store.getMeta().name;
    assert.equal(bundle.format, 'jiangshi-save');
    assert.ok(bundle.files.some((file) => file.path === 'world.sqlite'));
    assert.ok(bundle.files.some((file) => file.path === 'meta.json'));
    assert.ok(bundle.files.every((file) => file.path !== 'chat-undo.json'));

    const imported = SaveStore.importSave(bundle);
    importedId = imported.id;
    assert.notEqual(imported.id, store.id);
    const unsafe = structuredClone(bundle);
    unsafe.files.push({ path: '../escape.sqlite', data: '' });
    assert.throws(() => SaveStore.importSave(unsafe), /不支持的路径/);
    const copy = new SaveStore(imported.id);
    try {
      assert.deepEqual(copy.getState(), store.getState());
      assert.equal(copy.getMeta().name, `${exportedName}（导入）`);
      assert.equal(copy.getMeta().parentSaveId, null);
    } finally {
      copy.close();
    }
  } finally {
    closeQuietly(store);
    if (importedId) fs.rmSync(SaveStore.getSaveDir(importedId), { recursive: true, force: true });
    SaveStore.setActiveId(store.id);
  }
});

test('deleting a save removes its files and checkpoints', () => {
  const { store } = createGame('wensheng');
  const saveId = store.id;
  try {
    store.checkpoint('before-delete');
    assert.ok(fs.existsSync(SaveStore.getSaveDir(saveId)));
    closeQuietly(store);
    SaveStore.deleteSave(saveId);
    assert.equal(fs.existsSync(SaveStore.getSaveDir(saveId)), false);
    assert.equal(fs.existsSync(path.join(tempRoot, 'checkpoints', saveId)), false);
    assert.ok(!SaveStore.listSaves().some((save) => save.id === saveId));
    assert.throws(() => SaveStore.deleteSave('../escape'), /存档 ID 非法/);
  } finally {
    closeQuietly(store);
  }
});
