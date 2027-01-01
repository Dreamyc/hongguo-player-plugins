'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { randomBytes } = require('node:crypto');
const { createHongguoApi } = require('./hongguo-api');
const { safeMessage } = require('./session');
const { readJson, writeJson, readText, atomicWrite } = require('./storage');
const { readUserData } = require('./user-data');
const { runSync } = require('./sync-engine');

const UI_HTML_PATH = path.join(__dirname, 'ui', 'index.html');
const DEFAULT_CONFIG = Object.freeze({
  autoSync: false,
  syncOnExit: true,
  watchMode: 'pull',
  interval: 300,
  debounce: 2,
});

function normalizeConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const watchMode = input.watchMode === 'sync' ? 'sync' : 'pull';
  const interval = Number(input.interval);
  const debounce = Number(input.debounce);
  return {
    autoSync: Boolean(input.autoSync),
    syncOnExit: input.syncOnExit === undefined ? true : Boolean(input.syncOnExit),
    watchMode,
    interval: Number.isFinite(interval) && interval >= 30 && interval <= 86400 ? Math.round(interval) : 300,
    debounce: Number.isFinite(debounce) && debounce >= 1 && debounce <= 60 ? Math.round(debounce) : 2,
  };
}

function readBody(req, maxBytes = 65536) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        reject(new Error('请求体过大'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try { resolve(JSON.parse(text)); }
      catch { reject(new Error('无效的 JSON 请求体')); }
    });
    req.on('error', reject);
  });
}

async function startUiServer({
  stateDir,
  dataFile,
  port = 0,
  host = '127.0.0.1',
  embedToken = '',
  fetch: fetchImpl,
} = {}) {
  const token = embedToken || randomBytes(16).toString('hex');
  const configFile = path.join(stateDir, 'ui_config.json');
  let config = normalizeConfig(readJson(configFile));
  const logs = [];
  let lastResult = null;
  let syncing = false;
  let watchHandle = null;
  let closed = false;
  let smsApi = null;

  const pushLog = (message, level = 'info') => {
    logs.unshift({ at: Date.now(), level, message: safeMessage(message) });
    if (logs.length > 30) logs.length = 30;
  };

  const makeApi = ({ dryRun = false, readOnly = false } = {}) => createHongguoApi({
    stateDir,
    dryRun,
    readOnly,
    fetch: fetchImpl,
    warn: msg => pushLog(msg, 'warn'),
  });

  function getLocalSummary() {
    let favoritesCount = 0;
    let historyCount = 0;
    let exists = false;
    try {
      const { data, raw } = readUserData(dataFile);
      exists = raw !== null;
      favoritesCount = Object.keys(data.favorites || {}).length;
      historyCount = Object.keys(data.history || {}).length;
    } catch (error) {
      pushLog(error.message || '读取本地数据失败', 'error');
    }
    return {
      dataFile,
      exists,
      hasBackup: fs.existsSync(dataFile + '.sync.bak'),
      favoritesCount,
      historyCount,
    };
  }

  function buildState() {
    const api = makeApi({ readOnly: true });
    return {
      account: api.status(),
      local: getLocalSummary(),
      config,
      watchRunning: Boolean(watchHandle),
      lastResult,
      logs: logs.slice(0, 20),
    };
  }

  function stopBackgroundWatch() {
    if (!watchHandle) return;
    watchHandle.stop();
    watchHandle = null;
    pushLog('已停止后台自动同步');
  }

  function startBackgroundWatch() {
    stopBackgroundWatch();
    const status = makeApi({ readOnly: true }).status();
    if (!config.autoSync || !status.logged_in || status.expired || closed) return;

    const mode = config.watchMode === 'sync' ? 'sync' : 'pull';
    const controller = new AbortController();
    let timer = null;
    let debounceTimer = null;
    let watcher = null;
    let lastRaw = null;
    let stopped = false;

    const runTick = async () => {
      if (stopped || syncing) return;
      syncing = true;
      try {
        const api = makeApi({ readOnly: mode === 'pull' });
        const result = await runSync({ api, stateDir, dataFile, mode, dryRun: false, signal: controller.signal });
        lastRaw = result.raw;
        lastResult = { ...result, at: Date.now() };
        const changed = result.written
          || Object.values(result.plan?.cloud || {}).some(list => list.length > 0);
        if (changed) pushLog(`自动同步(${mode})已完成`);
      } catch (error) {
        if (!stopped) {
          pushLog('自动同步异常：' + safeMessage(error), 'error');
          if (error?.writeFailed) stopBackgroundWatch();
        }
      } finally {
        syncing = false;
      }
    };

    if (mode === 'sync') {
      try {
        const dir = path.dirname(dataFile);
        if (fs.existsSync(dir)) {
          watcher = fs.watch(dir, (_event, name) => {
            if (stopped) return;
            if (name && name.toLowerCase() !== path.basename(dataFile).toLowerCase()) return;
            clearTimeout(debounceTimer);
            debounceTimer = setTimeout(() => {
              if (stopped) return;
              try {
                if (readText(dataFile) !== lastRaw) runTick();
              } catch (_) {}
            }, config.debounce * 1000);
          });
          watcher.on('error', () => {});
        }
      } catch (_) {}
    }

    timer = setInterval(runTick, config.interval * 1000);
    watchHandle = {
      stop() {
        stopped = true;
        controller.abort();
        clearInterval(timer);
        clearTimeout(debounceTimer);
        watcher?.close();
      },
    };
    pushLog(`已开启后台自动同步（${mode === 'sync' ? '双向' : '仅拉取'}，每 ${config.interval} 秒）`);
    runTick();
  }

  function sendJson(res, statusCode, body) {
    res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  }

  function isAuthorized(req, parsedUrl) {
    const headerToken = req.headers['x-sync-token'];
    const queryToken = parsedUrl.searchParams.get('token');
    return headerToken === token || queryToken === token;
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; frame-ancestors 'self' http://127.0.0.1:* http://localhost:*"
    );

    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = parsedUrl.pathname;

    if (!isAuthorized(req, parsedUrl)) {
      return sendJson(res, 403, { error: '未授权的本地访问' });
    }

    try {
      if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        const html = fs.readFileSync(UI_HTML_PATH, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      }

      if (req.method === 'GET' && pathname === '/api/state') {
        return sendJson(res, 200, buildState());
      }

      if (req.method === 'POST' && pathname === '/api/login/start') {
        const api = makeApi();
        const qr = await api.startQrLogin();
        pushLog('已生成红果登录二维码');
        return sendJson(res, 200, qr);
      }

      if (req.method === 'GET' && pathname === '/api/login/poll') {
        const qrToken = parsedUrl.searchParams.get('qr_token') || '';
        if (!qrToken) return sendJson(res, 400, { error: '缺少登录参数' });
        const api = makeApi();
        const result = await api.pollQrLogin(qrToken);
        if (result.status === 'confirmed') {
          pushLog('登录成功：' + (result.user?.name || '红果用户'));
          if (config.autoSync) startBackgroundWatch();
        }
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/login/sms/send') {
        const body = await readBody(req);
        smsApi ||= makeApi();
        const result = await smsApi.sendSmsCode(body.mobile);
        pushLog('已发送短信验证码至 ' + result.mobile);
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/login/sms/verify') {
        const body = await readBody(req);
        if (!smsApi) return sendJson(res, 400, { error: '请先获取验证码' });
        const result = await smsApi.verifySmsCode(body.code);
        smsApi = null;
        pushLog('短信登录成功：' + (result.user?.name || '红果用户'));
        if (config.autoSync) startBackgroundWatch();
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/logout') {
        stopBackgroundWatch();
        makeApi().logout();
        pushLog('已退出红果账号');
        return sendJson(res, 200, buildState());
      }

      if (req.method === 'POST' && pathname === '/api/sync') {
        if (syncing) return sendJson(res, 409, { error: '当前已有同步任务正在执行，请稍候' });
        const body = await readBody(req);
        const mode = ['pull', 'push', 'sync'].includes(body.mode) ? body.mode : 'pull';
        const dryRun = Boolean(body.dryRun);
        syncing = true;
        try {
          const api = makeApi({ dryRun, readOnly: dryRun || mode === 'pull' });
          const result = await runSync({ api, stateDir, dataFile, mode, dryRun });
          lastResult = { ...result, at: Date.now() };
          pushLog((dryRun ? '预演' : '执行') + ` ${mode} 完成`);
          return sendJson(res, 200, lastResult);
        } finally {
          syncing = false;
        }
      }

      if (req.method === 'POST' && pathname === '/api/config') {
        const body = await readBody(req);
        config = normalizeConfig({ ...config, ...body });
        await writeJson(configFile, config);
        if (config.autoSync) startBackgroundWatch();
        else stopBackgroundWatch();
        return sendJson(res, 200, buildState());
      }

      if (req.method === 'POST' && pathname === '/api/restore-backup') {
        const backupFile = dataFile + '.sync.bak';
        const backupRaw = readText(backupFile);
        if (backupRaw === null) return sendJson(res, 404, { error: '未找到同步前备份文件' });
        await atomicWrite(dataFile, backupRaw);
        pushLog('已从同步前备份恢复 user_data.json');
        return sendJson(res, 200, buildState());
      }

      return sendJson(res, 404, { error: '接口不存在' });
    } catch (error) {
      const msg = safeMessage(error);
      pushLog(msg, 'error');
      return sendJson(res, 500, { error: msg });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });

  const actualPort = server.address().port;
  const baseUrl = `http://${host}:${actualPort}`;
  const url = `${baseUrl}/?token=${encodeURIComponent(token)}`;

  if (config.autoSync) startBackgroundWatch();

  function close() {
    if (closed) return Promise.resolve();
    closed = true;
    stopBackgroundWatch();
    return new Promise(resolve => server.close(() => resolve()));
  }

  return { server, port: actualPort, host, token, baseUrl, url, close };
}

module.exports = { startUiServer, normalizeConfig, DEFAULT_CONFIG };
