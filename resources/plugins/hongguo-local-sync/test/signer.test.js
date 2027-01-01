'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const sm3 = require('../src/crypto/sm3');

const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const identity = { device_id: '1234567890123456789', iid: '56789', cdid: '11111111-1111-1111-1111-111111111111' };

test('SM3 标准单块与多块向量', () => {
  assert.equal(sm3('abc').toString('hex'), '66c7f0f462eeedd9d1f2d46bdc10e4e24167c4875cf2f7a2297da02b8f4ba8e0');
  assert.equal(sm3('abcd'.repeat(16)).toString('hex'), 'debe9ff92275b8a138604889c18e5a4d6fdb70e5387e5765293dcba39c0c5732');
});

test('固定时间与随机源，比对参考文件生成的 551 和账号签名摘要', t => {
  const key = require.resolve('../src/crypto/signer');
  const previous = require.cache[key];
  delete require.cache[key];
  t.after(() => {
    if (previous) require.cache[key] = previous;
    else delete require.cache[key];
  });
  t.mock.method(Date, 'now', () => 1700000000123);
  t.mock.method(Math, 'random', () => 0.375);
  t.mock.method(crypto, 'randomBytes', n => Buffer.alloc(n, 42));
  const { signPlayer, signedAccountRequest } = require('../src/crypto/signer');
  const player = signPlayer({
    query: 'aid=8662&device_id=123&version_name=7.3.9.32', body: Buffer.from('abc'),
    ts: 1700000000, randField: 23, ladonRandom: Buffer.from('abcd'),
  });
  assert.equal(hash(player), '75699bb91b2a4d840ce69872ec5dc39ced7204e3e6c1c40e7a24fa6d361fb89a');
  const args = ['/reading/user/info/v1/', { foo: 'a!()*中文' }, identity];
  const get = signedAccountRequest(...args);
  assert.equal(hash(get), '22a802d0952baba2e19d52d0ed4d5133a0e8894726f8bd8c5910d2f848a30765');
  assert.equal(Buffer.from(get.headers['x-argus'], 'base64').readUInt32LE(), 1700000000);
  assert.equal(Buffer.from(get.headers['x-ladon'], 'base64').readUInt32BE(), 1700000000);
  assert.match(get.headers['x-gorgon'], /^8404[\da-f]{48}$/);
  const payload = { book_id: '1234567890123456789' };
  const post = signedAccountRequest(...args, { payload });
  assert.equal(hash(post), '8add4a25363f520e6e7afb585ab19476a3024a539e0dce6e8748a403d5f68af6');
  const compressed = signedAccountRequest(...args, { payload, gzip: true });
  assert.equal(compressed.headers['Content-Encoding'], 'gzip');
  assert.deepEqual(gunzipSync(compressed.body), post.body);
});

test('账号签名只接受指定路径和有效设备，调用者不能更换目标主机', () => {
  const { signedAccountRequest } = require('../src/crypto/signer');
  for (const path of ['/reading/ugc/action/set/v1/', '/reading/user/info/v1/?a=b', '/reading/user/info/v1/../']) {
    assert.throws(() => signedAccountRequest(path, {}, identity), /不支持/);
  }
  assert.throws(() => signedAccountRequest('/reading/user/info/v1/', {}, { ...identity, iid: '0' }), /身份无效/);
  const request = signedAccountRequest('/reading/user/info/v1/', {}, identity, { host: 'example.com' });
  assert.equal(new URL(request.url).hostname, 'api5-normal-sinfonlinea.fqnovel.com');
});

test('大整数保护覆盖嵌套、数组及负数，字符串内容和非整数不变', () => {
  const { parseApiJson } = require('../src/hongguo-api');
  const data = parseApiJson('{"vid":1234567890123456,"data":[-9876543210987654321,1.25,1e3],"series_id":9999999999999999999,"s":"a\\"1234567890123456"}');
  assert.deepEqual(data, { vid: '1234567890123456', data: ['-9876543210987654321', 1.25, 1000],
    series_id: '9999999999999999999', s: 'a"1234567890123456' });
  assert.throws(() => parseApiJson('private-value'), /^Error: 接口未返回有效 JSON$/);
});

test('HEIC 封面转 byteimg，其他地址保持不变', () => {
  const { normalizeCover } = require('../src/hongguo-api');
  const key = 'f'.repeat(32);
  const expected = 'https://p3-novel.byteimg.com/novel-pic/' + key + '~tplv-shrink:640:0.image';
  assert.equal(normalizeCover('https://p.fqnovelpic.com/novel-pic/' + key + '.heic?a=2'), expected);
  assert.equal(normalizeCover(expected), expected);
  assert.equal(normalizeCover('a.jpg'), 'a.jpg');
});

test('错误文本不泄露凭据名、值、签名、完整网址或终端控制符', () => {
  const { safeMessage } = require('../src/session');
  for (const key of ['Cookie', 'sessionid', 'SESSIONID_SS', 'sid_guard', 'uid_tt', 'sid_tt', 'passport_csrf_token', 'x-argus']) {
    assert.equal(safeMessage(new Error('failed: "' + key + '": "private-value"; other=private')), '[敏感信息已隐藏]');
  }
  assert.equal(safeMessage('错误 https://test.invalid/path?_rticket=secret'), '错误 [url]');
  assert.doesNotMatch(safeMessage('x\n\x1b[2J'), /[\n\x1b]/);
});
