// SPDX-License-Identifier: GPL-3.0-only
// Adapted from zfdang/hongguo-open-player, account.js.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readJson, writeJson } = require('./storage');

function safeMessage(error) {
  const text = String(error?.message ?? error ?? '').replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').trimEnd();
  if (/^http:\/\/127\.0\.0\.1:\d{1,5}\/[a-f0-9]{32}\/$/.test(text)) return text;
  // 直接丢弃整条含凭据的消息，避免遗漏引号、分号或多行值。
  if (/cookie|sessionid|sid_tt|sid_guard|uid_tt|csrf|d_ticket|authorization|token\s*["']?\s*[:=]|x-(?:gorgon|argus|ladon|medusa|helios|ss-stub)/i.test(text)) {
    return '[敏感信息已隐藏]';
  }
  return text.replace(/https?(?::|%3a)(?:\/|\\\/|%2f){2}\S+/gi, '[url]').slice(0, 500);
}

class CookieJar {
  constructor(now = Date.now) {
    this.now = now;
    this.map = new Map();
  }

  absorb(headers) {
    for (const header of [headers].flat()) {
      if (typeof header !== 'string') continue;
      // 兼容没有 getSetCookie() 的 Headers。Expires 日期本身也含逗号。
      for (const raw of header.split(/,(?=\s*[^,;\s=]+=)/)) {
        const [pair, ...attrs] = raw.split(';');
        const eq = pair.indexOf('=');
        if (eq <= 0) continue;
        const name = pair.slice(0, eq).trim();
        const value = pair.slice(eq + 1).trim();
        let expiresAt = 0;
        for (const attr of attrs) {
          const [key, val] = attr.trim().split('=');
          if (/^max-age$/i.test(key) && /^-?\d+$/.test(val)) {
            expiresAt = Number(val) <= 0 ? -1 : this.now() + Number(val) * 1000;
            break;
          }
          if (/^expires$/i.test(key) && Number.isFinite(Date.parse(val))) expiresAt = Date.parse(val) || -1;
        }
        if (!value || (expiresAt && expiresAt <= this.now())) this.map.delete(name);
        else this.map.set(name, { value, expiresAt });
      }
    }
  }

  prune() {
    for (const [name, entry] of this.map) {
      if (entry.expiresAt && entry.expiresAt <= this.now()) this.map.delete(name);
    }
  }

  get(name) {
    this.prune();
    return this.map.get(name)?.value || '';
  }

  hasSession() { return Boolean(this.get('sessionid') || this.get('sessionid_ss')); }

  cookieString() {
    this.prune();
    return [...this.map].map(([key, entry]) => key + '=' + entry.value).join('; ');
  }

  snapshot() {
    this.prune();
    return Object.fromEntries([...this.map].map(([key, entry]) => [key, entry.value]));
  }

  expirations() {
    this.prune();
    return Object.fromEntries([...this.map].map(([key, entry]) => [key, entry.expiresAt]));
  }

  restore(cookies, expires = {}) {
    this.map.clear();
    for (const [key, value] of Object.entries(cookies || {})) {
      if (typeof value === 'string' && value) this.map.set(key, { value, expiresAt: Number(expires[key]) || 0 });
    }
    this.prune();
  }

  sessionExpiresAt() {
    const guard = this.get('sid_guard');
    const session = this.map.get('sessionid') || this.map.get('sessionid_ss');
    const expiry = session?.expiresAt || 0;
    try {
      const [, issued, age] = decodeURIComponent(guard).split('|').map(Number);
      const end = (issued + age) * 1000;
      if (issued > 0 && age > 0 && Number.isSafeInteger(end)) return expiry ? Math.min(end, expiry) : end;
    } catch { /* 损坏的 sid_guard 不影响 Max-Age。 */ }
    return expiry;
  }
}

function createCredentialStore(stateDir) {
  const file = path.join(stateDir, 'session.json');
  return {
    load: () => readJson(file),
    save: payload => writeJson(file, payload),
    remove: () => fs.rmSync(file, { force: true }),
  };
}

module.exports = { CookieJar, createCredentialStore, safeMessage };
