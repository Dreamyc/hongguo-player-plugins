'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');

const resourcesPath = process.resourcesPath || path.resolve(__dirname, '..');
const pluginsRoot = path.join(resourcesPath, 'plugins');

// 统一放行本机回环 (127.0.0.1) 插件所需的 CSP frame-src 与 connect-src
let cspRegistered = false;
app.on('browser-window-created', (_event, win) => {
  if (cspRegistered) return;
  cspRegistered = true;
  try {
    win.webContents.session.webRequest.onHeadersReceived(
      { urls: ['http://127.0.0.1:*/*'] },
      (details, callback) => {
        const headers = { ...(details.responseHeaders || {}) };
        for (const key of Object.keys(headers)) {
          if (key.toLowerCase() === 'content-security-policy') {
            headers[key] = headers[key].map(val => {
              let next = val;
              if (!/\bframe-src\b/i.test(next)) {
                next = next.replace(/frame-ancestors/i, 'frame-src http://127.0.0.1:*; frame-ancestors');
              }
              next = next.replace(/connect-src\s+([^;]+)/i, (_m, sources) => {
                if (sources.includes('http://127.0.0.1:*')) return `connect-src ${sources}`;
                return `connect-src ${sources.trim()} http://127.0.0.1:*`;
              });
              return next;
            });
          }
        }
        callback({ responseHeaders: headers });
      }
    );
  } catch (_) {}
});

// 自动扫描并加载 resources/plugins/*/plugin-loader.js
if (fs.existsSync(pluginsRoot)) {
  for (const entry of fs.readdirSync(pluginsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const pluginDir = path.join(pluginsRoot, entry.name);
    const loaderFile = path.join(pluginDir, 'plugin-loader.js');
    if (!fs.existsSync(loaderFile)) continue;
    try {
      const plugin = require(loaderFile);
      if (plugin && typeof plugin.register === 'function') {
        plugin.register({ app, resourcesPath, pluginDir });
      }
    } catch (error) {
      console.error(`[PluginLoader] 加载插件 ${entry.name} 失败:`, error);
    }
  }
}

// 启动官方原版 app.orig.asar（不修改原版任何文件）
const asarMain = path.join(resourcesPath, 'app.orig.asar', 'src', 'electron', 'main.js');
require(asarMain);
