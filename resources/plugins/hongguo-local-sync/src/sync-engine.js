'use strict';

const path = require('node:path');
const { readJson, writeJson, sleep } = require('./storage');
const { readUserData, writeUserData, validateCollections, checkUnchanged } = require('./user-data');
const { safeMessage } = require('./session');

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const ids = (...maps) => new Set(maps.flatMap(map => Object.keys(map || {})));
const number = value => Number.isFinite(+value) ? Math.max(0, +value) : 0;

function compareProgress(a, b) {
  if (!a || !b) return Number(Boolean(a)) - Number(Boolean(b));
  return number(a.updated_at) - number(b.updated_at)
    || number(a.episode_index) - number(b.episode_index)
    || number(a.position_sec) - number(b.position_sec);
}

function favorite(id, a, b) {
  if (number(b?.updated_at) > number(a?.updated_at)) [a, b] = [b, a];
  return {
    series_id: id, series_title: a?.series_title || b?.series_title || '',
    cover: a?.cover || b?.cover || '', episode_count: number(a?.episode_count || b?.episode_count),
    updated_at: number(a?.updated_at),
  };
}

function mergeHistory(id, a, b) {
  if (compareProgress(a, b) < 0) [a, b] = [b, a];
  const episode = number(a.episode_index) || 1;
  const sameEpisode = episode === number(b?.episode_index);
  const indexes = [a, b].flatMap(item => item ? [
    ...(Array.isArray(item.watched_indexes) ? item.watched_indexes : []), item.episode_index,
  ] : []);
  const watched = indexes.concat(episode).map(Number).filter(i => Number.isSafeInteger(i) && i > 0);
  return {
    series_id: id, series_title: a.series_title || b?.series_title || '', cover: a.cover || b?.cover || '',
    episode_index: episode, vid: String(a.vid || (sameEpisode && b.vid) || ''),
    position_sec: number(a.position_sec), duration_sec: number(a.duration_sec || (sameEpisode && b.duration_sec)),
    watched_indexes: [...new Set(watched)].sort((x, y) => x - y), updated_at: number(a.updated_at),
  };
}

function indexRemote(rows, merge) {
  const result = {};
  if (!Array.isArray(rows)) throw new Error('云端列表异常，已停止同步');
  for (const row of rows) {
    const id = String(row?.series_id);
    if (!/^\d+$/.test(id)) throw new Error('云端剧集编号异常，已停止同步');
    result[id] = merge(id, row, result[id]);
  }
  return result;
}

function changes() {
  return { addFavorites: [], removeFavorites: [], history: [] };
}

// base 只推进到已对齐的位置。尚未确认的写操作留在计划中，由执行阶段逐条提交。
function planSync({ mode, local, remote, base = {} }) {
  if (!['pull', 'push', 'sync'].includes(mode)) throw new Error('不支持的同步模式');
  const data = { ...local, favorites: { ...local.favorites }, history: { ...local.history } };
  const nextBase = { ...base, favorites: { ...base.favorites }, history: { ...base.history } };
  const plan = { local: { ...changes(), updateFavorites: [] }, cloud: changes() };
  const shelf = indexRemote(remote?.favorites || [], favorite);
  const history = indexRemote(remote?.history || [], mergeHistory);

  for (const id of ids(local.favorites, shelf, base.favorites)) {
    const here = local.favorites?.[id], there = shelf[id], before = base.favorites?.[id];
    if (mode === 'push') {
      if (here && !before) plan.cloud.addFavorites.push(id);
      if (before && !here) plan.cloud.removeFavorites.push(id);
      continue;
    }
    if (there) {
      if (mode === 'sync' && before && !here) {
        plan.cloud.removeFavorites.push(id);
        continue;
      }
      const merged = favorite(id, here, there);
      if (!here) plan.local.addFavorites.push(id);
      else if (!same(merged, here)) plan.local.updateFavorites.push(id);
      nextBase.favorites[id] = data.favorites[id] = merged;
    } else if (!here) {
      delete nextBase.favorites[id];
    } else if (mode === 'sync') {
      if (before && same(favorite(id, here), favorite(id, before))) {
        plan.local.removeFavorites.push(id);
        delete data.favorites[id];
        delete nextBase.favorites[id];
      } else {
        plan.cloud.addFavorites.push(id);
      }
    }
  }

  for (const id of ids(local.history, history)) {
    const here = local.history?.[id], there = history[id], before = base.history?.[id];
    if (mode === 'push') {
      if (compareProgress(here, before) > 0) plan.cloud.history.push(id);
      continue;
    }
    const merged = mergeHistory(id, here, there);
    if (!same(merged, here)) plan.local.history.push(id);
    data.history[id] = merged;
    if (compareProgress(there, here) >= 0) {
      nextBase.history[id] = merged;
    } else if (mode === 'sync' && (there || compareProgress(here, before) > 0)) {
      // read_progress 只返回最近一页。缺席不代表删除，也不重复推送已同步的旧记录。
      plan.cloud.history.push(id);
    }
  }
  return { data, nextBase, plan };
}

const lastWrite = new WeakMap();

async function applyCloud(api, plan, data, base, stateFile, dataFile, raw, signal) {
  for (const [action, list] of Object.entries(plan.cloud)) {
    for (const id of list) {
      const delay = (lastWrite.get(api) || 0) + 300 - Date.now();
      if (delay > 0) await sleep(delay);
      // 停止监听时完成已发送操作的回读和快照，不再发起下一笔写入。
      signal?.throwIfAborted();
      try {
        if (action === 'history') {
          const item = data.history[id];
          await api.uploadProgress({ ...item, episode_count: item.episode_count || data.favorites[id]?.episode_count });
          base.history[id] = item;
        } else {
          const collect = action === 'addFavorites';
          if (!collect) checkUnchanged(dataFile, raw);
          const result = await api.updateFavorite(id, collect);
          if (!result?.confirmed) {
            const rows = await api.getFavorites({ enrich: false });
            if (!Array.isArray(rows) || rows.some(row => String(row.series_id) === id) !== collect) {
              throw new Error('书架回读未确认操作');
            }
          }
          if (collect) base.favorites[id] = data.favorites[id];
          else delete base.favorites[id];
        }
        await writeJson(stateFile, base);
      } catch (error) {
        throw Object.assign(new Error('云端写入流程中断，请核实后再同步。' + safeMessage(error)), { writeFailed: true });
      } finally {
        lastWrite.set(api, Date.now());
      }
    }
  }
}

async function runSync({ api, stateDir, dataFile, mode = 'pull', dryRun = false, signal }) {
  if (!['pull', 'push', 'sync'].includes(mode)) throw new Error('不支持的同步模式');
  const stateFile = path.join(stateDir, 'sync_state.json');
  const stored = readJson(stateFile);
  if (stored !== null) validateCollections(stored);
  const user = await api.profile?.();
  const account_id = user?.user_id || '';
  const data_file = path.resolve(dataFile);
  if ((stored?.account_id && stored.account_id !== account_id) ||
      (stored?.data_file && stored.data_file !== data_file)) {
    throw new Error('快照属于其他账号或播放器文件，请指定独立的 --state-dir');
  }
  const remote = mode === 'push' ? null : {
    favorites: await api.getFavorites(), history: await api.getHistory(),
  };
  if (remote && (!Array.isArray(remote.favorites) || !Array.isArray(remote.history))) {
    throw new Error('云端列表异常，已停止同步');
  }
  const original = readUserData(dataFile);
  const missingShelf = original.raw === null || !original.data.favorites;
  if ((mode === 'push' && original.raw === null) ||
      (mode !== 'pull' && missingShelf && Object.keys(stored?.favorites || {}).length)) {
    throw new Error('播放器文件或收藏字段缺失，请检查路径并先执行 pull');
  }
  const base = { ...stored, account_id, data_file };
  const { data, nextBase, plan } = planSync({ mode, local: original.data, remote, base });
  const result = { mode, dryRun, plan, written: false };
  if (dryRun) return result;

  signal?.throwIfAborted();
  let raw = original.raw;
  if (mode !== 'push' && (raw === null || Object.values(plan.local).some(list => list.length))) {
    raw = await writeUserData(dataFile, original, data);
    result.written = true;
  }
  if (!same(nextBase, stored)) await writeJson(stateFile, nextBase);
  await applyCloud(api, plan, data, nextBase, stateFile, dataFile, raw, signal);
  return { ...result, raw };
}

module.exports = { compareProgress, mergeHistory, planSync, runSync };
