'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { writeJson } = require('../src/storage');

function fixture(t) {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(root, '.test-'));
  t.after(() => {
    if (path.dirname(dir) !== root || !path.basename(dir).startsWith('.test-')) throw new Error('临时路径异常');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const stateDir = path.join(dir, 'state');
  const dataFile = path.join(dir, 'user_data.json');
  const snapshot = path.join(stateDir, 'sync_state.json');
  const session = path.join(stateDir, 'session.json');
  const device = path.join(stateDir, 'device.json');
  async function loggedIn() {
    await writeJson(session, { cookies: { sessionid: 'fake-private' }, user: { user_id: '123', name: '小果' } });
    await writeJson(device, require('../src/device').DEFAULT_VERIFIED_DEVICE);
  }
  return { dir, stateDir, dataFile, snapshot, session, device, loggedIn };
}

function response(data, headers, status = 200) {
  return new Response(typeof data === 'string' ? data : JSON.stringify(data), { status, headers });
}

module.exports = { fixture, response };
