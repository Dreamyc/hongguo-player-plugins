'use strict';

const http = require('node:http');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const { safeMessage } = require('./session');

function openBrowser(url, onError) {
  const [program, args] = process.platform === 'win32'
    ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
    : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
  const child = spawn(program, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.once('error', onError);
  child.unref();
}

function page(qrcode, nonce) {
  return `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>红果扫码登录</title>
<style>
  body{margin:0;background:#faf6f2;color:#251b1b;font:16px/1.6 system-ui,sans-serif;
       display:grid;place-items:center;min-height:100vh;text-align:center}
  main{max-width:90vw;padding:30px;box-sizing:border-box;border-radius:22px;background:white;
       box-shadow:0 12px 52px #72312e13}
  h1{font-size:24px;margin:0}img{width:min(250px,70vw);margin:18px 0}
  p{margin:0;color:#a52b27}small{color:#765f58}
</style>
<main><h1>红果扫码登录</h1>
<img src="${qrcode}" alt="红果登录二维码">
<p id="state">请使用红果短剧 App 扫码</p>
<small>登录成功后可以关闭此页</small></main>
<script nonce="${nonce}">
const msg = document.querySelector('#state');
async function poll() {
  try {
    const data = await (await fetch('./status', {cache:'no-store'})).json();
    if (data.status === 'pending') {
      if (data.scanned) msg.textContent = '已扫码，请在手机上确认';
      setTimeout(poll, 2000);
      return;
    }
    document.querySelector('img').hidden = true;
    msg.textContent = data.status === 'confirmed' ? '登录成功，' + data.name : data.message;
  } catch { msg.textContent = '服务已关闭，请查看终端提示'; }
}
setTimeout(poll, 1000);
</script></html>`;
}

async function startLoginServer(api) {
  const { token, qrcode, expire_at } = await api.startQrLogin();
  if (!/^data:image\/png;base64,[a-z\d+/]+=*$/i.test(qrcode)) throw new Error('二维码格式无效');
  const root = '/' + randomBytes(16).toString('hex') + '/';
  const nonce = randomBytes(16).toString('base64');
  let host, timer, complete, polling, closed = false;
  const done = new Promise(resolve => { complete = resolve; });
  function close(result = { status: 'closed' }) {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    server.close();
    complete(result);
  }

  async function poll() {
    try {
      const state = await api.pollQrLogin(token);
      if (state.status === 'confirmed') return { status: 'confirmed', name: safeMessage(state.user.name || '红果用户') };
      if (state.status === 'pending') return { status: 'pending', scanned: Boolean(state.scanned) };
      return { status: 'expired', message: '扫码已取消或过期，请重新运行 login' };
    } catch (error) {
      return { status: 'error', message: safeMessage(error) };
    }
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy',
      "default-src 'none'; script-src 'nonce-" + nonce + "'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; frame-ancestors 'none'");
    if (req.method !== 'GET' || req.headers.host !== host || closed) return res.writeHead(403).end();
    if (req.url === root) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page(qrcode, nonce));
    } else if (req.url === root + 'status') {
      polling ??= poll();
      const result = await polling;
      polling = null;
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(result));
      if (result.status !== 'pending') close(result);
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  host = '127.0.0.1:' + server.address().port;
  timer = setTimeout(() => close({ status: 'expired', message: '二维码已过期，请重新运行 login' }),
    Math.max(1000, Math.min(1800000, expire_at - Date.now() + 5000)));
  return { url: 'http://' + host + root, close, done };
}

module.exports = { startLoginServer, openBrowser };
