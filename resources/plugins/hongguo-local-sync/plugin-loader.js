'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

function buildInjectedScript(syncInfo) {
  const payload = JSON.stringify({
    available: Boolean(syncInfo.available),
    url: syncInfo.url || '',
    origin: syncInfo.origin || '',
    error: syncInfo.error || '',
  });
  return `(() => {
    if (window.__hgLocalSyncPluginInstalled) {
      window.__hgLocalSyncInfo = ${payload};
      return;
    }
    window.__hgLocalSyncPluginInstalled = true;
    window.__hgLocalSyncInfo = ${payload};

    const style = document.createElement('style');
    style.id = 'hg-local-sync-plugin-style';
    style.textContent = \`
      .hg-sync-overlay {
        position: fixed; inset: 0; z-index: 9999;
        background: rgba(8, 10, 16, 0.68);
        backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
        display: flex; align-items: center; justify-content: center; padding: 24px;
      }
      .hg-sync-modal {
        width: min(780px, 94vw); height: min(760px, 88vh);
        background: rgba(20, 21, 28, 0.96);
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 22px; box-shadow: 0 28px 80px rgba(0, 0, 0, 0.58);
        display: flex; flex-direction: column; overflow: hidden;
      }
      .hg-sync-header {
        display: flex; align-items: center; justify-content: space-between;
        padding: 12px 18px; border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        background: rgba(28, 29, 36, 0.9); color: #f5f5f7;
        font: 600 14px/1.4 -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei", sans-serif;
      }
      .hg-sync-title { display: flex; align-items: center; gap: 10px; }
      .hg-sync-dot { width: 9px; height: 9px; border-radius: 50%; background: #30d158; box-shadow: 0 0 10px rgba(48, 209, 88, 0.6); }
      .hg-sync-close {
        appearance: none; border: none; background: rgba(255,255,255,0.08); color: #f5f5f7;
        width: 28px; height: 28px; border-radius: 50%; cursor: pointer; font-size: 14px;
        display: grid; place-items: center;
      }
      .hg-sync-close:hover { background: rgba(255,255,255,0.16); }
      .hg-sync-body { flex: 1; min-height: 0; display: flex; flex-direction: column; }
      .hg-sync-iframe { width: 100%; height: 100%; border: none; background: #111217; }
      .hg-sync-error {
        flex: 1; display: grid; place-items: center; padding: 24px;
        color: #ff6961; font-size: 14px; text-align: center;
      }
    \`;
    document.head.appendChild(style);

    function refreshActiveCollection() {
      try {
        const activeNav = document.querySelector('.nav-item.active');
        const label = activeNav ? activeNav.textContent : '';
        if (label && (label.includes('历史') || label.includes('收藏'))) {
          activeNav.click();
        }
      } catch (_) {}
    }

    function closeSyncModal() {
      const el = document.getElementById('hg-local-sync-overlay');
      if (el) el.remove();
      refreshActiveCollection();
    }

    function openSyncModal() {
      try { window.__app?.closeAppMenu?.(); } catch (_) {}
      const existing = document.getElementById('hg-local-sync-overlay');
      if (existing) existing.remove();

      const info = window.__hgLocalSyncInfo || {};
      const isLight = document.documentElement.dataset.hgTheme === 'antigravity-light';
      const overlay = document.createElement('div');
      overlay.id = 'hg-local-sync-overlay';
      overlay.className = 'hg-sync-overlay';
      overlay.addEventListener('click', e => { if (e.target === overlay) closeSyncModal(); });

      const modal = document.createElement('div');
      modal.className = 'hg-sync-modal';
      if (isLight) {
        modal.style.background = 'rgba(255, 255, 255, 0.96)';
        modal.style.borderColor = 'rgba(15, 23, 42, 0.10)';
      }
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');

      const header = document.createElement('div');
      header.className = 'hg-sync-header';
      if (isLight) {
        header.style.background = 'rgba(248, 249, 251, 0.94)';
        header.style.color = '#111318';
        header.style.borderBottomColor = 'rgba(15, 23, 42, 0.08)';
      }
      header.innerHTML = '<div class="hg-sync-title"><span class="hg-sync-dot"></span><span>云端账号同步</span></div>';
      const closeBtn = document.createElement('button');
      closeBtn.className = 'hg-sync-close';
      if (isLight) {
        closeBtn.style.background = 'rgba(15, 23, 42, 0.07)';
        closeBtn.style.color = '#111318';
      }
      closeBtn.type = 'button';
      closeBtn.title = '关闭 (Esc)';
      closeBtn.textContent = '✕';
      closeBtn.addEventListener('click', closeSyncModal);
      header.appendChild(closeBtn);

      const body = document.createElement('div');
      body.className = 'hg-sync-body';
      if (info.available && info.url) {
        const iframe = document.createElement('iframe');
        iframe.className = 'hg-sync-iframe';
        try {
          const u = new URL(info.url);
          u.searchParams.set('theme', isLight ? 'light' : 'dark');
          iframe.src = u.toString();
        } catch (_) {
          iframe.src = info.url;
        }
        if (isLight) iframe.style.background = '#f5f5f7';
        iframe.title = '红果云端账号同步';
        body.appendChild(iframe);
      } else {
        const err = document.createElement('div');
        err.className = 'hg-sync-error';
        err.textContent = info.error || '本地同步服务尚未就绪，请稍后重试';
        body.appendChild(err);
      }

      modal.append(header, body);
      overlay.appendChild(modal);
      document.body.appendChild(overlay);
    }

    function injectMenuItem(menu) {
      if (!menu || menu.querySelector('[data-hg-sync-menu-item]')) return;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dropdown-item';
      btn.setAttribute('data-hg-sync-menu-item', '1');
      btn.innerHTML = '<span class="dropdown-icon">☁️</span><span class="dropdown-label">云端账号同步</span>';
      btn.addEventListener('click', e => {
        e.stopPropagation();
        openSyncModal();
      });
      const divider = document.createElement('div');
      divider.className = 'dropdown-divider';
      divider.setAttribute('data-hg-sync-divider', '1');
      menu.insertBefore(divider, menu.firstChild);
      menu.insertBefore(btn, menu.firstChild);
    }

    const observer = new MutationObserver(() => {
      const menu = document.querySelector('.header-dropdown-menu');
      if (menu) injectMenuItem(menu);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const existingMenu = document.querySelector('.header-dropdown-menu');
    if (existingMenu) injectMenuItem(existingMenu);

    window.addEventListener('keydown', e => {
      if (e.key === 'Escape' && document.getElementById('hg-local-sync-overlay')) {
        e.preventDefault();
        e.stopPropagation();
        closeSyncModal();
      }
    }, true);

    window.addEventListener('message', event => {
      const info = window.__hgLocalSyncInfo || {};
      if (!info.origin || event.origin !== info.origin) return;
      if (event.data && event.data.type === 'hongguo-sync-updated') {
        refreshActiveCollection();
      }
    });
  })();`;
}

function register({ app, pluginDir }) {
  let companionProc = null;
  let companionPromise = null;
  let companionInfo = { available: false, url: '', origin: '', error: '' };
  let cspHooked = false;
  let exitSyncTriggered = false;

  function triggerExitBackgroundSync() {
    if (exitSyncTriggered) return;
    exitSyncTriggered = true;
    try {
      const cliPath = path.join(pluginDir, 'src', 'cli.js');
      if (!fs.existsSync(cliPath)) return;
      const dataDir = path.join(app.getPath('userData'), 'data');
      const stateDir = path.join(dataDir, 'hongguo-local-sync', '.state');
      const dataFile = path.join(dataDir, 'user_data.json');
      const sessionFile = path.join(stateDir, 'session.json');
      if (!fs.existsSync(sessionFile)) return;
      let syncOnExit = true;
      const configFile = path.join(stateDir, 'ui_config.json');
      if (fs.existsSync(configFile)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(configFile, 'utf8'));
          if (parsed && parsed.syncOnExit === false) syncOnExit = false;
        } catch (_) {}
      }
      if (!syncOnExit) return;
      const child = spawn(
        process.execPath,
        [cliPath, 'sync', '--delay', '1500', '--data-file', dataFile, '--state-dir', stateDir],
        {
          cwd: pluginDir,
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        }
      );
      child.unref();
    } catch (_) {}
  }

  function stopCompanion() {
    if (!companionProc) return;
    const proc = companionProc;
    companionProc = null;
    try { proc.stdin?.end(); } catch (_) {}
    try { proc.kill(); } catch (_) {}
  }

  function startCompanion() {
    if (companionInfo.available && companionProc && !companionProc.killed) {
      return Promise.resolve(companionInfo);
    }
    if (companionPromise) return companionPromise;

    const cliPath = path.join(pluginDir, 'src', 'cli.js');
    if (!fs.existsSync(cliPath)) {
      companionInfo = { available: false, url: '', origin: '', error: '插件缺少 src/cli.js' };
      return Promise.resolve(companionInfo);
    }

    const dataDir = path.join(app.getPath('userData'), 'data');
    const stateDir = path.join(dataDir, 'hongguo-local-sync', '.state');
    const dataFile = path.join(dataDir, 'user_data.json');

    companionPromise = new Promise(resolve => {
      let settled = false;
      const finish = info => {
        if (settled) return;
        settled = true;
        companionInfo = info;
        resolve(info);
      };
      try {
        const proc = spawn(
          process.execPath,
          [cliPath, 'serve', '--port', '0', '--data-file', dataFile, '--state-dir', stateDir, '--parent-stdin'],
          {
            cwd: pluginDir,
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
          }
        );
        companionProc = proc;
        let stdoutBuf = '';
        const timer = setTimeout(() => {
          finish({ available: false, url: '', origin: '', error: '本地同步服务启动超时' });
        }, 8000);

        proc.stdout.setEncoding('utf8');
        proc.stdout.on('data', chunk => {
          stdoutBuf += chunk;
          const idx = stdoutBuf.indexOf('\n');
          if (idx < 0) return;
          const line = stdoutBuf.slice(0, idx).trim();
          try {
            const parsed = JSON.parse(line);
            if (parsed && parsed.ready && parsed.url && parsed.port) {
              clearTimeout(timer);
              const sep = parsed.url.includes('?') ? '&' : '?';
              finish({
                available: true,
                url: `${parsed.url}${sep}theme=dark`,
                origin: `http://127.0.0.1:${parsed.port}`,
                error: '',
              });
            }
          } catch (_) {}
        });

        proc.on('error', () => {
          clearTimeout(timer);
          if (companionProc === proc) companionProc = null;
          finish({ available: false, url: '', origin: '', error: '本地同步服务启动失败' });
        });

        proc.on('exit', () => {
          clearTimeout(timer);
          if (companionProc === proc) companionProc = null;
          companionPromise = null;
          if (!settled) finish({ available: false, url: '', origin: '', error: '本地同步服务已退出' });
        });
      } catch (err) {
        finish({ available: false, url: '', origin: '', error: err?.message || '启动同步服务失败' });
      }
    });
    return companionPromise;
  }

  app.on('browser-window-created', (_event, win) => {
    const injectIntoWindow = async () => {
      try {
        const currentUrl = win.webContents.getURL() || '';
        if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(currentUrl)) return;
        const info = await startCompanion();
        if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
          await win.webContents.executeJavaScript(buildInjectedScript(info), true);
        }
      } catch (_) {}
    };

    win.webContents.on('did-finish-load', injectIntoWindow);
  });

  app.whenReady().then(() => { startCompanion().catch(() => {}); });
  app.on('before-quit', () => {
    stopCompanion();
    triggerExitBackgroundSync();
  });
  app.on('will-quit', () => {
    stopCompanion();
    triggerExitBackgroundSync();
  });
}

module.exports = { register };
