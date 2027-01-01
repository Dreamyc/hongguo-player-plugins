'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHongguoApi } = require('../src/hongguo-api');
const { CookieJar } = require('../src/session');
const { getDevice, DEFAULT_VERIFIED_DEVICE } = require('../src/device');
const { readJson } = require('../src/storage');
const { startLoginServer } = require('../src/login-server');
const { runSync } = require('../src/sync-engine');
const { fixture, response } = require('./helpers');

const series = '1234567890123456789', vid = '9876543210123456789';
const now = () => 1700000000000;
const profile = { data: { biz_user_id: '123', user_name: '小果' } };
const emptyShelf = { data: { video_shelf_info: [] } };
const shelf = { data: { video_shelf_info: [{ series_id: series }] } };

test('独立调用 runSync 时，pull 和预演即使使用普通 API 实例也绝不注册设备', async t => {
  const f = fixture(t);
  await f.loggedIn();
  fs.unlinkSync(f.device);
  const methods = [];
  const api = createHongguoApi({ stateDir: f.stateDir, fetch: async (url, init) => {
    methods.push(init.method);
    const path = new URL(url).pathname;
    if (path.includes('user/info')) return response(profile);
    if (path.includes('bookshelf')) return response(emptyShelf);
    if (path.includes('read_progress')) return response({ video_data: [] });
    return response({ data: { data_list: [] } });
  } });
  await runSync({ ...f, api, mode: 'sync', dryRun: true });
  assert.deepEqual(fs.readdirSync(f.stateDir), ['session.json']);
  await runSync({ ...f, api });
  assert.equal(methods.every(method => method === 'GET'), true);
  assert.equal(fs.existsSync(f.device), false);
});

test('CookieJar 解析合并头、带等号的值、Max-Age 删除、编码的 sid_guard 和过期恢复', () => {
  let time = now();
  const jar = new CookieJar(() => time);
  jar.absorb(['sessionid_ss=a=b; Expires=Fri, 01 Jan 2038 00:00:00 GMT, n=1; Max-Age=2',
    'sid_guard=x%7C1700000000%7C400%7Ctime']);
  assert.equal(jar.get('sessionid_ss'), 'a=b');
  assert.equal(jar.hasSession(), true);
  assert.equal(jar.sessionExpiresAt(), time + 400000);
  assert.equal(jar.get('n'), '1');
  jar.restore(jar.snapshot(), jar.expirations());
  time += 2000;
  assert.equal(jar.get('n'), '');
  jar.absorb('sessionid_ss=x; Max-Age=0');
  assert.equal(jar.hasSession(), false);
  jar.absorb('sid_guard=bad%');
  assert.equal(jar.sessionExpiresAt(), 0);
  jar.absorb('sessionid=a; Max-Age=10');
  assert.equal(jar.sessionExpiresAt(), time + 10000);
});

test('设备注册只使用独立文件，保留精确 ID，失败使用参考默认值，只读不注册', async t => {
  const { stateDir, device } = fixture(t);
  let calls = 0;
  const fetch = async (url, init) => {
    calls++;
    assert.equal(new URL(url).pathname, '/service/2/device_register/');
    assert.equal(init.method, 'POST');
    assert.equal(init.body.subarray(0, 6).toString('hex'), '746305100000');
    assert.equal(init.redirect, 'manual');
    return response('{"device_id":' + series + ',"install_id":' + vid + '}', { 'Set-Cookie': 'ttreq=discard' });
  };
  assert.deepEqual(await getDevice(stateDir, { readOnly: true, fetch }), DEFAULT_VERIFIED_DEVICE);
  assert.equal(calls, 0);
  assert.equal(fs.existsSync(device), false);
  const result = await getDevice(stateDir, { fetch });
  assert.equal(result.device_id, series);
  assert.equal(result.iid, vid);
  assert.ok(!result.cookie.includes('ttreq'));
  assert.deepEqual(await getDevice(stateDir, { fetch }), result);
  assert.equal(calls, 1);
  fs.unlinkSync(device);
  const fallback = await getDevice(stateDir, { fetch: async () => { calls++; throw new Error(); } });
  assert.deepEqual(fallback, DEFAULT_VERIFIED_DEVICE);
  assert.equal(calls, 2);
});

function qrFetch(calls, { target = '/confirm', user = profile } = {}) {
  let scanned = false;
  return async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    calls.push(pathname);
    assert.equal(init.redirect, 'manual');
    if (pathname.startsWith('/passport/')) assert.equal(searchParams.get('aid'), '513755');
    switch (pathname) {
      case '/passport/web/get_qrcode/':
        return response({ data: { token: 'test-token', qrcode: 'aW1hZ2U=', expire_time: 180 } },
          { 'Set-Cookie': 'passport_csrf_token=fake' });
      case '/passport/web/check_qrconnect/':
        assert.ok(init.headers.Cookie.includes('passport_csrf_token='));
        assert.equal(searchParams.get('token'), 'test-token');
        if (!scanned) { scanned = true; return response({ data: { status: 2 } }); }
        return response({ data: { status: 'confirmed', redirect_url: target } });
      case '/confirm':
        return response('', [['Location', '/finish'], ['Set-Cookie', 'sessionid=secret; Max-Age=7200'],
          ['Set-Cookie', 'sid_guard=test%7C1700000000%7C3600%7Cx']], 302);
      case '/finish':
        return response('<html></html>');
      case '/passport/account/info/v2/':
        assert.ok(init.headers.Cookie.includes('sessionid=secret'));
        return response('{"data":{"user_id":' + series + ',"name":"官网昵称"}}');
      case '/service/2/device_register/':
        return response({ device_id: series, install_id: vid });
      case '/reading/user/info/v1/':
        assert.ok(init.headers.Cookie.includes('sessionid=secret'));
        assert.ok(init.headers['x-medusa']);
        return response(user);
      default: throw new Error('意外请求');
    }
  };
}

test('扫码、跳转换取凭据、官网与 App 双重校验、原子保存、重载与退出', async t => {
  const { stateDir, session } = fixture(t);
  const calls = [];
  const options = { stateDir, now, fetch: qrFetch(calls) };
  const api = createHongguoApi(options);
  const qr = await api.startQrLogin();
  assert.equal(qr.qrcode, 'data:image/png;base64,aW1hZ2U=');
  assert.equal(qr.expire_at, now() + 180000);
  await assert.rejects(api.pollQrLogin('incorrect'), /无效/);
  assert.deepEqual(await api.pollQrLogin(qr.token), { status: 'pending', scanned: true });
  assert.equal(fs.existsSync(session), false);
  const result = await api.pollQrLogin(qr.token);
  assert.equal(result.user.name, '小果');
  assert.equal(result.status, 'confirmed');
  assert.deepEqual(calls.slice(-5), ['/confirm', '/finish', '/passport/account/info/v2/',
    '/service/2/device_register/', '/reading/user/info/v1/']);
  if (process.platform !== 'win32') assert.equal(fs.statSync(session).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(stateDir).sort(), ['device.json', 'session.json']);
  const restored = createHongguoApi(options);
  assert.deepEqual(restored.status(), { logged_in: true, user: result.user, expires_at: now() + 3600000, expired: false });
  const expired = createHongguoApi({ ...options, now: () => now() + 3600001 });
  assert.equal(expired.status().expired, true);
  await assert.rejects(expired.profile(), /过期/);
  restored.logout();
  assert.equal(restored.status().logged_in, false);
  assert.equal(fs.existsSync(session), false);
});

test('拒绝跨站重定向和匿名降级，失败的扫码不覆盖原登录', async t => {
  const { stateDir, loggedIn, session } = fixture(t);
  await loggedIn();
  const before = readJson(session);
  for (const config of [
    { target: 'https://hongguoduanju.com.evil.invalid/' },
    { user: { data: { user_name: '小果' } } },
    { user: { data: { biz_user_id: '3', has_set_username: false } } },
    { user: { data: { biz_user_id: '3', user_name: '用户1234567' } } },
  ]) {
    const calls = [];
    const api = createHongguoApi({ stateDir, now, fetch: qrFetch(calls, config) });
    const qr = await api.startQrLogin();
    await api.pollQrLogin(qr.token);
    await assert.rejects(api.pollQrLogin(qr.token), config.target ? /不受信任/ : /匿名/);
    assert.equal(calls.includes('/'), false);
    assert.deepEqual(readJson(session), before);
  }
});

test('扫码服务仅监听回环地址，页面无登录令牌，会话确认后关闭', async t => {
  const server = await startLoginServer({
    startQrLogin: async () => ({ qrcode: 'data:image/png;base64,YQ==', token: 'hidden-token', expire_at: Date.now() + 5000 }),
    pollQrLogin: async token => {
      assert.equal(token, 'hidden-token');
      return { status: 'confirmed', user: { name: '昵称', user_id: series } };
    },
  });
  t.after(() => server.close());
  assert.equal(new URL(server.url).hostname, '127.0.0.1');
  const page = await fetch(server.url);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  const html = await page.text();
  assert.match(html, /data:image\/png;base64,YQ==/);
  assert.doesNotMatch(html, /hidden-token/);
  assert.equal((await fetch(new URL('/', server.url))).status, 404);
  const result = await (await fetch(server.url + 'status')).json();
  assert.deepEqual(result, { status: 'confirmed', name: '昵称' });
  assert.deepEqual(await server.done, result);
  await assert.rejects(fetch(server.url));
});

test('书架去重并补全剧名，进度兼容三种嵌套，时间单位和 19 位编号准确', async t => {
  const { stateDir, loggedIn } = fixture(t);
  await loggedIn();
  const pic = 'a'.repeat(32);
  let depth = 0;
  const api = createHongguoApi({ stateDir, readOnly: true, fetch: async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    assert.equal(init.method, 'GET');
    if (pathname.includes('/bookshelf/')) return response({ data: { video_shelf_info: [
      { video_data: { series_id: series }, collect_time: 1700000000 }, { book_id: series },
    ] } });
    if (pathname.includes('/multi-detail/')) {
      assert.equal(searchParams.get('book_id'), series);
      assert.equal(searchParams.get('book_type'), '2');
      return response({ data: { book_data: [{ book_id: series, book_name: '测试剧', episode_cnt: 99,
        thumb_url: 'https://x.fqnovelpic.com/novel-pic/' + pic + '.heic' }] } });
    }
    assert.equal(searchParams.get('book_types'), '2');
    assert.equal(searchParams.get('limit'), '50');
    let raw = '{"video_data":[{"series_id":' + series + ',"vid":' + vid + ',"vid_index":3,' +
      '"current_play_time":2500,"current_total_time":80000,"read_timestamp_ms":1700000000123}]}';
    for (let i = 0; i < depth; i++) raw = '{"data":' + raw + '}';
    return response(raw);
  } });
  const favorites = await api.getFavorites();
  assert.equal(favorites.length, 1);
  assert.equal(favorites[0].updated_at, now());
  assert.equal(favorites[0].series_title, '测试剧');
  assert.match(favorites[0].cover, /byteimg/);
  for (; depth < 3; depth++) {
    const [item] = await api.getHistory();
    assert.deepEqual(item, { series_id: series, vid, series_title: '测试剧', episode_index: 3, watched_indexes: [3],
      episode_count: 99, position_sec: 2.5, duration_sec: 80, updated_at: now() + 123, cover: favorites[0].cover });
  }
});

test('主进度空或失败时回退 read_history，忽略软删除，拒绝残缺的书架', async t => {
  const { stateDir, loggedIn } = fixture(t);
  await loggedIn();
  for (const primary of [response({ video_data: [] }), response('', {}, 503)]) {
    const api = createHongguoApi({ stateDir, fetch: async url => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.includes('bookshelf')) return response({ data: {} });
      if (pathname.includes('read_progress')) return primary;
      assert.equal(pathname, '/reading/bookapi/read_history/list/v1/');
      assert.equal(searchParams.get('query_soft_deleted'), 'false');
      return response({ data: { data_list: [{ book_id: '111', is_delete: true },
        { book_id: series, item_id: vid, book_name: '剧', episode_count: 20, cover: 'a.jpg', current_play_position: 1234 }] } });
    } });
    const items = await api.getHistory();
    assert.equal(items.length, 1);
    assert.equal(items[0].position_sec, 1.234);
    assert.equal(items[0].vid, vid);
    await assert.rejects(api.getFavorites(), /书架数据不完整/);
  }
});

test('收藏加入、取消、回读及 write_mode=1 进度上传的精确报文', async t => {
  const { stateDir, loggedIn } = fixture(t);
  await loggedIn();
  const posts = [];
  let reads = 0;
  const api = createHongguoApi({ stateDir, now, fetch: async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    if (init.method === 'GET') {
      reads++;
      assert.equal(pathname, '/reading/bookapi/bookshelf/video/info/v1/');
      return response(posts.length === 1 ? shelf : emptyShelf);
    }
    assert.equal(searchParams.get('version_code'), '73932');
    assert.equal(init.headers['Content-Encoding'], undefined);
    assert.ok(init.headers['x-ss-stub']);
    posts.push({ pathname, body: JSON.parse(init.body) });
    return response({ code: 0 });
  } });
  await api.updateFavorite(series, true);
  await api.updateFavorite(series, false);
  await api.uploadProgress({ series_id: series, vid, episode_index: 4, position_sec: 2.5, duration_sec: 10, episode_count: 22 });
  assert.equal(reads, 2);
  assert.equal(posts.length, 3);
  for (let i = 0; i < 2; i++) {
    assert.equal(posts[i].pathname, '/reading/bookapi/bookshelf/video/update/v1/');
    const body = posts[i].body;
    assert.equal(body.is_cancelled, false);
    assert.equal(Boolean(body.shark_extra), !i);
    assert.deepEqual(body.update_bookshelf_video_list, [{ book_id: series, book_type: 2, modify_time: now(),
      video_shelf_operate_type: i, ...(i ? { group_name: '' } : {}) }]);
  }
  assert.deepEqual(posts[2], { pathname: '/reading/bookapi/read_progress/upload/v1/', body: { write_mode: 1, books: [{
    book_id: series, item_id: vid, vid_index: 4, current_play_time: 2500, current_total_time: 10000,
    read_timestamp_ms: now(), book_type: 2, progress_rate: '0.2500', player_cumulative_total_duration: 2500, episode_count: 22,
  }] } });
});

test('写请求不重试，未确认不算成功，网络异常不透出原始 URL，预演无 POST', async t => {
  const { stateDir, loggedIn } = fixture(t);
  await loggedIn();
  let writes = 0;
  const fetch = async (url, init) => {
    if (init.method === 'GET') return response(shelf);
    writes++;
    if (writes === 1) throw new Error(url + ' private-value');
    return response({ code: 0 });
  };
  const api = createHongguoApi({ stateDir, fetch });
  await assert.rejects(api.updateFavorite(series, false), /^Error: 网络请求失败、超时或响应超过 4 MiB$/);
  assert.equal(writes, 1);
  await assert.rejects(api.updateFavorite(series, false), /回读未确认/);
  assert.equal(writes, 2);
  await assert.rejects(api.uploadProgress({ series_id: series, vid: '', episode_index: 1 }), /分集编号/);
  await assert.rejects(createHongguoApi({ stateDir, dryRun: true, fetch }).updateFavorite(series, true), /只读/);
  assert.equal(writes, 2);
});
