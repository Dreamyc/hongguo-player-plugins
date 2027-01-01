'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs, main, watch } = require('../src/cli');
const { resolveDataFile } = require('../src/user-data');
const { writeJson, readText, readJson, sleep } = require('../src/storage');
const { fixture, response } = require('./helpers');

test('命令参数支持预演、登录、路径、watch 时间并拒绝不安全的组合', () => {
  assert.equal(parseArgs([]).command, 'help');
  assert.equal(parseArgs(['login', '--no-open']).open, false);
  assert.equal(parseArgs(['watch']).mode, 'pull');
  const options = parseArgs(['watch', '--mode', 'sync', '--interval', '60', '--debounce', '0.5']);
  assert.equal(options.mode, 'sync');
  assert.equal(options.interval, 60);
  assert.equal(options.debounce, 0.5);
  for (const command of ['pull', 'push', 'sync']) {
    const parsed = parseArgs([command, '--dry-run', '--data-file', 'a.json', '--state-dir', 'state']);
    assert.equal(parsed.mode, command);
    assert.equal(parsed.dryRun, true);
    assert.equal(parsed.dataFile, path.resolve('a.json'));
    assert.equal(parsed.stateDir, path.resolve('state'));
  }
  for (const args of [['watch', '--mode', 'push'], ['watch', '--interval', '0'], ['watch', '--debounce', '-1'],
    ['watch', '--interval', 'NaN'], ['push', '--data-file'], ['logout', '--dry-run'], ['unknown']]) {
    assert.throws(() => parseArgs(args));
  }
});

test('路径按参数、两个环境变量、Windows 两种名称、macOS 和 Linux 自动探测', () => {
  const env = { HONGGUO_USER_DATA: 'C:\\custom.json', HONGGUO_DATA_DIR: 'C:\\another', APPDATA: 'C:\\roaming' };
  const win = { platform: 'win32', env, exists: () => true };
  assert.equal(resolveDataFile({ ...win, dataFile: 'D:\\cli.json' }), 'D:\\cli.json');
  assert.equal(resolveDataFile(win), env.HONGGUO_USER_DATA);
  delete env.HONGGUO_USER_DATA;
  assert.equal(resolveDataFile(win), 'C:\\another\\user_data.json');
  delete env.HONGGUO_DATA_DIR;
  assert.equal(resolveDataFile(win), 'C:\\roaming\\hongguo-open-player\\data\\user_data.json');
  assert.equal(resolveDataFile({ ...win, exists: name => name.includes('红果') }), 'C:\\roaming\\红果开源播放器\\data\\user_data.json');
  assert.equal(resolveDataFile({ home: '/home/user', platform: 'linux', env: {} }),
    '/home/user/.config/hongguo-open-player/data/user_data.json');
  assert.equal(resolveDataFile({ home: '/Users/user', platform: 'darwin', env: {} }),
    '/Users/user/Library/Application Support/hongguo-open-player/data/user_data.json');
});

test('中文 help / status / logout 离线运行，输出无凭据，不创建空状态目录', async t => {
  const f = fixture(t);
  const out = [];
  let requests = 0;
  const options = { output: line => out.push(line), fetch: () => { requests++; throw new Error(); } };
  const args = ['--state-dir', f.stateDir, '--data-file', f.dataFile];
  await main(['--help'], options);
  assert.match(out.join('\n'), /watch.*--interval/);
  assert.match(out.join('\n'), /--dry-run/);
  await main(['status', ...args], options);
  assert.ok(out.some(line => line.includes('未登录')));
  assert.equal(fs.existsSync(f.stateDir), false);
  await f.loggedIn();
  await writeJson(f.dataFile, { favorites: { 1: {} }, history: { 1: {}, 2: {} } });
  await main(['status', ...args], options);
  assert.ok(out.some(line => line.includes(f.dataFile)));
  assert.ok(out.some(line => line.includes('已登录 小果')));
  assert.ok(out.some(line => line.includes('过期时间')));
  assert.ok(out.some(line => line.includes('本地收藏 1 条，观看历史 2 条')));
  await main(['logout', ...args], options);
  assert.equal(fs.existsSync(f.session), false);
  assert.equal(fs.existsSync(f.device), true);
  assert.doesNotMatch(out.join('\n'), /fake-private|cookie|sessionid/i);
  assert.equal(requests, 0);
});

test('CLI sync --dry-run 经过真实请求构造，设备文件缺失也不注册或落盘', async t => {
  const f = fixture(t);
  await f.loggedIn();
  fs.unlinkSync(f.device);
  await writeJson(f.dataFile, { favorites: { 123456: { series_id: '123456' } }, history: {} });
  const original = readText(f.session);
  const out = [], methods = [];
  await main(['sync', '--dry-run', '--state-dir', f.stateDir, '--data-file', f.dataFile], {
    output: line => out.push(line),
    fetch: async (url, init) => {
      methods.push(init.method);
      const p = new URL(url).pathname;
      if (p === '/reading/user/info/v1/') return response({ data: { biz_user_id: '123', user_name: '小果' } });
      if (p.includes('bookshelf')) return response({ data: { video_shelf_info: [] } });
      if (p.includes('read_progress')) return response({ video_data: [] });
      if (p.includes('read_history')) return response({ data: { data_list: [] } });
      throw new Error('异常请求');
    },
  });
  assert.deepEqual(methods, ['GET', 'GET', 'GET', 'GET']);
  assert.match(out.join('\n'), /预演 sync.*新增收藏 1.*123456/s);
  assert.equal(readText(f.session), original);
  assert.deepEqual(fs.readdirSync(f.stateDir), ['session.json']);
  assert.equal(fs.existsSync(f.dataFile + '.sync.bak'), false);
});

async function until(check) {
  const end = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > end) throw new Error('等待监听事件超时');
    await sleep(20);
  }
}

test('CLI pull 到 sync 全流程，播放器取消收藏并更新进度，回读确认后无剩余变更', async t => {
  const f = fixture(t);
  await f.loggedIn();
  const args = ['--state-dir', f.stateDir, '--data-file', f.dataFile];
  const series = '7034234567890123456', vid = '8045678901234567890';
  let collected = true, position = 1250, timestamp = 1700000000000;
  const requests = [], output = [];
  const runtime = {
    output: line => output.push(line),
    fetch: async (url, init) => {
      const path = new URL(url).pathname;
      requests.push([init.method, path]);
      const item = { series_id: series, series_title: '剧名', series_cover_url: 'a.jpg', episode_cnt: 12 };
      if (path.includes('/user/info/')) return response({ data: { biz_user_id: '123', user_name: '小果' } });
      if (path.includes('/video/info/')) return response({ data: { video_shelf_info: collected ? [item] : [] } });
      if (path.includes('/read_progress/list/')) return response({ video_data: [
        { ...item, vid, vid_index: 3, current_play_time: position, current_total_time: 63000, read_timestamp_ms: timestamp },
      ] });
      const payload = JSON.parse(init.body);
      if (path.includes('/video/update/')) {
        const [row] = payload.update_bookshelf_video_list;
        assert.equal(row.book_id, series);
        collected = row.video_shelf_operate_type === 0;
      } else if (path.includes('/read_progress/upload/')) {
        const [book] = payload.books;
        assert.equal(book.item_id, vid);
        position = book.current_play_time;
        timestamp = book.read_timestamp_ms;
      } else throw new Error('异常调用');
      return response({ code: 0 });
    },
  };
  await main(['pull', ...args], runtime);
  assert.ok(requests.every(([method]) => method === 'GET'));
  const data = readJson(f.dataFile);
  assert.equal(data.history[series].position_sec, 1.25);
  assert.equal(data.favorites[series].series_title, '剧名');
  delete data.favorites[series];
  data.history[series].position_sec = 23.75;
  data.history[series].updated_at += 1000;
  data.searchHistory = ['测试'];
  data.preferences = { playbackRate: 1.5 };
  await writeJson(f.dataFile, data);
  await main(['sync', ...args], runtime);
  assert.equal(collected, false);
  assert.equal(position, 23750);
  assert.deepEqual(requests.slice(-3), [
    ['POST', '/reading/bookapi/bookshelf/video/update/v1/'],
    ['GET', '/reading/bookapi/bookshelf/video/info/v1/'],
    ['POST', '/reading/bookapi/read_progress/upload/v1/'],
  ]);
  await main(['sync', ...args], runtime);
  await main(['sync', '--dry-run', ...args], runtime);
  assert.equal(requests.filter(([method]) => method === 'POST').length, 2);
  assert.ok(output.slice(-2).every(line => !/[1-9]/.test(line)));
  assert.deepEqual(readJson(f.dataFile).preferences, data.preferences);
  assert.deepEqual(readJson(f.dataFile).searchHistory, data.searchHistory);
  assert.doesNotMatch(output.join('\n'), /fake-private|sessionid|https?:|x-medusa/i);
});

test('watch sync 监听父目录，忽略自身写入，连续原子替换只触发一次上传', async t => {
  const f = fixture(t);
  const controller = new AbortController();
  const remote = [{ series_id: '123456', series_title: '短剧', episode_count: 12, cover: 'a.jpg', updated_at: 100 }];
  const writes = [];
  let rounds = 0;
  const api = {
    getFavorites: async () => remote,
    getHistory: async () => [],
    async updateFavorite(id, collect) {
      writes.push([id, collect]);
      remote.push({ ...remote[0], series_id: id });
      return { confirmed: true };
    },
  };
  const task = watch({ ...f, api, mode: 'sync', interval: 120, debounce: 0.1 }, line => {
    if (line.startsWith('已完成')) rounds++;
  }, controller.signal);
  t.after(async () => { controller.abort(); await task; });
  await until(() => rounds >= 1);
  await sleep(250);
  assert.equal(rounds, 1);
  const original = readJson(f.dataFile);
  original.favorites['234567'] = { ...remote[0], series_id: '234567' };
  await writeJson(f.dataFile, original);
  original.preferences.volume = 0.5;
  await writeJson(f.dataFile, original);
  await until(() => rounds >= 2);
  await sleep(250);
  assert.equal(rounds, 2);
  assert.deepEqual(writes, [['234567', true]]);
  assert.equal(readJson(f.dataFile).preferences.volume, 0.5);
});

test('watch pull 定时读取，watch sync 在写入结果不确定时停止', async t => {
  const f = fixture(t);
  const controller = new AbortController();
  let reads = 0;
  const api = {
    getFavorites: async () => { reads++; return []; },
    getHistory: async () => [],
  };
  const tick = watch({ ...f, api, mode: 'pull', interval: 0.1, debounce: 0.01 }, () => {}, controller.signal);
  try { await until(() => reads >= 2); }
  finally { controller.abort(); await tick; }
  let writes = 0;
  await writeJson(f.dataFile, { favorites: { 123456: { series_id: '123456' } }, history: {} });
  api.updateFavorite = async () => { writes++; throw new Error('写入响应丢失'); };
  await assert.rejects(watch({ ...f, api, mode: 'sync', interval: 0.1, debounce: 0.01 }, () => {}), /写入流程中断/);
  assert.equal(writes, 1);
});

test('停止 watch 时保留已确认的写入，不再提交队列中的下一项', async t => {
  const f = fixture(t);
  await writeJson(f.dataFile, { favorites: { 123456: { series_id: '123456' }, 234567: { series_id: '234567' } }, history: {} });
  const controller = new AbortController();
  const writes = [];
  const api = {
    getFavorites: async () => [], getHistory: async () => [],
    async updateFavorite(id) {
      writes.push(id);
      controller.abort();
      return { confirmed: true };
    },
  };
  await watch({ ...f, api, mode: 'sync', interval: 60, debounce: 0.1 }, () => {}, controller.signal);
  assert.deepEqual(writes, ['123456']);
  assert.deepEqual(Object.keys(readJson(f.snapshot).favorites), writes);
});
