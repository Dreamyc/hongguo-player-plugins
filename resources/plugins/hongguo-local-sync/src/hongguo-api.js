// SPDX-License-Identifier: GPL-3.0-only
// 根据 zfdang/hongguo-open-player 的 account.js 移植 Web passport 和短剧书架协议。
'use strict';

const { signedAccountRequest, signPassportRequest, DEVICE, pythonUrlEncode } = require('./crypto/signer');
const { getDevice } = require('./device');
const { CookieJar, createCredentialStore, safeMessage } = require('./session');
const { request, parseApiJson } = require('./protocol');

const WEB_BASE = 'https://hongguoduanju.com';
const PASSPORT_BASE = 'https://security.snssdk.com';
const SMS_CODE_TYPE = '24';
const SMS_PORTABLE_DEVICE = {
  device_id: '1905892595378490',
  iid: '1905892595382586',
  cdid: '91d56f7e-c027-4ce9-9a3c-229d59a13c3b',
  version_code: '73932', version_name: '7.3.9.32', manifest_version_code: '73932',
  update_version_code: '73932', pv_player: '73932',
};
const SMS_VERIFY_ATTEMPTS = [
  ['/passport/mobile/sms_login/', true],
  ['/passport/mobile/sms_login_only/', true],
  ['/passport/mobile/sms_login_continue/', true],
  ['/passport/mobile/validate_code/v1/', false],
  ['/passport/mobile/validate_code/v1/', true],
];
const SMS_KEEP_COOKIES = /^(sessionid|sessionid_ss|sid_guard|sid_tt|uid_tt|uid_tt_ss|passport_csrf_token|passport_csrf_token_default|odin_tt|store-region|store-region-src|install_id)$/;

function normalizeMobile(raw) {
  const text = String(raw || '').trim();
  if (!text) throw Object.assign(new Error('请输入手机号'), { code: 'APP_INPUT' });
  let cc = '86';
  let number = text;
  if (text.startsWith('+') || text.startsWith('00')) {
    const rest = text.startsWith('+') ? text.slice(1) : text.slice(2);
    cc = (rest.match(/^\d{1,3}/) || [''])[0];
    number = rest.slice(cc.length).replace(/^[\s-]+/, '');
  }
  const numDigits = number.replace(/\D/g, '').replace(/^0+/, '');
  if (cc === '86') {
    if (!/^1\d{10}$/.test(numDigits)) throw Object.assign(new Error('大陆手机号是 1 开头的 11 位数字'), { code: 'APP_INPUT' });
    return numDigits;
  }
  if (!/^[1-9]\d{0,2}$/.test(cc)) throw Object.assign(new Error('区号是 1–3 位数字'), { code: 'APP_INPUT' });
  if (numDigits.length < 4 || cc.length + numDigits.length > 15) throw Object.assign(new Error('号码长度不对：区号加号码最多 15 位'), { code: 'APP_INPUT' });
  return `+${cc} ${numDigits}`;
}

function maskMobile(value) {
  const t = String(value || '');
  return t.length <= 6 ? t : `${t.slice(0, 3)}****${t.slice(-2)}`;
}
const WEB_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const WEB_QUERY = {
  aid: '513755', passport_jssdk_version: '3.4.10', passport_jssdk_type: 'normal',
  account_sdk_source: 'web', is_from_ttaccountsdk: '1', language: 'zh',
};
const str = value => String(value ?? '').trim();
const positive = value => Number.isFinite(Number(value)) ? Math.max(0, Math.round(value)) : 0;
const id = value => /^\d{1,30}$/.test(str(value)) && /[1-9]/.test(value) ? str(value) : '';
const writeId = value => /^\d{6,30}$/.test(id(value)) && (typeof value === 'string' || Number.isSafeInteger(value));

function toMs(value) {
  const time = Number(value);
  return positive(time < 1e12 ? time * 1000 : time);
}

function normalizeCover(url) {
  const text = str(url);
  const match = text.match(/\/novel-pic\/([0-9a-f]{32})/i);
  if (match && /fqnovelpic\.com|\.heic/i.test(text)) {
    return 'https://p3-novel.byteimg.com/novel-pic/' + match[1] + '~tplv-shrink:640:0.image';
  }
  return text;
}

function mapProgress(row) {
  const series_id = id(row?.series_id || row?.book_id || row?.book_id_str);
  if (!series_id || row.is_delete) return null;
  const detail = row.video_detail || {};
  const episode_index = positive(row.vid_index) || 1;
  return {
    series_id,
    series_title: str(row.series_title || detail.series_title || row.book_name),
    cover: normalizeCover(row.series_cover_url || row.cover || row.thumb_url || detail.series_cover_url),
    episode_count: positive(row.episode_count || row.episode_cnt || detail.episode_cnt),
    episode_index,
    vid: id(row.vid || row.item_id || row.video_id),
    position_sec: positive(row.current_play_time ?? row.current_play_position) / 1000,
    duration_sec: positive(row.current_total_time ?? row.duration) / 1000,
    watched_indexes: [episode_index],
    updated_at: toMs(row.last_watch_time ?? row.read_timestamp_ms ?? row.last_min_read_timestamp_ms),
  };
}

function dataOf(payload) { return payload?.data || payload || {}; }

function createHongguoApi({
  stateDir, fetch: fetchImpl = globalThis.fetch, now = Date.now, dryRun = false, readOnly = dryRun,
  warn = () => {},
}) {
  const store = createCredentialStore(stateDir);
  let credentials;
  try { credentials = store.load(); }
  catch (error) { warn(safeMessage(error)); }
  let jar = new CookieJar(now);
  jar.restore(credentials?.cookies, credentials?.expirations);
  let pending;
  let device;
  let smsPending = null;
  let smsGateUntil = 0;

  function status() {
    const expires_at = jar.sessionExpiresAt() || credentials?.expires_at || 0;
    const expired = Boolean(expires_at && expires_at <= now());
    return { logged_in: jar.hasSession() && !expired, expired, expires_at, user: credentials?.user || null };
  }

  function logout() {
    if (readOnly || dryRun) throw new Error('只读模式无法退出登录');
    store.remove();
    credentials = pending = null;
    jar = new CookieJar(now);
  }

  async function webRequest(address, loginJar) {
    let url;
    for (let hop = 0; hop <= 5; hop++) {
      try { url = new URL(address, url || WEB_BASE); }
      catch { throw new Error('官网跳转地址无效'); }
      if (url.protocol !== 'https:' || url.username || url.password || url.port ||
          !(url.hostname === 'hongguoduanju.com' || url.hostname.endsWith('.hongguoduanju.com'))) {
        throw new Error('登录跳转指向不受信任的站点');
      }
      const response = await request(fetchImpl, url.href, {
        method: 'GET',
        headers: {
          'User-Agent': WEB_UA, Accept: 'application/json, text/plain, */*',
          Referer: WEB_BASE + '/', Origin: WEB_BASE, Cookie: loginJar.cookieString(),
        },
      });
      loginJar.absorb(response.cookies);
      if (![301, 302, 303, 307, 308].includes(response.status)) {
        if (response.status !== 200) throw new Error('官网返回 HTTP ' + Number(response.status));
        return response.text;
      }
      if (!response.location) throw new Error('登录跳转缺少目标地址');
      address = response.location;
    }
    throw new Error('登录跳转次数过多');
  }

  async function webJson(path, params, loginJar) {
    const query = new URLSearchParams({ ...WEB_QUERY, ...params });
    const raw = await webRequest(WEB_BASE + path + '?' + query, loginJar);
    return parseApiJson(raw);
  }

  async function apiRequest(path, values = {}, payload = null, activeJar = jar) {
    if ((readOnly || dryRun) && payload !== null) throw new Error('只读模式禁止云端写入');
    if (!activeJar.hasSession() || (activeJar === jar && !status().logged_in)) {
      throw new Error('未登录或登录已过期，请先运行 login');
    }
    // 数据读取路径永远不触发注册，即使调用方没有显式传入 dryRun。
    device ??= getDevice(stateDir, { readOnly: true });
    const identity = await device;
    const signed = signedAccountRequest(path, values, identity, { payload });
    const response = await request(fetchImpl, signed.url, {
      method: signed.body ? 'POST' : 'GET',
      headers: { ...signed.headers, Cookie: [identity.cookie, activeJar.cookieString()].filter(Boolean).join('; ') },
      body: signed.body || undefined,
    });
    if (response.status !== 200) throw new Error('账号接口返回 HTTP ' + Number(response.status));
    const result = parseApiJson(response.text);
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('账号响应格式异常');
    const code = Number(result.code ?? result.Code ?? result.status_code ?? 0);
    if (code !== 0) throw Object.assign(new Error('账号接口拒绝请求（code=' + code + '）'), { businessCode: code });
    return result;
  }

  async function profile(activeJar = jar) {
    const result = await apiRequest('/reading/user/info/v1/', {}, null, activeJar);
    const data = result.data || {};
    const user = { user_id: str(data.biz_user_id), name: str(data.user_name || data.name) };
    if (!user.user_id || user.user_id === '0' || data.has_set_username === false || /^用户\d{6,}$/.test(user.name)) {
      throw new Error('服务端将当前账号识别为匿名用户，请先在红果 App 登录后重新扫码');
    }
    if (activeJar === jar && credentials?.user?.user_id && credentials.user.user_id !== user.user_id) {
      throw new Error('登录账号发生变化，请重新扫码');
    }
    return user;
  }

  async function startQrLogin() {
    if (readOnly || dryRun) throw new Error('只读模式无法登录');
    const loginJar = new CookieJar(now);
    const data = dataOf(await webJson('/passport/web/get_qrcode/', { next: WEB_BASE + '/' }, loginJar));
    const token = str(data.token);
    const png = str(data.qrcode || data.qrcode_url).replace(/^data:image\/png;base64,/i, '').replace(/\s/g, '');
    if (!token || !/^[a-z\d+/]+=*$/i.test(png)) throw new Error('官网未返回有效的 PNG 二维码');
    const expiry = Number(data.expire_time);
    const expire_at = expiry > 1e9 ? toMs(expiry) : now() + Math.min(600, Math.max(30, expiry || 180)) * 1000;
    pending = { token, expire_at, loginJar };
    return { token, expire_at, qrcode: 'data:image/png;base64,' + png };
  }

  async function pollQrLogin(token) {
    if (!pending || pending.token !== token) throw new Error('二维码会话无效');
    const { loginJar, expire_at } = pending;
    if (now() >= expire_at) {
      pending = null;
      return { status: 'expired' };
    }
    const result = await webJson('/passport/web/check_qrconnect/', { next: WEB_BASE + '/', token }, loginJar);
    const data = dataOf(result);
    const state = str(data.status ?? result?.status).toLowerCase();
    if (['4', '5', 'expired', 'canceled'].includes(state)) {
      pending = null;
      return { status: 'expired' };
    }
    if (!['3', 'confirmed'].includes(state)) return { status: 'pending', scanned: ['2', 'scanned'].includes(state) };
    pending = null;
    if (!str(data.redirect_url)) throw new Error('扫码确认缺少跳转地址');
    await webRequest(data.redirect_url, loginJar);
    if (!loginJar.hasSession()) throw new Error('扫码后未获得登录凭据');
    const info = dataOf(await webJson('/passport/account/info/v2/', {}, loginJar));
    if (!str(info.user_id_str || info.user_id)) throw new Error('官网账号验证失败');
    device = await getDevice(stateDir, { fetch: fetchImpl });
    const user = await profile(loginJar);
    user.name ||= str(info.name || info.screen_name || info.username);
    const expires_at = loginJar.sessionExpiresAt();
    if (expires_at && expires_at <= now()) throw new Error('登录凭据已过期');
    const saved = { cookies: loginJar.snapshot(), expirations: loginJar.expirations(), user, expires_at, saved_at: now() };
    await store.save(saved);
    jar = loginJar;
    credentials = saved;
    return { status: 'confirmed', user };
  }

  async function passportCall(pathName, params, form) {
    const dev = { ...DEVICE, ...SMS_PORTABLE_DEVICE };
    const passport = { aid: '8662', app_name: 'novelread', device_platform: 'android', ...params };
    const clean = Object.fromEntries(Object.entries(passport).filter(([, v]) => String(v == null ? '' : v).length > 0));
    const body = form ? Buffer.from(pythonUrlEncode(clean)) : null;
    const queryDevice = { ...dev };
    delete queryDevice.device_id;
    delete queryDevice.iid;
    const values = form ? queryDevice : { ...queryDevice, ...clean };
    const signed = signPassportRequest(`${PASSPORT_BASE}${pathName}`, values, body, dev);
    const res = await fetchImpl(signed.url, {
      method: body ? 'POST' : 'GET',
      headers: signed.headers,
      body: body || undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? parseApiJson(text) : null; } catch (_) { parsed = null; }
    const setCookie = typeof res.headers?.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : (res.headers?.get?.('set-cookie') ? [res.headers.get('set-cookie')] : []);
    return { status: res.status, parsed, setCookie };
  }

  function collectSmsCookies(map, setCookie) {
    const rows = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
    for (const line of rows) {
      const pair = String(line).split(';')[0];
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!SMS_KEEP_COOKIES.test(name) || !value) continue;
      map[name] = value;
    }
  }

  function describePassportError(parsed) {
    const data = parsed && parsed.data;
    if (!data) return '';
    const text = String(data.description || '').trim();
    const code = Number(data.error_code || 0);
    if (!text) return '';
    return code ? `${text}（错误码 ${code}）` : text;
  }

  async function adoptSession(cookies, mobileMasked = '') {
    const loginJar = new CookieJar(now);
    loginJar.restore(cookies || {});
    if (!loginJar.hasSession()) throw Object.assign(new Error('登录没有成功，平台没有下发登录态'), { code: 'NO_SESSION' });
    device = await getDevice(stateDir, { fetch: fetchImpl });
    let user = { user_id: '', name: mobileMasked || '红果用户', avatar: '' };
    try {
      user = await profile(loginJar);
      user.name ||= mobileMasked || '红果用户';
    } catch (error) {
      warn(safeMessage('短信登录后资料读取失败，已保留登录态。' + safeMessage(error)));
    }
    const expires_at = loginJar.sessionExpiresAt();
    if (expires_at && expires_at <= now()) throw new Error('登录凭据已过期');
    const saved = {
      cookies: loginJar.snapshot(),
      expirations: loginJar.expirations(),
      user,
      mobile: mobileMasked || '',
      expires_at,
      saved_at: now(),
    };
    await store.save(saved);
    jar = loginJar;
    credentials = saved;
    return { status: 'confirmed', user };
  }

  async function sendSmsCode(rawMobile) {
    const wait = Math.ceil((smsGateUntil - now()) / 1000);
    if (wait > 0) throw Object.assign(new Error(`平台提示操作过于频繁，请至少等待 ${wait} 秒后再试`), { code: 'RATE_LIMIT', retryAfter: wait });
    const mobile = normalizeMobile(rawMobile);
    const reply = await passportCall('/passport/mobile/send_code/v1/', { mobile, type: SMS_CODE_TYPE }, false);
    const data = (reply.parsed && reply.parsed.data) || {};
    const errorCode = Number(data.error_code || 0);
    if (data.verify_center_decision_conf) {
      throw Object.assign(new Error('平台要求先完成滑块验证，短信登录暂不可用，请改用扫码登录'), { code: 'VERIFY_REQUIRED' });
    }
    if (errorCode === 7) {
      const retry = Math.max(60, Number(data.retry_time || 60));
      smsGateUntil = now() + retry * 1000;
      throw Object.assign(new Error(`平台提示操作过于频繁（错误码 7），请 ${retry} 秒后再试`), { code: 'RATE_LIMIT', retryAfter: retry });
    }
    if (reply.status !== 200 || !reply.parsed || reply.parsed.message !== 'success') {
      throw Object.assign(new Error(describePassportError(reply.parsed) || `验证码没有发出去（HTTP ${reply.status}）`), { code: 'SEND_FAILED', errorCode });
    }
    const ticket = String(data.mobile_ticket || '');
    if (!ticket) throw Object.assign(new Error('平台没有返回验证码凭据，请稍后重试'), { code: 'SEND_FAILED' });
    const cookies = {};
    collectSmsCookies(cookies, reply.setCookie);
    smsPending = { mobile, ticket, cookies };
    return { mobile: maskMobile(data.mobile || mobile), retryAfter: Number(data.retry_time || 60) || 60 };
  }

  async function verifySmsCode(code) {
    if (!smsPending) throw Object.assign(new Error('请先获取验证码'), { code: 'NO_PENDING' });
    const value = String(code || '').trim();
    if (!/^\d{4,8}$/.test(value)) throw Object.assign(new Error('请输入 4–8 位短信验证码'), { code: 'APP_INPUT' });
    let ticket = smsPending.ticket;
    const cookies = { ...smsPending.cookies };
    let lastError = null;
    for (const [pathName, form] of SMS_VERIFY_ATTEMPTS) {
      const reply = await passportCall(pathName, { mobile: smsPending.mobile, code: value, type: SMS_CODE_TYPE, mobile_ticket: ticket }, form);
      collectSmsCookies(cookies, reply.setCookie);
      if (cookies.sessionid || cookies.sessionid_ss) break;
      const data = (reply.parsed && reply.parsed.data) || {};
      const errorCode = Number(data.error_code || 0);
      if (errorCode === 7) {
        const retry = Math.max(60, Number(data.retry_time || 60));
        smsGateUntil = now() + retry * 1000;
        throw Object.assign(new Error(`平台提示操作过于频繁（错误码 7），请 ${retry} 秒后再试`), { code: 'RATE_LIMIT', retryAfter: retry });
      }
      if (data.mobile_ticket) ticket = String(data.mobile_ticket);
      if (errorCode === 0 || errorCode === 1) {
        if (errorCode === 1) lastError = Object.assign(new Error('登录会话已过期，请重新获取验证码（错误码 1）'), { code: 'SESSION_EXPIRED' });
        continue;
      }
      if (errorCode === 1203) {
        smsPending = null;
        throw Object.assign(new Error(describePassportError(reply.parsed) || '错误次数过多或验证码已过期，请重新获取验证码（错误码 1203）'), { code: 'CODE_EXPIRED' });
      }
      if (errorCode === 1002 || errorCode === 1003) {
        lastError = Object.assign(new Error(describePassportError(reply.parsed) || `验码参数未被接受（错误码 ${errorCode}）`), { code: 'VERIFY_PARAM', errorCode });
        continue;
      }
      throw Object.assign(new Error(describePassportError(reply.parsed) || `验证码校验失败（错误码 ${errorCode}）`), { code: 'VERIFY_FAILED', errorCode });
    }
    if (!cookies.sessionid && !cookies.sessionid_ss) {
      throw lastError || Object.assign(new Error('登录没有成功，平台没有下发登录态'), { code: 'NO_SESSION' });
    }
    const mobileMasked = maskMobile(smsPending.mobile);
    smsPending = null;
    return adoptSession(cookies, mobileMasked);
  }

  async function enrichTitles(items) {
    const missing = [...new Set(items.filter(row => !row.series_title || !row.cover || !row.episode_count)
      .map(row => row.series_id).filter(Boolean))];
    for (let i = 0; i < missing.length; i += 50) {
      try {
        const { data } = await apiRequest('/reading/bookapi/multi-detail/v1/', {
          book_id: missing.slice(i, i + 50).join(','), book_type: '2',
        });
        const rows = Array.isArray(data) ? data : Array.isArray(data?.book_data) ? data.book_data : Object.values(data || {});
        const byId = new Map(rows.map(row => [id(row?.book_id || row?.series_id), row]));
        for (const item of items) {
          const extra = byId.get(item.series_id);
          if (!extra) continue;
          item.series_title ||= str(extra.book_name || extra.series_title);
          item.cover ||= normalizeCover(extra.thumb_url || extra.series_cover_url || extra.cover);
          item.episode_count ||= positive(extra.episode_cnt || extra.episode_count);
        }
      } catch (error) {
        warn(safeMessage('剧集资料补充失败，保留已有资料。' + safeMessage(error)));
        break;
      }
    }
    return items;
  }

  async function getFavorites({ enrich = true } = {}) {
    const result = await apiRequest('/reading/bookapi/bookshelf/video/info/v1/');
    const rows = result.data?.video_shelf_info;
    if (!Array.isArray(rows) || [result.has_more, result.data?.has_more].some(v => v === true || Number(v) > 0)) {
      throw new Error('云端书架数据不完整，已停止同步');
    }
    const seen = new Map();
    for (const row of rows) {
      const video = row?.video_data || row;
      const series_id = id(video?.series_id || row?.series_id || row?.book_id);
      if (!series_id) throw new Error('云端书架条目缺少剧集编号，已停止同步');
      if (seen.has(series_id)) continue;
      seen.set(series_id, {
        series_id, series_title: str(row.series_title || video.series_title || video.title || row.book_name),
        cover: normalizeCover(row.series_cover_url || video.cover || video.cover_url || video.thumb_url || row.thumb_url),
        episode_count: positive(video.episode_cnt || video.episode_count || row.episode_cnt),
        updated_at: toMs(row.collect_time),
      });
    }
    const items = [...seen.values()].sort((a, b) => b.updated_at - a.updated_at);
    return enrich ? enrichTitles(items) : items;
  }

  async function getHistory() {
    let items = [];
    try {
      const result = await apiRequest('/reading/bookapi/read_progress/list/v1/', { book_types: '2', limit: '50' });
      const rows = [result.video_data, result.data?.video_data, result.data?.data?.video_data].find(Array.isArray);
      items = (rows || []).map(mapProgress).filter(Boolean);
    } catch (error) {
      warn(safeMessage('读取进度失败，尝试历史接口。' + safeMessage(error)));
    }
    if (!items.length) {
      const result = await apiRequest('/reading/bookapi/read_history/list/v1/', {
        book_type: '2', limit: '0', offset: '0', last_min_read_timestamp_ms: '0',
        full_field: 'true', is_first_load: 'true', query_soft_deleted: 'false',
      });
      const rows = result.data?.data_list;
      if (!Array.isArray(rows)) throw new Error('云端历史数据格式异常');
      items = rows.map(mapProgress).filter(Boolean);
    }
    return enrichTitles(items.sort((a, b) => b.updated_at - a.updated_at));
  }

  async function updateFavorite(seriesId, collect) {
    if (!writeId(seriesId) || typeof collect !== 'boolean') throw new Error('收藏参数无效');
    const book_id = str(seriesId);
    const entry = { book_id, book_type: 2, modify_time: now(), video_shelf_operate_type: collect ? 0 : 1 };
    if (!collect) entry.group_name = '';
    const payload = { is_cancelled: false, update_bookshelf_video_list: [entry] };
    if (collect) payload.shark_extra = {
      enter_from: 'MainFragmentActivity', previous_page: '', page_list: 'MainFragmentActivity',
      is_active_behavior: 'true', inactive_type: '0',
    };
    try {
      await apiRequest('/reading/bookapi/bookshelf/video/update/v1/', {}, payload);
    } catch (error) {
      if (error.businessCode !== 101045) throw error;
    }
    const shelf = await getFavorites({ enrich: false });
    if (shelf.some(row => row.series_id === book_id) !== collect) throw new Error('书架回读未确认操作，请在红果 App 核实');
    return { confirmed: true };
  }

  async function uploadProgress(item) {
    const index = Number(item.episode_index);
    if (!writeId(item.series_id) || !writeId(item.vid) || !Number.isSafeInteger(index) || index < 1) {
      throw new Error('缺少有效的剧集编号、分集编号或集数，无法上传进度');
    }
    const pos = positive(item.position_sec * 1000);
    const total = positive(item.duration_sec * 1000);
    const book = {
      book_id: str(item.series_id), item_id: str(item.vid), vid_index: index,
      current_play_time: pos, current_total_time: total, read_timestamp_ms: now(), book_type: 2,
      progress_rate: total ? Math.min(1, pos / total).toFixed(4) : '0',
      player_cumulative_total_duration: pos,
    };
    if (positive(item.episode_count)) book.episode_count = positive(item.episode_count);
    await apiRequest('/reading/bookapi/read_progress/upload/v1/', {}, { books: [book], write_mode: 1 });
  }

  return { startQrLogin, pollQrLogin, sendSmsCode, verifySmsCode, adoptSession, profile, status, logout, getFavorites, getHistory, enrichTitles,
    updateFavorite, uploadProgress };
}

module.exports = { createHongguoApi, parseApiJson, normalizeCover, safeMessage, normalizeMobile, maskMobile };
