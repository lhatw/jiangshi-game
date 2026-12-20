import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { NPCS } from './data/npcs.js';
import { STORYLINES } from './data/story.js';
import { WORLD } from './data/world.js';
import { nowIso, safeJsonParse } from './util.js';
import { appendMemoryLine, ensureMemoryFile, readMemory } from './memory.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..');
export const DATA_ROOT = process.env.JIANGSHI_DATA_DIR || path.join(PROJECT_ROOT, 'game_data');
const SAVES_DIR = path.join(DATA_ROOT, 'saves');
const CHECKPOINTS_DIR = path.join(DATA_ROOT, 'checkpoints');
const ACTIVE_FILE = path.join(DATA_ROOT, 'active.json');
const GLOBAL_NPC_OVERRIDES_FILE = path.join(DATA_ROOT, 'npc-overrides.json');
const NPC_BY_ID = new Map(NPCS.map((npc) => [npc.id, npc]));
const STORY_BY_ID = new Map(STORYLINES.map((line) => [line.id, line]));

const WORLD_SCHEMA = `
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at_time TEXT NOT NULL,
  delta INTEGER NOT NULL,
  balance INTEGER NOT NULL,
  reason TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at_time TEXT NOT NULL,
  kind TEXT NOT NULL,
  speaker TEXT,
  npc_id TEXT,
  text TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS turn_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  turn INTEGER NOT NULL,
  at_time TEXT NOT NULL,
  npc_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  location TEXT
);
CREATE TABLE IF NOT EXISTS fired_events (
  event_id TEXT PRIMARY KEY,
  fired_at TEXT NOT NULL,
  day INTEGER NOT NULL,
  title TEXT
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at_time TEXT NOT NULL,
  event_id TEXT,
  title TEXT,
  text TEXT,
  location TEXT,
  storyline TEXT,
  stage TEXT,
  cross_lines TEXT,
  public INTEGER NOT NULL DEFAULT 0,
  visible_to_player INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS player_knowledge (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fact TEXT UNIQUE NOT NULL,
  learned_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memory_vectors (
  scope TEXT NOT NULL,
  text_hash TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  text TEXT NOT NULL,
  dimension INTEGER NOT NULL,
  vector TEXT NOT NULL,
  indexed_at TEXT NOT NULL,
  PRIMARY KEY (scope, text_hash, provider, model)
);
`;

const NPC_SCHEMA = `
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS knowledge (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fact TEXT UNIQUE NOT NULL,
  learned_at TEXT NOT NULL
);
`;

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
}

function toArray(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function safeLabel(label) {
  return String(label || 'checkpoint').replace(/[^a-zA-Z0-9_\-\u4e00-\u9fff]/g, '_').slice(0, 80);
}

function newSaveId() {
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  return `save-${stamp}-${crypto.randomBytes(2).toString('hex')}`;
}

function validSaveId(saveId) {
  return /^save-[A-Za-z0-9_-]+$/.test(String(saveId || ''));
}

function saveEntryPath(value) {
  const rel = String(value || '').replace(/\\/g, '/');
  if (!rel || rel.startsWith('/') || rel.split('/').includes('..')) return null;
  if (rel === 'meta.json' || rel === 'world.sqlite') return rel;
  if (/^npcs\/[A-Za-z0-9_-]+\.(sqlite|md)$/.test(rel)) return rel;
  if (/^stories\/[A-Za-z0-9_-]+\.md$/.test(rel)) return rel;
  return null;
}

function listSaveFiles(dir, root = dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...listSaveFiles(full, root));
    } else if (entry.isFile()) {
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (saveEntryPath(rel)) files.push({ rel, full });
    }
  }
  return files;
}

function defaultNpcState(npc) {
  return {
    affinity: 0,
    trust: 0,
    tension: 0,
    dependence: 0,
    guilt: 0,
    ...(npc.initial || {}),
    flags: { ...(npc.flags || {}), ...(npc.initial?.flags || {}) },
    lastInteractionAt: null,
  };
}

export class SaveStore {
  constructor(saveId) {
    this.id = saveId;
    this.dir = path.join(SAVES_DIR, saveId);
    this.npcDbDir = path.join(this.dir, 'npcs');
    this.storyDir = path.join(this.dir, 'stories');
    this.db = null;
    this.npcDbs = new Map();
    this.open();
  }

  static getSaveDir(saveId) {
    return path.join(SAVES_DIR, saveId);
  }

  static isValidSaveId(saveId) {
    return validSaveId(saveId);
  }

  static getActiveId() {
    const active = readJson(ACTIVE_FILE, null);
    if (!active?.saveId) return null;
    if (!fs.existsSync(path.join(SAVES_DIR, active.saveId, 'meta.json'))) return null;
    return active.saveId;
  }

  static setActiveId(saveId) {
    ensureDir(DATA_ROOT);
    writeJson(ACTIVE_FILE, { saveId, updatedAt: nowIso() });
  }

  static clearActiveId() {
    fs.rmSync(ACTIVE_FILE, { force: true });
  }

  static getGlobalNpcOverrides() {
    const data = readJson(GLOBAL_NPC_OVERRIDES_FILE, {});
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  }

  static setGlobalNpcOverride(id, patch) {
    const current = SaveStore.getGlobalNpcOverrides();
    if (patch === null || patch === undefined) delete current[id];
    else current[id] = patch;
    writeJson(GLOBAL_NPC_OVERRIDES_FILE, current);
    return current;
  }

  static listSaves() {
    ensureDir(SAVES_DIR);
    return fs
      .readdirSync(SAVES_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => readJson(path.join(SAVES_DIR, entry.name, 'meta.json'), null))
      .filter(Boolean)
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  }

  static create(meta = {}) {
    ensureDir(SAVES_DIR);
    const id = newSaveId();
    const store = new SaveStore(id);
    const fullMeta = {
      id,
      name: meta.name || '江市',
      playerName: meta.playerName || '闻笙',
      identityId: meta.identityId || 'wensheng',
      createdAt: nowIso(),
      updatedAt: nowIso(),
      turn: 0,
      time: WORLD.startDate,
      ...meta,
    };
    store.writeMeta(fullMeta);
    SaveStore.setActiveId(id);
    return store;
  }

  static openActive() {
    const id = SaveStore.getActiveId();
    if (!id) return null;
    return new SaveStore(id);
  }

  static listCheckpoints(saveId) {
    const root = path.join(CHECKPOINTS_DIR, saveId);
    if (!fs.existsSync(root)) return [];
    return fs
      .readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => {
        const meta = readJson(path.join(root, entry.name, 'meta.json'), {});
        const checkpoint = readJson(path.join(root, entry.name, 'checkpoint.json'), {});
        return {
          label: entry.name,
          createdAt: checkpoint.createdAt || meta.updatedAt || null,
          turn: meta.turn ?? null,
          time: meta.time || null,
          name: meta.name || '',
        };
      })
      .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  }

  static exportSave(saveId) {
    const dir = path.join(SAVES_DIR, saveId);
    const meta = readJson(path.join(dir, 'meta.json'), null);
    if (!meta) throw new Error(`存档不存在：${saveId}`);
    const files = listSaveFiles(dir)
      .sort((a, b) => a.rel.localeCompare(b.rel))
      .map(({ rel, full }) => ({
        path: rel,
        data: fs.readFileSync(full).toString('base64'),
      }));
    return {
      format: 'jiangshi-save',
      version: 1,
      game: 'jiangshi',
      exportedAt: nowIso(),
      save: {
        id: saveId,
        name: meta.name || '',
        playerName: meta.playerName || '',
        turn: meta.turn ?? 0,
        time: meta.time || null,
        createdAt: meta.createdAt || null,
        updatedAt: meta.updatedAt || null,
      },
      files,
    };
  }

  static importSave(bundle) {
    if (
      !bundle ||
      bundle.format !== 'jiangshi-save' ||
      Number(bundle.version) !== 1 ||
      !Array.isArray(bundle.files)
    ) {
      throw new Error('不是有效的江市存档文件。');
    }
    if (!bundle.files.length || bundle.files.length > 500) {
      throw new Error('存档文件内容数量异常。');
    }

    const entries = [];
    const seen = new Set();
    let totalBytes = 0;
    for (const file of bundle.files) {
      const rel = saveEntryPath(file?.path);
      if (!rel) throw new Error(`存档包含不支持的路径：${file?.path || '空'}`);
      if (seen.has(rel)) throw new Error(`存档包含重复路径：${rel}`);
      seen.add(rel);
      if (typeof file.data !== 'string') throw new Error(`存档条目缺少数据：${rel}`);
      const buffer = Buffer.from(file.data, 'base64');
      totalBytes += buffer.length;
      if (totalBytes > 300 * 1024 * 1024) throw new Error('存档文件过大。');
      entries.push({ rel, buffer });
    }
    if (!entries.some((entry) => entry.rel === 'meta.json') ||
        !entries.some((entry) => entry.rel === 'world.sqlite')) {
      throw new Error('存档缺少 meta.json 或 world.sqlite。');
    }

    const id = newSaveId();
    const dest = path.join(SAVES_DIR, id);
    ensureDir(dest);
    try {
      for (const entry of entries) {
        const target = path.resolve(dest, entry.rel);
        if (!target.startsWith(dest + path.sep)) throw new Error('存档路径非法。');
        ensureDir(path.dirname(target));
        fs.writeFileSync(target, entry.buffer);
      }

      const originalMeta = readJson(path.join(dest, 'meta.json'), {});
      const oldName = String(bundle.save?.name || originalMeta.name || '江市').trim().slice(0, 80) || '江市';
      const now = nowIso();
      const meta = {
        ...originalMeta,
        id,
        name: oldName.endsWith('（导入）') ? oldName : `${oldName}（导入）`,
        parentSaveId: null,
        createdAt: originalMeta.createdAt || bundle.save?.createdAt || now,
        updatedAt: now,
        importedAt: now,
      };
      writeJson(path.join(dest, 'meta.json'), meta);

      // Validate the database before making the imported save active.
      const check = new SaveStore(id);
      let importedState;
      try {
        importedState = check.getState();
      } finally {
        check.close();
      }
      if (!importedState?.time) throw new Error('存档数据库没有游戏状态。');
      SaveStore.setActiveId(id);
      return { id, meta };
    } catch (error) {
      fs.rmSync(dest, { recursive: true, force: true });
      throw error;
    }
  }

  static branch(saveId, name = '') {
    const source = path.join(SAVES_DIR, saveId);
    const sourceMeta = readJson(path.join(source, 'meta.json'), null);
    if (!sourceMeta) throw new Error(`存档不存在：${saveId}`);
    const id = newSaveId();
    const dest = path.join(SAVES_DIR, id);
    fs.cpSync(source, dest, { recursive: true });
    const meta = {
      ...sourceMeta,
      id,
      name: name || `${sourceMeta.name || '江市'} · 分支`,
      parentSaveId: saveId,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    writeJson(path.join(dest, 'meta.json'), meta);
    SaveStore.setActiveId(id);
    return id;
  }

  static deleteSave(saveId) {
    const id = String(saveId || '');
    if (!validSaveId(id)) throw new Error('存档 ID 非法。');
    const dir = path.join(SAVES_DIR, id);
    if (!fs.existsSync(path.join(dir, 'meta.json'))) throw new Error(`存档不存在：${id}`);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(path.join(CHECKPOINTS_DIR, id), { recursive: true, force: true });
    return { id };
  }

  static restoreCheckpoint(saveId, label) {
    const live = path.join(SAVES_DIR, saveId);
    const checkpoint = path.join(CHECKPOINTS_DIR, saveId, safeLabel(label));
    if (!fs.existsSync(path.join(live, 'meta.json'))) throw new Error(`存档不存在：${saveId}`);
    if (!fs.existsSync(path.join(checkpoint, 'meta.json'))) throw new Error(`checkpoint 不存在：${label}`);
    ensureDir(CHECKPOINTS_DIR);
    const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
    const safetyName = `__before_restore_${stamp}`;
    const safety = path.join(CHECKPOINTS_DIR, saveId, safetyName);
    fs.cpSync(live, safety, { recursive: true });
    fs.rmSync(live, { recursive: true, force: true });
    fs.cpSync(checkpoint, live, { recursive: true });
    fs.rmSync(path.join(live, 'checkpoint.json'), { force: true });
    const meta = readJson(path.join(live, 'meta.json'), {});
    meta.updatedAt = nowIso();
    writeJson(path.join(live, 'meta.json'), meta);
    return { safety: safetyName };
  }

  open() {
    ensureDir(this.dir);
    ensureDir(this.npcDbDir);
    ensureDir(this.storyDir);
    this.db = new DatabaseSync(path.join(this.dir, 'world.sqlite'));
    this.db.exec(WORLD_SCHEMA);
    this.npcDbs = new Map();
    for (const npc of NPCS) this.ensureNpc(npc);
    for (const line of STORYLINES) {
      const file = path.join(this.storyDir, `${line.id}.md`);
      ensureMemoryFile(file, line.name);
    }
  }

  close() {
    for (const db of this.npcDbs.values()) {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
    this.npcDbs.clear();
    if (this.db) {
      try {
        this.db.close();
      } catch {
        // ignore
      }
      this.db = null;
    }
  }

  ensureNpc(npc) {
    const dbPath = path.join(this.npcDbDir, `${npc.id}.sqlite`);
    const db = new DatabaseSync(dbPath);
    db.exec(NPC_SCHEMA);
    const stateRow = db.prepare('SELECT value FROM kv WHERE key = ?').get('state');
    if (!stateRow) {
      db.prepare('INSERT INTO kv(key, value) VALUES(?, ?)').run(
        'state',
        JSON.stringify(defaultNpcState(npc)),
      );
    }
    for (const fact of toArray(npc.initialKnowledge)) {
      db.prepare('INSERT OR IGNORE INTO knowledge(fact, learned_at) VALUES(?, ?)').run(
        fact,
        WORLD.startDate,
      );
    }
    ensureMemoryFile(path.join(this.dir, 'npcs', `${npc.id}.md`), npc.name);
    this.npcDbs.set(npc.id, db);
  }

  getMeta() {
    return readJson(path.join(this.dir, 'meta.json'), {});
  }

  writeMeta(patch) {
    const current = this.getMeta();
    const meta = { ...current, ...patch };
    writeJson(path.join(this.dir, 'meta.json'), meta);
    return meta;
  }

  syncMeta(state) {
    return this.writeMeta({
      turn: state.turn ?? 0,
      time: state.time || WORLD.startDate,
      playerName: state.playerName || '',
      identityId: state.identityId || '',
      updatedAt: nowIso(),
    });
  }

  getState() {
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get('state');
    return row ? safeJsonParse(row.value, null) : null;
  }

  setState(state) {
    this.db
      .prepare('INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run('state', JSON.stringify(state));
    this.syncMeta(state);
  }

  updateState(patch) {
    const state = this.getState() || {};
    const next = { ...state, ...patch };
    this.setState(next);
    return next;
  }

  addLedger(delta, reason, atTime) {
    const state = this.getState();
    const balance = Number(state.money || 0) + Number(delta || 0);
    state.money = balance;
    this.setState(state);
    this.recordLedger(delta, balance, reason, atTime);
    return balance;
  }

  recordLedger(delta, balance, reason, atTime) {
    this.db
      .prepare('INSERT INTO ledger(at_time, delta, balance, reason) VALUES(?, ?, ?, ?)')
      .run(atTime, Number(delta || 0), balance, String(reason || ''));
  }

  getLedger(limit = 20) {
    return this.db
      .prepare('SELECT * FROM ledger ORDER BY id DESC LIMIT ?')
      .all(limit)
      .map((row) => ({ ...row }));
  }

  addMessage({ atTime, kind, speaker = null, npcId = null, text }) {
    const result = this.db
      .prepare(
        'INSERT INTO messages(at_time, kind, speaker, npc_id, text) VALUES(?, ?, ?, ?, ?)',
      )
      .run(atTime, kind, speaker, npcId, String(text || ''));
    return Number(result.lastInsertRowid);
  }

  getMessages(limit = 80) {
    return this.db
      .prepare('SELECT * FROM messages ORDER BY id DESC LIMIT ?')
      .all(limit)
      .reverse()
      .map((row) => ({
        id: row.id,
        atTime: row.at_time,
        kind: row.kind,
        speaker: row.speaker,
        npcId: row.npc_id,
        text: row.text,
      }));
  }

  addTurnEvent({ turn, atTime, npcId, kind = 'chat', text, location = null }) {
    const result = this.db
      .prepare(
        'INSERT INTO turn_events(turn, at_time, npc_id, kind, text, location) VALUES(?, ?, ?, ?, ?, ?)',
      )
      .run(turn, atTime, npcId, kind, String(text || ''), location);
    return Number(result.lastInsertRowid);
  }

  getMaxMessageId() {
    return Number(this.db.prepare('SELECT COALESCE(MAX(id), 0) AS maxId FROM messages').get()?.maxId || 0);
  }

  getMessageIdsAfter(id) {
    return this.db
      .prepare('SELECT id FROM messages WHERE id > ? ORDER BY id')
      .all(Number(id) || 0)
      .map((row) => Number(row.id));
  }

  deleteMessages(ids = []) {
    const list = [...new Set((ids || []).map(Number).filter((id) => Number.isFinite(id) && id > 0))];
    if (!list.length) return 0;
    const placeholders = list.map(() => '?').join(',');
    return this.db.prepare(`DELETE FROM messages WHERE id IN (${placeholders})`).run(...list).changes || 0;
  }

  getMaxTurnEventId() {
    return Number(this.db.prepare('SELECT COALESCE(MAX(id), 0) AS maxId FROM turn_events').get()?.maxId || 0);
  }

  deleteTurnEvents(ids = []) {
    const list = [...new Set((ids || []).map(Number).filter((id) => Number.isFinite(id) && id > 0))];
    if (!list.length) return 0;
    const placeholders = list.map(() => '?').join(',');
    return this.db.prepare(`DELETE FROM turn_events WHERE id IN (${placeholders})`).run(...list).changes || 0;
  }

  getMaxLedgerId() {
    return Number(this.db.prepare('SELECT COALESCE(MAX(id), 0) AS maxId FROM ledger').get()?.maxId || 0);
  }

  getMaxEventLogId() {
    return Number(this.db.prepare('SELECT COALESCE(MAX(id), 0) AS maxId FROM events').get()?.maxId || 0);
  }

  getChatUndo() {
    return readJson(path.join(this.dir, 'chat-undo.json'), null);
  }

  setChatUndo(record) {
    writeJson(path.join(this.dir, 'chat-undo.json'), record);
    return record;
  }

  clearChatUndo() {
    fs.rmSync(path.join(this.dir, 'chat-undo.json'), { force: true });
  }

  getTurnEvents(turn) {
    return this.db
      .prepare('SELECT * FROM turn_events WHERE turn = ? ORDER BY id')
      .all(turn)
      .map((row) => ({
        id: row.id,
        turn: row.turn,
        atTime: row.at_time,
        npcId: row.npc_id,
        kind: row.kind,
        text: row.text,
        location: row.location,
      }));
  }

  isFired(eventId) {
    return Boolean(this.db.prepare('SELECT 1 FROM fired_events WHERE event_id = ?').get(eventId));
  }

  markFired(eventId, atTime, day, title = '') {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO fired_events(event_id, fired_at, day, title) VALUES(?, ?, ?, ?)',
      )
      .run(eventId, atTime, day, title);
  }

  getFiredEventIds() {
    return this.db
      .prepare('SELECT event_id FROM fired_events ORDER BY day, fired_at')
      .all()
      .map((row) => row.event_id);
  }

  addEventLog(event) {
    this.db
      .prepare(
        `INSERT INTO events(at_time, event_id, title, text, location, storyline, stage, cross_lines, public, visible_to_player)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.atTime,
        event.id || null,
        event.title || '',
        event.text || '',
        event.location || null,
        event.storyline || null,
        event.stage || null,
        JSON.stringify(event.crossLines || []),
        event.public ? 1 : 0,
        event.visibleToPlayer ? 1 : 0,
      );
  }

  getRecentEvents(limit = 20, visibleOnly = true) {
    const sql = visibleOnly
      ? 'SELECT * FROM events WHERE visible_to_player = 1 ORDER BY id DESC LIMIT ?'
      : 'SELECT * FROM events ORDER BY id DESC LIMIT ?';
    return this.db
      .prepare(sql)
      .all(limit)
      .map((row) => ({
        id: row.id,
        atTime: row.at_time,
        eventId: row.event_id,
        title: row.title,
        text: row.text,
        location: row.location,
        storyline: row.storyline,
        stage: row.stage,
        crossLines: safeJsonParse(row.cross_lines, []),
        public: Boolean(row.public),
        visibleToPlayer: Boolean(row.visible_to_player),
      }));
  }

  addPlayerKnowledge(facts, atTime) {
    for (const fact of toArray(facts)) {
      if (!fact) continue;
      this.db
        .prepare('INSERT OR IGNORE INTO player_knowledge(fact, learned_at) VALUES(?, ?)')
        .run(String(fact), atTime);
    }
  }

  getPlayerKnowledge(limit = 200) {
    return this.db
      .prepare('SELECT * FROM player_knowledge ORDER BY id DESC LIMIT ?')
      .all(limit)
      .reverse()
      .map((row) => ({ fact: row.fact, learnedAt: row.learned_at }));
  }

  getNpcDb(npcId) {
    const db = this.npcDbs.get(npcId);
    if (!db) throw new Error(`NPC 数据库不存在：${npcId}`);
    return db;
  }

  getNpcState(npcId) {
    const row = this.getNpcDb(npcId).prepare('SELECT value FROM kv WHERE key = ?').get('state');
    return row ? safeJsonParse(row.value, null) : null;
  }

  setNpcState(npcId, state) {
    this.getNpcDb(npcId)
      .prepare('INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run('state', JSON.stringify(state));
    return state;
  }

  updateNpcState(npcId, patch) {
    const state = this.getNpcState(npcId) || {};
    const next = {
      ...state,
      ...patch,
      flags: { ...(state.flags || {}), ...(patch.flags || {}) },
    };
    return this.setNpcState(npcId, next);
  }

  getNpcKnowledge(npcId, limit = 200) {
    return this.getNpcDb(npcId)
      .prepare('SELECT * FROM knowledge ORDER BY id DESC LIMIT ?')
      .all(limit)
      .reverse()
      .map((row) => ({ fact: row.fact, learnedAt: row.learned_at }));
  }

  addNpcKnowledge(npcId, facts, atTime) {
    const db = this.getNpcDb(npcId);
    for (const fact of toArray(facts)) {
      if (!fact) continue;
      db.prepare('INSERT OR IGNORE INTO knowledge(fact, learned_at) VALUES(?, ?)').run(
        String(fact),
        atTime,
      );
    }
  }

  getNpcMemoryPath(npcId) {
    return path.join(this.dir, 'npcs', `${npcId}.md`);
  }

  getNpcMemory(npcId) {
    return readMemory(this.getNpcMemoryPath(npcId));
  }

  appendNpcMemory(npcId, line) {
    appendMemoryLine(this.getNpcMemoryPath(npcId), line);
  }

  getStoryMemoryPath(lineId) {
    return path.join(this.storyDir, `${lineId}.md`);
  }

  getStoryMemory(lineId) {
    return readMemory(this.getStoryMemoryPath(lineId));
  }

  appendStoryMemory(lineId, line) {
    appendMemoryLine(this.getStoryMemoryPath(lineId), line);
  }

  getMemoryVectors(scope, provider, model) {
    return this.db
      .prepare(
        'SELECT text_hash, text, dimension, vector FROM memory_vectors WHERE scope = ? AND provider = ? AND model = ?',
      )
      .all(scope, provider, model)
      .map((row) => ({
        textHash: row.text_hash,
        text: row.text,
        dimension: row.dimension,
        vector: safeJsonParse(row.vector, []),
      }));
  }

  upsertMemoryVector({ scope, textHash, provider, model, text, vector }) {
    const values = Array.isArray(vector) ? vector : [];
    this.db
      .prepare(
        `INSERT INTO memory_vectors(scope, text_hash, provider, model, text, dimension, vector, indexed_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(scope, text_hash, provider, model) DO UPDATE SET
           text = excluded.text,
           dimension = excluded.dimension,
           vector = excluded.vector,
           indexed_at = excluded.indexed_at`,
      )
      .run(
        scope,
        textHash,
        provider,
        model,
        text,
        values.length,
        JSON.stringify(values),
        nowIso(),
      );
  }

  countMemoryVectors(scope, provider = null, model = null) {
    if (provider && model) {
      const row = this.db
        .prepare(
          'SELECT COUNT(*) AS count FROM memory_vectors WHERE scope = ? AND provider = ? AND model = ?',
        )
        .get(scope, provider, model);
      return Number(row?.count || 0);
    }
    const row = this.db
      .prepare('SELECT COUNT(*) AS count FROM memory_vectors WHERE scope = ?')
      .get(scope);
    return Number(row?.count || 0);
  }

  checkpoint(label) {
    const safe = safeLabel(label);
    this.close();
    try {
      const dest = path.join(CHECKPOINTS_DIR, this.id, safe);
      ensureDir(path.dirname(dest));
      fs.rmSync(dest, { recursive: true, force: true });
      fs.cpSync(this.dir, dest, { recursive: true });
      const meta = readJson(path.join(dest, 'meta.json'), {});
      writeJson(path.join(dest, 'checkpoint.json'), {
        label: safe,
        createdAt: nowIso(),
        turn: meta.turn ?? 0,
        time: meta.time || WORLD.startDate,
      });
      return safe;
    } finally {
      this.open();
    }
  }

  getAllNpcStates() {
    const result = {};
    for (const npc of NPCS) result[npc.id] = this.getNpcState(npc.id);
    return result;
  }

  getNpc(npcId) {
    return NPC_BY_ID.get(npcId) || null;
  }

  getStoryline(lineId) {
    return STORY_BY_ID.get(lineId) || null;
  }
}
