const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

const SETTINGS_KEY = 'jiangshi.aiSettings.v1';
const GENDERS = ['未说明', '女', '男', '其他'];
const PROVIDER_KINDS = [
  { id: 'openai', label: 'OpenAI 兼容' },
  { id: 'anthropic', label: 'Anthropic' },
  { id: 'gemini', label: 'Google Gemini' },
];

let config = null;
let game = null;
let selectedNpcId = null;
let busy = false;
let aiSettings = {};
let newGameDraft = {};
let savesData = null;
let memoryOverview = null;
let memorySelected = null;
let endTurnDraft = { optionId: 'hour', offscreen: new Set() };
let lastMemoryRecall = null;
let characterData = null;
let characterSelectedId = null;
let characterDirty = false;
let characterScopeResolver = null;
let characterScopeAction = null;

function escapeHtml(value) {
  if (value === undefined || value === null) return '';
  return String(value).replace(/[&<>"']/g, (ch) => {
    const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return map[ch];
  });
}

function fmtMoney(value) {
  return `¥${Number(value || 0).toLocaleString('zh-CN')}`;
}

function fmtDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function fmtDelta(delta) {
  const labels = {
    affinity: '好感',
    trust: '信任',
    tension: '紧张',
    dependence: '依赖',
    guilt: '愧疚',
  };
  const parts = Object.entries(delta || {})
    .filter(([key, value]) => labels[key] && Number(value) !== 0)
    .map(([key, value]) => `${labels[key]} ${Number(value) > 0 ? '+' : ''}${value}`);
  return parts.join('，');
}

function providerName(id) {
  return config?.providers?.[id]?.label || id;
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    method: options.method || 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `请求失败（${response.status}）`);
  return data;
}

function toast(message) {
  const host = $('#toast-wrap');
  if (!host) return;
  const item = document.createElement('div');
  item.className = 'toast';
  item.textContent = message;
  host.appendChild(item);
  setTimeout(() => item.remove(), 3600);
}

function defaultAiSettings() {
  return {
    enabled: true,
    timeoutMs: 45000,
    maxTokens: 600,
    providers: {},
    modelSlots: { ...(config?.defaultModelSlots || {}) },
    embedding: JSON.parse(JSON.stringify(config?.embedding || {})),
  };
}

function loadAiSettings() {
  const base = defaultAiSettings();
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return base;
    const saved = JSON.parse(raw);
    const baseEmbedding = base.embedding || {};
    const savedEmbedding = saved.embedding || {};
    return {
      ...base,
      ...saved,
      providers: { ...(saved.providers || {}) },
      modelSlots: { ...base.modelSlots, ...(saved.modelSlots || {}) },
      embedding: {
        ...baseEmbedding,
        ...savedEmbedding,
        cloud: { ...(baseEmbedding.cloud || {}), ...(savedEmbedding.cloud || {}) },
        local: { ...(baseEmbedding.local || {}), ...(savedEmbedding.local || {}) },
      },
    };
  } catch {
    return base;
  }
}

function persistAiSettings() {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(aiSettings));
}

function openModal(id) {
  closeAllModals();
  const modal = document.getElementById(id);
  if (modal) modal.classList.remove('hidden');
}

function closeModal(id) {
  const modal = document.getElementById(id);
  if (modal) modal.classList.add('hidden');
}

function closeAllModals() {
  $$('.modal-overlay').forEach((modal) => modal.classList.add('hidden'));
}

function selectedNpc() {
  return game?.npcs?.find((npc) => npc.id === selectedNpcId) || null;
}

function ensureSelectedNpc() {
  if (!game) {
    selectedNpcId = null;
    return;
  }
  if (!selectedNpcId || !game.npcs.some((npc) => npc.id === selectedNpcId)) {
    selectedNpcId = game.presentNpcs?.[0]?.id || null;
  }
}

function autoSelectPresent() {
  if (!game) return;
  if (!selectedNpcId || !game.presentNpcs?.some((npc) => npc.id === selectedNpcId)) {
    selectedNpcId = game.presentNpcs?.[0]?.id || null;
  }
}

function setGameState(state) {
  game = state?.hasSave ? state : null;
  ensureSelectedNpc();
}

function bindStaticEvents() {
  $('#btn-new').addEventListener('click', openNewGame);
  $('#btn-saves').addEventListener('click', openSaves);
  $('#btn-memory').addEventListener('click', () => openMemory());
  $('#btn-characters').addEventListener('click', openCharacters);
  $('#btn-debug').addEventListener('click', openDebug);
  $('#btn-settings').addEventListener('click', openSettings);
  $('#btn-freeplay').addEventListener('click', doFreePlay);
  $('#send-btn').addEventListener('click', sendMessage);
  $('#messages')?.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('[data-recall-chat]')) {
      recallChat();
    }
  });
  $('#chat-input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      sendMessage();
    }
  });
  $$('[data-close]').forEach((button) => {
    button.addEventListener('click', () => closeModal(button.dataset.close));
  });
  $$('.modal-overlay').forEach((overlay) => {
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) closeModal(overlay.id);
    });
  });
  const scopeModal = $('#modal-character-scope');
  if (scopeModal) {
    scopeModal.addEventListener('click', (event) => {
      if (
        event.target === scopeModal ||
        (event.target instanceof Element && event.target.closest('[data-close="modal-character-scope"]'))
      ) {
        if (characterScopeResolver) resolveCharacterScope(null);
      }
    });
  }
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (characterScopeResolver) resolveCharacterScope(null);
      closeAllModals();
    }
  });
}

function render() {
  if (!config) return;
  renderTopbar();
  if (!game) {
    renderNoSave();
    return;
  }
  ensureSelectedNpc();
  renderSidebar();
  renderLocationPanel();
  renderChatHead();
  renderMessages();
  renderGiftRow();
  renderComposer();
  renderTimePanel();
  renderStoryPanel();
  renderTravelPanel();
  updateFreeplayButton();
}

function renderTopbar() {
  const host = $('#topbar-status');
  if (!game) {
    host.innerHTML = '<span>江市 · 还没有存档</span>';
    return;
  }
  host.innerHTML = `
    <span><strong>${escapeHtml(game.player.name)}</strong> · ${escapeHtml(game.player.identityRole || '')}</span>
    <span><strong>${escapeHtml(game.timeLabel)}</strong> · ${escapeHtml(game.weekdayLabel)}</span>
    <span><strong>${fmtMoney(game.player.money)}</strong></span>
    <span>距慈善夜 <strong>${game.daysToGala}</strong> 天</span>
  `;
}

function updateFreeplayButton() {
  $('#btn-freeplay').classList.toggle('hidden', !game?.mainlineDone);
}

function renderNoSave() {
  $('#character-list').innerHTML = '<div class="empty-state"><p>还没有角色数据。</p></div>';
  $('#location-panel').innerHTML = `
    <div class="empty-state">
      <div class="location-kicker">江市 · 江畔慈善夜</div>
      <h2 style="margin: 6px 0 10px; color: var(--text);">这座城市还没有你的故事</h2>
      <p>五位女主、十二位关键人物、六条交织的剧情线，以及一场即将到来的江畔慈善夜。</p>
      <p>你可以从闻笙、白屿或自定义身份开始。</p>
      <button class="gold-btn" id="empty-new" style="margin-top: 14px;">开始新游戏</button>
    </div>
  `;
  $('#empty-new')?.addEventListener('click', openNewGame);
  $('#chat-head').innerHTML = '<div><div class="chat-head-title">对话</div><div class="chat-head-sub">开始一局游戏后，从左侧选择一位角色</div></div>';
  $('#messages').innerHTML = '<div class="empty-state"><p>还没有对话。</p></div>';
  $('#gift-row').innerHTML = '';
  $('#chat-input').disabled = true;
  $('#chat-input').placeholder = '还没有开始游戏…';
  $('#send-btn').disabled = true;
  $('#composer-hint').textContent = '';
  $('#time-panel').innerHTML = '<div class="empty-state"><p>时间会在这里流动。</p></div>';
  $('#story-panel').innerHTML = '<div class="empty-state"><p>剧情线会在你进入江市后展开。</p></div>';
  $('#travel-panel').innerHTML = '<div class="empty-state"><p>地点会在你进入江市后开放。</p></div>';
  $('#btn-freeplay').classList.add('hidden');
}

function renderSidebar() {
  const host = $('#character-list');
  const main = game.npcs.filter((npc) => npc.role !== 'support');
  const support = game.npcs.filter((npc) => npc.role === 'support');
  let html = '';
  if (main.length) {
    html += `<div class="section-title">主要角色 <small>${main.filter((npc) => npc.present).length} 人在场</small></div>`;
    html += main.map(characterCard).join('');
  }
  if (support.length) {
    html += `<div class="section-block"><div class="section-title">相关人物 <small>${support.filter((npc) => npc.present).length} 人在场</small></div>`;
    html += support.map(characterCard).join('');
    html += '</div>';
  }
  host.innerHTML = html || '<div class="empty-state"><p>暂无人物。</p></div>';
  host.querySelectorAll('[data-npc]').forEach((card) => {
    card.addEventListener('click', () => selectNpc(card.dataset.npc));
  });
}

function characterCard(npc) {
  const interactions = Number(game.interactionCounts?.[npc.id] || 0);
  const tags = [
    `<span class="tag ${npc.present ? 'gold' : ''}">${npc.present ? '在场' : '不在场'}</span>`,
    `<span class="tag">好感 ${npc.stats?.affinity ?? 0}</span>`,
    `<span class="tag">信任 ${npc.stats?.trust ?? 0}</span>`,
  ];
  if (interactions > 0) tags.push(`<span class="tag">互动 ${Math.min(interactions, game.softCap)}/${game.softCap}</span>`);
  if (npc.stage) tags.push(`<span class="tag gold">${escapeHtml(npc.stage)}</span>`);
  return `
    <div class="character-card ${npc.id === selectedNpcId ? 'selected' : ''} ${npc.present ? 'present' : ''}" data-npc="${escapeHtml(npc.id)}">
      <div class="char-top">
        <span class="char-name">${escapeHtml(npc.name)}</span>
        <span class="char-role">${npc.role === 'support' ? '相关人物' : escapeHtml(npc.archetype || '主要角色')}</span>
      </div>
      <div class="char-sub">${escapeHtml(npc.profession || '')} · ${escapeHtml(npc.locationName || '江市')}</div>
      <div class="char-tags">${tags.join('')}</div>
    </div>
  `;
}

function selectNpc(npcId) {
  if (!game?.npcs.some((npc) => npc.id === npcId)) return;
  selectedNpcId = npcId;
  const input = $('#chat-input');
  if (input) input.value = '';
  render();
  if (selectedNpc()?.present) input?.focus();
}

function renderLocationPanel() {
  const location = game.currentLocation;
  const jobs = game.jobs || [];
  const jobButtons = jobs.length
    ? jobs
        .map(
          (job) =>
            `<button class="job-btn" data-job="${escapeHtml(job.id)}">兼职 · ${escapeHtml(job.label)} +¥${job.pay}</button>`,
        )
        .join('')
    : '<span class="location-chip">这里没有兼职</span>';
  $('#location-panel').innerHTML = `
    <div class="location-kicker">${escapeHtml(location.area || '江市')} · 第 ${game.dayIndex} 天</div>
    <h2 class="location-name">${escapeHtml(location.name)}</h2>
    <p class="location-desc">${escapeHtml(location.description || '')}</p>
    <div class="location-meta">
      <span class="location-chip">${escapeHtml(game.dateLabel)} · ${escapeHtml(game.timeLabel)}</span>
      <span class="location-chip">${escapeHtml(game.weekdayLabel)}</span>
      ${jobButtons}
    </div>
  `;
  $$('#location-panel [data-job]').forEach((button) => {
    button.addEventListener('click', () => doWork(button.dataset.job));
  });
}

function renderChatHead() {
  const npc = selectedNpc();
  const host = $('#chat-head');
  if (!npc) {
    host.innerHTML = '<div><div class="chat-head-title">对话</div><div class="chat-head-sub">从左侧选择一位角色开始对话</div></div>';
    return;
  }
  host.innerHTML = `
    <div>
      <div class="chat-head-title">${escapeHtml(npc.name)} <span class="presence-dot ${npc.present ? '' : 'away'}"></span></div>
      <div class="chat-head-sub">${escapeHtml(npc.profession || '')} · ${escapeHtml(npc.locationName || '江市')}${npc.present ? ' · 就在你面前' : ' · 不在此处'}</div>
    </div>
    <div style="margin-left:auto;display:flex;gap:8px;align-items:center;">
      <label class="tag" style="cursor:pointer;white-space:nowrap;">
        <input type="checkbox" id="npc-idle-toggle" ${npc.idleSimulationEnabled === false ? '' : 'checked'} /> 离场模拟
      </label>
      <button class="subtle-btn" id="btn-npc-memory">查看记忆</button>
    </div>
  `;
  $('#btn-npc-memory')?.addEventListener('click', () => openMemory(npc.id));
  $('#npc-idle-toggle')?.addEventListener('change', (event) => setIdleSimulation(npc.id, event.target.checked));
}

function renderMessages() {
  const host = $('#messages');
  if (!game?.messages?.length) {
    host.innerHTML = '<div class="empty-state"><p>还没有对话。</p></div>';
    return;
  }
  const visible = game.messages
    .filter((message) => ['system', 'event'].includes(message.kind) || message.npcId === selectedNpcId)
    .slice(-120);
  if (!visible.length) {
    host.innerHTML = `<div class="empty-state"><p>${selectedNpcId ? '还没有和这位角色的对话。' : '选择一位角色开始对话。'}</p></div>`;
    return;
  }
  host.innerHTML = visible.map(messageHtml).join('');
  host.scrollTop = host.scrollHeight;
}

function messageHtml(message) {
  if (message.kind === 'system') {
    return `<div class="msg-system">${escapeHtml(message.text)}</div>`;
  }
  if (message.kind === 'event') {
    return `<div class="msg-event">${escapeHtml(message.text)}</div>`;
  }
  const isPlayer = message.kind === 'player';
  const canRecall =
    isPlayer &&
    game?.lastChat?.recallable &&
    Number(game.lastChat.playerMessageId) === Number(message.id);
  return `
    <div class="msg-row ${isPlayer ? 'player' : 'npc'}">
      <div class="msg-meta">${escapeHtml(isPlayer ? '你' : message.speaker || '')}${canRecall ? '<button class="msg-recall" type="button" data-recall-chat="1">撤回</button>' : ''}</div>
      <div class="msg-bubble">${escapeHtml(message.text)}</div>
    </div>
  `;
}

function renderGiftRow() {
  const host = $('#gift-row');
  const npc = selectedNpc();
  const items = game.giftItems || [];
  let html = '<span class="gift-label">礼物</span>';
  if (!npc) {
    html += '<span class="tag">先选择角色</span>';
  } else if (!npc.present) {
    html += `<span class="tag">${escapeHtml(npc.name)}不在场</span>`;
  } else if (!items.length) {
    html += '<span class="tag">这里没有可买的礼物</span>';
  } else {
    html += items
      .map(
        (item) =>
          `<button class="gift-btn" data-gift="${escapeHtml(item.id)}" title="${escapeHtml(item.description || '')}">${escapeHtml(item.name)} · ${fmtMoney(item.cost)}</button>`,
      )
      .join('');
  }
  host.innerHTML = html;
  host.querySelectorAll('[data-gift]').forEach((button) => {
    button.addEventListener('click', () => doGift(button.dataset.gift));
  });
}

function renderComposer() {
  const npc = selectedNpc();
  const canTalk = Boolean(npc?.present) && !busy;
  const input = $('#chat-input');
  const send = $('#send-btn');
  const hint = $('#composer-hint');
  input.disabled = !canTalk;
  send.disabled = !canTalk;
  if (busy) {
    input.placeholder = '正在等待回应…';
    hint.textContent = '对方正在回应…';
    return;
  }
  if (npc?.present) {
    input.placeholder = `对${npc.name}说点什么…`;
    const count = Number(game.interactionCounts?.[npc.id] || 0);
    hint.textContent = `本回合已与${npc.name}互动 ${count}/${game.softCap} 次；超过有效上限后不会增加好感。Enter 发送，Shift+Enter 换行。`;
  } else if (npc) {
    input.placeholder = `${npc.name}现在在${npc.locationName || '别处'}，不在你身边。`;
    hint.textContent = '选择一位在场的角色，或者去对方所在的地点。';
  } else {
    input.placeholder = '选择一位在场的角色开始对话…';
    hint.textContent = '每回合与同一位角色最多进行 3 次有效互动。';
  }
}

function renderTimePanel() {
  $('#time-panel').innerHTML = `
    <div class="section-title">时间与金钱</div>
    <div class="time-card">
      <div class="time-main">${escapeHtml(game.timeLabel)}</div>
      <div class="time-sub">第 ${game.dayIndex} 天 · ${escapeHtml(game.dateLabel)} · ${escapeHtml(game.weekdayLabel)}</div>
      <div class="time-row"><span>天气 / 节日</span><strong title="${escapeHtml(game.weather?.description || '')}">${escapeHtml(game.weather?.name || '—')}${game.festival ? ` · ${escapeHtml(game.festival.name)}` : ''}</strong></div>
      <div class="time-row"><span>距离慈善夜</span><strong>${game.daysToGala} 天</strong></div>
      <div class="time-row"><span>现金</span><strong>${fmtMoney(game.player.money)}</strong></div>
      <div class="time-row"><span>当前回合</span><strong>${game.turn}</strong></div>
      <div class="time-row"><span>每日生活开销</span><strong>${fmtMoney(game.dailyLivingCost)}</strong></div>
      <div class="time-actions">
        <button class="gold-btn" id="btn-end-turn">结束行动</button>
      </div>
    </div>
  `;
  $('#btn-end-turn').addEventListener('click', openEndTurn);
}

function renderStoryPanel() {
  const lines = game.storylines || [];
  const html = lines
    .map((line) => {
      const current = line.currentStage?.title || (line.stages?.length ? '尚未推进' : '暂无阶段');
      const percent = Math.round((Number(line.progress) || 0) * 100);
      return `
        <div class="story-item">
          <div class="story-title"><span>${escapeHtml(line.name)}</span><small>${percent}%</small></div>
          <div class="story-stage">${escapeHtml(current)}</div>
          <div class="progress"><div style="width:${percent}%"></div></div>
        </div>
      `;
    })
    .join('');
  $('#story-panel').innerHTML = `
    <div class="section-title">剧情线 <small>${game.mainlineDone ? '主线已结束' : '慈善夜倒计时'}</small></div>
    ${html || '<div class="empty-state"><p>暂无剧情线。</p></div>'}
    ${game.mainlineDone ? '<div class="composer-hint" style="margin-top:10px;">主线已结束。可以从顶栏进入自由续写，生成新的分支。</div>' : ''}
  `;
}

function renderTravelPanel() {
  const locations = config.locations || [];
  const buttons = locations
    .map(
      (location) => `
        <button class="travel-btn ${location.id === game.player.locationId ? 'active' : ''}" data-location="${escapeHtml(location.id)}">
          ${escapeHtml(location.name)}
          <span>${escapeHtml(location.area || '江市')}</span>
        </button>
      `,
    )
    .join('');
  $('#travel-panel').innerHTML = `
    <div class="section-title">地点 <small>${locations.length} 处</small></div>
    <div class="travel-grid">${buttons}</div>
  `;
  $$('#travel-panel [data-location]').forEach((button) => {
    button.addEventListener('click', () => doTravel(button.dataset.location));
  });
}

async function sendMessage() {
  if (busy || !game) return;
  const npc = selectedNpc();
  if (!npc?.present) return;
  const input = $('#chat-input');
  const text = input.value.trim();
  if (!text) return;
  busy = true;
  renderComposer();
  try {
    const data = await api('/api/chat', {
      method: 'POST',
      body: { npcId: npc.id, text, aiSettings },
    });
    input.value = '';
    setGameState(data.state);
    const chat = data.chat || {};
    lastMemoryRecall = chat.memoryRecall || null;
    if (chat.offline) toast('未配置可用 AI Key，已使用离线回退回复。');
    if (chat.error) toast(`AI 调用失败，已回退离线回复：${chat.error}`);
    if (chat.effective === false) toast('本回合与这位角色的有效互动已达上限，好感没有增加。');
    const delta = fmtDelta(chat.delta);
    if (delta) toast(`${npc.name}：${delta}`);
    if (chat.autoPromise) toast(`已自动记录约定：${chat.autoPromise.title}`);
    if (chat.rumor) toast(`已记录传闻：${String(chat.rumor.text || '').slice(0, 40)}`);
  } catch (error) {
    toast(`发送失败：${error.message}`);
  } finally {
    busy = false;
    render();
    input.focus();
  }
}

async function recallChat() {
  if (busy || !game?.lastChat?.recallable) return;
  if (!window.confirm('撤回这条消息？将同时撤销对方的回复和这次互动带来的变化。')) return;
  busy = true;
  try {
    const data = await api('/api/chat/recall', { method: 'POST' });
    setGameState(data.state);
    toast('消息已撤回。');
  } catch (error) {
    toast(`撤回失败：${error.message}`);
  } finally {
    busy = false;
    render();
  }
}

async function doGift(itemId) {
  if (busy || !game) return;
  const npc = selectedNpc();
  if (!npc || !npc.present) return;
  busy = true;
  renderComposer();
  try {
    const data = await api('/api/gift', {
      method: 'POST',
      body: { npcId: npc.id, itemId },
    });
    setGameState(data.state);
    const gift = data.gift || {};
    if (gift.effective === false) toast('已超过本回合有效互动上限，礼物没有产生好感收益。');
    else {
      const fit = gift.fit === 'liked' ? '（很合心意）' : gift.fit === 'disliked' ? '（对方并不喜欢）' : '';
      toast(`礼物已送出${fit}${fmtDelta(gift.delta) ? `：${fmtDelta(gift.delta)}` : ''}`);
    }
  } catch (error) {
    toast(`送礼失败：${error.message}`);
  } finally {
    busy = false;
    render();
  }
}

async function doWork(jobId) {
  if (busy || !game) return;
  busy = true;
  try {
    const data = await api('/api/work', { method: 'POST', body: { jobId } });
    setGameState(data.state);
    toast(`兼职完成，收入 ${fmtMoney(data.work?.pay || 0)}。`);
  } catch (error) {
    toast(`兼职失败：${error.message}`);
  } finally {
    busy = false;
    render();
  }
}

async function doTravel(locationId) {
  if (busy || !game) return;
  if (locationId === game.player.locationId) return;
  busy = true;
  try {
    const data = await api('/api/travel', { method: 'POST', body: { locationId } });
    const state = data.state || data;
    setGameState(state);
    autoSelectPresent();
    toast(`你来到${state.currentLocation?.name || '新的地点'}。`);
  } catch (error) {
    toast(`移动失败：${error.message}`);
  } finally {
    busy = false;
    render();
  }
}

function openNewGame() {
  if (!config?.identities?.length) return;
  const first = config.identities[0];
  newGameDraft = {
    identityId: first.id,
    playerName: first.defaultName || first.name || '',
    playerGender: '未说明',
    initialNpcId: '',
    customRole: '',
    customBackground: '',
  };
  renderNewGameModal();
  openModal('modal-new');
}

function renderNewGameModal() {
  const host = $('#new-game-body');
  const draft = newGameDraft;
  const identity = config.identities.find((item) => item.id === draft.identityId) || config.identities[0];
  const locations = new Map(config.locations.map((location) => [location.id, location.name]));
  const cards = config.identities
    .map(
      (item) => `
        <button class="identity-card ${item.id === draft.identityId ? 'selected' : ''}" data-identity="${escapeHtml(item.id)}">
          <b>${escapeHtml(item.name)}</b>
          <span>${escapeHtml(item.role)} · ${escapeHtml(locations.get(item.startLocation) || '')}</span>
        </button>
      `,
    )
    .join('');
  const relation = identity.id === 'custom'
    ? `
      <div class="form-row">
        <label for="ng-relation">初始关系（可选）</label>
        <select id="ng-relation">
          <option value="">不预设</option>
          ${config.npcs
            .filter((npc) => npc.role === 'heroine')
            .map((npc) => `<option value="${escapeHtml(npc.id)}" ${npc.id === draft.initialNpcId ? 'selected' : ''}>${escapeHtml(npc.name)} · ${escapeHtml(npc.archetype || '')}</option>`)
            .join('')}
        </select>
        <span class="composer-hint">自定义身份可以选择与一位女主建立一小段初始关系。</span>
      </div>
    `
    : '';
  const customFields = identity.id === 'custom'
    ? `
      <div class="form-grid">
        <div class="form-row">
          <label for="ng-custom-role">自定义职业 / 身份</label>
          <input id="ng-custom-role" maxlength="40" value="${escapeHtml(draft.customRole || '')}" placeholder="如：独立摄影师、旧书店老板" />
        </div>
        <div class="form-row">
          <label for="ng-custom-background">背景钩子（可选）</label>
          <input id="ng-custom-background" maxlength="300" value="${escapeHtml(draft.customBackground || '')}" placeholder="你与江市的一段关系或资源" />
        </div>
      </div>
    `
    : '';
  host.innerHTML = `
    <div class="identity-list">${cards}</div>
    <div class="identity-detail">
      <p><b>${escapeHtml(identity.name)}</b> · ${escapeHtml(identity.role)}</p>
      <p>${escapeHtml(identity.summary || '')}</p>
      <p><b>优势：</b>${escapeHtml((identity.advantages || []).join('；'))}</p>
      <p><b>代价：</b>${escapeHtml((identity.weaknesses || []).join('；'))}</p>
      <p><b>切入点：</b>${escapeHtml(identity.hook || '')}</p>
    </div>
    <div class="form-grid">
      <div class="form-row">
        <label for="ng-name">你的名字</label>
        <input id="ng-name" maxlength="24" value="${escapeHtml(draft.playerName)}" placeholder="输入名字" />
      </div>
      <div class="form-row">
        <label for="ng-gender">性别</label>
        <select id="ng-gender">
          ${GENDERS.map((gender) => `<option value="${gender}" ${gender === draft.playerGender ? 'selected' : ''}>${gender}</option>`).join('')}
        </select>
      </div>
    </div>
    ${relation}
    ${customFields}
    <div class="provider-actions">
      <button class="gold-btn" id="ng-start">进入江市</button>
      <span class="composer-hint">开局时间：2026 年 9 月 1 日，距离江畔慈善夜 30 天。</span>
    </div>
  `;
  host.querySelectorAll('[data-identity]').forEach((card) => {
    card.addEventListener('click', () => chooseNewIdentity(card.dataset.identity));
  });
  $('#ng-start').addEventListener('click', startNewGame);
}

function chooseNewIdentity(identityId) {
  const old = config.identities.find((item) => item.id === newGameDraft.identityId);
  const next = config.identities.find((item) => item.id === identityId);
  if (!next) return;
  const nameInput = $('#ng-name');
  const currentName = nameInput ? nameInput.value.trim() : newGameDraft.playerName;
  const useDefault = !currentName || currentName === old?.defaultName;
  newGameDraft.identityId = identityId;
  newGameDraft.playerName = useDefault ? next.defaultName || next.name || '' : currentName;
  newGameDraft.playerGender = $('#ng-gender')?.value || newGameDraft.playerGender;
  newGameDraft.initialNpcId = $('#ng-relation')?.value || '';
  newGameDraft.customRole = $('#ng-custom-role')?.value.trim() || newGameDraft.customRole || '';
  newGameDraft.customBackground = $('#ng-custom-background')?.value.trim() || newGameDraft.customBackground || '';
  renderNewGameModal();
}

async function startNewGame() {
  if (busy) return;
  const name = $('#ng-name')?.value.trim();
  if (!name) {
    toast('先给自己起个名字。');
    return;
  }
  const body = {
    identityId: newGameDraft.identityId,
    playerName: name.slice(0, 24),
    playerGender: $('#ng-gender')?.value || '未说明',
  };
  if (newGameDraft.identityId === 'custom') {
    const relation = $('#ng-relation')?.value;
    if (relation) body.initialNpcId = relation;
    body.customRole = $('#ng-custom-role')?.value.trim() || '';
    body.customBackground = $('#ng-custom-background')?.value.trim() || '';
  }
  busy = true;
  const button = $('#ng-start');
  if (button) {
    button.disabled = true;
    button.textContent = '正在进入江市…';
  }
  try {
    const data = await api('/api/new', { method: 'POST', body });
    setGameState(data);
    selectedNpcId = null;
    autoSelectPresent();
    closeModal('modal-new');
    busy = false;
    render();
    toast('欢迎来到江市。');
  } catch (error) {
    toast(`创建失败：${error.message}`);
    if (button) {
      button.disabled = false;
      button.textContent = '进入江市';
    }
  } finally {
    busy = false;
  }
}

function openEndTurn() {
  if (!game) return;
  endTurnDraft = {
    optionId: game.advanceOptions?.[0]?.id || 'hour',
    offscreen: new Set(),
  };
  renderEndTurnModal();
  openModal('modal-endturn');
}

function renderEndTurnModal() {
  const host = $('#endturn-body');
  const options = game.advanceOptions || [];
  const offscreen = game.npcs.filter((npc) => !npc.present);
  host.innerHTML = `
    <div class="form-row">
      <label>推进时间</label>
      <div style="display:grid;gap:6px;">
        ${options
          .map(
            (option) => `
              <label style="display:flex;align-items:center;gap:8px;color:var(--text);">
                <input type="radio" name="end-turn-advance" value="${escapeHtml(option.id)}" ${option.id === endTurnDraft.optionId ? 'checked' : ''} />
                ${escapeHtml(option.label)}
                <span class="composer-hint">${Math.round(Number(option.minutes) / 60)} 小时</span>
              </label>
            `,
          )
          .join('')}
      </div>
    </div>
    <div class="form-row">
      <label>离场摘要（可选）</label>
      <div style="max-height:230px;overflow:auto;display:grid;gap:6px;padding:10px;border:1px solid var(--line);border-radius:12px;background:var(--panel-2);">
        ${
          offscreen.length
            ? offscreen
                .map(
                  (npc) => `
                    <label style="display:flex;align-items:center;gap:8px;color:var(--text);">
                      <input type="checkbox" data-offscreen="${escapeHtml(npc.id)}" ${endTurnDraft.offscreen.has(npc.id) ? 'checked' : ''} />
                      ${escapeHtml(npc.name)}
                      <span class="composer-hint">${escapeHtml(npc.locationName || '')}</span>
                    </label>
                  `,
                )
                .join('')
            : '<span class="composer-hint">没有离场角色。</span>'
        }
      </div>
      <span class="composer-hint">在场角色会根据本回合发生的事自动写摘要；离场角色只有勾选时才会写。</span>
    </div>
    <div class="composer-hint" style="margin-bottom:12px;">每推进一天会自动扣除 ${fmtMoney(game.dailyLivingCost)} 生活开销；剧情事件会按时间顺序自动发生。</div>
    <div class="provider-actions">
      <button class="gold-btn" id="endturn-confirm">确认推进</button>
      <button class="ghost-btn" data-close="modal-endturn">取消</button>
    </div>
  `;
  host.querySelectorAll('input[name="end-turn-advance"]').forEach((input) => {
    input.addEventListener('change', () => {
      if (input.checked) endTurnDraft.optionId = input.value;
    });
  });
  host.querySelectorAll('[data-offscreen]').forEach((input) => {
    input.addEventListener('change', () => {
      if (input.checked) endTurnDraft.offscreen.add(input.dataset.offscreen);
      else endTurnDraft.offscreen.delete(input.dataset.offscreen);
    });
  });
  $('#endturn-confirm').addEventListener('click', confirmEndTurn);
  host.querySelector('[data-close="modal-endturn"]')?.addEventListener('click', () => closeModal('modal-endturn'));
}

async function confirmEndTurn() {
  if (busy || !game) return;
  const option = game.advanceOptions.find((item) => item.id === endTurnDraft.optionId);
  if (!option) return;
  busy = true;
  const button = $('#endturn-confirm');
  if (button) {
    button.disabled = true;
    button.textContent = '时间正在流动…';
  }
  try {
    const data = await api('/api/end-turn', {
      method: 'POST',
      body: {
        minutes: option.minutes,
        offscreenIds: [...endTurnDraft.offscreen],
        aiSettings,
      },
    });
    setGameState(data.state);
    autoSelectPresent();
    closeModal('modal-endturn');
    const fired = data.turn?.firedEvents || [];
    const hidden = Number(data.turn?.hiddenFired || 0);
    if (fired.length) toast(`发生了事件：${fired.map((item) => item.title).join('、')}`);
    else if (hidden) toast(`时间推进了，暗中有 ${hidden} 个事件发生。`);
    else toast('时间推进了。');
    const idle = data.turn?.idleActivities || [];
    if (idle.length) {
      toast(`离场动态：${idle.slice(0, 2).map((item) => item.text).join('；')}${idle.length > 2 ? '…' : ''}`);
    }
    const missed = data.turn?.missedEvents || [];
    if (missed.length) {
      toast(`错过事件：${missed.map((item) => item.title).join('、')}`);
    }
    const freePlay = data.turn?.freePlayNarration;
    if (freePlay?.narration) {
      toast(`自由续写：${freePlay.title} ${freePlay.narration}`);
    }
  } catch (error) {
    toast(`推进失败：${error.message}`);
    if (button) {
      button.disabled = false;
      button.textContent = '确认推进';
    }
  } finally {
    busy = false;
    render();
  }
}

async function doFreePlay() {
  if (busy || !game) return;
  if (!game.mainlineDone) return;
  if (!window.confirm('主线已经结束。会创建一个新的分支存档并从现在开始自由续写，确定吗？')) return;
  busy = true;
  try {
    const data = await api('/api/freeplay', { method: 'POST' });
    setGameState(data);
    autoSelectPresent();
    toast('自由续写已开启，已创建新的分支存档。');
  } catch (error) {
    toast(`进入自由续写失败：${error.message}`);
  } finally {
    busy = false;
    render();
  }
}

async function openSaves() {
  try {
    savesData = await api('/api/saves');
    renderSavesModal();
    openModal('modal-saves');
  } catch (error) {
    toast(`读取存档失败：${error.message}`);
  }
}

function renderSavesModal() {
  const host = $('#saves-body');
  const data = savesData || { saves: [], checkpoints: [], activeSaveId: null };
  const saves = data.saves || [];
  const checkpoints = data.checkpoints || [];
  host.innerHTML = `
    <div class="section-title">存档 <small>当前：${escapeHtml(data.activeSaveId || '无')}</small></div>
    <div class="save-toolbar">
      <button class="ghost-btn" id="save-import-btn" type="button">导入存档</button>
      <input type="file" id="save-import-file" accept=".json,application/json" style="display:none" />
      <span class="save-hint">导入会创建新的存档，不会覆盖现有存档。</span>
    </div>
    ${saves.length ? saves.map(saveCard).join('') : '<div class="empty-state"><p>还没有存档。</p></div>'}
    <div class="settings-section">
      <div class="section-title">时间点 <small>${checkpoints.length} 个</small></div>
      ${checkpoints.length ? checkpoints.map(checkpointCard).join('') : '<div class="empty-state"><p>还没有时间点。</p></div>'}
    </div>
  `;
  host.querySelectorAll('[data-load-save]').forEach((button) => {
    button.addEventListener('click', () => loadSave(button.dataset.loadSave));
  });
  host.querySelectorAll('[data-branch-save]').forEach((button) => {
    button.addEventListener('click', () => branchSave(button.dataset.branchSave));
  });
  host.querySelectorAll('[data-restore]').forEach((button) => {
    button.addEventListener('click', () => restoreCheckpoint(button.dataset.restore));
  });
  host.querySelectorAll('[data-export-save]').forEach((button) => {
    button.addEventListener('click', () => exportSave(button.dataset.exportSave));
  });
  host.querySelectorAll('[data-delete-save]').forEach((button) => {
    button.addEventListener('click', () => deleteSave(button.dataset.deleteSave));
  });
  const importButton = host.querySelector('#save-import-btn');
  const importInput = host.querySelector('#save-import-file');
  importButton?.addEventListener('click', () => importInput?.click());
  importInput?.addEventListener('change', (event) => {
    const file = event.target.files?.[0];
    if (file) importSaveFile(file);
    event.target.value = '';
  });
}

function saveCard(save) {
  const active = save.id === savesData?.activeSaveId;
  return `
    <div class="save-item ${active ? 'active' : ''}">
      <div class="save-top">
        <b>${escapeHtml(save.name || '未命名存档')}</b>
        ${active ? '<span class="tag gold">当前</span>' : ''}
        ${save.parentSaveId ? '<span class="tag">分支</span>' : ''}
      </div>
      <div class="save-meta">${escapeHtml(save.playerName || '')} · 第 ${save.turn ?? 0} 回合 · ${escapeHtml(save.time || '')}</div>
      <div class="save-meta">更新：${fmtDateTime(save.updatedAt)}</div>
      <div class="save-actions">
        ${active ? '' : `<button class="ghost-btn" data-load-save="${escapeHtml(save.id)}">载入</button>`}
        <button class="ghost-btn" data-branch-save="${escapeHtml(save.id)}">以此创建分支</button>
        <button class="ghost-btn" data-export-save="${escapeHtml(save.id)}">导出</button>
        <button class="danger-btn" data-delete-save="${escapeHtml(save.id)}">删除</button>
      </div>
    </div>
  `;
}

async function exportSave(saveId) {
  if (busy) return;
  const save = savesData?.saves?.find((item) => item.id === saveId);
  busy = true;
  try {
    const response = await fetch(`/api/saves/export?saveId=${encodeURIComponent(saveId)}`);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `导出失败（${response.status}）`);
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const safeName = String(save?.name || saveId).replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
    link.href = url;
    link.download = `JiangshiSave-${safeName}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    toast('存档已导出。');
  } catch (error) {
    toast(`导出失败：${error.message}`);
  } finally {
    busy = false;
  }
}

async function importSaveFile(file) {
  if (busy) return;
  busy = true;
  try {
    const text = await file.text();
    let bundle;
    try {
      bundle = JSON.parse(text);
    } catch {
      throw new Error('文件不是有效的 JSON 存档。');
    }
    const data = await api('/api/saves/import', { method: 'POST', body: { bundle } });
    setGameState(data);
    autoSelectPresent();
    closeModal('modal-saves');
    toast('存档已导入并载入。');
  } catch (error) {
    toast(`导入失败：${error.message}`);
  } finally {
    busy = false;
    if (game) render();
  }
}

async function deleteSave(saveId) {
  if (busy) return;
  const save = savesData?.saves?.find((item) => item.id === saveId);
  const label = save?.name || saveId;
  const warning = `确定删除存档「${label}」吗？\n\n这会永久删除该存档及其所有时间点（checkpoint），无法恢复。`;
  if (!window.confirm(warning)) return;
  busy = true;
  try {
    const data = await api('/api/saves/delete', { method: 'POST', body: { saveId } });
    setGameState(data);
    autoSelectPresent();
    savesData = await api('/api/saves');
    renderSavesModal();
    render();
    toast('存档已删除。');
  } catch (error) {
    toast(`删除失败：${error.message}`);
  } finally {
    busy = false;
  }
}

function checkpointCard(checkpoint) {
  return `
    <div class="save-item">
      <div class="save-top">
        <b>${escapeHtml(checkpoint.label)}</b>
        <span class="tag">第 ${checkpoint.turn ?? 0} 回合</span>
      </div>
      <div class="save-meta">${escapeHtml(checkpoint.time || '')} · ${fmtDateTime(checkpoint.createdAt)}</div>
      <div class="save-actions">
        <button class="ghost-btn" data-restore="${escapeHtml(checkpoint.label)}">恢复到这个时间点</button>
      </div>
    </div>
  `;
}

async function loadSave(saveId) {
  if (busy) return;
  busy = true;
  try {
    const data = await api('/api/saves/load', { method: 'POST', body: { saveId } });
    setGameState(data);
    autoSelectPresent();
    closeModal('modal-saves');
    busy = false;
    render();
    toast('已载入存档。');
  } catch (error) {
    toast(`载入失败：${error.message}`);
  } finally {
    busy = false;
  }
}

async function branchSave(saveId) {
  if (busy) return;
  const save = savesData?.saves?.find((item) => item.id === saveId);
  const name = window.prompt('给新分支起个名字：', `${save?.name || '江市'} · 分支`);
  if (name === null) return;
  busy = true;
  try {
    const data = await api('/api/saves/branch', {
      method: 'POST',
      body: { saveId, name: name.trim() || undefined },
    });
    setGameState(data.state || data);
    autoSelectPresent();
    closeModal('modal-saves');
    busy = false;
    render();
    toast('分支存档已创建。');
  } catch (error) {
    toast(`创建分支失败：${error.message}`);
  } finally {
    busy = false;
  }
}

async function restoreCheckpoint(label) {
  if (busy) return;
  if (!window.confirm(`确定恢复到时间点「${label}」吗？当前状态会先自动备份。`)) return;
  busy = true;
  try {
    const data = await api('/api/saves/restore', { method: 'POST', body: { label } });
    setGameState(data.state);
    autoSelectPresent();
    closeModal('modal-saves');
    busy = false;
    render();
    toast('已恢复到选定的时间点。');
  } catch (error) {
    toast(`恢复失败：${error.message}`);
  } finally {
    busy = false;
  }
}

async function openMemory(focusNpcId = null) {
  if (!game) {
    toast('还没有进行中的游戏。');
    return;
  }
  try {
    memoryOverview = await api('/api/memory');
    if (focusNpcId) memorySelected = `npc:${focusNpcId}`;
    if (!memorySelected) {
      const firstNpc = memoryOverview.npcs?.[0];
      memorySelected = firstNpc ? `npc:${firstNpc.id}` : null;
    }
    renderMemoryModal();
    openModal('modal-memory');
  } catch (error) {
    toast(`读取记忆失败：${error.message}`);
  }
}

async function setIdleSimulation(npcId, enabled) {
  if (busy) {
    render();
    return;
  }
  busy = true;
  try {
    const state = await api('/api/npc/idle-simulation', {
      method: 'POST',
      body: { npcId, enabled },
    });
    setGameState(state);
    toast(enabled ? '已开启该角色的离场模拟。' : '已关闭该角色的离场模拟。');
  } catch (error) {
    toast(`离场模拟设置失败：${error.message}`);
  } finally {
    busy = false;
    render();
  }
}

function renderMemoryModal() {
  const host = $('#memory-body');
  const npcs = memoryOverview?.npcs || [];
  const stories = memoryOverview?.stories || [];
  const keys = [
    ...npcs.map((item) => ({ key: `npc:${item.id}`, label: item.name, group: '人物' })),
    ...stories.map((item) => ({ key: `story:${item.id}`, label: item.name, group: '剧情线' })),
  ];
  if (!memorySelected && keys.length) memorySelected = keys[0].key;
  const selected =
    npcs.find((item) => `npc:${item.id}` === memorySelected) ||
    stories.find((item) => `story:${item.id}` === memorySelected);
  const selectedLabel = keys.find((item) => item.key === memorySelected)?.label || '记忆';
  const memoryText = selected?.memory || '暂无记忆。';
  const npcButtons = npcs
    .map(
      (item) =>
        `<button class="${memorySelected === `npc:${item.id}` ? 'active' : ''}" data-memory-key="npc:${escapeHtml(item.id)}">${escapeHtml(item.name)}</button>`,
    )
    .join('');
  const storyButtons = stories
    .map(
      (item) =>
        `<button class="${memorySelected === `story:${item.id}` ? 'active' : ''}" data-memory-key="story:${escapeHtml(item.id)}">${escapeHtml(item.name)}</button>`,
    )
    .join('');
  host.innerHTML = `
    <div class="memory-layout">
      <div class="memory-list">
        <div class="section-title">人物</div>
        ${npcButtons}
        <div class="section-title" style="margin-top:10px;">剧情线</div>
        ${storyButtons}
      </div>
      <div>
        <div class="section-title">${escapeHtml(selectedLabel)} <small>Markdown 记忆文档</small></div>
        <div class="memory-text">${escapeHtml(memoryText)}</div>
      </div>
    </div>
  `;
  host.querySelectorAll('[data-memory-key]').forEach((button) => {
    button.addEventListener('click', () => {
      memorySelected = button.dataset.memoryKey;
      renderMemoryModal();
    });
  });
}

function openDebug() {
  if (!game) {
    toast('还没有进行中的游戏。');
    return;
  }
  renderDebugModal();
  openModal('modal-debug');
}

function renderDebugModal() {
  const host = $('#debug-body');
  if (!host) return;
  const events = game?.recentEvents || [];
  const ledger = game?.ledger || [];
  const knowledge = game?.playerKnowledge || [];
  const promises = game?.promises || [];
  const rumors = game?.rumors || [];
  const npcOptions = (game?.npcs || [])
    .map((npc) => `<option value="${escapeHtml(npc.id)}">${escapeHtml(npc.name)}</option>`)
    .join('');
  const recall = lastMemoryRecall;
  const recallHtml = recall
    ? `
      <div class="debug-metrics">
        <span class="tag">模式 ${escapeHtml(recall.mode || '')}</span>
        <span class="tag">供应商 ${escapeHtml(recall.providerId || '—')}</span>
        <span class="tag">模型 ${escapeHtml(recall.model || '—')}</span>
        <span class="tag">维度 ${recall.dimension ?? '—'}</span>
        ${recall.cache ? `<span class="tag">缓存复用 ${recall.cache.reused} / 新增 ${recall.cache.embedded}</span>` : ''}
        ${recall.fallback ? '<span class="tag">已回退关键词</span>' : ''}
      </div>
      ${recall.matched?.length
        ? recall.matched.map((item) => `<div class="debug-item"><span class="tag">相似度 ${item.similarity}</span><div>${escapeHtml(item.line)}</div></div>`).join('')
        : `<div class="debug-note">${escapeHtml(recall.reason || '没有命中向量记忆。')}</div>`}
      ${recall.error ? `<div class="debug-error">${escapeHtml(recall.error)}</div>` : ''}
    `
    : '<div class="empty-state"><p>还没有发起过对话，因此暂无检索记录。</p></div>';
  host.innerHTML = `
    <div class="settings-section">
      <div class="section-title">最近一次 NPC 记忆检索 <small>用于排查 NPC 为什么会这么说</small></div>
      ${recallHtml}
    </div>
    <div class="settings-section">
      <div class="section-title">传闻与认知差 <small>${rumors.length} 条</small></div>
      <div class="debug-note">传闻只是某个角色相信或听说的版本，不一定是世界事实；在场角色可能私下传播。</div>
      <div class="form-grid">
        <div class="form-row">
          <label for="rumor-text">传闻内容</label>
          <input id="rumor-text" maxlength="160" placeholder="例如：听说许辞回国不只是为了音乐会" />
        </div>
        <div class="form-row">
          <label for="rumor-known">初始知情人</label>
          <select id="rumor-known"><option value="">仅玩家知道</option>${npcOptions}</select>
        </div>
        <div class="provider-actions">
          <button class="gold-btn" id="rumor-add" type="button">记录传闻</button>
        </div>
      </div>
      ${rumors.length
        ? rumors.slice().reverse().map((rumor) => `
            <div class="debug-item">
              <div class="debug-item-head"><b>${escapeHtml(rumor.text || '')}</b><span>第 ${rumor.day ?? '?'} 天</span></div>
              <div class="debug-note">知情：${escapeHtml((rumor.knownByNames || []).join('、') || '仅玩家')} · 来源：${escapeHtml(rumor.sourceName || '玩家')}</div>
            </div>
          `).join('')
        : '<div class="empty-state"><p>还没有记录传闻。</p></div>'}
    </div>
    <div class="settings-section">
      <div class="section-title">最近世界事件 <small>${events.length} 条</small></div>
      ${events.length
        ? events.slice().reverse().map((event) => `
            <div class="debug-item">
              <div class="debug-item-head"><b>${escapeHtml(event.title || '事件')}</b><span>${escapeHtml(fmtDateTime(event.atTime))}</span></div>
              <div>${escapeHtml(event.text || '')}</div>
            </div>
          `).join('')
        : '<div class="empty-state"><p>还没有世界事件。</p></div>'}
    </div>
    <div class="settings-section">
      <div class="section-title">资金流水 <small>${ledger.length} 条</small></div>
      ${ledger.length
        ? ledger.slice().reverse().map((item) => `
            <div class="debug-item debug-row">
              <span>${escapeHtml(item.reason || '')}</span>
              <span>${Number(item.delta) >= 0 ? '+' : ''}${Number(item.delta || 0)} · 余额 ${fmtMoney(item.balance)}</span>
              <span>${escapeHtml(fmtDateTime(item.atTime))}</span>
            </div>
          `).join('')
        : '<div class="empty-state"><p>还没有资金流水。</p></div>'}
    </div>
    <div class="settings-section">
      <div class="section-title">玩家线索与已知事实 <small>${knowledge.length} 条</small></div>
      ${knowledge.length
        ? knowledge.map((item) => `<div class="debug-item"><span class="tag">${escapeHtml(item.learnedAt || '')}</span><div>${escapeHtml(item.fact || '')}</div></div>`).join('')
        : '<div class="empty-state"><p>还没有线索。</p></div>'}
    </div>
    <div class="settings-section">
      <div class="section-title">约定与待办 <small>${promises.length} 条</small></div>
      <div class="form-grid">
        <div class="form-row">
          <label for="promise-title">约定内容</label>
          <input id="promise-title" maxlength="80" placeholder="例如：周五前把修复方案发给温以宁" />
        </div>
        <div class="form-row">
          <label for="promise-npc">关联人物</label>
          <select id="promise-npc"><option value="">不关联</option>${npcOptions}</select>
        </div>
        <div class="form-row">
          <label for="promise-due">截止天（0 = 开局，可空）</label>
          <input id="promise-due" type="number" min="${game?.dayIndex || 0}" placeholder="例如：10" />
        </div>
        <div class="form-row">
          <label for="promise-note">备注</label>
          <input id="promise-note" maxlength="200" placeholder="地点、原因或提醒" />
        </div>
      </div>
      <div class="provider-actions">
        <button class="gold-btn" id="promise-add" type="button">添加约定</button>
      </div>
      ${promises.length
        ? promises.map((promise) => {
            const npc = game?.npcs?.find((item) => item.id === promise.npcId);
            return `
              <div class="debug-item debug-row">
                <span>
                  ${promise.done ? '✓ ' : ''}${escapeHtml(promise.title)}
                  ${promise.overdue ? '<span class="tag">已过期</span>' : ''}
                  ${promise.dueDay !== null && promise.dueDay !== undefined ? `<span class="tag">第 ${promise.dueDay} 天</span>` : ''}
                  ${npc ? `<span class="tag">${escapeHtml(npc.name)}</span>` : ''}
                </span>
                ${promise.done ? '' : `<button class="ghost-btn" data-promise-done="${escapeHtml(promise.id)}" type="button">完成</button>`}
                <button class="ghost-btn" data-promise-delete="${escapeHtml(promise.id)}" type="button">删除</button>
              </div>
              ${promise.note ? `<div class="debug-note">${escapeHtml(promise.note)}</div>` : ''}
            `;
          }).join('')
        : '<div class="empty-state"><p>还没有记录约定。对话中答应过的事可以记在这里。</p></div>'}
    </div>
  `;
  host.querySelector('#rumor-add')?.addEventListener('click', addRumorFromModal);
  host.querySelector('#promise-add')?.addEventListener('click', addPromiseFromModal);
  host.querySelectorAll('[data-promise-done]').forEach((button) => {
    button.addEventListener('click', () => completePromiseFromModal(button.dataset.promiseDone));
  });
  host.querySelectorAll('[data-promise-delete]').forEach((button) => {
    button.addEventListener('click', () => deletePromiseFromModal(button.dataset.promiseDelete));
  });
}

async function addPromiseFromModal() {
  if (busy || !game) return;
  const title = $('#promise-title')?.value.trim() || '';
  if (!title) return toast('请填写约定内容。');
  const dueText = $('#promise-due')?.value.trim() || '';
  busy = true;
  try {
    const data = await api('/api/promises', {
      method: 'POST',
      body: {
        title,
        npcId: $('#promise-npc')?.value || null,
        dueDay: dueText === '' ? null : Number(dueText),
        note: $('#promise-note')?.value.trim() || '',
      },
    });
    setGameState(data.state);
    render();
    renderDebugModal();
    toast('约定已记录。');
  } catch (error) {
    toast(`记录约定失败：${error.message}`);
  } finally {
    busy = false;
  }
}

async function completePromiseFromModal(id) {
  if (busy || !game) return;
  busy = true;
  try {
    const data = await api('/api/promises/complete', { method: 'POST', body: { id } });
    setGameState(data.state);
    render();
    renderDebugModal();
    toast('约定已完成。');
  } catch (error) {
    toast(`更新约定失败：${error.message}`);
  } finally {
    busy = false;
  }
}

async function deletePromiseFromModal(id) {
  if (busy || !game) return;
  busy = true;
  try {
    const data = await api('/api/promises/delete', { method: 'POST', body: { id } });
    setGameState(data.state);
    render();
    renderDebugModal();
    toast('约定已删除。');
  } catch (error) {
    toast(`删除约定失败：${error.message}`);
  } finally {
    busy = false;
  }
}

async function addRumorFromModal() {
  if (busy || !game) return;
  const text = $('#rumor-text')?.value.trim() || '';
  if (text.length < 4) return toast('请填写至少 4 个字的传闻。');
  busy = true;
  try {
    const data = await api('/api/rumors', {
      method: 'POST',
      body: { text, npcId: $('#rumor-known')?.value || null },
    });
    setGameState(data.state);
    render();
    renderDebugModal();
    toast('传闻已记录。');
  } catch (error) {
    toast(`记录传闻失败：${error.message}`);
  } finally {
    busy = false;
  }
}

function currentCharacter() {
  return (characterData?.characters || []).find((item) => item.id === characterSelectedId) || null;
}

function ceValue(selector) {
  return $(selector)?.value ?? '';
}

function splitCommaText(value) {
  return String(value || '')
    .split(/[，,]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function splitLineText(value) {
  return String(value || '')
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function linesText(value) {
  return Array.isArray(value) ? value.join('\n') : String(value || '');
}

function scheduleRowHtml(entry = {}) {
  const days = Array.isArray(entry.days) ? entry.days.map(Number) : [];
  const dayLabels = ['日', '一', '二', '三', '四', '五', '六'];
  const dayChecks = dayLabels
    .map(
      (label, index) =>
        `<label><input type="checkbox" class="schedule-day" value="${index}" ${days.includes(index) ? 'checked' : ''} />${label}</label>`,
    )
    .join('');
  const locationOptions = (characterData?.locations || [])
    .map(
      (location) =>
        `<option value="${escapeHtml(location.id)}" ${location.id === entry.location ? 'selected' : ''}>${escapeHtml(location.name)}</option>`,
    )
    .join('');
  return `
    <div class="character-schedule-row">
      <div class="form-row">
        <label>星期</label>
        <div class="character-day-row">${dayChecks}</div>
      </div>
      <div class="form-row">
        <label>开始</label>
        <input class="schedule-start" type="time" value="${escapeHtml(entry.start || '09:00')}" />
      </div>
      <div class="form-row">
        <label>结束</label>
        <input class="schedule-end" type="time" value="${escapeHtml(entry.end || '17:00')}" />
      </div>
      <div class="form-row">
        <label>地点</label>
        <select class="schedule-location">
          <option value="">请选择</option>
          ${locationOptions}
        </select>
      </div>
      <button type="button" class="ghost-btn" data-remove-schedule>删除</button>
    </div>
  `;
}

async function openCharacters() {
  if (busy) return;
  busy = true;
  try {
    const data = await api('/api/characters');
    characterData = data;
    if (!characterSelectedId || !data.characters.some((item) => item.id === characterSelectedId)) {
      characterSelectedId =
        data.characters.find((item) => item.role === 'heroine')?.id ||
        data.characters[0]?.id ||
        null;
    }
    characterDirty = false;
    renderCharacterEditor();
    openModal('modal-characters');
  } catch (error) {
    toast(`读取角色设定失败：${error.message}`);
  } finally {
    busy = false;
  }
}

function renderCharacterEditor() {
  const host = $('#characters-body');
  if (!host || !characterData) return;
  const all = characterData.characters || [];
  const selected = all.find((item) => item.id === characterSelectedId) || all[0];
  if (!selected) {
    host.innerHTML = '<div class="empty-state"><p>没有可编辑的角色。</p></div>';
    return;
  }
  characterSelectedId = selected.id;
  const initial = selected.initial || {};
  const roleOptions = (characterData.roles || [])
    .map(
      (role) =>
        `<option value="${escapeHtml(role.id)}" ${selected.role === role.id ? 'selected' : ''}>${escapeHtml(role.name)}</option>`,
    )
    .join('');
  const genderOptions = [
    ['female', '女'],
    ['male', '男'],
    ['other', '其他'],
  ]
    .map(
      ([value, label]) =>
        `<option value="${value}" ${selected.gender === value ? 'selected' : ''}>${label}</option>`,
    )
    .join('');
  const modelOptions = (characterData.models || [])
    .map(
      (model) =>
        `<option value="${escapeHtml(model)}" ${selected.modelSlot === model ? 'selected' : ''}>${escapeHtml(providerName(model))}</option>`,
    )
    .join('');
  const locationOptions = (characterData.locations || [])
    .map(
      (location) =>
        `<option value="${escapeHtml(location.id)}" ${selected.homeLocation === location.id ? 'selected' : ''}>${escapeHtml(location.name)}</option>`,
    )
    .join('');
  const storylineOptions = (characterData.storylines || [])
    .map(
      (line) =>
        `<option value="${escapeHtml(line.id)}" ${selected.storylineId === line.id ? 'selected' : ''}>${escapeHtml(line.name)}</option>`,
    )
    .join('');
  const listHtml = all
    .map((item) => {
      const badges = [
        item.overrides?.global ? '<span class="tag">全局</span>' : '',
        item.overrides?.save ? '<span class="tag">存档</span>' : '',
      ].join('');
      return `
        <button type="button" class="character-list-btn ${item.id === selected.id ? 'selected' : ''}" data-character-select="${escapeHtml(item.id)}">
          <b>${escapeHtml(item.name)}</b>
          <span>${item.role === 'heroine' ? '女主' : '关键配角'} · ${escapeHtml(providerName(item.modelSlot || '') || '未分配模型')}</span>
          ${badges ? `<span>${badges}</span>` : ''}
        </button>
      `;
    })
    .join('');
  const selectedBadges = [
    selected.overrides?.global ? '<span class="tag">全局覆盖</span>' : '',
    selected.overrides?.save ? '<span class="tag">当前存档覆盖</span>' : '',
  ].join('');
  const relationshipJson = escapeHtml(JSON.stringify(selected.relationships || [], null, 2));
  const flagsJson = escapeHtml(JSON.stringify(selected.flags || {}, null, 2));
  const fallbackJson = escapeHtml(JSON.stringify(selected.fallback || [], null, 2));
  const scheduleHtml = (selected.schedule || []).map((entry) => scheduleRowHtml(entry)).join('');

  host.innerHTML = `
    <div class="character-editor">
      <aside class="character-sidebar">${listHtml}</aside>
      <div class="character-editor-main">
        <div class="character-actions">
          <b>${escapeHtml(selected.name)}</b>
          <button id="character-save" class="gold-btn" type="button">保存修改</button>
          <button id="character-reset" class="ghost-btn" type="button">恢复默认</button>
          <div class="override-badges">${selectedBadges}</div>
        </div>
        <div class="character-override-note">
          修改保存后立即影响后续对话、提示词、记忆摘要与时间推进，不改写已经发生的消息。初始关系、初始知识和初始标记用于新存档或全局新开局，不会回退当前存档的进度。角色 id 与剧情事件正文保持稳定。
        </div>

        <div class="character-section">
          <h3>基础信息</h3>
          <div class="character-grid-3">
            <div class="form-row"><label for="ce-id">角色 id（只读）</label><input id="ce-id" value="${escapeHtml(selected.id)}" disabled /></div>
            <div class="form-row"><label for="ce-name">姓名</label><input id="ce-name" maxlength="40" value="${escapeHtml(selected.name || '')}" /></div>
            <div class="form-row"><label for="ce-role">角色类别</label><select id="ce-role">${roleOptions}</select></div>
            <div class="form-row"><label for="ce-gender">性别</label><select id="ce-gender">${genderOptions}</select></div>
            <div class="form-row"><label for="ce-age">年龄</label><input id="ce-age" type="number" min="1" max="99" value="${Number(selected.age || 18)}" /></div>
            <div class="form-row"><label for="ce-profession">职业 / 身份</label><input id="ce-profession" value="${escapeHtml(selected.profession || '')}" /></div>
            <div class="form-row"><label for="ce-birthday">生日</label><input id="ce-birthday" value="${escapeHtml(selected.birthday || '')}" /></div>
            <div class="form-row"><label for="ce-height">身高</label><input id="ce-height" value="${escapeHtml(selected.height || '')}" /></div>
            <div class="form-row"><label for="ce-color">主题色</label><input id="ce-color" type="color" value="${escapeHtml(selected.color || '#C39A94')}" /></div>
            <div class="form-row"><label for="ce-model">模型槽位</label><select id="ce-model">${modelOptions}</select></div>
            <div class="form-row"><label for="ce-home">常去地点</label><select id="ce-home"><option value="">无</option>${locationOptions}</select></div>
            <div class="form-row"><label for="ce-available">可遇见起始天</label><input id="ce-available" type="number" min="0" max="365" value="${Number(selected.availableFromDay || 0)}" /></div>
          </div>
          <div class="form-grid">
            <div class="form-row"><label for="ce-storyline">剧情归属</label><select id="ce-storyline"><option value="">无</option>${storylineOptions}</select></div>
            <div class="form-row"><label for="ce-tags">标签（逗号分隔）</label><input id="ce-tags" value="${escapeHtml((selected.tags || []).join('，'))}" /></div>
          </div>
        </div>

        <div class="character-section">
          <h3>人设与语言</h3>
          <div class="form-row"><label for="ce-archetype">人物原型</label><input id="ce-archetype" value="${escapeHtml(selected.archetype || '')}" /></div>
          <div class="form-row"><label for="ce-shortbio">一句话简介</label><textarea id="ce-shortbio" rows="2">${escapeHtml(selected.shortBio || '')}</textarea></div>
          <div class="form-row"><label for="ce-appearance">外貌</label><textarea id="ce-appearance" rows="3">${escapeHtml(selected.appearance || '')}</textarea></div>
          <div class="form-row"><label for="ce-personality">性格与内在矛盾</label><textarea id="ce-personality" rows="4">${escapeHtml(selected.personality || '')}</textarea></div>
          <div class="form-row"><label for="ce-background">过往经历</label><textarea id="ce-background" rows="3">${escapeHtml(selected.background || '')}</textarea></div>
          <div class="form-row"><label for="ce-publicpersona">公开人设</label><textarea id="ce-publicpersona" rows="4">${escapeHtml(selected.publicPersona || '')}</textarea></div>
          <div class="form-row"><label for="ce-privatesecret">私人秘密</label><textarea id="ce-privatesecret" rows="4">${escapeHtml(selected.privateSecret || '')}</textarea></div>
          <div class="form-row"><label for="ce-voice">说话风格</label><textarea id="ce-voice" rows="3">${escapeHtml(selected.voice || '')}</textarea></div>
          <div class="form-row"><label for="ce-voiceexamples">说话示例（每行一句）</label><textarea id="ce-voiceexamples" rows="3">${escapeHtml(linesText(selected.voiceExamples || []))}</textarea></div>
          <div class="form-row"><label for="ce-quote">代表台词</label><input id="ce-quote" value="${escapeHtml(selected.quote || '')}" /></div>
          <div class="form-row"><label for="ce-arc">人物成长方向</label><textarea id="ce-arc" rows="3">${escapeHtml(selected.characterArc || '')}</textarea></div>
          <div class="form-row"><label for="ce-aiprompt">AI 补充提示词</label><textarea id="ce-aiprompt" rows="3">${escapeHtml(selected.aiPrompt || '')}</textarea></div>
        </div>

        <div class="character-section">
          <h3>目标、边界与习惯</h3>
          <div class="form-grid">
            <div class="form-row"><label for="ce-goals">目标 / 在意的事（每行一条）</label><textarea id="ce-goals" rows="3">${escapeHtml(linesText(selected.goals || []))}</textarea></div>
            <div class="form-row"><label for="ce-fears">害怕 / 软肋（每行一条）</label><textarea id="ce-fears" rows="3">${escapeHtml(linesText(selected.fears || []))}</textarea></div>
            <div class="form-row"><label for="ce-boundaries">边界 / 雷区（每行一条）</label><textarea id="ce-boundaries" rows="3">${escapeHtml(linesText(selected.boundaries || []))}</textarea></div>
            <div class="form-row"><label for="ce-habits">习惯（每行一条）</label><textarea id="ce-habits" rows="3">${escapeHtml(linesText(selected.habits || []))}</textarea></div>
            <div class="form-row"><label for="ce-likes">喜欢（每行一条）</label><textarea id="ce-likes" rows="3">${escapeHtml(linesText(selected.likes || []))}</textarea></div>
            <div class="form-row"><label for="ce-dislikes">讨厌（每行一条）</label><textarea id="ce-dislikes" rows="3">${escapeHtml(linesText(selected.dislikes || []))}</textarea></div>
          </div>
          <div class="form-row"><label for="ce-relationships">人际关系（JSON 数组）</label><textarea id="ce-relationships" class="character-json" rows="6" spellcheck="false">${relationshipJson}</textarea></div>
        </div>

        <div class="character-section">
          <h3>初始关系与知识</h3>
          <div class="character-grid-3">
            <div class="form-row"><label for="ce-affinity">初始好感</label><input id="ce-affinity" type="number" min="-100" max="100" value="${Number(initial.affinity || 0)}" /></div>
            <div class="form-row"><label for="ce-trust">初始信任</label><input id="ce-trust" type="number" min="-100" max="100" value="${Number(initial.trust || 0)}" /></div>
            <div class="form-row"><label for="ce-tension">初始紧张</label><input id="ce-tension" type="number" min="0" max="100" value="${Number(initial.tension || 0)}" /></div>
            <div class="form-row"><label for="ce-dependence">初始依赖</label><input id="ce-dependence" type="number" min="0" max="100" value="${Number(initial.dependence || 0)}" /></div>
            <div class="form-row"><label for="ce-guilt">初始愧疚</label><input id="ce-guilt" type="number" min="0" max="100" value="${Number(initial.guilt || 0)}" /></div>
          </div>
          <div class="form-row"><label for="ce-flags">初始标记（JSON 对象）</label><textarea id="ce-flags" class="character-json" rows="5" spellcheck="false">${flagsJson}</textarea></div>
          <div class="form-row"><label for="ce-knowledge">初始知识（每行一条）</label><textarea id="ce-knowledge" rows="5">${escapeHtml(linesText(selected.initialKnowledge || []))}</textarea></div>
        </div>

        <div class="character-section">
          <h3>日程</h3>
          <div id="ce-schedule">${scheduleHtml || '<div class="debug-note">暂无日程；未命中任何时段时使用常去地点。</div>'}</div>
          <button id="character-add-schedule" class="ghost-btn" type="button">添加日程</button>
        </div>

        <div class="character-section">
          <h3>离线备用回复</h3>
          <div class="form-row"><label for="ce-fallback">备用回复（JSON 数组）</label><textarea id="ce-fallback" class="character-json" rows="8" spellcheck="false">${fallbackJson}</textarea></div>
        </div>
      </div>
    </div>
  `;

  host.oninput = () => {
    characterDirty = true;
  };
  host.onclick = (event) => {
    if (!(event.target instanceof Element)) return;
    const selectButton = event.target.closest('[data-character-select]');
    if (selectButton) {
      selectCharacter(selectButton.dataset.characterSelect);
      return;
    }
    if (event.target.closest('#character-add-schedule')) {
      const holder = host.querySelector('#ce-schedule');
      if (!holder) return;
      holder.querySelector('.debug-note')?.remove();
      holder.insertAdjacentHTML(
        'beforeend',
        scheduleRowHtml({
          days: [1, 2, 3, 4, 5],
          start: '09:00',
          end: '17:00',
          location: characterData.locations?.[0]?.id || '',
        }),
      );
      characterDirty = true;
      return;
    }
    const removeButton = event.target.closest('[data-remove-schedule]');
    if (removeButton) {
      removeButton.closest('.character-schedule-row')?.remove();
      characterDirty = true;
      return;
    }
    if (event.target.closest('#character-save')) {
      requestCharacterSave();
      return;
    }
    if (event.target.closest('#character-reset')) {
      requestCharacterReset();
    }
  };
}

function selectCharacter(id) {
  if (!id || id === characterSelectedId) return;
  if (characterDirty && !window.confirm('当前角色有未保存的修改，切换会丢失。继续？')) return;
  characterSelectedId = id;
  characterDirty = false;
  renderCharacterEditor();
}

function collectCharacterPatch() {
  const name = ceValue('#ce-name').trim();
  if (!name) throw new Error('角色名不能为空。');
  const parseJsonField = (selector, fallback, label) => {
    const text = ceValue(selector).trim();
    if (!text) return fallback;
    try {
      return JSON.parse(text);
    } catch (error) {
      throw new Error(`${label} 不是合法 JSON：${error.message}`);
    }
  };
  const schedule = [];
  $$('#ce-schedule .character-schedule-row').forEach((row, index) => {
    const days = [...row.querySelectorAll('.schedule-day:checked')].map((input) => Number(input.value));
    const start = row.querySelector('.schedule-start')?.value || '';
    const end = row.querySelector('.schedule-end')?.value || '';
    const location = row.querySelector('.schedule-location')?.value || '';
    if (!days.length) throw new Error(`日程第 ${index + 1} 行至少选择一天。`);
    if (!start || !end || !location) throw new Error(`日程第 ${index + 1} 行需要填写开始、结束和地点。`);
    if (start >= end) throw new Error(`日程第 ${index + 1} 行的结束时间必须晚于开始时间。`);
    schedule.push({ days, start, end, location });
  });
  return {
    name,
    role: ceValue('#ce-role'),
    gender: ceValue('#ce-gender'),
    age: Number(ceValue('#ce-age')),
    profession: ceValue('#ce-profession'),
    birthday: ceValue('#ce-birthday'),
    height: ceValue('#ce-height'),
    color: ceValue('#ce-color'),
    modelSlot: ceValue('#ce-model') || null,
    storylineId: ceValue('#ce-storyline') || null,
    homeLocation: ceValue('#ce-home') || null,
    availableFromDay: Number(ceValue('#ce-available')),
    tags: splitCommaText(ceValue('#ce-tags')),
    archetype: ceValue('#ce-archetype'),
    shortBio: ceValue('#ce-shortbio'),
    appearance: ceValue('#ce-appearance'),
    personality: ceValue('#ce-personality'),
    background: ceValue('#ce-background'),
    publicPersona: ceValue('#ce-publicpersona'),
    privateSecret: ceValue('#ce-privatesecret'),
    voice: ceValue('#ce-voice'),
    voiceExamples: splitLineText(ceValue('#ce-voiceexamples')),
    quote: ceValue('#ce-quote'),
    characterArc: ceValue('#ce-arc'),
    aiPrompt: ceValue('#ce-aiprompt'),
    goals: splitLineText(ceValue('#ce-goals')),
    fears: splitLineText(ceValue('#ce-fears')),
    boundaries: splitLineText(ceValue('#ce-boundaries')),
    habits: splitLineText(ceValue('#ce-habits')),
    likes: splitLineText(ceValue('#ce-likes')),
    dislikes: splitLineText(ceValue('#ce-dislikes')),
    relationships: parseJsonField('#ce-relationships', [], '人际关系'),
    initial: {
      affinity: Number(ceValue('#ce-affinity')),
      trust: Number(ceValue('#ce-trust')),
      tension: Number(ceValue('#ce-tension')),
      dependence: Number(ceValue('#ce-dependence')),
      guilt: Number(ceValue('#ce-guilt')),
    },
    flags: parseJsonField('#ce-flags', {}, '初始标记'),
    initialKnowledge: splitLineText(ceValue('#ce-knowledge')),
    schedule,
    fallback: parseJsonField('#ce-fallback', [], '离线备用回复'),
  };
}

async function requestCharacterSave() {
  const selected = currentCharacter();
  if (!selected) return;
  let patch;
  try {
    patch = collectCharacterPatch();
  } catch (error) {
    toast(error.message);
    return;
  }
  const scope = await askCharacterScope('save');
  if (!scope) {
    openModal('modal-characters');
    return;
  }
  busy = true;
  try {
    const data = await api('/api/characters/save', {
      method: 'POST',
      body: { id: selected.id, patch, scope },
    });
    if (data.state) setGameState(data.state);
    if (data.characters) characterData = data.characters;
    characterDirty = false;
    render();
    renderCharacterEditor();
    openModal('modal-characters');
    toast(scope === 'global' ? '已保存为全局默认；当前存档如有覆盖仍优先。' : '已保存到当前存档，后续对话立即使用新设定。');
  } catch (error) {
    toast(`保存角色设定失败：${error.message}`);
    openModal('modal-characters');
  } finally {
    busy = false;
  }
}

async function requestCharacterReset() {
  const selected = currentCharacter();
  if (!selected) return;
  const scope = await askCharacterScope('reset');
  if (!scope) {
    openModal('modal-characters');
    return;
  }
  busy = true;
  try {
    const data = await api('/api/characters/reset', {
      method: 'POST',
      body: { id: selected.id, scope },
    });
    if (data.state) setGameState(data.state);
    if (data.characters) characterData = data.characters;
    characterDirty = false;
    render();
    renderCharacterEditor();
    openModal('modal-characters');
    toast(scope === 'global' ? '已移除该角色的全局覆盖。' : '已恢复当前存档中的默认角色设定。');
  } catch (error) {
    toast(`恢复角色设定失败：${error.message}`);
    openModal('modal-characters');
  } finally {
    busy = false;
  }
}

function askCharacterScope(action) {
  return new Promise((resolve) => {
    characterScopeAction = action;
    characterScopeResolver = resolve;
    renderCharacterScopeModal();
    openModal('modal-character-scope');
  });
}

function resolveCharacterScope(scope) {
  const resolver = characterScopeResolver;
  characterScopeResolver = null;
  characterScopeAction = null;
  closeModal('modal-character-scope');
  resolver?.(scope);
}

function renderCharacterScopeModal() {
  const host = $('#character-scope-body');
  if (!host) return;
  const selected = currentCharacter();
  const isReset = characterScopeAction === 'reset';
  const canSave = Boolean(game);
  const saveLabel = isReset ? '恢复当前存档默认' : '保存到当前存档';
  const globalLabel = isReset ? '恢复全局默认' : '保存为全局默认';
  host.innerHTML = `
    <div class="character-override-note">
      正在处理：<b>${escapeHtml(selected?.name || '角色')}</b>。请选择作用范围。
      当前存档修改只影响这一个存档；全局修改会写入本机角色库，影响所有存档的默认角色卡。
      当前存档覆盖优先于全局默认。
    </div>
    <div class="provider-actions">
      <button class="gold-btn" type="button" data-scope-choice="save" ${canSave ? '' : 'disabled'}>${saveLabel}</button>
      <button class="ghost-btn" type="button" data-scope-choice="global">${globalLabel}</button>
      <button class="ghost-btn" type="button" data-scope-choice="cancel">返回角色设定</button>
    </div>
    ${canSave ? '' : '<div class="debug-note">当前没有进行中的游戏，只能修改全局默认。</div>'}
  `;
  host.querySelectorAll('[data-scope-choice]').forEach((button) => {
    button.addEventListener('click', () => {
      const scope = button.dataset.scopeChoice;
      if (scope === 'cancel') return resolveCharacterScope(null);
      if (scope === 'save' && !canSave) return;
      resolveCharacterScope(scope);
    });
  });
}

function openSettings() {
  if (!config) return;
  renderSettingsModal();
  openModal('modal-settings');
}

function renderSettingsModal() {
  const host = $('#settings-body');
  const providerCards = Object.values(config.providers)
    .map((defaults) => {
      const id = defaults.id;
      const current = { ...defaults, ...(aiSettings.providers?.[id] || {}) };
      return `
        <div class="provider-card">
          <h4>${escapeHtml(current.label || id)} <small style="color:var(--faint);font-weight:400;">${escapeHtml(id)}</small></h4>
          <div class="form-grid">
            <div class="form-row">
              <label for="ai-key-${id}">API Key</label>
              <input id="ai-key-${id}" type="password" autocomplete="off" value="${escapeHtml(current.apiKey || '')}" placeholder="只保存在本机浏览器" />
            </div>
            <div class="form-row">
              <label for="ai-model-${id}">模型</label>
              <input id="ai-model-${id}" value="${escapeHtml(current.model || '')}" placeholder="模型 id" />
            </div>
            <div class="form-row">
              <label for="ai-base-${id}">Base URL</label>
              <input id="ai-base-${id}" value="${escapeHtml(current.baseUrl || '')}" placeholder="接口地址" />
            </div>
            <div class="form-row">
              <label for="ai-kind-${id}">接口类型</label>
              <select id="ai-kind-${id}">
                ${PROVIDER_KINDS.map(
                  (kind) =>
                    `<option value="${kind.id}" ${kind.id === current.kind ? 'selected' : ''}>${kind.label}</option>`,
                ).join('')}
              </select>
            </div>
          </div>
          <div class="provider-actions">
            <button class="ghost-btn" data-test-provider="${escapeHtml(id)}">测试连接</button>
            <span class="tag">Key 不会写入存档</span>
          </div>
        </div>
      `;
    })
    .join('');
  const slotKeys = [
    ...(config.npcs || []).map((npc) => ({ key: npc.id, label: npc.name })),
    { key: 'story', label: '剧情叙述 AI' },
    { key: 'cheap', label: '其他角色（共享）' },
  ];
  const slotRows = slotKeys
    .map((slot) => {
      const value = aiSettings.modelSlots?.[slot.key] || config.defaultModelSlots?.[slot.key] || 'deepseek';
      return `
        <div class="slot-row">
          <span>${escapeHtml(slot.label)}</span>
          <select id="model-slot-${escapeHtml(slot.key)}">
            ${Object.keys(config.providers)
              .map((id) => `<option value="${escapeHtml(id)}" ${id === value ? 'selected' : ''}>${escapeHtml(providerName(id))}</option>`)
              .join('')}
          </select>
        </div>
      `;
    })
    .join('');
  const embedding = aiSettings.embedding || {};
  const embeddingMode = embedding.mode || 'cloud';
  const embeddingSection = `
    <div class="settings-section">
      <div class="section-title">向量检索（bge-m3）</div>
      <div class="form-grid">
        <div class="form-row">
          <label><input type="checkbox" id="embed-enabled" ${embedding.enabled !== false ? 'checked' : ''} /> 启用向量检索</label>
          <span class="composer-hint">默认云端优先；配置失败或耗时异常时自动回退关键词检索。</span>
        </div>
        <div class="form-row">
          <label for="embed-mode">运行方式</label>
          <select id="embed-mode">
            <option value="cloud" ${embeddingMode === 'cloud' ? 'selected' : ''}>云端 API（推荐，默认）</option>
            <option value="local" ${embeddingMode === 'local' ? 'selected' : ''}>本地运行（Ollama/OpenAI-compatible）</option>
            <option value="keyword" ${embeddingMode === 'keyword' ? 'selected' : ''}>仅关键词</option>
          </select>
        </div>
        <div class="form-row">
          <label for="embed-timeout">超时（毫秒）</label>
          <input id="embed-timeout" type="number" min="1000" step="1000" value="${Number(embedding.timeoutMs) || 20000}" />
        </div>
        <div class="form-row">
          <label for="embed-min-score">相似度阈值</label>
          <input id="embed-min-score" type="number" min="0" max="1" step="0.01" value="${Number.isFinite(Number(embedding.minScore)) ? Number(embedding.minScore) : 0.1}" />
        </div>
      </div>
      <div class="embedding-columns">
        <div class="provider-card">
          <h4>云端 bge-m3 <small style="color:var(--faint);font-weight:400;">OpenAI-compatible</small></h4>
          <div class="form-grid">
            <div class="form-row">
              <label for="embed-cloud-key">API Key</label>
              <input id="embed-cloud-key" type="password" autocomplete="off" value="${escapeHtml(embedding.cloud?.apiKey || '')}" placeholder="只保存在本机浏览器" />
            </div>
            <div class="form-row">
              <label for="embed-cloud-model">模型</label>
              <input id="embed-cloud-model" value="${escapeHtml(embedding.cloud?.model || '')}" placeholder="如 BAAI/bge-m3" />
            </div>
            <div class="form-row">
              <label for="embed-cloud-base">Base URL</label>
              <input id="embed-cloud-base" value="${escapeHtml(embedding.cloud?.baseUrl || '')}" placeholder="如 https://api.siliconflow.cn/v1" />
            </div>
          </div>
        </div>
        <div class="provider-card">
          <h4>本地 bge-m3 <small style="color:var(--faint);font-weight:400;">Ollama / 本地服务</small></h4>
          <div class="form-grid">
            <div class="form-row">
              <label for="embed-local-model">模型</label>
              <input id="embed-local-model" value="${escapeHtml(embedding.local?.model || '')}" placeholder="如 bge-m3" />
            </div>
            <div class="form-row">
              <label for="embed-local-base">Base URL</label>
              <input id="embed-local-base" value="${escapeHtml(embedding.local?.baseUrl || '')}" placeholder="如 http://127.0.0.1:11434/v1" />
            </div>
            <div class="form-row">
              <label for="embed-local-key">API Key（可选）</label>
              <input id="embed-local-key" type="password" autocomplete="off" value="${escapeHtml(embedding.local?.apiKey || '')}" placeholder="本地通常留空" />
            </div>
          </div>
        </div>
      </div>
      <div class="provider-actions">
        <button class="ghost-btn" id="embed-test">测试向量检索</button>
        <span id="embed-test-result" class="composer-hint">测试会发送一条短文本到当前运行方式；失败不影响游戏，会自动回退关键词。</span>
      </div>
    </div>
  `;
  host.innerHTML = `
    <div class="settings-section">
      <div class="form-grid">
        <div class="form-row">
          <label><input type="checkbox" id="ai-enabled" ${aiSettings.enabled !== false ? 'checked' : ''} /> 启用 AI 回复</label>
          <span class="composer-hint">关闭后，所有角色都使用内置离线回退对话。</span>
        </div>
        <div class="form-row">
          <label for="ai-timeout">单次超时（毫秒）</label>
          <input id="ai-timeout" type="number" min="1000" step="1000" value="${Number(aiSettings.timeoutMs) || 45000}" />
        </div>
        <div class="form-row">
          <label for="ai-max-tokens">最大回复 token</label>
          <input id="ai-max-tokens" type="number" min="50" step="50" value="${Number(aiSettings.maxTokens) || 600}" />
        </div>
      </div>
      <span class="composer-hint">API Key 使用浏览器 localStorage 保存；浏览器只会把它们发送给本机 127.0.0.1 服务，再由服务端调用对应模型 API。</span>
    </div>
    <div class="settings-section">
      <div class="section-title">供应商</div>
      ${providerCards}
    </div>
    ${embeddingSection}
    <div class="settings-section">
      <div class="section-title">模型分配</div>
      <div class="slot-grid">${slotRows}</div>
    </div>
    <div class="provider-actions" style="margin-top:16px;">
      <button class="gold-btn" id="ai-save">保存设置</button>
      <span class="composer-hint">角色目前都按你的分配调用；每个角色仍保存自己的独立记忆与数据库。</span>
    </div>
  `;
  host.querySelectorAll('[data-test-provider]').forEach((button) => {
    button.addEventListener('click', () => testProvider(button.dataset.testProvider, button));
  });
  $('#embed-test')?.addEventListener('click', () => testEmbedding($('#embed-test')));
  $('#ai-save').addEventListener('click', () => {
    aiSettings = collectAiSettings();
    persistAiSettings();
    toast('AI 设置已保存到本机。');
  });
}

function collectAiSettings() {
  const result = {
    enabled: Boolean($('#ai-enabled')?.checked),
    timeoutMs: Number($('#ai-timeout')?.value) || 45000,
    maxTokens: Number($('#ai-max-tokens')?.value) || 600,
    providers: {},
    modelSlots: {},
    embedding: {
      enabled: Boolean($('#embed-enabled')?.checked),
      mode: $('#embed-mode')?.value || 'cloud',
      cloud: {
        baseUrl: $('#embed-cloud-base')?.value.trim() || '',
        model: $('#embed-cloud-model')?.value.trim() || '',
        apiKey: $('#embed-cloud-key')?.value.trim() || '',
      },
      local: {
        baseUrl: $('#embed-local-base')?.value.trim() || '',
        model: $('#embed-local-model')?.value.trim() || '',
        apiKey: $('#embed-local-key')?.value.trim() || '',
      },
      timeoutMs: Number($('#embed-timeout')?.value) || 20000,
      minScore: Number.isFinite(Number($('#embed-min-score')?.value))
        ? Number($('#embed-min-score')?.value)
        : 0.1,
    },
  };
  for (const id of Object.keys(config.providers)) {
    result.providers[id] = {
      apiKey: $(`#ai-key-${id}`)?.value.trim() || '',
      baseUrl: $(`#ai-base-${id}`)?.value.trim() || '',
      model: $(`#ai-model-${id}`)?.value.trim() || '',
      kind: $(`#ai-kind-${id}`)?.value || config.providers[id].kind || 'openai',
    };
  }
  for (const slot of [...(config.npcs || []).map((npc) => npc.id), 'story', 'cheap']) {
    const value = $(`#model-slot-${slot}`)?.value;
    if (value) result.modelSlots[slot] = value;
  }
  return result;
}

async function testProvider(providerId, button) {
  if (!config?.providers?.[providerId]) return;
  const current = collectAiSettings();
  button.disabled = true;
  const oldText = button.textContent;
  button.textContent = '测试中…';
  try {
    const data = await api('/api/ai/test', {
      method: 'POST',
      body: { providerId, aiSettings: current },
    });
    toast(`${providerName(providerId)} 连接成功：${data.text || '已返回内容'}`);
  } catch (error) {
    toast(`${providerName(providerId)} 连接失败：${error.message}`);
  } finally {
    button.disabled = false;
    button.textContent = oldText;
  }
}

async function testEmbedding(button) {
  if (!button) return;
  const result = $('#embed-test-result');
  button.disabled = true;
  const oldText = button.textContent;
  button.textContent = '测试中…';
  if (result) result.textContent = '正在请求向量检索接口…';
  try {
    const data = await api('/api/embeddings/test', {
      method: 'POST',
      body: { aiSettings: collectAiSettings() },
    });
    const text = `连接成功：${data.mode} / ${data.model}，向量维度 ${data.dimension}`;
    if (result) result.textContent = text;
    toast(text);
  } catch (error) {
    if (result) result.textContent = `连接失败：${error.message}`;
    toast(`向量检索连接失败：${error.message}`);
  } finally {
    button.disabled = false;
    button.textContent = oldText;
  }
}

async function init() {
  bindStaticEvents();
  try {
    config = await api('/api/config');
    aiSettings = loadAiSettings();
    const state = await api('/api/state');
    setGameState(state);
    render();
  } catch (error) {
    toast(`初始化失败：${error.message}`);
  }
}

init();
