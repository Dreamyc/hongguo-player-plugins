'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readText, atomicWrite } = require('./storage');
const { parseApiJson } = require('./protocol');

function resolveDataFile({
  dataFile, env = process.env, platform = process.platform, home = os.homedir(), exists = fs.existsSync,
} = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const explicit = dataFile || env.HONGGUO_USER_DATA ||
    (env.HONGGUO_DATA_DIR && p.join(env.HONGGUO_DATA_DIR, 'user_data.json'));
  if (explicit) return p.resolve(explicit);
  const root = platform === 'win32' ? env.APPDATA || p.join(home, 'AppData', 'Roaming')
    : platform === 'darwin' ? p.join(home, 'Library', 'Application Support') : p.join(home, '.config');
  const names = ['hongguo-open-player'];
  if (platform === 'win32') names.push('红果开源播放器');
  const files = names.map(name => p.join(root, name, 'data', 'user_data.json'));
  return files.find(file => exists(file)) || files[0];
}

function isMap(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateCollections(data) {
  if (!isMap(data)) throw new Error('本地数据格式异常，已停止同步');
  for (const key of ['favorites', 'history']) {
    if (!Object.hasOwn(data, key)) continue;
    if (!isMap(data[key]) || Object.entries(data[key]).some(([id, item]) =>
      !/^\d+$/.test(id) || !isMap(item) || (item.series_id != null && String(item.series_id) !== id))) {
      throw new Error(key + ' 数据格式异常，已停止同步');
    }
  }
}

function readUserData(file) {
  const raw = readText(file);
  if (raw === null) return { raw, data: { favorites: {}, history: {}, searchHistory: [], preferences: {} } };
  let data;
  try {
    data = parseApiJson(raw.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('播放器数据不是有效 JSON，已停止同步');
  }
  validateCollections(data);
  return { raw, data };
}

// 在已验证的 JSON 中定位顶层对象，只替换两个集合的值。保留偏好、搜索历史及
// 未知字段的原始文本，包括空白、转义、超出 Number 精度的数字和嵌套的同名键。
function renderCollections(raw, data) {
  if (raw === null) return JSON.stringify(data, null, 2) + '\n';
  const fields = new Set(['history', 'favorites']);
  const tokens = /"(?:[^"\\]|\\.)*"|[{}[\]]/g;
  let key, start, end, depth = 0, from = 0, result = '';
  for (const match of raw.matchAll(tokens)) {
    const token = match[0];
    if (token.startsWith('"')) {
      if (depth === 1) key = JSON.parse(token);
    } else if (token === '{' || token === '[') {
      if (depth++ === 1) start = match.index;
    } else {
      depth--;
      if (depth === 1 && fields.has(key)) {
        result += raw.slice(from, start) + JSON.stringify(data[key], null, 2);
        from = match.index + 1;
        fields.delete(key);
      }
      if (!depth) end = match.index;
    }
  }
  result += raw.slice(from, end);
  let comma = raw.slice(raw.indexOf('{') + 1, end).trim() ? ',' : '';
  for (const name of fields) {
    result += comma + '\n  "' + name + '": ' + JSON.stringify(data[name], null, 2);
    comma = ',';
  }
  return result + raw.slice(end);
}

function checkUnchanged(file, raw) {
  if (readText(file) !== raw) throw new Error('播放器数据在同步期间发生变化，已停止覆盖，请重新同步');
}

async function writeUserData(file, original, data) {
  const next = renderCollections(original.raw, data);
  const check = () => checkUnchanged(file, original.raw);
  check();
  if (original.raw !== null) await atomicWrite(file + '.sync.bak', original.raw, check);
  await atomicWrite(file, next, check);
  return next;
}

module.exports = { resolveDataFile, readUserData, writeUserData, validateCollections, checkUnchanged };
