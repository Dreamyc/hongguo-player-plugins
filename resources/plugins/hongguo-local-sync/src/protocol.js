'use strict';

// 整段跳过已有字符串；同时识别数组元素，保留浮点数和指数形式。
function parseApiJson(raw) {
  const tokens = /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
  try {
    return JSON.parse(String(raw).replace(tokens, token => /^-?\d{16,}$/.test(token) ? '"' + token + '"' : token));
  } catch {
    throw new Error('接口未返回有效 JSON');
  }
}

async function request(fetchImpl, url, options, timeout = 15000) {
  const limit = 4 * 1024 * 1024;
  try {
    const response = await fetchImpl(url, { ...options, redirect: 'manual', signal: AbortSignal.timeout(timeout) });
    const headers = response.headers;
    let text;
    if (response.body?.[Symbol.asyncIterator]) {
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > limit) throw new Error();
        chunks.push(chunk);
      }
      text = Buffer.concat(chunks).toString();
    } else {
      text = await response.text();
      if (Buffer.byteLength(text) > limit) throw new Error();
    }
    return {
      text, status: response.status,
      cookies: headers?.getSetCookie?.() ?? headers?.get?.('set-cookie') ?? headers?.['set-cookie'],
      location: headers?.get?.('location') ?? headers?.location,
    };
  } catch {
    // 不传播原始网络异常，避免在 URL、请求头或响应片段中泄露登录信息。
    throw new Error('网络请求失败、超时或响应超过 4 MiB');
  }
}

module.exports = { parseApiJson, request };
