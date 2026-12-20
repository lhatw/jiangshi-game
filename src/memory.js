import fs from 'node:fs';
import path from 'node:path';
import { textTokens, truncate } from './util.js';

export function ensureMemoryFile(file, title) {
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `# ${title} 的记忆\n\n`, 'utf8');
  }
}

export function readMemory(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

export function appendMemoryLine(file, line) {
  fs.appendFileSync(file, `${line}\n`, 'utf8');
}

export function memoryLines(memoryText) {
  return memoryText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

export function retrieveMemory(memoryText, query, limit = 4) {
  const lines = memoryLines(memoryText);
  if (lines.length === 0) return [];
  const qTokens = new Set(textTokens(query));
  if (qTokens.size === 0) return lines.slice(-limit);
  const scored = lines.map((line, index) => {
    const tokens = textTokens(line);
    let score = 0;
    for (const token of tokens) if (qTokens.has(token)) score += 1;
    // 近因加权：越靠后的记忆越重要。
    score += (index / Math.max(1, lines.length)) * 0.35;
    return { line, score, index };
  });
  scored.sort((a, b) => b.score - a.score || b.index - a.index);
  const picked = scored.filter((item) => item.score > 0).slice(0, limit);
  return (picked.length ? picked : scored.slice(0, limit)).map((item) => item.line);
}

export function recentMemory(memoryText, limit = 8) {
  return memoryLines(memoryText).slice(-limit);
}

export function summarizeForMemory(text, max = 180) {
  return truncate(text, max);
}
