'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function readJson(file) {
  const raw = readText(file);
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    // Node 的 JSON 解析错误可能包含原文片段。
    throw new Error(path.basename(file) + ' 格式损坏，请检查文件');
  }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function atomicWrite(file, text, beforeRename) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + '.' + randomUUID() + '.tmp';
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, text);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    for (let attempt = 0; ; attempt++) {
      beforeRename?.();
      try {
        fs.renameSync(tmp, file);
        return;
      } catch (error) {
        if (attempt >= 6 || !['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
        await sleep(20 * 2 ** attempt);
      }
    }
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function writeJson(file, value) {
  return atomicWrite(file, JSON.stringify(value, null, 2) + '\n');
}

module.exports = { readText, readJson, atomicWrite, writeJson, sleep };
