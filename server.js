import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SaveStore } from './src/store.js';
import { GameEngine, GameError } from './src/engine.js';
import { PROVIDER_DEFAULTS } from './src/data/world.js';
import {
  callTextProvider,
  generateFreePlayNarration,
  generateStoryNarration,
  resolveProviderConfig,
} from './src/ai.js';
import { callEmbeddings, resolveEmbeddingConfig } from './src/embeddings.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';

let store = null;
let engine = null;

function closeRuntime() {
  if (store) store.close();
  store = null;
  engine = null;
}

function loadRuntime(saveId = null) {
  closeRuntime();
  if (saveId) SaveStore.setActiveId(saveId);
  store = SaveStore.openActive();
  engine = store ? new GameEngine(store) : null;
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req, limit = 2_000_000) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > limit) {
        reject(new GameError('请求体过大。', 413));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(new GameError('请求 JSON 无效。', 400));
      }
    });
    req.on('error', reject);
  });
}

function requireEngine() {
  if (!engine) throw new GameError('当前没有存档。', 409);
  return engine;
}

async function handleApi(req, res, url) {
  const method = req.method || 'GET';
  const pathname = url.pathname;

  if (method === 'GET' && pathname === '/api/health') {
    return json(res, 200, { ok: true, game: 'jiangshi', now: new Date().toISOString() });
  }

  if (method === 'GET' && pathname === '/api/config') {
    return json(res, 200, new GameEngine(null).getConfig());
  }

  if (method === 'GET' && pathname === '/api/state') {
    if (!engine) return json(res, 200, { hasSave: false, saves: SaveStore.listSaves() });
    return json(res, 200, engine.getGameState());
  }

  if (method === 'GET' && pathname === '/api/characters') {
    const e = engine || new GameEngine(null);
    return json(res, 200, e.getCharacterList());
  }

  if (method === 'POST' && pathname === '/api/characters/save') {
    const body = await readBody(req);
    const e = engine || new GameEngine(null);
    if (!engine && body.scope !== 'global') {
      return json(res, 400, { error: '保存到当前存档需要先开始游戏。' });
    }
    const character = e.saveNpcOverride({
      id: body.id,
      patch: body.patch || {},
      scope: body.scope || 'save',
    });
    return json(res, 200, {
      character,
      state: engine ? e.getGameState() : null,
      characters: e.getCharacterList(),
    });
  }

  if (method === 'POST' && pathname === '/api/characters/reset') {
    const body = await readBody(req);
    const e = engine || new GameEngine(null);
    if (!engine && body.scope !== 'global') {
      return json(res, 400, { error: '恢复当前存档需要先开始游戏。' });
    }
    const character = e.resetNpcOverride({
      id: body.id,
      scope: body.scope || 'save',
    });
    return json(res, 200, {
      character,
      state: engine ? e.getGameState() : null,
      characters: e.getCharacterList(),
    });
  }

  if (method === 'GET' && pathname === '/api/saves') {
    return json(res, 200, {
      activeSaveId: SaveStore.getActiveId(),
      saves: SaveStore.listSaves(),
      checkpoints: store ? SaveStore.listCheckpoints(store.id) : [],
    });
  }

  if (method === 'GET' && pathname === '/api/saves/export') {
    const saveId = String(url.searchParams.get('saveId') || '');
    if (
      !SaveStore.isValidSaveId(saveId) ||
      !fs.existsSync(path.join(SaveStore.getSaveDir(saveId), 'meta.json'))
    ) {
      throw new GameError('存档不存在。', 404);
    }
    const wasActive = SaveStore.getActiveId() === saveId;
    if (wasActive) closeRuntime();
    let bundle;
    try {
      bundle = SaveStore.exportSave(saveId);
    } finally {
      if (wasActive) loadRuntime(saveId);
    }
    return json(res, 200, bundle);
  }

  if (method === 'POST' && pathname === '/api/saves/import') {
    const body = await readBody(req, 200 * 1024 * 1024);
    const result = SaveStore.importSave(body.bundle || body);
    loadRuntime(result.id);
    return json(res, 200, engine.getGameState());
  }

  if (method === 'POST' && pathname === '/api/new') {
    const body = await readBody(req);
    closeRuntime();
    const created = SaveStore.create({
      identityId: body.identityId,
      playerName: body.playerName,
      name: `${body.playerName || '闻笙'}的江市`,
    });
    store = created;
    engine = new GameEngine(store);
    engine.initNewGame({
      identityId: body.identityId,
      playerName: body.playerName,
      playerGender: body.playerGender,
      initialNpcId: body.initialNpcId || null,
      customRole: body.customRole || '',
      customBackground: body.customBackground || '',
    });
    return json(res, 200, engine.getGameState());
  }

  if (method === 'POST' && pathname === '/api/travel') {
    const body = await readBody(req);
    const e = requireEngine();
    e.travel({ locationId: body.locationId });
    return json(res, 200, { state: e.getGameState() });
  }

  if (method === 'POST' && pathname === '/api/chat') {
    const body = await readBody(req);
    const e = requireEngine();
    const result = await e.chat({
      npcId: body.npcId,
      text: body.text,
      aiSettings: body.aiSettings || {},
    });
    return json(res, 200, { state: e.getGameState(), chat: result });
  }

  if (method === 'POST' && pathname === '/api/chat/recall') {
    const e = requireEngine();
    const result = e.recallLastChat();
    return json(res, 200, { ...result, state: e.getGameState() });
  }

  if (method === 'POST' && pathname === '/api/gift') {
    const body = await readBody(req);
    const e = requireEngine();
    const result = e.gift({ npcId: body.npcId, itemId: body.itemId });
    return json(res, 200, { state: e.getGameState(), gift: result });
  }

  if (method === 'POST' && pathname === '/api/work') {
    const body = await readBody(req);
    const e = requireEngine();
    const result = e.work({ jobId: body.jobId });
    return json(res, 200, { state: e.getGameState(), work: result });
  }

  if (method === 'POST' && pathname === '/api/end-turn') {
    const body = await readBody(req);
    const e = requireEngine();
    const result = e.endTurn({
      minutes: body.minutes,
      offscreenIds: body.offscreenIds || [],
    });
    let storyNarration = null;
    if (result.firedEvents?.length) {
      storyNarration = await generateStoryNarration({
        events: result.firedEvents,
        state: e.getGameState(),
        aiSettings: body.aiSettings || {},
      });
      if (storyNarration.narration) {
        e.store.addMessage({
          atTime: e.store.getState().time,
          kind: 'event',
          speaker: '剧情叙述',
          text: `【剧情】${storyNarration.narration}`,
        });
      }
    }
    let freePlayNarration = null;
    if (e.getGameState().freePlay && body.freePlayNarration !== false) {
      freePlayNarration = await generateFreePlayNarration({
        state: e.getGameState(),
        aiSettings: body.aiSettings || {},
      });
      if (freePlayNarration.narration) {
        const atTime = e.store.getState().time;
        const title = freePlayNarration.title || '江市日常';
        e.store.addMessage({
          atTime,
          kind: 'event',
          speaker: '自由续写',
          text: `【自由续写·${title}】${freePlayNarration.narration}`,
        });
        e.store.addEventLog({
          atTime,
          id: `freeplay-${Date.now()}`,
          title: `自由续写·${title}`,
          text: freePlayNarration.narration,
          location: e.getGameState().currentLocation?.name || null,
          storyline: 'city',
          public: true,
          visibleToPlayer: true,
        });
      }
    }
    return json(res, 200, {
      state: e.getGameState(),
      turn: { ...result, storyNarration, freePlayNarration },
    });
  }

  if (method === 'POST' && pathname === '/api/npc/idle-simulation') {
    const body = await readBody(req);
    const e = requireEngine();
    const state = e.setIdleSimulation(body.npcId, Boolean(body.enabled));
    return json(res, 200, state);
  }

  if (method === 'POST' && pathname === '/api/promises') {
    const body = await readBody(req);
    const e = requireEngine();
    const promise = e.addPromise({
      title: body.title,
      npcId: body.npcId || null,
      dueDay: body.dueDay,
      note: body.note,
    });
    return json(res, 200, { promise, state: e.getGameState() });
  }

  if (method === 'POST' && pathname === '/api/promises/complete') {
    const body = await readBody(req);
    const e = requireEngine();
    const promise = e.completePromise(body.id);
    return json(res, 200, { promise, state: e.getGameState() });
  }

  if (method === 'POST' && pathname === '/api/promises/delete') {
    const body = await readBody(req);
    const e = requireEngine();
    e.deletePromise(body.id);
    return json(res, 200, { state: e.getGameState() });
  }

  if (method === 'POST' && pathname === '/api/rumors') {
    const body = await readBody(req);
    const e = requireEngine();
    const knownBy = Array.isArray(body.knownBy)
      ? body.knownBy
      : body.npcId
        ? [body.npcId]
        : [];
    const rumor = e.addRumor({
      text: body.text,
      knownBy,
      sourceName: body.sourceName || '玩家',
    });
    return json(res, 200, { rumor, state: e.getGameState() });
  }

  if (method === 'GET' && pathname === '/api/memory') {
    const e = requireEngine();
    const npcId = url.searchParams.get('npcId');
    if (npcId) return json(res, 200, e.getNpcMemory(npcId));
    return json(res, 200, e.getMemoryOverview());
  }

  if (method === 'POST' && pathname === '/api/saves/branch') {
    const body = await readBody(req);
    const current = requireEngine();
    const currentId = current.store.id;
    const sourceId = String(body.saveId || currentId);
    if (
      !SaveStore.isValidSaveId(sourceId) ||
      (sourceId !== currentId &&
        !fs.existsSync(path.join(SaveStore.getSaveDir(sourceId), 'meta.json')))
    ) {
      throw new GameError('要分支的存档不存在。', 404);
    }
    const name = String(body.name || '').trim();
    closeRuntime();
    const newId = SaveStore.branch(sourceId, name);
    loadRuntime(newId);
    return json(res, 200, engine.getGameState());
  }

  if (method === 'POST' && pathname === '/api/saves/load') {
    const body = await readBody(req);
    const saveId = String(body.saveId || '');
    if (
      !SaveStore.isValidSaveId(saveId) ||
      !fs.existsSync(path.join(SaveStore.getSaveDir(saveId), 'meta.json'))
    ) {
      throw new GameError('存档不存在。', 404);
    }
    loadRuntime(saveId);
    return json(res, 200, engine.getGameState());
  }

  if (method === 'POST' && pathname === '/api/saves/delete') {
    const body = await readBody(req);
    const saveId = String(body.saveId || '');
    if (
      !SaveStore.isValidSaveId(saveId) ||
      !fs.existsSync(path.join(SaveStore.getSaveDir(saveId), 'meta.json'))
    ) {
      throw new GameError('存档不存在。', 404);
    }
    const wasActive = SaveStore.getActiveId() === saveId;
    if (wasActive) closeRuntime();
    SaveStore.deleteSave(saveId);
    if (wasActive) {
      const next = SaveStore.listSaves()[0];
      if (next) loadRuntime(next.id);
      else SaveStore.clearActiveId();
    }
    if (engine) return json(res, 200, engine.getGameState());
    return json(res, 200, { hasSave: false, saves: SaveStore.listSaves() });
  }

  if (method === 'POST' && pathname === '/api/saves/checkpoint') {
    const body = await readBody(req);
    const e = requireEngine();
    const label = String(body.label || `manual-${Date.now()}`).trim();
    const safe = e.store.checkpoint(label);
    return json(res, 200, {
      checkpoint: safe,
      checkpoints: SaveStore.listCheckpoints(e.store.id),
      state: e.getGameState(),
    });
  }

  if (method === 'POST' && pathname === '/api/saves/restore') {
    const body = await readBody(req);
    const current = requireEngine();
    const saveId = current.store.id;
    closeRuntime();
    const result = SaveStore.restoreCheckpoint(saveId, body.label);
    loadRuntime(saveId);
    return json(res, 200, { ...result, state: engine.getGameState() });
  }

  if (method === 'POST' && pathname === '/api/freeplay') {
    const current = requireEngine();
    const state = current.store.getState();
    if (!state?.mainlineDone) throw new GameError('主线尚未结束，暂时不能进入自由续写。', 409);
    const oldId = current.store.id;
    const meta = current.store.getMeta();
    closeRuntime();
    const newId = SaveStore.branch(oldId, `${meta.name || '江市'} · 自由续写`);
    loadRuntime(newId);
    engine.enableFreePlay();
    return json(res, 200, engine.getGameState());
  }

  if (method === 'POST' && pathname === '/api/ai/test') {
    const body = await readBody(req);
    const providerId = String(body.providerId || 'deepseek');
    if (!PROVIDER_DEFAULTS[providerId]) throw new GameError('供应商不存在。');
    const settings = body.aiSettings || {};
    const config = resolveProviderConfig(
      { id: '__test__', role: 'heroine', modelSlot: providerId },
      settings,
    );
    const text = await callTextProvider(
      config,
      [
        { role: 'system', content: '你是一个 API 连接测试器。' },
        { role: 'user', content: '请只回复：连接成功。' },
      ],
      { maxTokens: 30, temperature: 0, timeoutMs: 30000 },
    );
    return json(res, 200, { ok: true, text });
  }

  if (method === 'POST' && pathname === '/api/embeddings/test') {
    const body = await readBody(req);
    const config = resolveEmbeddingConfig(body.aiSettings || {});
    if (!config) throw new GameError('向量检索未启用，或运行方式为仅关键词。', 400);
    if (config.mode === 'cloud' && !config.apiKey) {
      throw new GameError('云端向量检索未配置 API Key。', 400);
    }
    const vectors = await callEmbeddings(config, ['江市向量检索连接测试'], {
      timeoutMs: Math.min(config.timeoutMs, 30000),
      batchSize: 1,
    });
    return json(res, 200, {
      ok: true,
      mode: config.mode,
      model: config.model,
      dimension: vectors[0]?.length || 0,
    });
  }

  throw new GameError('接口不存在。', 404);
}

function serveStatic(req, res, url) {
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  const file = path.resolve(PUBLIC_DIR, `.${pathname}`);
  if (!file.startsWith(PUBLIC_DIR + path.sep) && file !== PUBLIC_DIR) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not found');
  }
  const ext = path.extname(file).toLowerCase();
  const types = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
  };
  res.writeHead(200, {
    'Content-Type': types[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
  });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || `${HOST}:${PORT}`}`);
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else {
      serveStatic(req, res, url);
    }
  } catch (error) {
    const status = error instanceof GameError ? error.status : 500;
    const message = error instanceof Error ? error.message : String(error);
    if (!res.headersSent) json(res, status, { error: message });
    else res.end();
    if (status >= 500) console.error(error);
  }
});

loadRuntime();
server.listen(PORT, HOST, () => {
  console.log(`江市 AI 文字游戏运行中：http://${HOST}:${PORT}`);
  if (engine) console.log(`已载入存档：${store.id}`);
});

process.on('SIGINT', () => {
  closeRuntime();
  server.close(() => process.exit(0));
});
