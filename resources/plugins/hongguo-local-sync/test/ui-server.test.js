'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startUiServer } = require('../src/ui-server');

test('UI 服务返回 Apple 风格前端、校验令牌、支持状态读取与配置持久化', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-ui-test-'));
  const stateDir = path.join(dir, 'state');
  const dataFile = path.join(dir, 'user_data.json');
  fs.writeFileSync(dataFile, JSON.stringify({
    favorites: { '1001': { series_id: '1001', series_title: '测试剧', cover: '', episode_count: 20, updated_at: 1000 } },
    history: {},
    searchHistory: ['关键词'],
    preferences: { volume: 0.8 },
  }, null, 2));

  const ui = await startUiServer({ stateDir, dataFile, port: 0, embedToken: 'secret123' });
  try {
    const denied = await fetch(ui.baseUrl + '/api/state');
    assert.equal(denied.status, 403);

    const htmlRes = await fetch(ui.url);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /云端账号同步/);
    assert.match(htmlRes.headers.get('content-security-policy') || '', /frame-ancestors/);

    const stateRes = await fetch(ui.baseUrl + '/api/state', { headers: { 'X-Sync-Token': 'secret123' } });
    assert.equal(stateRes.status, 200);
    const state = await stateRes.json();
    assert.equal(state.local.favoritesCount, 1);
    assert.equal(state.account.logged_in, false);
    assert.equal(state.config.syncOnExit, true);

    const cfgRes = await fetch(ui.baseUrl + '/api/config', {
      method: 'POST',
      headers: { 'X-Sync-Token': 'secret123', 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoSync: true, syncOnExit: false, watchMode: 'sync', interval: 600 }),
    });
    assert.equal(cfgRes.status, 200);
    const updated = await cfgRes.json();
    assert.equal(updated.config.autoSync, true);
    assert.equal(updated.config.syncOnExit, false);
    assert.equal(updated.config.watchMode, 'sync');
    assert.equal(updated.config.interval, 600);
    assert.equal(fs.existsSync(path.join(stateDir, 'ui_config.json')), true);
  } finally {
    await ui.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('UI 服务支持手机号发送验证码与验码登录接管会话', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-ui-sms-'));
  const stateDir = path.join(dir, 'state');
  const dataFile = path.join(dir, 'user_data.json');
  fs.writeFileSync(dataFile, JSON.stringify({ favorites: {}, history: {}, searchHistory: [], preferences: {} }));

  const fakeFetch = async (url, init) => {
    const textUrl = String(url);
    if (textUrl.includes('/passport/mobile/send_code/v1/')) {
      assert.doesNotMatch(textUrl, /device_id=|iid=/);
      return new Response(JSON.stringify({ message: 'success', data: { mobile: '138****88', mobile_ticket: 'tk_123', retry_time: 60 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Set-Cookie': 'passport_csrf_token=csrf1; Path=/' },
      });
    }
    if (textUrl.includes('/passport/mobile/sms_login/')) {
      assert.equal(init.method, 'POST');
      assert.equal(init.headers['Content-Type'], 'application/x-www-form-urlencoded');
      return new Response(JSON.stringify({ message: 'success', data: { error_code: 0 } }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Set-Cookie': 'sessionid=sess_sms_ok; Path=/',
        },
      });
    }
    if (textUrl.includes('/reading/user/info/v1/')) {
      return new Response(JSON.stringify({ code: 0, data: { biz_user_id: '888888', user_name: '短信测试用户', avatar_url: '' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (textUrl.includes('/service/2/device_register/')) {
      return new Response(JSON.stringify({ device_id_str: '1905892595378490', install_id_str: '1905892595382586' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error('Unexpected fetch: ' + textUrl);
  };

  const ui = await startUiServer({ stateDir, dataFile, port: 0, embedToken: 'sms_tok', fetch: fakeFetch });
  try {
    const badRes = await fetch(ui.baseUrl + '/api/login/sms/send', {
      method: 'POST',
      headers: { 'X-Sync-Token': 'sms_tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ mobile: '123' }),
    });
    assert.equal(badRes.status, 500);

    const sendRes = await fetch(ui.baseUrl + '/api/login/sms/send', {
      method: 'POST',
      headers: { 'X-Sync-Token': 'sms_tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ mobile: '13800138088' }),
    });
    assert.equal(sendRes.status, 200);
    const sendData = await sendRes.json();
    assert.equal(sendData.retryAfter, 60);

    const verifyRes = await fetch(ui.baseUrl + '/api/login/sms/verify', {
      method: 'POST',
      headers: { 'X-Sync-Token': 'sms_tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: '123456' }),
    });
    assert.equal(verifyRes.status, 200);
    const verifyData = await verifyRes.json();
    assert.equal(verifyData.status, 'confirmed');
    assert.equal(verifyData.user.name, '短信测试用户');

    const stateRes = await fetch(ui.baseUrl + '/api/state', { headers: { 'X-Sync-Token': 'sms_tok' } });
    const state = await stateRes.json();
    assert.equal(state.account.logged_in, true);
    assert.equal(state.account.user.name, '短信测试用户');
  } finally {
    await ui.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
