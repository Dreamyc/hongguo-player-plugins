'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { fixture } = require('./helpers');
const { readText, readJson, writeJson, atomicWrite } = require('../src/storage');
const { readUserData, writeUserData } = require('../src/user-data');
const { runSync, planSync, mergeHistory } = require('../src/sync-engine');

const favorite = (id, time = 100) => ({
  series_id: id, series_title: '剧' + id, cover: 'cover.jpg', episode_count: 80, updated_at: time,
});
const progress = (id, time, index = 2, pos = 10, watched = [index]) => ({
  series_id: id, series_title: '剧' + id, cover: 'cover.jpg', episode_index: index, vid: '99999' + index,
  position_sec: pos, duration_sec: 90, watched_indexes: watched, updated_at: time,
});
const map = (...rows) => Object.fromEntries(rows.map(item => [item.series_id, item]));
const extra = { searchHistory: ['收藏', '果'], preferences: { volume: 0.33, history: [{ favorites: '}' }] }, custom: true };
const data = (favorites = {}, history = {}) => ({ ...extra, favorites, history });

function mockApi(favorites = {}, history = {}) {
  const writes = [];
  let reads = 0;
  return {
    writes, get reads() { return reads; },
    profile: async () => ({ user_id: '123' }),
    getFavorites: async () => { reads++; return Object.values(favorites); },
    getHistory: async () => { reads++; return Object.values(history); },
    async updateFavorite(id, collect) {
      writes.push([collect ? 'add' : 'remove', id, Date.now()]);
      if (collect) favorites[id] = favorite(id);
      else delete favorites[id];
    },
    async uploadProgress(item) {
      writes.push(['progress', item.series_id, Date.now()]);
      history[item.series_id] = item;
    },
  };
}

test('pull 取并集、合并重复历史、仅记录已对齐基准，重复执行不改写备份', async t => {
  const f = fixture(t);
  const original = data(map(favorite('1')), map(progress('1', 300, 3, 12, [1, 3]), progress('2', 100, 2)));
  await writeJson(f.dataFile, original);
  const api = mockApi(map(favorite('2')), [progress('1', 200, 4), progress('1', 100, 5), progress('2', 200, 1)]);
  const result = await runSync({ ...f, api });
  assert.equal(result.written, true);
  assert.deepEqual(api.writes, []);
  assert.deepEqual(result.plan.local.addFavorites, ['2']);
  const expected = data(map(favorite('1'), favorite('2')),
    map(progress('1', 300, 3, 12, [1, 3, 4, 5]), progress('2', 200, 1, 10, [1, 2])));
  assert.deepEqual(readJson(f.dataFile), expected);
  assert.deepEqual(readJson(f.dataFile + '.sync.bak'), original);
  const snapshot = readJson(f.snapshot);
  assert.deepEqual(Object.keys(snapshot.favorites), ['2']);
  assert.deepEqual(Object.keys(snapshot.history), ['2']);
  assert.equal(snapshot.preferences, undefined);
  assert.equal((await runSync({ ...f, api })).written, false);
  assert.deepEqual(readJson(f.dataFile + '.sync.bak'), original);
  const preview = await runSync({ ...f, api, mode: 'push', dryRun: true });
  assert.deepEqual(preview.plan.cloud, { addFavorites: ['1'], removeFavorites: [], history: ['1'] });
});

test('历史按时间、集数、秒数依次比较，保留有效的观看集合，不混用其他分集的 vid', () => {
  const a = progress('1', 100, 4, 6, [8, 2, 2, -1, 0, 3]);
  for (const b of [progress('1', 100, 3, 88), progress('1', 100, 4, 5), progress('1', 99, 9, 90)]) {
    assert.equal(mergeHistory('1', a, b).vid, a.vid);
    assert.equal(mergeHistory('1', b, a).position_sec, 6);
  }
  const merged = mergeHistory('1', a, { ...progress('1', 101, 7), vid: '', cover: '' });
  assert.equal(merged.vid, '');
  assert.equal(merged.cover, a.cover);
  assert.deepEqual(merged.watched_indexes, [2, 3, 4, 7, 8]);
});

test('push 只上报相对基准的新增、删除和较新进度，回读书架、节流、不改播放器', async t => {
  const f = fixture(t);
  await writeJson(f.snapshot, { favorites: map(favorite('1'), favorite('2')),
    history: map(progress('1', 100), progress('2', 200)) });
  await writeJson(f.dataFile, data(map(favorite('1'), favorite('3')),
    map(progress('1', 100, 2, 15), progress('2', 100))));
  const raw = readText(f.dataFile);
  const api = mockApi(map(favorite('1'), favorite('2'), favorite('4')));
  const options = { ...f, api, mode: 'push' };
  await runSync(options);
  assert.deepEqual(api.writes.map(w => w.slice(0, 2)), [['add', '3'], ['remove', '2'], ['progress', '1']]);
  for (let i = 1; i < api.writes.length; i++) assert.ok(api.writes[i][2] - api.writes[i - 1][2] >= 300);
  assert.equal(api.reads, 2);
  assert.equal(readText(f.dataFile), raw);
  assert.equal(fs.existsSync(f.dataFile + '.sync.bak'), false);
  assert.deepEqual(Object.keys(readJson(f.snapshot).favorites), ['1', '3']);
  await runSync(options);
  assert.equal(api.writes.length, 3);
});

test('sync 双方各有新增和删除，进度双向更新，重复同步无写入', async t => {
  const f = fixture(t);
  await writeJson(f.snapshot, { favorites: map(favorite('1'), favorite('2')), history: map(progress('5', 50)) });
  await writeJson(f.dataFile, data(map(favorite('1'), favorite('3')),
    map(progress('5', 100, 5), progress('6', 400, 4))));
  const api = mockApi(map(favorite('2'), favorite('4')), map(progress('5', 300, 3), progress('6', 200, 7)));
  const options = { ...f, api, mode: 'sync' };
  const result = await runSync(options);
  assert.deepEqual(result.plan.cloud, { addFavorites: ['3'], removeFavorites: ['2'], history: ['6'] });
  assert.deepEqual(result.plan.local, { addFavorites: ['4'], updateFavorites: [], removeFavorites: ['1'], history: ['5', '6'] });
  assert.deepEqual(readJson(f.dataFile), data(map(favorite('3'), favorite('4')),
    map(progress('5', 300, 3, 10, [3, 5]), progress('6', 400, 4, 10, [4, 7]))));
  assert.equal(api.reads, 4);
  assert.deepEqual(api.writes.map(w => w.slice(0, 2)), [['add', '3'], ['remove', '2'], ['progress', '6']]);
  const second = await runSync(options);
  assert.equal(second.written, false);
  assert.equal(api.writes.length, 3);
});

test('云端删除但本地已修改时重新加入，缺席的已同步旧历史不会反复上传', () => {
  const base = { favorites: map(favorite('1')), history: map(progress('5', 100)) };
  const local = data(map(favorite('1', 200)), map(progress('5', 100)));
  const { plan } = planSync({ mode: 'sync', local, base, remote: { favorites: [], history: [] } });
  assert.deepEqual(plan.cloud, { addFavorites: ['1'], removeFavorites: [], history: [] });
  assert.deepEqual(plan.local.removeFavorites, []);
});

test('三种模式预演都不改文件、不创建目录、不调用云端写接口', async t => {
  const f = fixture(t);
  const api = mockApi(map(favorite('2')), map(progress('2', 300)));
  await writeJson(f.dataFile, data(map(favorite('1')), map(progress('1', 200))));
  const raw = readText(f.dataFile);
  for (const mode of ['pull', 'push', 'sync']) {
    const { plan } = await runSync({ ...f, api, mode, dryRun: true });
    if (mode !== 'pull') assert.deepEqual(plan.cloud.addFavorites, ['1']);
    if (mode !== 'push') assert.deepEqual(plan.local.addFavorites, ['2']);
    assert.deepEqual(fs.readdirSync(f.dir), ['user_data.json']);
    assert.equal(readText(f.dataFile), raw);
    assert.deepEqual(api.writes, []);
  }
  fs.unlinkSync(f.dataFile);
  await runSync({ ...f, api, dryRun: true });
  assert.deepEqual(fs.readdirSync(f.dir), []);
});

test('精确保留搜索、偏好、BOM、特殊字符、未知字段及原始备份，支持缺少的集合', async t => {
  const f = fixture(t);
  const kept = '"searchHistory" : [ "text\\"[}","\\u9999" ], "preferences":{"history":{"id":1234567890123456789}}, "z":1.20';
  const raw = '\uFEFF{' + kept + ', "favorites": {}}\r\n';
  await atomicWrite(f.dataFile, raw);
  await runSync({ ...f, api: mockApi(map(favorite('1')), map(progress('2', 100))) });
  const next = readText(f.dataFile);
  assert.ok(next.startsWith('\uFEFF{' + kept));
  assert.equal(readText(f.dataFile + '.sync.bak'), raw);
  assert.equal(readUserData(f.dataFile).data.history['2'].vid, '999992');
  assert.deepEqual(fs.readdirSync(f.dir).sort(), ['state', 'user_data.json', 'user_data.json.sync.bak']);
});

test('原子替换对占用做退避重试，永久错误清理临时文件，原文件仍可读', async t => {
  const f = fixture(t);
  await writeJson(f.dataFile, data());
  const original = fs.renameSync;
  const errors = ['EBUSY', 'EPERM', 'EACCES'];
  const rename = t.mock.method(fs, 'renameSync', (tmp, dest) => {
    assert.match(tmp, /\.tmp$/);
    if (errors.length) throw Object.assign(new Error(), { code: errors.shift() });
    return original(tmp, dest);
  });
  await writeJson(f.dataFile, data(map(favorite('1'))));
  assert.equal(rename.mock.calls.length, 4);
  rename.mock.mockImplementation(() => { throw Object.assign(new Error('磁盘故障'), { code: 'EIO' }); });
  await assert.rejects(writeJson(f.dataFile, {}), /磁盘故障/);
  assert.deepEqual(readJson(f.dataFile), data(map(favorite('1'))));
  assert.deepEqual(fs.readdirSync(f.dir), ['user_data.json']);
});

test('检测播放器并发更改、损坏文件、账号切换及文件丢失，阻止误删', async t => {
  const f = fixture(t);
  const api = mockApi(map(favorite('1')));
  await runSync({ ...f, api });
  const original = readUserData(f.dataFile);
  await writeJson(f.dataFile, { ...data(), preferences: { changed: true } });
  await assert.rejects(writeUserData(f.dataFile, original, data()), /发生变化/);
  assert.equal(readJson(f.dataFile).preferences.changed, true);
  await atomicWrite(f.dataFile, '{"favorites":');
  await assert.rejects(runSync({ ...f, api, mode: 'sync' }), /JSON/);
  fs.unlinkSync(f.dataFile);
  await assert.rejects(runSync({ ...f, api, mode: 'sync' }), /缺失/);
  await assert.rejects(runSync({ ...f, api, mode: 'push' }), /缺失/);
  api.profile = async () => ({ user_id: 'other' });
  await assert.rejects(runSync({ ...f, api }), /其他账号/);
  assert.deepEqual(api.writes, []);
});

test('回读失败不确认删除，后续写入失败也保留前面已确认的基准', async t => {
  const f = fixture(t);
  await writeJson(f.snapshot, { favorites: map(favorite('1')), history: {} });
  await writeJson(f.dataFile, data(map(favorite('2'))));
  const api = mockApi(map(favorite('1')));
  let calls = 0;
  api.updateFavorite = async (id, collect) => {
    calls++;
    if (collect) return { confirmed: true };
    return { confirmed: false };
  };
  await assert.rejects(runSync({ ...f, api, mode: 'sync' }), error => error.writeFailed && /未确认/.test(error.message));
  assert.equal(calls, 2);
  assert.deepEqual(Object.keys(readJson(f.snapshot).favorites), ['1', '2']);
});
