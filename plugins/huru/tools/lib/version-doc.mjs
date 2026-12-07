// 版本文档：每次拉取 / 推送在本地存一份完整快照。
//
// 文件形如：
//   ---
//   robot: 10303
//   scene: 门店信息查询
//   sceneId: 123456
//   time: 2026-12-05T19:40:12+08:00
//   kind: push
//   note: 重排步骤 2
//   empty: 对话原则、表达约束
//   ---
//
//   ## 场景名称
//   门店信息查询
//
//   ## 处理流程
//   ...
//
// 空字段不写小节，只在 empty 里列名字。

import fs from 'node:fs';
import path from 'node:path';

const SECTION_RE = /^## (.+?)\s*$/;
// 字段正文里可能有和字段小节重名的标题（比如场景知识里写「## 完成条件」）。
// 写文件时给这种行的 ## 后面加一个零宽空格，读文件时去掉：这样正文不会被当成新小节，
// 推回去时也原样还原。只转义会重名的行；### 和不重名的 ## 标题原样写。
const ESCAPE = String.fromCharCode(0x200b);

function escapeHeadings(text, labels) {
  if (!labels || !labels.size) return String(text);
  return String(text).replace(/^## (.+?)\s*$/gm, (line, label) => (labels.has(String(label).trim()) ? line.replace(/^##/, `##${ESCAPE}`) : line));
}

const unescapeHeadings = (text) => String(text).replace(new RegExp(`^##${ESCAPE}`, 'gm'), '##');

function pad(n) {
  return String(n).padStart(2, '0');
}

/** 文件名用的本地时间：20261205_194012 */
export function stamp(date) {
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

/** 元信息用的带时区时间：2026-12-05T19:40:12+08:00 */
export function isoLocal(date) {
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const hours = pad(Math.floor(Math.abs(offset) / 60));
  const minutes = pad(Math.abs(offset) % 60);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${hours}:${minutes}`;
}

/** Windows 文件名里不能出现的字符换成下划线。 */
export function sanitizeSegment(text) {
  const cleaned = String(text === null || text === undefined ? '' : text)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/^\.+$/, '_')
    .trim();
  return cleaned || '未命名';
}

export function versionDir(home, robotId, sceneName) {
  return path.join(home, sanitizeSegment(robotId || 'unknown'), sanitizeSegment(sceneName || '未命名场景'));
}

/**
 * @param fields [{ label, text }]，顺序就是写入顺序
 * @param labels 字段名集合（可省）。给了之后，正文里和字段小节重名的 ## 标题会被转义。
 * @param only 只含这些字段时（按字段拉取），在元信息里记一行 `fields:`，方便辨认这一版不是全量。
 */
export function buildDoc({ robot, scene, sceneId, time, kind, note, fields, labels, only }) {
  const list = Array.isArray(fields) ? fields : [];
  const known = labels ? new Set(labels) : null;
  const empty = list.filter((item) => !String(item.text || '').trim()).map((item) => item.label);
  const lines = [
    '---',
    `robot: ${robot === null || robot === undefined ? '' : robot}`,
    `scene: ${scene === null || scene === undefined ? '' : scene}`,
    `sceneId: ${sceneId === null || sceneId === undefined ? '' : sceneId}`,
    `time: ${time || ''}`,
    `kind: ${kind || ''}`,
    `note: ${note || ''}`,
    ...(Array.isArray(only) && only.length ? [`fields: ${only.join('、')}`] : []),
    `empty: ${empty.join('、')}`,
    '---',
    '',
  ];
  for (const item of list) {
    const text = escapeHeadings(unescapeHeadings(String(item.text === null || item.text === undefined ? '' : item.text).replace(/\s+$/, '')), known);
    if (!text) continue;
    lines.push(`## ${item.label}`, '', text, '');
  }
  return `${lines.join('\n').replace(/\n+$/, '')}\n`;
}

export function parseDoc(input, labels) {
  const known = labels ? new Set(labels) : null;
  const lines = String(input === null || input === undefined ? '' : input).replace(/\r\n/g, '\n').split('\n');
  const meta = {};
  let i = 0;
  if (lines[0] === '---') {
    i = 1;
    while (i < lines.length && lines[i] !== '---') {
      const colon = lines[i].indexOf(':');
      if (colon > 0) meta[lines[i].slice(0, colon).trim()] = lines[i].slice(colon + 1).trim();
      i += 1;
    }
    i += 1;
  }

  const fields = {};
  let current = null;
  let buffer = [];
  const flush = () => {
    if (!current) return;
    while (buffer.length && buffer[0].trim() === '') buffer.shift();
    fields[current] = unescapeHeadings(buffer.join('\n').replace(/\s+$/, ''));
  };

  for (; i < lines.length; i += 1) {
    const match = SECTION_RE.exec(lines[i]);
    if (match && (!known || known.has(match[1].trim()))) {
      flush();
      current = match[1].trim();
      buffer = [];
      continue;
    }
    if (current) buffer.push(lines[i]);
  }
  flush();
  return { meta, fields };
}

function listVersions(dir) {
  try {
    return fs
      .readdirSync(dir)
      .filter((name) => name.endsWith('.md'))
      .sort();
  } catch (error) {
    return [];
  }
}

/** 最新一版：{ path, name, fields } 或 null。labels 给定时只把它们当作字段小节标题。 */
export function latestVersion(dir, labels) {
  const names = listVersions(dir);
  if (!names.length) return null;
  const name = names[names.length - 1];
  const file = path.join(dir, name);
  try {
    return { name, path: file, ...parseDoc(fs.readFileSync(file, 'utf8'), labels) };
  } catch (error) {
    return null;
  }
}

/** 写一版，返回文件路径。同一秒重复写入时加序号。 */
export function writeVersion(dir, date, content) {
  fs.mkdirSync(dir, { recursive: true });
  const base = stamp(date);
  let name = `${base}.md`;
  let seq = 2;
  while (fs.existsSync(path.join(dir, name))) {
    // 用下划线接序号：按文件名排序时，_2 排在 .md 之后，最新一版总在最后。
    name = `${base}_${seq}.md`;
    seq += 1;
  }
  const file = path.join(dir, name);
  fs.writeFileSync(file, content, 'utf8');
  return file;
}
