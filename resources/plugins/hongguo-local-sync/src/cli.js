#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHongguoApi } = require('./hongguo-api');
const { safeMessage } = require('./session');
const { readText } = require('./storage');
const { readUserData, resolveDataFile } = require('./user-data');
const { runSync } = require('./sync-engine');
const { startLoginServer, openBrowser } = require('./login-server');
const { startUiServer } = require('./ui-server');

const HELP = `红果本地同步工具 · Node.js 20+
用法  node src/cli.js <命令> [选项]

  login [--no-open]          打开本地扫码页，--no-open 只打印网址
  status                     查看本地登录状态、文件路径和记录数量
  logout                     清除本地登录凭据
  pull [--dry-run]           只读云端，合并到播放器
  push [--dry-run]           将相对快照的本地变更写入云端
  sync [--dry-run]           双向合并，可取消收藏
  watch [--mode pull|sync] [--interval 秒] [--debounce 秒]
                             定时同步，默认 pull、300 秒、防抖 2 秒
  serve [--port 端口] [--open] [--parent-stdin]
                             启动 Apple 风格本地 Web 前端服务（供播放器内嵌或浏览器访问）
  help / --help              查看帮助

文件选项  --data-file <路径> 指定 user_data.json
          --state-dir <目录> 指定设备、会话和快照目录
预演选项  --dry-run 只显示计划，不写磁盘或云端`;

function parseArgs(argv) {
  if (!argv.length || argv.includes('--help') || argv[0] === 'help') return { command: 'help' };
  const [command, ...args] = argv;
  if (!['login', 'status', 'logout', 'pull', 'push', 'sync', 'watch', 'serve'].includes(command)) {
    throw new Error('未知命令，请运行 help');
  }
  const options = {
    command, stateDir: path.resolve(__dirname, '../.state'), dryRun: false, open: command === 'login',
    mode: command === 'watch' ? 'pull' : command, interval: 300, debounce: 2,
    port: 0, embedToken: '', parentStdin: false, delayMs: 0,
  };
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (key === '--no-open' && command === 'login') { options.open = false; continue; }
    if (key === '--open' && command === 'serve') { options.open = true; continue; }
    if (key === '--parent-stdin' && command === 'serve') { options.parentStdin = true; continue; }
    if (key === '--dry-run' && ['pull', 'push', 'sync'].includes(command)) { options.dryRun = true; continue; }
    const value = args[++i];
    if (!value?.trim() || value.startsWith('--')) throw new Error('缺少选项值或选项不受支持，请运行 help');
    if (key === '--data-file') options.dataFile = path.resolve(value);
    else if (key === '--state-dir') options.stateDir = path.resolve(value);
    else if (command === 'serve' && key === '--port') {
      const port = Number(value);
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('端口号无效');
      options.port = port;
    } else if (command === 'serve' && key === '--embed-token') options.embedToken = value.trim();
    else if (['pull', 'push', 'sync'].includes(command) && key === '--delay') {
      const ms = Number(value);
      if (!Number.isFinite(ms) || ms < 0 || ms > 60000) throw new Error('延迟参数超出范围 (0-60000ms)');
      options.delayMs = Math.round(ms);
    }
    else if (command === 'watch' && key === '--mode' && ['pull', 'sync'].includes(value)) options.mode = value;
    else if (command === 'watch' && ['--interval', '--debounce'].includes(key)) {
      const seconds = Number(value);
      if (!Number.isFinite(seconds) || seconds < (key === '--debounce' ? 0 : 1) || seconds > 2147483) {
        throw new Error('时间参数超出范围，轮询间隔至少 1 秒，防抖时间不能为负');
      }
      options[key.slice(2)] = seconds;
    } else throw new Error('选项或参数不受支持，请运行 help');
  }
  return options;
}

function printPlan({ mode, plan, dryRun }, log) {
  log((dryRun ? '预演 ' : '已完成 ') + mode);
  for (const [side, group] of Object.entries(plan)) {
    const names = { addFavorites: '新增收藏', removeFavorites: '取消收藏', updateFavorites: '更新收藏资料', history: '更新进度' };
    log((side === 'local' ? '本地  ' : '云端  ') +
      Object.entries(group).map(([key, list]) => names[key] + ' ' + list.length).join('，'));
    if (dryRun) for (const [key, list] of Object.entries(group)) {
      for (const id of list) log('  ' + names[key] + '  ' + id);
    }
  }
}

// 监听父目录，播放器用 rename 替换文件后仍能收到事件。轮询和文件事件串行执行。
async function watch(options, log, signal) {
  const { dataFile, mode, interval, debounce } = options;
  const controller = new AbortController();
  let lastRaw, watching, timer, polling, running = false, queued = false, stopped = false;
  let resolveDone, rejectDone, failure;
  const done = new Promise((resolve, reject) => { resolveDone = resolve; rejectDone = reject; });

  function stop(error) {
    stopped = true;
    controller.abort();
    failure ||= error;
    clearTimeout(timer);
    clearInterval(polling);
    watching?.close();
    if (!running) failure ? rejectDone(failure) : resolveDone();
  }

  function changed() {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        if (readText(dataFile) !== lastRaw) tick();
      } catch (error) { stop(error); }
    }, debounce * 1000);
  }

  async function tick() {
    if (stopped) return;
    if (running) { queued = true; return; }
    running = true;
    try {
      const result = await runSync({ ...options, signal: controller.signal });
      lastRaw = result.raw;
      printPlan(result, log);
      if (mode === 'sync' && !watching && !stopped) {
        watching = fs.watch(path.dirname(dataFile), (_event, name) => {
          if (!name || name.toLowerCase() === path.basename(dataFile).toLowerCase()) changed();
        });
        watching.on('error', stop);
        changed();
      }
    } catch (error) {
      if (stopped && error === controller.signal.reason) return;
      if (error.writeFailed || lastRaw === undefined) stop(error);
      else log('本轮同步已停止。' + safeMessage(error));
    } finally {
      running = false;
      if (stopped) stop();
      else if (queued) { queued = false; changed(); }
    }
  }

  const onStop = () => stop();
  if (signal?.aborted) return;
  signal?.addEventListener('abort', onStop, { once: true });
  process.once('SIGINT', onStop);
  process.once('SIGTERM', onStop);
  log('开始监听，按 Ctrl+C 停止');
  polling = setInterval(tick, interval * 1000);
  tick();
  try { await done; }
  finally {
    process.off('SIGINT', onStop);
    process.off('SIGTERM', onStop);
    signal?.removeEventListener('abort', onStop);
  }
}

async function main(argv = process.argv.slice(2), { output = console.log, fetch, signal } = {}) {
  const log = message => output(safeMessage(message));
  const options = parseArgs(argv);
  if (options.command === 'help') return HELP.split('\n').forEach(log);
  const { command, stateDir, dryRun, mode } = options;
  const dataFile = resolveDataFile(options);
  if (['session.json', 'device.json', 'sync_state.json'].some(name =>
    path.join(stateDir, name).toLowerCase() === dataFile.toLowerCase())) {
    throw new Error('播放器文件与状态文件不能使用同一路径');
  }
  const api = createHongguoApi({ stateDir, dryRun, readOnly: dryRun || mode === 'pull', fetch, warn: log });
  switch (command) {
    case 'login': {
      const server = await startLoginServer(api);
      log('请在本机浏览器打开以下地址，并用红果短剧 App 扫码');
      log(server.url);
      if (options.open) openBrowser(server.url, () => log('请手动打开上方地址'));
      const result = await server.done;
      if (result.status !== 'confirmed') throw new Error(safeMessage(result.message || '登录已结束'));
      log('登录成功，' + result.name);
      break;
    }
    case 'logout':
      api.logout();
      log('已清除本地登录凭据');
      break;
    case 'status': {
      const status = api.status();
      const { data, raw } = readUserData(dataFile);
      log('登录状态  ' + (status.expired ? '已过期' : status.logged_in ? '已登录 ' + (status.user?.name || '') : '未登录'));
      log('过期时间  ' + (status.expires_at ? new Date(status.expires_at).toLocaleString('zh-CN') : '未知'));
      log('播放器文件  ' + dataFile + (raw === null ? '（尚不存在）' : ''));
      log('本地收藏 ' + Object.keys(data.favorites || {}).length + ' 条，观看历史 ' + Object.keys(data.history || {}).length + ' 条');
      break;
    }
    case 'watch':
      return watch({ ...options, api, dataFile }, log, signal);
    case 'serve': {
      const ui = await startUiServer({
        stateDir,
        dataFile,
        port: options.port,
        embedToken: options.embedToken,
        fetch,
      });
      output(JSON.stringify({ ready: true, port: ui.port, url: ui.url, token: ui.token }));
      if (options.open) openBrowser(ui.url, () => {});
      await new Promise(resolve => {
        const shutdown = () => { ui.close().finally(resolve); };
        if (signal?.aborted) return shutdown();
        signal?.addEventListener('abort', shutdown, { once: true });
        process.once('SIGINT', shutdown);
        process.once('SIGTERM', shutdown);
        if (options.parentStdin) {
          process.stdin.resume();
          process.stdin.once('end', shutdown);
          process.stdin.once('close', shutdown);
        }
      });
      return;
    }
    default:
      if (options.delayMs > 0) await new Promise(resolve => setTimeout(resolve, options.delayMs));
      printPlan(await runSync({ ...options, dataFile, api }), log);
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(safeMessage('执行失败。' + safeMessage(error)));
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, main, watch };
