// SPDX-License-Identifier: GPL-3.0-only
// ttEncrypt and registration fields adapted from tsukiyo-zero/hongguoTV,
// commit 388931852ddc614db8b00775a3dc54c5ede6307f,
// kotlin-tv/core/src/main/kotlin/com/hongguotv/core/DeviceRegister.kt
// (itself adapted from charlie901208/HGTV feat/phone-login, GPL-3.0-only).
// 经 zfdang/hongguo-open-player 移植，只维护工具自己的设备文件。
'use strict';

const { readJson, writeJson } = require('./storage');
const { request, parseApiJson } = require('./protocol');
const { CookieJar } = require('./session');
const crypto = require('node:crypto');
const { gzipSync } = require('node:zlib');
const path = require('node:path');
const REGISTER_URL = 'https://log5-applog-lf.fqnovel.com/service/2/device_register/?tt_data=a&cronet_version=8d40f833_2026-03-03&ttnet_version=4.2.243.31-douyin&use_store_region_cookie=1';
const KDF_SALT = Buffer.from('4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58', 'hex');
const PLAYBACK_UA = 'com.phoenix.read/74332 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)';

const DEFAULT_VERIFIED_DEVICE = Object.freeze({
    device_id: '1624456208323876',
    iid: '1624456208327972',
    cdid: '91d56f7e-c027-4ce9-9a3c-229d59a13c3b',
    cookie: 'install_id=1624456208327972; store-region=cn-bj; store-region-src=did',
    created_at: 1794307248831,
});
function responseId(response, name) {
    const preferred = response?.[`${name}_str`];
    const value = preferred === undefined || preferred === null || preferred === '' ? response?.[name] : preferred;
    if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? String(value) : '';
    return typeof value === 'string' && /^\d{1,30}$/.test(value) && /[1-9]/.test(value) ? value : '';
}

function createRegistrationRequest() {
    const now = Date.now();
    const cdid = crypto.randomUUID();
    const header = {
        display_name: '红果免费短剧', update_version_code: 74332, manifest_version_code: 74332,
        app_version_minor: '7.4.3.32', aid: 8662, channel: 'update_64', package: 'com.phoenix.read',
        app_version: '7.4.3.32', version_code: 74332, sdk_version: '3.7.0-rc.34-fanqie-xiaoshuo',
        sdk_target_version: 29, git_hash: '3a88f4e', os: 'Android', os_version: '16', os_api: 36,
        device_model: '25053RT47C', device_brand: 'Redmi', device_manufacturer: 'Redmi',
        cpu_abi: 'arm64-v8a', release_build: 'b5e187f', density_dpi: 520, display_density: 'mdpi',
        resolution: '1280x2772', language: 'zh', timezone: 8, access: 'wifi', not_request_sender: 0,
        carrier: 'CHINA MOBILE', mcc_mnc: '46000', rom: 'eng.root.20231116.160340',
        rom_version: 'W528JS release-keys', cdid,
        sig_hash: '56a962410c494bbaf0b58dba20cae56f', openudid: crypto.randomBytes(8).toString('hex'),
        clientudid: crypto.randomUUID(), ipv6_list: [], region: 'CN', tz_name: 'Asia/Shanghai',
        tz_offset: 28800, sim_region: 'cn', sim_serial_number: [], oaid_may_support: false,
        req_id: crypto.randomUUID(), device_platform: 'android',
        custom: { account_region_src: 'fallback', account_region: 'cn', host_bit: 64, dragon_device_type: 'phone' }, pre_installed_channel: '',
        apk_first_install_time: now, is_system_app: 0, sdk_flavor: 'china', guest_mode: 0,
    };
    const compressed = gzipSync(Buffer.from(JSON.stringify({ magic_tag: 'ss_app_log', header, _gen_time: now })));
    const random = crypto.randomBytes(32);
    const derived = crypto.createHash('sha512').update(Buffer.concat([
        crypto.createHash('sha512').update(random).digest(), KDF_SALT,
    ])).digest();
    const cipher = crypto.createCipheriv('aes-128-cbc', derived.subarray(0, 16), derived.subarray(16, 32));
    const plaintext = Buffer.concat([crypto.createHash('sha512').update(compressed).digest(), compressed]);
    const data = Buffer.concat([Buffer.from('746305100000', 'hex'), random, cipher.update(plaintext), cipher.final()]);
    const options = {
        method: 'POST',
        headers: {
            'User-Agent': PLAYBACK_UA,
            Accept: 'application/json', 'Content-Type': 'application/octet-stream;tt-data=a',
            'log-encode-type': 'gzip', 'x-ss-dp': '8662', 'x-ss-req-ticket': String(now),
            'x-vc-bdturing-sdk-version': '4.0.3.cn', lc: '101', 'sdk-version': '2',
            'passport-sdk-version': '5051452', 'x-neptune': '-8|50:51:59:30:40:47:49:39',
            'x-ss-stub': crypto.createHash('md5').update(data).digest('hex').toUpperCase(),
        },
        body: data,
    };
    return { options, cdid };
}

async function registerDevice(fetchImpl) {
  const { options, cdid } = createRegistrationRequest();
  const response = await request(fetchImpl, REGISTER_URL, options, 8000);
  if (response.status !== 200) throw new Error('设备注册失败');
  const data = parseApiJson(response.text);
  const device_id = responseId(data, 'device_id');
  const iid = responseId(data, 'install_id');
  if (Number(data?.code ?? data?.Code ?? 0) !== 0 || !device_id || !iid) throw new Error('设备注册失败');

  const jar = new CookieJar();
  jar.absorb(response.cookies);
  const cookie = Object.entries(jar.snapshot())
    .filter(([name]) => !/^(ttreq|sessionid(?:_ss)?|uid_tt(?:_ss)?|sid_guard|sid_tt|passport_csrf_token|d_ticket)$/i.test(name))
    .map(([name, value]) => name + '=' + value).join('; ')
    || 'store-region=cn-bj; store-region-src=did; install_id=' + iid;
  return { device_id, iid, cdid, cookie, created_at: Date.now() };
}

async function getDevice(stateDir, { fetch: fetchImpl = globalThis.fetch, readOnly = false } = {}) {
  const file = path.join(stateDir, 'device.json');
  const stored = readJson(file);
  if (stored && responseId(stored, 'device_id') && responseId(stored, 'iid')
      && /^[a-f\d-]{36}$/i.test(stored.cdid)) return stored;
  if (readOnly) return DEFAULT_VERIFIED_DEVICE;
  const device = await registerDevice(fetchImpl).catch(() => DEFAULT_VERIFIED_DEVICE);
  await writeJson(file, device);
  return device;
}

module.exports = { getDevice, DEFAULT_VERIFIED_DEVICE };
