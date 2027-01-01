'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { randomBytes } = require('node:crypto');
const { screen } = require('electron');

const VALID_THEMES = ['antigravity-light', 'antigravity-dark', 'classic'];
const VALID_TABS = ['hot-drama', 'actors', 'real-drama', 'comic-drama', 'ai-drama', 'history', 'favorites'];
const TITLEBAR_COLORS = {
  'antigravity-light': { color: '#fafbfc', symbolColor: '#111318', height: 60 },
  'antigravity-dark': { color: '#0e0f13', symbolColor: '#f3f5f8', height: 60 },
  classic: { color: '#14171f', symbolColor: '#ffffff', height: 60 },
};

function sanitizeHiddenTabs(list) {
  if (!Array.isArray(list)) return [];
  const unique = [...new Set(list.filter(id => VALID_TABS.includes(id)))];
  if (unique.length >= VALID_TABS.length) return unique.slice(0, VALID_TABS.length - 1);
  return unique;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > 8192) { req.destroy(); reject(new Error('Body too large')); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { resolve({}); }
    });
    req.on('error', reject);
  });
}

function buildEnhanceScript({ cssText, bridgeUrl, token, initialState }) {
  return `(() => {
    const BRIDGE_URL = ${JSON.stringify(bridgeUrl)};
    const BRIDGE_TOKEN = ${JSON.stringify(token)};
    const CSS_TEXT = ${JSON.stringify(cssText)};
    const NAV_TABS = [
      { id: 'hot-drama', match: '热门榜单', label: '🔥 热门榜单' },
      { id: 'actors', match: '剧星榜', label: '🌟 剧星榜' },
      { id: 'real-drama', match: '真人短剧', label: '🎭 真人短剧' },
      { id: 'comic-drama', match: '精品漫剧', label: '🎨 精品漫剧' },
      { id: 'ai-drama', match: 'AI 短剧', label: '🤖 AI 短剧' },
      { id: 'history', match: '观影历史', label: '🕒 观影历史' },
      { id: 'favorites', match: '我的收藏', label: '⭐ 我的收藏' },
    ];
    let state = {
      pinned: Boolean(${JSON.stringify(Boolean(initialState.pinned))}),
      theme: ${JSON.stringify(initialState.theme || 'antigravity-light')},
      hiddenTabs: Array.isArray(${JSON.stringify(initialState.hiddenTabs || [])}) ? ${JSON.stringify(initialState.hiddenTabs || [])} : [],
      miniMode: Boolean(${JSON.stringify(Boolean(initialState.miniMode))}),
    };

    const MINI_ENTER_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2.5"/><rect x="12" y="11" width="7" height="6" rx="1.2" fill="currentColor" fill-opacity="0.25"/><path d="M6 8l4 4"/><path d="M10 8v4H6"/></svg>';
    const MINI_EXIT_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2.5"/><path d="M14 10l-5 5"/><path d="M10 10h4v4"/></svg>';
    const PIN_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>';

    function getFirstVisibleTabId(hiddenList = state.hiddenTabs) {
      const hidden = new Set(hiddenList);
      const found = NAV_TABS.find(t => !hidden.has(t.id));
      return found ? found.id : 'hot-drama';
    }

    function tagNavButtons() {
      document.querySelectorAll('.nav-tabs .nav-item').forEach(btn => {
        if (btn.dataset.hgTab) return;
        const text = (btn.textContent || '').trim();
        const hit = NAV_TABS.find(t => text.includes(t.match));
        if (hit) btn.dataset.hgTab = hit.id;
      });
    }

    function ensureValidActiveTab() {
      try {
        const vm = window.__app;
        if (!vm || !vm.currentTab || typeof vm.switchTab !== 'function') return;
        if (vm.viewMode === 'theater') return;
        const hidden = new Set(state.hiddenTabs || []);
        if (hidden.has(vm.currentTab)) {
          vm.switchTab(getFirstVisibleTabId());
        }
      } catch (_) {}
    }

    function applyHiddenTabs(hiddenTabs) {
      const validIds = NAV_TABS.map(t => t.id);
      const next = [...new Set((Array.isArray(hiddenTabs) ? hiddenTabs : []).filter(id => validIds.includes(id)))];
      if (next.length >= validIds.length) return false;
      state.hiddenTabs = next;
      try { localStorage.setItem('hg_hidden_tabs', JSON.stringify(next)); } catch (_) {}

      tagNavButtons();
      let tabStyle = document.getElementById('hg-hidden-tabs-css');
      if (!tabStyle) {
        tabStyle = document.createElement('style');
        tabStyle.id = 'hg-hidden-tabs-css';
        document.head.appendChild(tabStyle);
      }
      tabStyle.textContent = next
        .map(id => '.nav-tabs .nav-item[data-hg-tab="' + id + '"] { display: none !important; }')
        .join('\\n');

      const hiddenSet = new Set(next);
      document.querySelectorAll('.hg-nav-toggle-row').forEach(row => {
        const visible = !hiddenSet.has(row.dataset.tabId);
        row.classList.toggle('is-visible-tab', visible);
        row.classList.toggle('is-hidden-tab', !visible);
        row.setAttribute('aria-checked', String(visible));
      });
      const resetBtn = document.getElementById('hg-reset-tabs-btn');
      if (resetBtn) resetBtn.hidden = next.length === 0;

      ensureValidActiveTab();
      return true;
    }

    function applyTheme(theme) {
      const valid = ['antigravity-light', 'antigravity-dark', 'classic'].includes(theme) ? theme : 'antigravity-light';
      state.theme = valid;
      document.documentElement.dataset.hgTheme = valid;
      try { localStorage.setItem('hg_ui_theme', valid); } catch (_) {}
      document.querySelectorAll('.hg-theme-option').forEach(el => {
        const active = el.dataset.theme === valid;
        el.classList.toggle('active', active);
        if (el.lastElementChild) el.lastElementChild.textContent = active ? '✓' : '';
      });
      try {
        const info = window.__hgLocalSyncInfo;
        if (info && info.url) {
          const u = new URL(info.url);
          u.searchParams.set('theme', valid === 'antigravity-light' ? 'light' : 'dark');
          info.url = u.toString();
        }
      } catch (_) {}
    }

    function applyPin(pinned) {
      state.pinned = Boolean(pinned);
      for (const id of ['hg-pin-btn', 'hg-mini-pin-btn']) {
        const btn = document.getElementById(id);
        if (btn) {
          btn.classList.toggle('is-pinned', state.pinned);
          btn.title = state.pinned ? '取消窗口置顶 (Alt+T)' : '置顶窗口到最前台 (Alt+T)';
          btn.setAttribute('aria-pressed', String(state.pinned));
        }
      }
      const menuLabel = document.querySelector('[data-hg-pin-menu-label]');
      if (menuLabel) menuLabel.textContent = state.pinned ? '取消窗口置顶' : '置顶窗口到最前台';
    }

    function applyMiniUi(mini) {
      state.miniMode = Boolean(mini);
      if (state.miniMode) {
        document.documentElement.dataset.hgMini = '1';
      } else {
        delete document.documentElement.dataset.hgMini;
        delete document.documentElement.dataset.hgMiniHover;
      }
      const btn = document.getElementById('hg-mini-player-btn');
      if (btn) {
        btn.classList.toggle('is-active', state.miniMode);
        btn.title = state.miniMode ? '退出小窗播放模式 (M / Esc)' : '小窗播放模式 (M)';
        btn.setAttribute('aria-pressed', String(state.miniMode));
        btn.innerHTML = state.miniMode ? MINI_EXIT_SVG : MINI_ENTER_SVG;
      }
    }

    // 注入/更新样式表
    let styleEl = document.getElementById('hg-antigravity-theme-css');
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'hg-antigravity-theme-css';
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = CSS_TEXT;
    applyTheme(state.theme);
    applyHiddenTabs(state.hiddenTabs);
    applyMiniUi(state.miniMode);

    if (window.__hgUiEnhanceInstalled) {
      applyPin(state.pinned);
      return;
    }
    window.__hgUiEnhanceInstalled = true;

    async function callBridge(endpoint, body, method = 'POST') {
      const opts = {
        method,
        headers: { 'X-Enhance-Token': BRIDGE_TOKEN },
        cache: 'no-store',
      };
      if (method !== 'GET') {
        opts.headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(body || {});
      }
      const res = await fetch(BRIDGE_URL + endpoint, opts);
      if (!res.ok) throw new Error('Bridge error ' + res.status);
      return res.json();
    }

    async function togglePin() {
      try {
        const next = await callBridge('/api/pin', { pinned: !state.pinned });
        applyPin(next.pinned);
      } catch (_) {}
    }

    async function selectTheme(theme) {
      applyTheme(theme);
      try {
        const next = await callBridge('/api/theme', { theme });
        applyTheme(next.theme);
      } catch (_) {}
    }

    async function persistHiddenTabs(nextHidden) {
      try {
        const saved = await callBridge('/api/nav-tabs', { hiddenTabs: nextHidden });
        if (Array.isArray(saved.hiddenTabs)) applyHiddenTabs(saved.hiddenTabs);
      } catch (_) {}
    }

    function detectVideoAspect() {
      const video = document.querySelector('video.video-element');
      if (video && video.videoWidth > 0 && video.videoHeight > 0 && video.videoWidth > video.videoHeight) {
        return 'landscape';
      }
      return 'portrait';
    }

    async function setMiniMode(nextMini) {
      const target = Boolean(nextMini);
      if (target && document.fullscreenElement) {
        try { await document.exitFullscreen(); } catch (_) {}
      }
      applyMiniUi(target);
      if (!target) {
        lastSentMiniHover = false;
      }
      try {
        const res = await callBridge('/api/mini-mode', {
          mini: target,
          aspect: detectVideoAspect(),
        });
        applyMiniUi(res.miniMode);
      } catch (_) {}
    }

    function toggleMiniMode() {
      setMiniMode(!state.miniMode);
    }

    // ── 小窗模式悬停检测（全窗口任意位置含上半部分悬停即显示，移出窗口立即隐藏） ──
    let lastSentMiniHover = false;
    function syncNativeMiniHover(hovered) {
      if (!state.miniMode || lastSentMiniHover === hovered) return;
      lastSentMiniHover = hovered;
      callBridge('/api/mini-hover', { hover: hovered }).catch(() => {});
    }

    function setMiniHover(hovered) {
      if (!state.miniMode) return;
      if (hovered) {
        document.documentElement.dataset.hgMiniHover = '1';
        syncNativeMiniHover(true);
      } else {
        delete document.documentElement.dataset.hgMiniHover;
        syncNativeMiniHover(false);
      }
    }

    function onMiniPointerActivity() {
      if (!state.miniMode) return;
      setMiniHover(true);
    }

    window.__hgSetMiniHoverFromMain = hovered => {
      if (!state.miniMode) return;
      lastSentMiniHover = Boolean(hovered);
      if (hovered) {
        document.documentElement.dataset.hgMiniHover = '1';
      } else {
        delete document.documentElement.dataset.hgMiniHover;
      }
    };

    document.documentElement.addEventListener('mouseenter', onMiniPointerActivity);
    document.documentElement.addEventListener('mousemove', onMiniPointerActivity, { passive: true });
    document.documentElement.addEventListener('mouseleave', () => setMiniHover(false));
    window.addEventListener('mouseout', e => {
      if (!e.relatedTarget && !e.toElement) setMiniHover(false);
    });

    function showPopoverHint(text, isWarn = false) {
      const hint = document.getElementById('hg-popover-hint');
      if (!hint) return;
      hint.textContent = text;
      hint.classList.toggle('warn', isWarn);
      clearTimeout(showPopoverHint._t);
      if (isWarn) {
        showPopoverHint._t = setTimeout(() => {
          hint.textContent = '右键顶部导航栏也可快速打开此设置';
          hint.classList.remove('warn');
        }, 2200);
      }
    }

    function ensureThemePopover() {
      let pop = document.getElementById('hg-theme-popover');
      if (pop) return pop;
      pop = document.createElement('div');
      pop.id = 'hg-theme-popover';
      pop.className = 'hg-theme-popover';
      pop.hidden = true;

      const themeTitle = document.createElement('div');
      themeTitle.className = 'hg-theme-popover-title';
      themeTitle.innerHTML = '<span>外观主题</span>';
      pop.appendChild(themeTitle);

      const options = [
        { id: 'antigravity-light', label: '反重力极简（浅色）', swatch: 'linear-gradient(135deg,#ffffff,#e5e7eb)' },
        { id: 'antigravity-dark', label: '反重力暗夜（深色）', swatch: 'linear-gradient(135deg,#1e212a,#0c0d10)' },
        { id: 'classic', label: '原版暗黑', swatch: 'linear-gradient(135deg,#ff3355,#14171f)' },
      ];
      for (const opt of options) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'hg-theme-option' + (state.theme === opt.id ? ' active' : '');
        btn.dataset.theme = opt.id;
        btn.innerHTML = '<span class="hg-theme-left"><span class="hg-theme-swatch" style="background:' + opt.swatch + '"></span><span>' + opt.label + '</span></span>' +
          '<span style="font-size:12px;">' + (state.theme === opt.id ? '✓' : '') + '</span>';
        btn.addEventListener('click', () => selectTheme(opt.id));
        pop.appendChild(btn);
      }

      const divider = document.createElement('div');
      divider.className = 'hg-popover-divider';
      pop.appendChild(divider);

      const navHeader = document.createElement('div');
      navHeader.className = 'hg-theme-popover-title';
      navHeader.innerHTML = '<span>顶栏栏目显示</span>';
      const resetBtn = document.createElement('button');
      resetBtn.id = 'hg-reset-tabs-btn';
      resetBtn.type = 'button';
      resetBtn.className = 'hg-popover-reset-btn';
      resetBtn.textContent = '全部显示';
      resetBtn.hidden = (state.hiddenTabs || []).length === 0;
      resetBtn.addEventListener('click', () => {
        applyHiddenTabs([]);
        persistHiddenTabs([]);
      });
      navHeader.appendChild(resetBtn);
      pop.appendChild(navHeader);

      const hiddenSet = new Set(state.hiddenTabs || []);
      for (const tab of NAV_TABS) {
        const row = document.createElement('button');
        row.type = 'button';
        const visible = !hiddenSet.has(tab.id);
        row.className = 'hg-nav-toggle-row ' + (visible ? 'is-visible-tab' : 'is-hidden-tab');
        row.dataset.tabId = tab.id;
        row.setAttribute('role', 'switch');
        row.setAttribute('aria-checked', String(visible));
        row.innerHTML = '<span>' + tab.label + '</span><span class="hg-mini-switch"></span>';
        row.addEventListener('click', () => {
          const cur = new Set(state.hiddenTabs || []);
          if (cur.has(tab.id)) {
            cur.delete(tab.id);
          } else {
            if (cur.size >= NAV_TABS.length - 1) {
              showPopoverHint('至少保留 1 个显示栏目', true);
              return;
            }
            cur.add(tab.id);
          }
          const next = [...cur];
          if (applyHiddenTabs(next)) persistHiddenTabs(next);
        });
        pop.appendChild(row);
      }

      const hint = document.createElement('div');
      hint.id = 'hg-popover-hint';
      hint.className = 'hg-popover-hint';
      hint.textContent = '右键顶部导航栏也可快速打开此设置';
      pop.appendChild(hint);

      document.body.appendChild(pop);
      return pop;
    }

    function openPopoverAt(x) {
      const pop = ensureThemePopover();
      if (typeof x === 'number' && Number.isFinite(x)) {
        const rightOffset = Math.max(12, Math.min(window.innerWidth - 260, window.innerWidth - x - 120));
        pop.style.right = rightOffset + 'px';
      } else {
        pop.style.right = '';
      }
      pop.hidden = false;
    }

    function injectHeaderButtons() {
      const headerRight = document.querySelector('.header-right');
      const menuContainer = document.querySelector('.header-menu-container');
      if (!headerRight || !menuContainer || document.getElementById('hg-enh-actions')) return;

      const wrap = document.createElement('div');
      wrap.id = 'hg-enh-actions';
      wrap.className = 'hg-enh-actions';

      const pinBtn = document.createElement('button');
      pinBtn.id = 'hg-pin-btn';
      pinBtn.type = 'button';
      pinBtn.className = 'hg-enh-btn' + (state.pinned ? ' is-pinned' : '');
      pinBtn.title = state.pinned ? '取消窗口置顶 (Alt+T)' : '置顶窗口到最前台 (Alt+T)';
      pinBtn.innerHTML = PIN_SVG;
      pinBtn.addEventListener('click', e => { e.stopPropagation(); togglePin(); });

      const themeBtn = document.createElement('button');
      themeBtn.id = 'hg-theme-btn';
      themeBtn.type = 'button';
      themeBtn.className = 'hg-enh-btn';
      themeBtn.title = '外观主题与顶栏栏目显示';
      themeBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18V3z" fill="currentColor" stroke="none"/></svg>';
      themeBtn.addEventListener('click', e => {
        e.stopPropagation();
        const pop = ensureThemePopover();
        pop.style.right = '';
        pop.hidden = !pop.hidden;
      });

      wrap.append(pinBtn, themeBtn);
      headerRight.insertBefore(wrap, menuContainer);
      applyPin(state.pinned);
    }

    function injectMiniResizeHandles() {
      if (document.getElementById('hg-mini-resizers')) return;
      const host = document.createElement('div');
      host.id = 'hg-mini-resizers';
      host.className = 'hg-mini-resizers';

      const dirs = ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'];
      let activeDrag = null;
      let rafPending = false;
      let pendingBounds = null;

      function flushBounds(save = false) {
        if (!pendingBounds) return;
        const payload = { ...pendingBounds, save };
        pendingBounds = null;
        callBridge('/api/bounds', payload).catch(() => {});
      }

      for (const dir of dirs) {
        const handle = document.createElement('div');
        handle.className = 'hg-resize-handle hg-resize-' + dir;
        handle.dataset.dir = dir;
        handle.addEventListener('pointerdown', async e => {
          if (!state.miniMode || e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          try { handle.setPointerCapture(e.pointerId); } catch (_) {}
          const startX = e.screenX;
          const startY = e.screenY;
          let startBounds;
          try {
            startBounds = await callBridge('/api/bounds', null, 'GET');
          } catch (_) {
            return;
          }
          if (!startBounds || !startBounds.width) return;
          activeDrag = { dir, startX, startY, startBounds, pointerId: e.pointerId, handle };
        });

        handle.addEventListener('pointermove', e => {
          if (!activeDrag || activeDrag.handle !== handle) return;
          e.preventDefault();
          const dx = e.screenX - activeDrag.startX;
          const dy = e.screenY - activeDrag.startY;
          const minW = 200;
          const minH = 140;
          let { x, y, width, height } = activeDrag.startBounds;

          if (dir.includes('e')) {
            width = Math.max(minW, width + dx);
          }
          if (dir.includes('s')) {
            height = Math.max(minH, height + dy);
          }
          if (dir.includes('w')) {
            const nextW = Math.max(minW, width - dx);
            x += (width - nextW);
            width = nextW;
          }
          if (dir.includes('n')) {
            const nextH = Math.max(minH, height - dy);
            y += (height - nextH);
            height = nextH;
          }

          pendingBounds = {
            x: Math.round(x),
            y: Math.round(y),
            width: Math.round(width),
            height: Math.round(height),
          };
          if (!rafPending) {
            rafPending = true;
            requestAnimationFrame(() => {
              rafPending = false;
              flushBounds(false);
            });
          }
        });

        const endDrag = e => {
          if (!activeDrag || activeDrag.handle !== handle) return;
          try { handle.releasePointerCapture(e.pointerId); } catch (_) {}
          activeDrag = null;
          if (pendingBounds) {
            flushBounds(true);
          } else {
            callBridge('/api/bounds', { save: true }).catch(() => {});
          }
        };
        handle.addEventListener('pointerup', endDrag);
        handle.addEventListener('pointercancel', endDrag);
        host.appendChild(handle);
      }

      document.body.appendChild(host);
    }

    // ── 小窗全画面平滑拖拽（顶栏空白处 + 视频画面均可直接拖动，单击仍正常暂停/播放） ──
    function installMiniWindowDrag() {
      let dragState = null;
      let suppressNextClick = false;
      let moveRaf = false;
      let pendingPos = null;

      function flushMove(save = false) {
        if (!pendingPos) return;
        const payload = { ...pendingPos, moveOnly: true, save };
        pendingPos = null;
        callBridge('/api/bounds', payload).catch(() => {});
      }

      document.addEventListener('click', e => {
        if (suppressNextClick) {
          suppressNextClick = false;
          e.preventDefault();
          e.stopPropagation();
        }
      }, true);

      document.addEventListener('pointerdown', e => {
        if (!state.miniMode || e.button !== 0) return;
        const target = e.target;
        if (!target || typeof target.closest !== 'function') return;
        // 排除交互控件、底部控制条、边角缩放热区及弹窗
        if (target.closest('button, input, a, select, textarea, .player-controls, .hg-mini-resizers, .speed-menu, .danmaku-panel, .hg-theme-popover')) {
          return;
        }
        if (!target.closest('.video-stage, .player-header')) return;

        const session = {
          pointerId: e.pointerId,
          startX: e.screenX,
          startY: e.screenY,
          lastX: e.screenX,
          lastY: e.screenY,
          moved: false,
          startBounds: null,
          cancelled: false,
        };
        dragState = session;

        callBridge('/api/bounds', null, 'GET').then(bounds => {
          if (session.cancelled || dragState !== session) return;
          if (!bounds || !Number.isFinite(bounds.x) || !Number.isFinite(bounds.y)) return;
          session.startBounds = bounds;
          if (session.moved) {
            pendingPos = {
              x: Math.round(bounds.x + (session.lastX - session.startX)),
              y: Math.round(bounds.y + (session.lastY - session.startY)),
              width: bounds.width,
              height: bounds.height,
            };
            flushMove(false);
          }
        }).catch(() => {});
      }, true);

      window.addEventListener('pointermove', e => {
        if (!dragState || e.pointerId !== dragState.pointerId) return;
        dragState.lastX = e.screenX;
        dragState.lastY = e.screenY;
        const dx = e.screenX - dragState.startX;
        const dy = e.screenY - dragState.startY;
        if (!dragState.moved) {
          if (Math.hypot(dx, dy) < 4) return;
          dragState.moved = true;
          document.documentElement.dataset.hgMiniDragging = '1';
        }
        if (!dragState.startBounds) return;
        pendingPos = {
          x: Math.round(dragState.startBounds.x + dx),
          y: Math.round(dragState.startBounds.y + dy),
          width: dragState.startBounds.width,
          height: dragState.startBounds.height,
        };
        if (!moveRaf) {
          moveRaf = true;
          requestAnimationFrame(() => {
            moveRaf = false;
            flushMove(false);
          });
        }
      }, true);

      const endWindowDrag = e => {
        if (!dragState || (e && e.pointerId !== undefined && e.pointerId !== dragState.pointerId)) return;
        const wasMoved = dragState.moved;
        const lockedBounds = dragState.startBounds ? {
          x: Math.round(dragState.startBounds.x + (dragState.lastX - dragState.startX)),
          y: Math.round(dragState.startBounds.y + (dragState.lastY - dragState.startY)),
          width: dragState.startBounds.width,
          height: dragState.startBounds.height,
        } : null;
        dragState.cancelled = true;
        dragState = null;
        delete document.documentElement.dataset.hgMiniDragging;
        if (wasMoved) {
          suppressNextClick = true;
          setTimeout(() => { suppressNextClick = false; }, 120);
          if (pendingPos) {
            flushMove(true);
          } else if (lockedBounds) {
            callBridge('/api/bounds', { ...lockedBounds, moveOnly: true, save: true }).catch(() => {});
          } else {
            callBridge('/api/bounds', { save: true }).catch(() => {});
          }
        }
      };

      window.addEventListener('pointerup', endWindowDrag, true);
      window.addEventListener('pointercancel', endWindowDrag, true);
      window.addEventListener('blur', () => endWindowDrag(), true);
    }
    installMiniWindowDrag();

    function injectTheaterMiniButton() {
      const theater = document.querySelector('.theater-view');
      if (!theater) {
        // 已退出剧场播放页时，若仍处于小窗模式则自动恢复常规窗口
        if (state.miniMode) setMiniMode(false);
        return;
      }

      // 在小窗顶部浮现控件右上角注入置顶开关
      const playerActions = theater.querySelector('.player-header .player-actions');
      if (playerActions && !document.getElementById('hg-mini-pin-btn')) {
        const miniPinBtn = document.createElement('button');
        miniPinBtn.id = 'hg-mini-pin-btn';
        miniPinBtn.type = 'button';
        miniPinBtn.className = 'hg-mini-pin-btn' + (state.pinned ? ' is-pinned' : '');
        miniPinBtn.title = state.pinned ? '取消窗口置顶 (Alt+T)' : '置顶窗口到最前台 (Alt+T)';
        miniPinBtn.setAttribute('aria-pressed', String(state.pinned));
        miniPinBtn.innerHTML = PIN_SVG;
        miniPinBtn.addEventListener('click', e => {
          e.stopPropagation();
          togglePin();
        });
        playerActions.appendChild(miniPinBtn);
      }

      const controlsRight = theater.querySelector('.player-controls .controls-toolbar .controls-right');
      if (!controlsRight || document.getElementById('hg-mini-player-btn')) return;

      const btn = document.createElement('button');
      btn.id = 'hg-mini-player-btn';
      btn.type = 'button';
      btn.className = 'ctrl-btn hg-mini-ctrl-btn' + (state.miniMode ? ' is-active' : '');
      btn.title = state.miniMode ? '退出小窗播放模式 (M / Esc)' : '小窗播放模式 (M)';
      btn.setAttribute('aria-pressed', String(state.miniMode));
      btn.innerHTML = state.miniMode ? MINI_EXIT_SVG : MINI_ENTER_SVG;
      btn.addEventListener('click', e => {
        e.stopPropagation();
        toggleMiniMode();
      });

      // 放在底部控件栏右侧「全屏」按钮正前方
      const fsBtn = [...controlsRight.querySelectorAll('button.ctrl-btn')].find(b => (b.title || '').includes('全屏'));
      if (fsBtn) {
        controlsRight.insertBefore(btn, fsBtn);
      } else {
        controlsRight.appendChild(btn);
      }
    }

    function injectMenuItems(menu) {
      if (!menu || menu.querySelector('[data-hg-pin-menu-item]')) return;
      const pinItem = document.createElement('button');
      pinItem.type = 'button';
      pinItem.className = 'dropdown-item';
      pinItem.setAttribute('data-hg-pin-menu-item', '1');
      pinItem.innerHTML = '<span class="dropdown-icon">📌</span><span class="dropdown-label" data-hg-pin-menu-label>' +
        (state.pinned ? '取消窗口置顶' : '置顶窗口到最前台') + '</span>';
      pinItem.addEventListener('click', e => {
        e.stopPropagation();
        try { window.__app?.closeAppMenu?.(); } catch (_) {}
        togglePin();
      });

      const themeItem = document.createElement('button');
      themeItem.type = 'button';
      themeItem.className = 'dropdown-item';
      themeItem.setAttribute('data-hg-theme-menu-item', '1');
      themeItem.innerHTML = '<span class="dropdown-icon">🎨</span><span class="dropdown-label">外观主题与顶栏栏目</span>';
      themeItem.addEventListener('click', e => {
        e.stopPropagation();
        try { window.__app?.closeAppMenu?.(); } catch (_) {}
        openPopoverAt();
      });

      const anchor = menu.querySelector('[data-hg-sync-divider]');
      if (anchor) {
        menu.insertBefore(themeItem, anchor);
        menu.insertBefore(pinItem, themeItem);
      } else {
        menu.insertBefore(themeItem, menu.firstChild);
        menu.insertBefore(pinItem, menu.firstChild);
      }
    }

    // ── 翻页加载完成后自动平滑滑到最顶行 ──
    let scrollWatchId = 0;
    function scheduleScrollToTopAfterLoad() {
      const myId = ++scrollWatchId;
      const deadline = Date.now() + 15000;
      setTimeout(() => {
        function checkLoaded() {
          if (myId !== scrollWatchId) return;
          const vm = window.__app;
          const busy = Boolean(vm && (vm.loadingCatalog || vm.loadingActors));
          if (busy && Date.now() < deadline) {
            requestAnimationFrame(checkLoaded);
            return;
          }
          requestAnimationFrame(() => {
            if (myId !== scrollWatchId) return;
            window.scrollTo({ top: 0, behavior: 'smooth' });
            if (document.scrollingElement) {
              document.scrollingElement.scrollTo({ top: 0, behavior: 'smooth' });
            }
          });
        }
        checkLoaded();
      }, 16);
    }

    document.addEventListener('click', e => {
      const pageBtn = e.target?.closest?.('.pagination-bar .page-btn, .page-btn');
      if (pageBtn && !pageBtn.disabled) {
        scheduleScrollToTopAfterLoad();
      }

      const brandEl = e.target?.closest?.('.brand');
      if (brandEl && (state.hiddenTabs || []).includes('hot-drama')) {
        const fallback = getFirstVisibleTabId();
        if (fallback !== 'hot-drama' && window.__app?.switchTab) {
          e.preventDefault();
          e.stopPropagation();
          window.__app.switchTab(fallback);
          return;
        }
      }

      // 在小窗模式下点击「全屏」按钮时先退出小窗再进全屏
      const fsBtn = e.target?.closest?.('button.ctrl-btn');
      if (state.miniMode && fsBtn && (fsBtn.title || '').includes('全屏')) {
        setMiniMode(false);
      }

      const pop = document.getElementById('hg-theme-popover');
      if (pop && !pop.hidden && !pop.contains(e.target) && e.target?.id !== 'hg-theme-btn' && !e.target?.closest?.('#hg-theme-btn')) {
        pop.hidden = true;
      }
    }, true);

    document.addEventListener('contextmenu', e => {
      const nav = e.target?.closest?.('.nav-tabs');
      if (nav) {
        e.preventDefault();
        openPopoverAt(e.clientX);
      }
    });

    const observer = new MutationObserver(() => {
      tagNavButtons();
      injectHeaderButtons();
      injectMiniResizeHandles();
      injectTheaterMiniButton();
      const menu = document.querySelector('.header-dropdown-menu');
      if (menu) injectMenuItems(menu);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    tagNavButtons();
    injectHeaderButtons();
    injectMiniResizeHandles();
    injectTheaterMiniButton();
    setTimeout(ensureValidActiveTab, 60);

    window.addEventListener('keydown', e => {
      const tag = e.target?.tagName;
      const editing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable;
      if (e.altKey && (e.key === 't' || e.key === 'T')) {
        e.preventDefault();
        togglePin();
        return;
      }
      if (!editing && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'm' || e.key === 'M')) {
        if (document.querySelector('.theater-view')) {
          e.preventDefault();
          toggleMiniMode();
          return;
        }
      }
      if (e.key === 'Escape') {
        const pop = document.getElementById('hg-theme-popover');
        if (pop && !pop.hidden) { pop.hidden = true; return; }
        if (state.miniMode && !document.fullscreenElement) {
          e.preventDefault();
          e.stopPropagation();
          setMiniMode(false);
        }
      }
    }, true);
  })();`;
}

function register({ app, pluginDir }) {
  const cssPath = path.join(pluginDir, 'antigravity-theme.css');
  const cssText = fs.existsSync(cssPath) ? fs.readFileSync(cssPath, 'utf8') : '';
  const token = randomBytes(16).toString('hex');

  let state = { pinned: false, theme: 'antigravity-light', hiddenTabs: [] };
  let miniMode = false;
  let miniHovered = false;
  let miniHoverTimer = null;
  let savedNormalBounds = null;
  let savedMiniBounds = { portrait: null, landscape: null };
  let activeAspect = 'portrait';
  let activeWindow = null;
  let bridgeServer = null;
  let bridgeUrl = '';

  function getConfigFile() {
    return path.join(app.getPath('userData'), 'data', 'hongguo-ui-enhance.json');
  }

  function loadState() {
    try {
      const file = getConfigFile();
      if (fs.existsSync(file)) {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        state = {
          // 置顶功能默认关闭，每次启动由用户主动开启
          pinned: false,
          theme: VALID_THEMES.includes(parsed.theme) ? parsed.theme : 'antigravity-light',
          hiddenTabs: sanitizeHiddenTabs(parsed.hiddenTabs),
        };
        if (parsed.savedMiniBounds && typeof parsed.savedMiniBounds === 'object') {
          savedMiniBounds = {
            portrait: parsed.savedMiniBounds.portrait || null,
            landscape: parsed.savedMiniBounds.landscape || null,
          };
        }
      }
    } catch (_) {}
  }

  function saveState() {
    try {
      const file = getConfigFile();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ ...state, pinned: false, savedMiniBounds }, null, 2), 'utf8');
    } catch (_) {}
  }

  function applyWindowSettings(win) {
    if (!win || win.isDestroyed()) return;
    try { win.setResizable(true); } catch (_) {}
    if (miniMode) {
      try { win.setMinimumSize(200, 140); } catch (_) {}
      try { win.setAlwaysOnTop(Boolean(state.pinned), 'floating'); } catch (_) {}
      if (process.platform === 'win32' && typeof win.setTitleBarOverlay === 'function') {
        const sym = miniHovered ? '#e5e7eb' : '#00000000';
        const h = miniHovered ? 32 : 24;
        try {
          win.setTitleBarOverlay({ color: '#00000000', symbolColor: sym, height: h });
        } catch (_) {
          try {
            win.setTitleBarOverlay({ color: '#000000', symbolColor: miniHovered ? '#e5e7eb' : '#000000', height: miniHovered ? 32 : 1 });
          } catch (_) {}
        }
      }
    } else {
      try { win.setMinimumSize(300, 420); } catch (_) {}
      try { win.setAlwaysOnTop(Boolean(state.pinned), 'floating'); } catch (_) {}
      if (process.platform === 'win32' && typeof win.setTitleBarOverlay === 'function') {
        try {
          const overlay = TITLEBAR_COLORS[state.theme] || TITLEBAR_COLORS['antigravity-light'];
          win.setTitleBarOverlay(overlay);
        } catch (_) {}
      }
    }
  }

  function stopMiniHoverWatcher() {
    if (miniHoverTimer) {
      clearInterval(miniHoverTimer);
      miniHoverTimer = null;
    }
  }

  function pushMiniHoverToRenderer(win, hovered) {
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.executeJavaScript(
      `window.__hgSetMiniHoverFromMain && window.__hgSetMiniHoverFromMain(${hovered ? 'true' : 'false'});`,
      true
    ).catch(() => {});
  }

  function startMiniHoverWatcher(win) {
    stopMiniHoverWatcher();
    miniHoverTimer = setInterval(() => {
      if (!miniMode || !win || win.isDestroyed()) {
        stopMiniHoverWatcher();
        return;
      }
      try {
        const pt = screen.getCursorScreenPoint();
        const b = win.getBounds();
        const inside = pt.x >= b.x && pt.x <= b.x + b.width && pt.y >= b.y && pt.y <= b.y + b.height;
        if (inside !== miniHovered) {
          miniHovered = inside;
          applyWindowSettings(win);
          pushMiniHoverToRenderer(win, inside);
        }
      } catch (_) {}
    }, 100);
  }

  function toggleWindowMiniMode(win, nextMini, aspect = 'portrait') {
    if (!win || win.isDestroyed()) return;
    const target = Boolean(nextMini);
    if (target === miniMode) return;

    if (target) {
      activeAspect = aspect === 'landscape' ? 'landscape' : 'portrait';
      try { if (win.isFullScreen()) win.setFullScreen(false); } catch (_) {}
      try { if (win.isMaximized()) win.unmaximize(); } catch (_) {}
      try { savedNormalBounds = win.getBounds(); } catch (_) {}

      miniMode = true;
      miniHovered = false;
      applyWindowSettings(win);

      try {
        const currentBounds = savedNormalBounds || win.getBounds();
        const display = screen.getDisplayMatching(currentBounds);
        const area = display.workArea;
        const remembered = savedMiniBounds[activeAspect];
        let targetBounds;
        if (remembered && remembered.width >= 200 && remembered.height >= 140) {
          const x = Math.max(area.x, Math.min(area.x + area.width - remembered.width, remembered.x));
          const y = Math.max(area.y, Math.min(area.y + area.height - remembered.height, remembered.y));
          targetBounds = { x, y, width: remembered.width, height: remembered.height };
        } else {
          const width = activeAspect === 'landscape' ? 480 : 320;
          const height = activeAspect === 'landscape' ? 270 : 568;
          const x = Math.max(area.x + 16, area.x + area.width - width - 24);
          const y = Math.max(area.y + 16, area.y + area.height - height - 24);
          targetBounds = { x, y, width, height };
        }
        win.setBounds(targetBounds, true);
      } catch (_) {}
      startMiniHoverWatcher(win);
    } else {
      stopMiniHoverWatcher();
      try {
        savedMiniBounds[activeAspect] = win.getBounds();
        saveState();
      } catch (_) {}
      miniMode = false;
      miniHovered = false;
      applyWindowSettings(win);
      if (savedNormalBounds) {
        try { win.setBounds(savedNormalBounds, true); } catch (_) {}
      }
    }
  }

  function startBridge() {
    if (bridgeServer) return Promise.resolve(bridgeUrl);
    return new Promise(resolve => {
      const server = http.createServer(async (req, res) => {
        res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Enhance-Token');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        if (req.method === 'OPTIONS') return res.writeHead(204).end();
        if (req.headers['x-enhance-token'] !== token) return res.writeHead(403).end();

        try {
          if (req.method === 'POST' && req.url === '/api/pin') {
            const body = await readBody(req);
            state.pinned = Boolean(body.pinned);
            saveState();
            applyWindowSettings(activeWindow);
            return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ...state, miniMode }));
          }
          if (req.method === 'POST' && req.url === '/api/theme') {
            const body = await readBody(req);
            if (VALID_THEMES.includes(body.theme)) {
              state.theme = body.theme;
              saveState();
              applyWindowSettings(activeWindow);
            }
            return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ...state, miniMode }));
          }
          if (req.method === 'POST' && req.url === '/api/nav-tabs') {
            const body = await readBody(req);
            state.hiddenTabs = sanitizeHiddenTabs(body.hiddenTabs);
            saveState();
            return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ...state, miniMode }));
          }
          if (req.method === 'POST' && req.url === '/api/mini-mode') {
            const body = await readBody(req);
            toggleWindowMiniMode(activeWindow, Boolean(body.mini), body.aspect);
            return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ...state, miniMode }));
          }
          if (req.method === 'POST' && req.url === '/api/mini-hover') {
            const body = await readBody(req);
            if (miniMode) {
              miniHovered = Boolean(body.hover);
              applyWindowSettings(activeWindow);
            }
            return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true }));
          }
          if (req.method === 'GET' && req.url === '/api/bounds') {
            const bounds = activeWindow && !activeWindow.isDestroyed() ? activeWindow.getBounds() : null;
            return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(bounds || {}));
          }
          if (req.method === 'POST' && req.url === '/api/bounds') {
            const body = await readBody(req);
            if (activeWindow && !activeWindow.isDestroyed() && miniMode) {
              let applied = null;
              if (Number.isFinite(body.width) && Number.isFinite(body.height)) {
                applied = {
                  x: Math.round(Number.isFinite(body.x) ? body.x : activeWindow.getBounds().x),
                  y: Math.round(Number.isFinite(body.y) ? body.y : activeWindow.getBounds().y),
                  width: Math.max(200, Math.round(body.width)),
                  height: Math.max(140, Math.round(body.height)),
                };
                try { activeWindow.setBounds(applied, false); } catch (_) {}
              } else if (body.moveOnly && Number.isFinite(body.x) && Number.isFinite(body.y)) {
                try { activeWindow.setPosition(Math.round(body.x), Math.round(body.y), false); } catch (_) {}
              }
              if (body.save) {
                try {
                  savedMiniBounds[activeAspect] = applied || activeWindow.getBounds();
                  saveState();
                } catch (_) {}
              }
            }
            return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true }));
          }
          res.writeHead(404).end();
        } catch (_) {
          res.writeHead(500).end();
        }
      });
      server.listen(0, '127.0.0.1', () => {
        bridgeServer = server;
        bridgeUrl = `http://127.0.0.1:${server.address().port}`;
        resolve(bridgeUrl);
      });
    });
  }

  app.on('browser-window-created', (_event, win) => {
    activeWindow = win;
    loadState();
    applyWindowSettings(win);

    win.webContents.on('did-finish-load', async () => {
      try {
        const currentUrl = win.webContents.getURL() || '';
        if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(currentUrl)) return;
        const url = await startBridge();
        applyWindowSettings(win);
        if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
          await win.webContents.executeJavaScript(
            buildEnhanceScript({ cssText, bridgeUrl: url, token, initialState: { ...state, miniMode } }),
            true
          );
        }
      } catch (_) {}
    });
  });

  app.on('before-quit', () => {
    stopMiniHoverWatcher();
    try { bridgeServer?.close(); } catch (_) {}
  });
}

module.exports = { register };
