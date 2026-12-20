# 内容数据 Schema

本项目的规则引擎读取 `src/data/` 下的纯 ESM 数据。所有字段除特别标注外均为可选。

## NPC（`src/data/npcs.js`）

导出：`export const NPCS = [...]`

```js
{
  id: 'wen_yining',              // 必填，英文 snake_case
  name: '温以宁',                 // 必填
  role: 'heroine' | 'support',   // 必填
  gender: 'female' | 'male' | 'other',
  age: 26,
  profession: '美术馆古画修复师',
  homeLocation: 'nanqi_alley',   // 地点 id
  availableFromDay: 0,           // 可选，第几天后才出现在城市
  modelSlot: 'deepseek' | 'claude' | 'gemini' | 'cheap',
  color: '#c89b6d',
  tags: ['白月光替身', '追夫火葬场'],
  archetype: '白月光替身 + 追夫火葬场',
  shortBio: '一句话公开简介',
  publicPersona: '公开人设，用于提示词',
  privateSecret: '秘密，只给本人 AI 提示词',
  voice: '说话风格，用于提示词',
  aiPrompt: '更完整的角色提示词，可省略',
  birthday: '10-08',
  height: '168cm',
  storylineId: 'wen',
  appearance: '外貌与气质',
  personality: '性格特征',
  background: '经历与现状',
  goals: ['当前目标'],
  fears: ['害怕失去的东西'],
  boundaries: ['不可越过的边界'],
  habits: ['日常习惯'],
  likes: ['喜好'],
  dislikes: ['讨厌的事物'],
  relationships: [
    { name: '沈砚', relation: '丈夫', note: '关系说明' }
  ],
  characterArc: '人物弧光',
  voiceExamples: ['说话示例'],
  quote: '角色台词',
  initial: {
    affinity: 8, trust: 0, tension: 0, dependence: 0, guilt: 0
  },
  flags: {},                     // 初始角色 flag
  schedule: [                    // 每天在哪些地点出现
    { days: [1,2,3,4,5], start: '09:00', end: '17:00', location: 'art_museum' }
  ],
  fallback: [                    // 无 API Key 时本地回复
    { keys: ['你好','在吗'], replies: ['……你好。'] },
    { keys: [], replies: ['默认回复'] }
  ],
  initialKnowledge: ['已知事实文本']
}
```

`days` 使用 JS `Date.getDay()`：0=周日，1=周一……6=周六。没有匹配日程时，NPC 在其 `homeLocation`。

## 角色设定覆盖与热修改

基础数据来自 `src/data/npcs.js`。运行时可叠加两层覆盖：

1. 全局覆盖：`game_data/npc-overrides.json`，由 `SaveStore.getGlobalNpcOverrides()` / `SaveStore.setGlobalNpcOverride(id, patch)` 读写。
2. 当前存档覆盖：`state.npcOverrides[id]`，优先级高于全局覆盖。

合并顺序为 base → 全局覆盖 → 当前存档覆盖。`src/npcSettings.js` 导出 `NPC_EDITABLE_FIELDS`、`sanitizeNpcPatch()`、`applyNpcOverrides()`，保存时校验字段、地点、模型槽位、剧情线、日程时间和关系结构。`id` 只读，不能被覆盖。

保存后的设定立即影响下一次 `getNpc()`、AI 提示词、记忆摘要、日程和模型选择，但不会改写已经生成的历史消息。`initial`、`flags`、`initialKnowledge` 的编辑只作为新存档的初始值，不回退当前存档的进度。

API：`GET /api/characters`、`POST /api/characters/save`、`POST /api/characters/reset`。`save`/`reset` 的 `scope` 为 `save` 或 `global`；没有当前存档时只能写全局覆盖。

## 剧情线与事件（`src/data/story.js`）

导出：`export const STORYLINES = [...]`、`export const EVENTS = [...]`

```js
// STORYLINES
{
  id: 'wen',
  name: '温以宁线 · 白月光替身与追夫火葬场',
  heroineId: 'wen_yining',
  color: '#c89b6d',
  summary: '一句话介绍',
  stages: [
    { id: 'contract', title: '婚姻契约', day: 0, eventId: 'wen_contract', summary: '阶段说明' }
  ]
}

// EVENTS
{
  id: 'wen_contract',
  day: 0,                         // 从开局起第几天，0-30
  title: '婚姻契约',
  storyline: 'wen',
  stage: 'contract',
  location: 'shen_house',
  public: false,                  // true=全城公开/所有 NPC 都知道
  visibleToPlayer: true,          // 玩家是否能看到事件摘要
  knownBy: ['wen_yining','shen_yan'],
  summary: '给玩家看的 1-3 句摘要',
  memory: '写进知情 NPC 记忆文档的摘要',
  requires: {                     // 可选，全部满足才触发
    flags: ['some_flag'],
    minAffinity: { wen_yining: 10 },
    minTrust: { wen_yining: 3 }
  },
  windowEnd: 10,                  // 可选，绝对天数；窗口结束后仍未触发则错过
  windowDays: 3,                  // 可选，相对窗口；与 windowEnd 二选一
  effects: {
    money: -100,
    flags: { key: true },
    npc: {
      wen_yining: { affinity: 2, trust: 1, tension: -1 }
    },
    knowledge: {
      player: ['玩家得知的事实文本'],
      npc: { wen_yining: ['该 NPC 得知的事实文本'] }
    }
  },
  crossLines: ['gu','xia'],       // 可选，关联的其他剧情线
  endsMainline: false,            // 可选，事件触发时标记主线结束
  onExpire: {                     // 可选，错过窗口时触发
    summary: '给玩家看的错过后果',
    visibleToPlayer: true,
    effects: {
      flags: { missed_flag: true },
      money: -50,
      npc: { wen_yining: { tension: 1 } }
    }
  }
}
```

剧情事件在时间推进后、按 `day` 从小到大、同一 `day` 按 `EVENTS` 数组顺序触发。`endsMainline` 在事件触发时标记，同一日后续事件仍会继续触发。未满足条件的事件保留，之后每回合再检查。事件一旦触发写入 `fired_events`，不会重复触发。带 `windowEnd` / `windowDays` 的事件在窗口结束后仍未触发时写入 `expired:<id>`，并执行 `onExpire`。`missedEvents` 会出现在推进结果里。

`city` 线是允许的城市级公共线：`STORYLINES` 的 `id` 可为 `city`，其 `heroineId` 可为 `null`；`EVENTS` 的 `storyline` 只要存在于 `STORYLINES` 中即可。

## 地点（`src/data/world.js`）

导出：`LOCATIONS`、`PLAYER_IDENTITIES`、`GIFT_ITEMS`、`WORLD`。

`world.js` 还包含 `WEATHER_TYPES`、`FESTIVALS`、`NPC_GIFT_TASTES`、`DEFAULT_EMBEDDING_SETTINGS`，分别用于天气/节日、礼物契合和向量检索默认配置。

## 向量检索（`src/embeddings.js`）

`memory_vectors` 表位于每个存档的 `world.sqlite`，字段：

```
scope, text_hash, provider, model, text, dimension, vector, indexed_at
```

主键为 `(scope, text_hash, provider, model)`。向量检索返回的 `memoryRecall` 会传进 NPC 提示词；云端/本地不可用时回退 `retrieveMemory` 关键词检索。

## 调试面板

游戏内「调试」面板会显示最近一次记忆检索的模式、供应商、模型、维度、命中数量、缓存状态和回退原因，同时显示最近事件、资金流水、玩家线索、约定与传闻。

## 传闻与承诺（存档 state）

- `state.rumors`：`{ id, text, sourceName, day, knownBy: [npcId], createdAt }`。传闻和世界事件日志、NPC 知识表分开保存；`knownBy` 决定哪些 NPC 会在提示词中把它当作待核实的说法。玩家在对话中说「听说／据说……」会自动记录，结算时同地点 NPC 之间会按确定性概率传播。
- `state.promises`：`{ id, title, npcId, dueDay, note, done, createdAt, completedAt }`。`dueDay` 是相对开局的第几天；对话中的明确承诺会自动记录，NPC 提示词会看到尚未完成且关联自己的约定。
- 两套数据都只在状态层，不写入 NPC 的 `privateSecret` 或剧情线内容。

## 消息撤回（`chat-undo.json`）

`chat` 成功后会写入当前存档目录的 `chat-undo.json`，记录：

```
npcId, at, playerMessageId, messageIds, turnEventIds,
stateBefore, npcStateBefore, afterFingerprint
```

`lastChat` 在 `getGameState()` 中暴露 `npcId`、`playerMessageId` 与 `recallable`。撤回时会校验当前 `state`、全部 NPC 状态、消息/回合事件/账本/事件日志的最大 ID 与已触发事件是否仍与 `afterFingerprint` 一致；一致才删除本次消息与回合事件、恢复 NPC 状态和 `stateBefore`，并清除撤回记录。只要之后发生了送礼、移动、工作、约定、推进时间等其它行动，撤回就会被拒绝，只能使用存档时间点恢复。`chat-undo.json` 不会进入存档导出文件。

## 存档导入导出

导出接口 `GET /api/saves/export?saveId=...` 返回一个 JSON 文件：

```
{ format: "jiangshi-save", version: 1, game: "jiangshi", exportedAt,
  save: { id, name, playerName, turn, time, createdAt, updatedAt },
  files: [{ path, data }] }
```

`files` 中的 `data` 是 base64；只允许 `meta.json`、`world.sqlite`、`npcs/<id>.sqlite|md` 和 `stories/<id>.md`。导入接口 `POST /api/saves/import` 会校验路径与文件结构，创建新的 save id，清空父分支关系并命名为「原名（导入）」，不会覆盖现有存档。导入不会包含全局角色覆盖或 `chat-undo.json`。

删除接口为 `POST /api/saves/delete`（body: `{ saveId }`）；删除前必须经前端确认警告，后端同时删除存档目录与对应 checkpoint 目录。删除当前存档时，服务端会自动载入剩余存档中最近更新的一个；没有剩余存档则回到无存档状态。

API：`POST /api/chat/recall`、`GET /api/saves/export`、`POST /api/saves/import`、`POST /api/saves/delete`。

## 关键约束

- 不要把真实 API Key 写进任何文件。
- 不要把 NPC 的 `privateSecret` 直接放进 `summary` 或 `memory` 给玩家看。
- 每个 NPC 只在 `knownBy` 包含自己、或事件 `public` 时获得记忆。
- 事件 `id` 必须唯一；`storyline` 必须存在于 `STORYLINES`；`stage` 必须属于该线的 `stages`。
