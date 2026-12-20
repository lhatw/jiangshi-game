import crypto from 'node:crypto';
import { DEFAULT_EMBEDDING_SETTINGS } from './data/world.js';
import { memoryLines, retrieveMemory } from './memory.js';
import { truncate } from './util.js';

function embeddingsUrl(baseUrl) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  if (!base) return '';
  if (base.endsWith('/embeddings')) return base;
  return `${base}/embeddings`;
}

export function normalizeEmbeddingSettings(settings = {}) {
  const raw = settings.embedding || {};
  const defaults = DEFAULT_EMBEDDING_SETTINGS;
  return {
    enabled: raw.enabled !== false,
    mode: ['cloud', 'local', 'keyword'].includes(raw.mode) ? raw.mode : defaults.mode,
    cloud: { ...defaults.cloud, ...(raw.cloud || {}) },
    local: { ...defaults.local, ...(raw.local || {}) },
    timeoutMs: Number(raw.timeoutMs) > 0 ? Number(raw.timeoutMs) : defaults.timeoutMs,
    batchSize: Math.max(1, Number(raw.batchSize) || defaults.batchSize),
    minScore: Number.isFinite(Number(raw.minScore)) ? Number(raw.minScore) : defaults.minScore,
  };
}

export function resolveEmbeddingConfig(settings = {}) {
  const normalized = normalizeEmbeddingSettings(settings);
  if (!normalized.enabled || normalized.mode === 'keyword') return null;
  const selected = normalized[normalized.mode];
  const baseUrl = String(selected.baseUrl || '').trim();
  const model = String(selected.model || '').trim();
  return {
    mode: normalized.mode,
    baseUrl,
    model,
    apiKey: String(selected.apiKey || '').trim(),
    timeoutMs: normalized.timeoutMs,
    batchSize: normalized.batchSize,
    minScore: normalized.minScore,
  };
}

export function textHash(text) {
  return crypto.createHash('sha1').update(String(text || '')).digest('hex');
}

export function cosineSimilarity(a, b) {
  const left = Array.isArray(a) ? a : [];
  const right = Array.isArray(b) ? b : [];
  const length = Math.min(left.length, right.length);
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let i = 0; i < length; i += 1) {
    const x = Number(left[i]) || 0;
    const y = Number(right[i]) || 0;
    dot += x * y;
    leftNorm += x * x;
    rightNorm += y * y;
  }
  if (!leftNorm || !rightNorm) return 0;
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}

async function requestEmbeddingBatch(config, batch) {
  const url = embeddingsUrl(config.baseUrl);
  if (!url) throw new Error('未配置向量检索 Base URL');
  if (!config.model) throw new Error('未配置向量检索模型');
  const headers = { 'Content-Type': 'application/json' };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: config.model,
      input: batch,
    }),
    signal: AbortSignal.timeout(Math.max(1000, Number(config.timeoutMs) || 20000)),
  });
  const raw = await response.text();
  if (!response.ok) {
    throw new Error(`Embedding API ${response.status}: ${truncate(raw, 300)}`);
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error('Embedding API 返回的不是 JSON');
  }
  const items = [...(data.data || [])].sort((a, b) => Number(a.index || 0) - Number(b.index || 0));
  if (items.length !== batch.length) {
    throw new Error(`Embedding API 返回了 ${items.length} 条向量，期望 ${batch.length} 条`);
  }
  return items.map((item) => {
    if (!Array.isArray(item.embedding) || item.embedding.length === 0) {
      throw new Error('Embedding API 返回了空向量');
    }
    return item.embedding.map((value) => Number(value));
  });
}

export async function callEmbeddings(config, texts, options = {}) {
  const list = Array.isArray(texts) ? texts.map((text) => String(text ?? '')) : [String(texts ?? '')];
  if (list.length === 0) return [];
  if (!config) throw new Error('向量检索未配置');
  const batchSize = Math.max(1, Number(options.batchSize || config.batchSize) || 16);
  const vectors = [];
  for (let start = 0; start < list.length; start += batchSize) {
    const batch = list.slice(start, start + batchSize);
    const batchVectors = await requestEmbeddingBatch(config, batch);
    vectors.push(...batchVectors);
  }
  return vectors;
}

function cacheProvider(config) {
  return `${config.mode}:${config.baseUrl}`;
}

export async function retrieveMemorySemantic({
  memoryText = '',
  query = '',
  limit = 4,
  scope = '',
  store = null,
  aiSettings = {},
} = {}) {
  const safeLimit = Math.max(1, Number(limit) || 4);
  const keywordLines = retrieveMemory(memoryText, query, safeLimit);
  const keywordResult = {
    lines: keywordLines,
    mode: 'keyword',
    fallback: true,
    providerId: null,
    model: null,
    dimension: null,
    matched: [],
    cache: null,
    error: null,
    reason: null,
  };
  const config = resolveEmbeddingConfig(aiSettings);
  if (!config) return { ...keywordResult, reason: '向量检索未启用，使用关键词检索' };
  if (!config.baseUrl || !config.model) {
    return { ...keywordResult, mode: 'bge-m3', providerId: config.mode, model: config.model, reason: '向量检索配置不完整，使用关键词检索' };
  }
  if (config.mode === 'cloud' && !config.apiKey) {
    return {
      ...keywordResult,
      mode: 'bge-m3',
      providerId: config.mode,
      model: config.model,
      reason: '云端向量检索未配置 API Key，使用关键词检索',
    };
  }
  if (!store || !scope) {
    return { ...keywordResult, mode: 'bge-m3', providerId: config.mode, model: config.model, reason: '缺少向量索引存储，使用关键词检索' };
  }
  const lines = memoryLines(memoryText);
  if (lines.length === 0) {
    return {
      ...keywordResult,
      lines: [],
      fallback: false,
      mode: 'bge-m3',
      providerId: config.mode,
      model: config.model,
      reason: null,
    };
  }
  if (!String(query || '').trim()) return { ...keywordResult, mode: 'bge-m3', providerId: config.mode, model: config.model, reason: '查询为空，使用关键词检索' };

  const providerKey = cacheProvider(config);
  const cachedRows = store.getMemoryVectors(scope, providerKey, config.model);
  const cache = new Map();
  for (const row of cachedRows) {
    if (Array.isArray(row.vector) && row.vector.length) cache.set(row.textHash, row);
  }
  const entries = lines.map((line, index) => ({
    line,
    index,
    textHash: textHash(line),
  }));
  const missing = entries.filter((entry) => !cache.has(entry.textHash));

  try {
    const vectors = await callEmbeddings(
      config,
      [String(query), ...missing.map((entry) => entry.line)],
      { timeoutMs: config.timeoutMs, batchSize: config.batchSize },
    );
    const queryVector = vectors[0];
    if (!Array.isArray(queryVector) || queryVector.length === 0) throw new Error('查询向量为空');
    for (let i = 0; i < missing.length; i += 1) {
      const vector = vectors[i + 1];
      if (!Array.isArray(vector) || vector.length !== queryVector.length) {
        throw new Error('向量维度不一致');
      }
      const entry = missing[i];
      store.upsertMemoryVector({
        scope,
        textHash: entry.textHash,
        provider: providerKey,
        model: config.model,
        text: entry.line,
        vector,
      });
      cache.set(entry.textHash, { vector, dimension: vector.length, text: entry.line });
    }

    const matched = [];
    for (const entry of entries) {
      const row = cache.get(entry.textHash);
      if (!row) continue;
      const similarity = cosineSimilarity(queryVector, row.vector);
      const recency = lines.length > 1 ? entry.index / (lines.length - 1) : 0;
      matched.push({
        line: entry.line,
        index: entry.index,
        similarity,
        score: similarity + recency * 0.05,
      });
    }
    matched.sort((a, b) => b.score - a.score || b.index - a.index);
    const picked = matched
      .filter((item) => item.similarity >= config.minScore)
      .slice(0, safeLimit);
    if (picked.length === 0) {
      return {
        ...keywordResult,
        mode: 'bge-m3',
        providerId: config.mode,
        model: config.model,
        dimension: queryVector.length,
        cache: { reused: entries.length - missing.length, embedded: missing.length },
        reason: '向量相似度不足，已回退关键词检索',
      };
    }
    return {
      lines: picked.map((item) => item.line),
      mode: 'bge-m3',
      fallback: false,
      providerId: config.mode,
      model: config.model,
      dimension: queryVector.length,
      matched: picked.map((item) => ({
        line: item.line,
        index: item.index,
        score: Number(item.score.toFixed(4)),
        similarity: Number(item.similarity.toFixed(4)),
      })),
      cache: { reused: entries.length - missing.length, embedded: missing.length },
      error: null,
      reason: null,
    };
  } catch (error) {
    return {
      ...keywordResult,
      mode: 'bge-m3',
      providerId: config.mode,
      model: config.model,
      error: error instanceof Error ? error.message : String(error),
      reason: '向量检索失败，已回退关键词检索',
    };
  }
}
