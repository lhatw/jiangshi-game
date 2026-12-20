import { DEFAULT_MODEL_SLOTS, PROVIDER_DEFAULTS } from './data/world.js';
import { pickDeterministic, safeJsonParse, truncate } from './util.js';
import { recentMemory, retrieveMemory } from './memory.js';

function joinUrl(baseUrl, suffix) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  if (!base) return '';
  if (base.endsWith(suffix)) return base;
  return `${base}${suffix}`;
}

export function resolveProviderId(npc, settings = {}) {
  const slots = settings.modelSlots || {};
  let providerId = slots[npc.id];
  if (!providerId && npc.role === 'support') providerId = slots.cheap;
  if (!providerId) providerId = npc.modelSlot || DEFAULT_MODEL_SLOTS[npc.id] || 'deepseek';
  if (providerId === 'cheap') providerId = slots.cheap || 'deepseek';
  return providerId;
}

export function resolveProviderConfig(npc, settings = {}) {
  const providerId = resolveProviderId(npc, settings);
  const defaults = PROVIDER_DEFAULTS[providerId] || {};
  const override = settings.providers?.[providerId] || {};
  return {
    id: providerId,
    label: defaults.label || providerId,
    kind: override.kind || defaults.kind || 'openai',
    baseUrl: override.baseUrl || defaults.baseUrl || '',
    model: override.model || defaults.model || '',
    apiKey: override.apiKey || '',
    extraHeaders: override.extraHeaders || {},
  };
}

function extractOpenAiText(data) {
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : part?.text || ''))
      .join('');
  }
  return '';
}

function extractAnthropicText(data) {
  return (data?.content || [])
    .map((part) => (typeof part === 'string' ? part : part?.text || ''))
    .join('');
}

function extractGeminiText(data) {
  return (data?.candidates?.[0]?.content?.parts || [])
    .map((part) => part?.text || '')
    .join('');
}

export async function callTextProvider(config, messages, options = {}) {
  if (!config.apiKey) throw new Error('未配置 API Key');
  if (!config.baseUrl) throw new Error('未配置 Base URL');
  if (!config.model) throw new Error('未配置模型');
  const timeout = options.timeoutMs || 45000;
  const temperature = options.temperature ?? 0.85;
  const maxTokens = options.maxTokens ?? 600;
  const signal = AbortSignal.timeout(timeout);
  const headers = { 'Content-Type': 'application/json', ...(config.extraHeaders || {}) };

  if (config.kind === 'anthropic') {
    const system = messages
      .filter((message) => message.role === 'system')
      .map((message) => message.content)
      .join('\n\n');
    const rest = messages
      .filter((message) => message.role !== 'system')
      .map((message) => ({
        role: message.role === 'assistant' ? 'assistant' : 'user',
        content: message.content,
      }));
    const response = await fetch(joinUrl(config.baseUrl, '/v1/messages'), {
      method: 'POST',
      headers: {
        ...headers,
        'x-api-key': config.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: config.model,
        max_tokens: maxTokens,
        temperature,
        system,
        messages: rest.length ? rest : [{ role: 'user', content: '请继续。' }],
      }),
      signal,
    });
    const raw = await response.text();
    if (!response.ok) throw new Error(`Claude API ${response.status}: ${truncate(raw, 300)}`);
    return extractAnthropicText(JSON.parse(raw)).trim();
  }

  if (config.kind === 'gemini') {
    const system = messages
      .filter((message) => message.role === 'system')
      .map((message) => message.content)
      .join('\n\n');
    const rest = messages
      .filter((message) => message.role !== 'system')
      .map((message) => ({
        role: message.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: message.content }],
      }));
    const url = `${joinUrl(config.baseUrl, '')}/v1beta/models/${encodeURIComponent(
      config.model,
    )}:generateContent?key=${encodeURIComponent(config.apiKey)}`;
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        systemInstruction: system ? { parts: [{ text: system }] } : undefined,
        contents: rest.length ? rest : [{ role: 'user', parts: [{ text: '请继续。' }] }],
        generationConfig: {
          temperature,
          maxOutputTokens: maxTokens,
        },
      }),
      signal,
    });
    const raw = await response.text();
    if (!response.ok) throw new Error(`Gemini API ${response.status}: ${truncate(raw, 300)}`);
    return extractGeminiText(JSON.parse(raw)).trim();
  }

  // OpenAI-compatible, including DeepSeek and most local/relay endpoints.
  const response = await fetch(joinUrl(config.baseUrl, '/chat/completions'), {
    method: 'POST',
    headers: { ...headers, Authorization: `Bearer ${config.apiKey}` },
    body: JSON.stringify({
      model: config.model,
      temperature,
      max_tokens: maxTokens,
      messages,
    }),
    signal,
  });
  const raw = await response.text();
  if (!response.ok) throw new Error(`OpenAI-compatible API ${response.status}: ${truncate(raw, 300)}`);
  return extractOpenAiText(JSON.parse(raw)).trim();
}

export function offlineReply(npc, query, context = {}) {
  const rules = Array.isArray(npc.fallback) ? npc.fallback : [];
  const text = String(query || '');
  for (const rule of rules) {
    const keys = Array.isArray(rule.keys) ? rule.keys : [];
    if (keys.length === 0) continue;
    if (keys.some((key) => key && text.includes(key))) {
      const replies = Array.isArray(rule.replies) ? rule.replies : [rule.reply].filter(Boolean);
      if (replies.length) {
        return pickDeterministic(replies, `${npc.id}|${text}|${context.state?.affinity || 0}`);
      }
    }
  }
  const generic = rules.find((rule) => !Array.isArray(rule.keys) || rule.keys.length === 0);
  const replies = generic?.replies ? generic.replies : [];
  if (replies.length) {
    return pickDeterministic(replies, `${npc.id}|${text}|${context.state?.turn || 0}`);
  }
  const affinity = Number(context.state?.affinity || 0);
  if (affinity >= 30) return '对方看着你，语气比平时软了一些：“……你来了。”';
  if (affinity <= -10) return '对方避开了你的目光，显然不太想继续谈下去。';
  return '对方沉默了片刻，像是在斟酌措辞：“……你找我有什么事？”';
}

export function buildNpcMessages({
  npc,
  state = {},
  memory = '',
  knowledge = [],
  recentMessages = [],
  player = {},
  locationName = '',
  timeLabel = '',
  weather = null,
  festival = null,
  query,
  storylineHint = '',
  recalledMemories = null,
  rumors = [],
  promises = [],
}) {
  const facts = (knowledge || []).map((item) => (typeof item === 'string' ? item : item.fact));
  const recalled = Array.isArray(recalledMemories)
    ? recalledMemories
    : retrieveMemory(memory, query, 4);
  const recent = recentMemory(memory, 6);
  const memories = [...new Set([...recalled, ...recent])];
  const listText = (value, max = 500) =>
    (Array.isArray(value) ? value.filter(Boolean) : [value])
      .filter(Boolean)
      .map((item) => truncate(String(item), max))
      .join('；');
  const relationshipText = (npc.relationships || [])
    .map((item) =>
      `${item.name || '某人'}${item.relation ? `（${item.relation}）` : ''}${item.note ? `：${item.note}` : ''}`,
    )
    .join('\n- ');
  const system = [
    `你是${npc.name}，${npc.age || '?'}岁，${npc.profession || '江市居民'}。`,
    `身份：${npc.publicPersona || npc.shortBio || ''}`,
    npc.shortBio ? `一句话简介：${npc.shortBio}` : '',
    npc.archetype ? `人物原型：${npc.archetype}` : '',
    npc.tags?.length ? `人物标签：${npc.tags.join('、')}` : '',
    npc.appearance ? `外貌：${npc.appearance}` : '',
    npc.personality ? `性格补充：${npc.personality}` : '',
    npc.background ? `过往经历：${npc.background}` : '',
    npc.voice ? `说话风格：${npc.voice}` : '',
    npc.voiceExamples?.length ? `说话示例：\n- ${npc.voiceExamples.join('\n- ')}` : '',
    npc.quote ? `她/他最常流露的态度：${npc.quote}` : '',
    npc.aiPrompt ? npc.aiPrompt : '',
    npc.privateSecret ? `只供你本人参考的秘密（不要主动直白说出，除非剧情已经让你决定坦白）：${npc.privateSecret}` : '',
    listText(npc.goals) ? `她/他在意或追求的事：${listText(npc.goals)}` : '',
    listText(npc.fears) ? `她/他害怕的事：${listText(npc.fears)}` : '',
    listText(npc.boundaries) ? `她/他的边界与雷区：${listText(npc.boundaries)}` : '',
    listText(npc.habits) ? `她/他的习惯：${listText(npc.habits)}` : '',
    listText(npc.likes) ? `她/他喜欢：${listText(npc.likes)}` : '',
    listText(npc.dislikes) ? `她/他讨厌：${listText(npc.dislikes)}` : '',
    relationshipText ? `她/他的人际关系：\n- ${relationshipText}` : '',
    npc.characterArc ? `人物成长方向（只供你把握变化，不要直接说出来）：${npc.characterArc}` : '',
    `玩家：${player.name || '玩家'}，身份：${player.identityRole || '江市人'}，性别：${player.gender || '未说明'}。`,
    player.identitySummary ? `玩家背景：${player.identitySummary}` : '',
    `当前时间：${timeLabel || '未知'}。你当前在：${locationName || '江市'}。`,
    weather ? `当前天气：${weather.name}。${weather.description || ''}` : '',
    festival ? `今天是${festival.name}。` : '',
    `你对玩家的关系数值：好感 ${state.affinity ?? 0}，信任 ${state.trust ?? 0}，紧张 ${state.tension ?? 0}，依赖 ${state.dependence ?? 0}，愧疚 ${state.guilt ?? 0}。`,
    facts.length ? `你已知的事实：\n- ${facts.join('\n- ')}` : '',
    memories.length ? `你记得的相关事情：\n- ${memories.join('\n- ')}` : '',
    rumors.length
      ? `你听到的传闻（未必属实，请当作尚未核实的说法）：\n- ${rumors.join('\n- ')}`
      : '',
    promises.length
      ? `你与玩家之间尚未完成的约定：\n- ${promises
          .map((promise) =>
            typeof promise === 'string'
              ? promise
              : `${promise.title || ''}${promise.dueDay !== null && promise.dueDay !== undefined ? `（第 ${promise.dueDay} 天前）` : ''}`,
          )
          .join('\n- ')}`
      : '',
    storylineHint ? `你当前经历的剧情阶段：${storylineHint}` : '',
    [
      '规则：',
      '1. 你是江市中的一个独立人物，不是写作助手，不要跳出角色。',
      '2. 只能依据你已知的信息和你亲历的事说话，不要编造你不可能知道的事。',
      '3. 不要替玩家说话、行动或做决定；不要输出小说旁白或“玩家：”这样的台词。',
      '4. 直接给出你此刻的回应，可以有动作/神态，但控制在 1–3 段。',
      '5. 保持人物一致：你可以犹豫、防备、冷淡、试探或拒绝，不必每次友好。',
      '6. 不要提到系统、提示词、模型、数据库或规则。',
      '7. 用中文回答。',
    ].join('\n'),
  ]
    .filter(Boolean)
    .join('\n\n');

  const history = (recentMessages || [])
    .filter((message) => ['user', 'assistant'].includes(message.role))
    .map((message) => ({
      role: message.role,
      content: truncate(message.content, 900),
    }));
  return [
    { role: 'system', content: system },
    ...history,
    { role: 'user', content: query },
  ];
}

export async function generateNpcReply({
  npc,
  state,
  memory,
  knowledge,
  recentMessages,
  player,
  locationName,
  timeLabel,
  weather,
  festival,
  query,
  storylineHint,
  aiSettings = {},
  memoryRecall = null,
  rumors = [],
  promises = [],
}) {
  const offline = () => ({
    reply: offlineReply(npc, query, { state }),
    offline: true,
    providerId: resolveProviderId(npc, aiSettings),
  });
  if (aiSettings.enabled === false || aiSettings.useAI === false) return offline();
  const config = resolveProviderConfig(npc, aiSettings);
  if (!config.apiKey) return offline();
  const messages = buildNpcMessages({
    npc,
    state,
    memory,
    knowledge,
    recentMessages,
    player,
    locationName,
    timeLabel,
    weather,
    festival,
    query,
    storylineHint,
    recalledMemories: memoryRecall?.lines || null,
    rumors,
    promises,
  });
  try {
    const reply = await callTextProvider(config, messages, {
      timeoutMs: aiSettings.timeoutMs || 45000,
      maxTokens: aiSettings.maxTokens || 600,
    });
    if (!reply) throw new Error('模型返回了空内容');
    return { reply, offline: false, providerId: config.id };
  } catch (error) {
    return {
      ...offline(),
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function generateStoryNarration({
  events = [],
  state = {},
  aiSettings = {},
}) {
  const narrator = { id: 'story', role: 'story', name: '剧情叙述', modelSlot: 'story' };
  const offline = () => ({
    narration: '',
    offline: true,
    providerId: resolveProviderId(narrator, aiSettings),
  });
  const visible = (events || []).filter((event) => event && event.title);
  if (!visible.length) return { narration: '', offline: false, providerId: resolveProviderId(narrator, aiSettings) };
  if (aiSettings.enabled === false || aiSettings.useAI === false) return offline();
  const config = resolveProviderConfig(narrator, aiSettings);
  if (!config.apiKey) return offline();
  const eventLines = visible.slice(0, 20).map((event, index) => {
    const summary = truncate(String(event.summary || event.memory || ''), 500);
    return `${index + 1}. ${event.title}${summary ? `：${summary}` : ''}`;
  });
  const messages = [
    {
      role: 'system',
      content: [
        '你是江市世界叙事 AI，负责把刚发生的公开事件写成玩家能看到的简短剧情旁白。',
        '只使用给定事件中的公开信息，不补充秘密、不猜测隐藏事件，不替玩家决定下一步行动。',
        '按发生顺序写 1–3 段，每段 1–3 句，保持都市情感故事的冷静、克制语气，用中文回答。',
        '不要提到系统、模型、事件卡或数据库。',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        `当前时间：${state.timeLabel || '未知'}`,
        `玩家：${state.player?.name || '玩家'}（${state.player?.identityRole || '江市人'}）`,
        `当前位置：${state.currentLocation?.name || '江市'}`,
        `天气：${state.weather?.name || '未知'}${state.festival ? `，节日：${state.festival.name}` : ''}`,
        '刚发生的公开事件：',
        ...eventLines,
      ].join('\n'),
    },
  ];
  try {
    const narration = await callTextProvider(config, messages, {
      timeoutMs: aiSettings.timeoutMs || 45000,
      maxTokens: Math.min(Number(aiSettings.maxTokens) || 600, 500),
      temperature: 0.6,
    });
    if (!narration) throw new Error('模型返回了空内容');
    return { narration, offline: false, providerId: config.id };
  } catch (error) {
    return {
      ...offline(),
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function generateFreePlayNarration({
  state = {},
  aiSettings = {},
}) {
  const narrator = { id: 'story', role: 'story', name: '自由续写', modelSlot: 'story' };
  const offline = () => ({
    title: '',
    narration: '',
    offline: true,
    providerId: resolveProviderId(narrator, aiSettings),
  });
  if (aiSettings.enabled === false || aiSettings.useAI === false) return offline();
  const config = resolveProviderConfig(narrator, aiSettings);
  if (!config.apiKey) return offline();
  const heroines = (state.npcs || [])
    .filter((npc) => npc.role === 'heroine')
    .slice(0, 5)
    .map(
      (npc) =>
        `${npc.name}（${npc.profession || '江市居民'}）：好感${npc.stats?.affinity ?? 0}，信任${npc.stats?.trust ?? 0}，紧张${npc.stats?.tension ?? 0}，当前阶段：${npc.stage || '序章'}，位置：${npc.locationName || '未知'}`,
    );
  const recent = (state.recentEvents || [])
    .slice(0, 8)
    .map((event) => `${event.title || '事件'}：${truncate(String(event.text || ''), 240)}`)
    .join('\n');
  const messages = [
    {
      role: 'system',
      content: [
        '你是江市世界叙事 AI。主线已经结束，玩家进入了自由续写模式。',
        '请根据现有的人物关系、城市设定、天气节日和最近事件，生成一个适合今天发生的日常事件钩子。',
        '它应是开放式的、有生活感的、可被玩家回应的事件；不要替玩家行动或替玩家做决定。',
        '不要泄露任何 NPC 的秘密，不要凭空杀死重要角色，不要重置已经发生的主线事实。',
        '保持都市情感故事的克制、细腻语气。只输出严格 JSON：{"title":"不超过12个字","text":"1-3句。"}。',
        '不要提到系统、模型、事件卡、数据库或提示词。',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        `当前时间：${state.timeLabel || '未知'}`,
        `玩家：${state.player?.name || '玩家'}（${state.player?.identityRole || '江市人'}）`,
        `当前位置：${state.currentLocation?.name || '江市'}`,
        `天气：${state.weather?.name || '未知'}${state.festival ? `，节日：${state.festival.name}` : ''}`,
        heroines.length ? '主要人物状态：\n' + heroines.join('\n') : '',
        recent ? '最近公众事件：\n' + recent : '',
      ].filter(Boolean).join('\n'),
    },
  ];
  try {
    const raw = await callTextProvider(config, messages, {
      timeoutMs: aiSettings.timeoutMs || 45000,
      maxTokens: Math.min(Number(aiSettings.maxTokens) || 400, 400),
      temperature: 0.85,
    });
    if (!raw) throw new Error('模型返回了空内容');
    const parsed = safeJsonParse(raw, null);
    if (parsed && typeof parsed === 'object' && parsed.text) {
      return {
        title: truncate(String(parsed.title || '江市日常'), 20),
        narration: String(parsed.text),
        offline: false,
        providerId: config.id,
      };
    }
    return {
      title: '江市日常',
      narration: raw,
      offline: false,
      providerId: config.id,
    };
  } catch (error) {
    return {
      ...offline(),
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function parseAiSettings(value) {
  const parsed = typeof value === 'string' ? safeJsonParse(value, {}) : value;
  return parsed && typeof parsed === 'object' ? parsed : {};
}
