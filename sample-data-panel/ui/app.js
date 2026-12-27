/*
 * sample-data-panel · app.js
 * ---------------------------------------------------------------------------
 * 视图/交互层：由 host.getContext() 识别当前驻留区（sidebar / window），同一页面自适应
 * 侧栏窄版与独立窗口宽版。仅使用 DOM API 与 textContent 构建界面（不拼接 HTML 字符串 /
 * 无 inline 脚本 / 无远程资源）；所有数据来自 core.js 通过 window.ybbubbleHost 的只读调用。
 *
 * 功能分区：顶栏（刷新 / surface.open 打开独立窗口或侧栏 / 当前驻留区）、警报区、状态行、
 * 当前账号与权限快照、只读范围、概览统计、角色报告（列表 / 收藏筛选 / 历史 / 报告汇总）、
 * ESI 档案 / 批量名称补全 / ID→名称速查、面板设置（KV 保存/重新读取/收藏/通知）、页脚。
 */
(function () {
  'use strict';

  var Core = (typeof window !== 'undefined' && window.SampleDataPanelCore) ? window.SampleDataPanelCore : null;
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var RATE_TICK_MS = 250;

  if (!Core) {
    var fallback = document.getElementById('status-line');
    if (fallback) fallback.textContent = '核心脚本未加载：无法启动角色数据面板。';
    return;
  }

  // ── 状态 ──────────────────────────────────────────────────────────────────
  var state = {
    host: null,
    hostState: 'missing',
    missing: [],
    optionalMissing: [],
    phase: 'boot',
    fatal: null,

    context: null,
    contextError: null,
    surface: 'unknown',
    instanceId: null,

    prefs: Core.defaultPrefs(),
    savedPrefs: Core.defaultPrefs(),
    prefsStatus: 'default',
    prefsWarnings: [],
    prefsEdit: 'synced',
    prefsSaving: false,
    kvBusy: false,
    kvSubscribed: false,
    kvSubscribeError: null,
    kvReadError: null,
    kvWriteWarnings: {},
    settingsStatus: null,
    favorites: [],
    favoritesBusy: false,
    favoritesStatus: null,
    notifySending: false,
    notifyStatus: null,

    dashboard: null,
    loading: false,
    refreshSeq: 0,
    refreshPromise: null,
    selectedCharacterId: null,
    esi: null,
    esiView: null,
    esiCharacterId: null,
    esiLoading: false,
    esiSeq: 0,
    enrich: null,
    enrichView: null,
    enrichLoading: false,
    enrichSeq: 0,
    favoritesOnly: false,

    admin: { status: 'idle', result: null, view: null, error: null },
    adminSeq: 0,
    names: { status: 'idle', ids: [], raw: '', result: null, view: null, error: null },
    namesSeq: 0,

    authRequired: false,
    lastRefreshAt: null,
    lastFinishedAtMs: 0,

    rateUntil: 0,
    rateReason: null,
    rateCleared: false,
    surfaceOpening: false,
    surfaceStatus: null
  };

  var autoTimer = null;
  var rateTimer = null;
  var resizeTimer = null;
  var themeMedia = null;

  // ── DOM 基础工具 ──────────────────────────────────────────────────────────
  function byId(id) {
    return document.getElementById(id);
  }

  function clear(node) {
    if (!node) return node;
    while (node.firstChild) node.removeChild(node.firstChild);
    return node;
  }

  function appendChildren(parent, children) {
    if (children === undefined || children === null || children === false) return;
    if (Array.isArray(children)) {
      for (var i = 0; i < children.length; i += 1) appendChildren(parent, children[i]);
      return;
    }
    if (typeof children === 'string' || typeof children === 'number') {
      parent.appendChild(document.createTextNode(String(children)));
      return;
    }
    parent.appendChild(children);
  }

  // 创建元素：class / text / dataset / 事件 / 其余属性走 setAttribute。
  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var value = attrs[key];
        if (value === undefined || value === null || value === false) return;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = String(value);
        else if (key === 'dataset') {
          Object.keys(value).forEach(function (dataKey) {
            if (value[dataKey] !== undefined && value[dataKey] !== null) node.dataset[dataKey] = String(value[dataKey]);
          });
        } else if (key === 'onclick') node.addEventListener('click', value);
        else if (key === 'onkeydown') node.addEventListener('keydown', value);
        else if (key === 'onchange') node.addEventListener('change', value);
        else if (key === 'oninput') node.addEventListener('input', value);
        else if (key === 'hidden') {
          if (value) node.hidden = true;
        } else if (key === 'disabled') {
          if (value) node.disabled = true;
        } else if (value === true) node.setAttribute(key, '');
        else node.setAttribute(key, String(value));
      });
    }
    appendChildren(node, children);
    return node;
  }

  // 兼容 HTML 元素（className 为 string）与 SVG 元素（className 为 SVGAnimatedString）。
  function addClass(node, className) {
    if (!node || !className) return node;
    var raw = typeof node.className === 'string' ? node.className : (node.getAttribute('class') || '');
    var current = raw ? raw.split(/\s+/) : [];
    className.split(/\s+/).forEach(function (part) {
      if (part && current.indexOf(part) === -1) current.push(part);
    });
    var next = current.join(' ');
    if (typeof node.className === 'string') node.className = next;
    else node.setAttribute('class', next);
    return node;
  }

  // ── 内联 SVG 图标（硬编码路径，无远程/第三方资源）──────────────────────────
  var ICON_PATHS = {
    database: ['M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z', 'M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6', 'M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3'],
    refresh: ['M20 11a8 8 0 1 0-2.34 6.34', 'M20 4v7h-7'],
    window: ['M4 5h16v14H4z', 'M4 9h16', 'M8 7h.01', 'M11 7h.01'],
    sidebar: ['M4 5h16v14H4z', 'M14.5 5v14'],
    star: ['M12 3.6l2.6 5.3 5.7.8-4.15 4.05.98 5.7L12 16.75 6.87 19.45l.98-5.7L3.7 9.7l5.7-.8z'],
    alert: ['M12 4l9 16H3z', 'M12 10v4', 'M12 17h.01'],
    info: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M12 11v5', 'M12 8h.01'],
    inbox: ['M4 13l2-7h12l2 7v5H4z', 'M4 13h5l1 2h4l1-2h5'],
    shield: ['M12 3l7 3v6c0 4.2-2.8 7.6-7 9-4.2-1.4-7-4.8-7-9V6z', 'M9 12l2.2 2.2L15 10'],
    user: ['M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M4 21c0-4 3.6-6 8-6s8 2 8 6'],
    link: ['M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.5 1.5', 'M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.5-1.5']
  };

  function icon(name, extraClass) {
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('class', 'icon-svg' + (extraClass ? ' ' + extraClass : ''));
    var paths = ICON_PATHS[name] || ICON_PATHS.info;
    for (var i = 0; i < paths.length; i += 1) {
      var path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', paths[i]);
      svg.appendChild(path);
    }
    return svg;
  }

  function hydrateStaticIcons() {
    var slots = document.querySelectorAll('[data-icon]');
    for (var i = 0; i < slots.length; i += 1) {
      var slot = slots[i];
      if (slot.firstChild) continue;
      slot.appendChild(icon(slot.getAttribute('data-icon')));
    }
    var named = document.querySelectorAll('[data-icon-slot]');
    for (var j = 0; j < named.length; j += 1) {
      var button = named[j];
      if (button.querySelector('svg')) continue;
      button.insertBefore(icon(button.getAttribute('data-icon-slot')), button.firstChild);
    }
  }

  // ── 通用小组件 ────────────────────────────────────────────────────────────
  function setPill(node, text, tone) {
    if (!node) return;
    var tones = { ok: 'pill-ok', info: 'pill-info', warn: 'pill-warn', danger: 'pill-danger', primary: 'pill-primary', muted: 'pill-muted', neutral: 'pill-neutral' };
    node.textContent = text;
    node.className = 'pill ' + (tones[tone] || 'pill-neutral');
    node.dataset.tone = tone || 'neutral';
  }

  function setInlineStatus(node, info) {
    if (!node) return;
    if (!info || !info.text) {
      node.textContent = '';
      node.removeAttribute('data-tone');
      return;
    }
    node.textContent = info.text;
    node.dataset.tone = info.tone || 'info';
  }

  function setData(node, name, value) {
    if (!node) return;
    if (value === undefined || value === null || value === false) node.removeAttribute(name);
    else node.setAttribute(name, value === true ? '' : String(value));
  }

  function button(label, onClick, options) {
    var opts = options || {};
    var attrs = { type: 'button', class: 'btn ' + (opts.className || 'btn-ghost btn-sm'), onclick: onClick };
    if (opts.testid) attrs['data-testid'] = opts.testid;
    if (opts.title) attrs.title = opts.title;
    if (opts.disabled) attrs.disabled = true;
    if (opts.ariaLabel) attrs['aria-label'] = opts.ariaLabel;
    if (opts.icon) return el('button', attrs, [icon(opts.icon), el('span', { text: label })]);
    return el('button', attrs, [label]);
  }

  function stateBlock(title, desc, iconName, options) {
    var opts = options || {};
    var children = [];
    if (iconName) children.push(el('span', { class: 'state-icon', 'aria-hidden': 'true' }, [icon(iconName)]));
    children.push(el('span', { class: 'state-title', text: title }));
    if (desc) children.push(el('span', { class: 'state-desc', text: desc }));
    if (opts.actions && opts.actions.length > 0) children.push(el('div', { class: 'state-actions' }, opts.actions));
    return el('div', { class: 'state-block' + (opts.compact ? ' is-compact' : ''), 'data-testid': opts.testid || 'state-block' }, children);
  }

  function errorMeta(error) {
    var parts = [];
    if (error.status !== null && error.status !== undefined) parts.push('HTTP ' + error.status);
    if (error.code) parts.push(error.code);
    if (error.reason && error.reason !== error.code) parts.push('reason ' + error.reason);
    if (error.requestId) parts.push('request_id ' + error.requestId);
    if (error.scope) parts.push('scope ' + error.scope);
    if (error.kind === 'rate' && error.retryAfter) parts.push('retryAfter ' + error.retryAfter + 's');
    return parts.join(' · ');
  }

  // 统一错误块：标题 + 类型 + 中文说明 + 元信息（HTTP/code/request_id）+ 宿主/平台原始说明 + 操作。
  function errorBlock(options) {
    var opts = options || {};
    var error = opts.error || { kind: 'unknown', code: 'UNKNOWN', message: '' };
    var wrap = el('div', {
      class: 'error-block',
      role: 'group',
      'aria-label': opts.title || '错误',
      'data-testid': opts.testid || 'error-block',
      'data-error-kind': error.kind || 'unknown'
    });
    var head = el('div', { class: 'error-head' }, [
      el('span', { class: 'alert-icon', 'aria-hidden': 'true' }, [icon('alert')]),
      el('span', { class: 'error-title', text: opts.title || '请求失败' }),
      el('span', { class: 'error-kind', text: Core.errorKindLabel(error.kind) })
    ]);
    wrap.appendChild(head);
    if (opts.help) wrap.appendChild(el('p', { class: 'error-help', text: opts.help }));
    var meta = errorMeta(error);
    if (meta) wrap.appendChild(el('p', { class: 'error-meta', text: meta }));
    if (error.message && error.message !== opts.help) {
      wrap.appendChild(el('p', { class: 'error-meta', text: '原始说明：' + Core.truncate(error.message, 240) }));
    }
    var actions = [];
    if (opts.onRetry) actions.push(button(opts.retryLabel || '重试', opts.onRetry, { testid: opts.retryTestid || 'retry-button', icon: 'refresh' }));
    if (opts.extraActions && opts.extraActions.length > 0) {
      for (var i = 0; i < opts.extraActions.length; i += 1) actions.push(opts.extraActions[i]);
    }
    if (actions.length > 0) wrap.appendChild(el('div', { class: 'error-actions' }, actions));
    return wrap;
  }

  function chips(items) {
    var wrap = el('div', { class: 'chips' });
    for (var i = 0; i < items.length; i += 1) {
      var item = items[i];
      if (!item) continue;
      var chip = el('span', { class: 'chip' + (item.tone ? ' chip-' + item.tone : ''), title: item.title || undefined });
      if (item.tone === 'warn' || item.tone === 'danger' || item.tone === 'ok') chip.setAttribute('data-tone', item.tone);
      if (item.label) chip.appendChild(document.createTextNode(item.label + ' '));
      if (item.value !== undefined && item.value !== null) chip.appendChild(el('strong', { text: String(item.value) }));
      if (item.text) chip.appendChild(document.createTextNode(item.text));
      wrap.appendChild(chip);
    }
    return wrap;
  }

  function skeletonRows(count) {
    var wrap = el('div', { class: 'character-list', 'aria-hidden': 'true' });
    for (var i = 0; i < count; i += 1) {
      wrap.appendChild(el('div', { class: 'skel-row' }, [
        el('div', { class: 'skeleton skel-avatar' }),
        el('div', { class: 'skel-lines' }, [
          el('div', { class: 'skeleton skel-line w-55' }),
          el('div', { class: 'skeleton skel-line w-85' })
        ])
      ]));
    }
    return wrap;
  }

  function skeletonProfile() {
    return el('div', { class: 'skel-profile', 'aria-hidden': 'true' }, [
      el('div', { class: 'skel-row', style: 'border:0;background:transparent;padding:0' }, [
        el('div', { class: 'skeleton skel-avatar' }),
        el('div', { class: 'skel-lines' }, [
          el('div', { class: 'skeleton skel-line w-40' }),
          el('div', { class: 'skeleton skel-line w-70' })
        ])
      ]),
      el('div', { class: 'skel-facts' }, [
        el('div', { class: 'skel-fact' }, [el('div', { class: 'skeleton skel-line w-40' }), el('div', { class: 'skeleton skel-line w-85' })]),
        el('div', { class: 'skel-fact' }, [el('div', { class: 'skeleton skel-line w-40' }), el('div', { class: 'skeleton skel-line w-70' })]),
        el('div', { class: 'skel-fact' }, [el('div', { class: 'skeleton skel-line w-40' }), el('div', { class: 'skeleton skel-line w-85' })]),
        el('div', { class: 'skel-fact' }, [el('div', { class: 'skeleton skel-line w-40' }), el('div', { class: 'skeleton skel-line w-70' })])
      ])
    ]);
  }

  function avatarTone(characterId) {
    var value = typeof characterId === 'number' ? characterId : 0;
    return 'avatar-tone-' + (Math.abs(value) % 5);
  }

  function getCharacters() {
    var dash = state.dashboard;
    if (!dash || !dash.reportsView) return [];
    return dash.reportsView.characters || [];
  }

  function findCharacter(characterId) {
    var characters = getCharacters();
    for (var i = 0; i < characters.length; i += 1) {
      if (characters[i].characterId === characterId) return characters[i];
    }
    return null;
  }

  function enrichItemFor(characterId) {
    var view = state.enrichView;
    if (!view || !view.byId) return null;
    return view.byId[String(characterId)] || null;
  }

  // 以“当前生效的结果”为准的失败清单（ESI / enrich 单独重试成功后即时反映；不沿用首轮快照）。
  function currentErrorEntries() {
    var dash = state.dashboard;
    if (!dash) return [];
    var entries = [
      { source: 'me', result: dash.me },
      { source: 'permissions', result: dash.permissions },
      { source: 'reports', result: dash.reports },
      { source: 'esi', result: state.esi },
      { source: 'enrich', result: state.enrich }
    ];
    var out = [];
    for (var i = 0; i < entries.length; i += 1) {
      if (entries[i].result && entries[i].result.error) out.push({ source: entries[i].source, error: entries[i].result.error });
    }
    return out;
  }

  // ── 主题 / 布局 / 文档标记 ────────────────────────────────────────────────
  function prefersLight() {
    try {
      return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches);
    } catch (error) {
      return false;
    }
  }

  function resolveTheme() {
    if (state.prefs.theme === 'light') return 'light';
    if (state.prefs.theme === 'dark') return 'dark';
    return prefersLight() ? 'light' : 'dark';
  }

  function layoutForWidth(width) {
    if (width >= 900) return 'wide';
    if (width >= 560) return 'medium';
    return 'narrow';
  }

  function applyDocumentFlags() {
    var app = byId('app');
    if (!app) return;
    app.dataset.surface = state.surface || 'unknown';
    app.dataset.layout = layoutForWidth(window.innerWidth || 0);
    app.dataset.compact = state.prefs.compact ? 'true' : 'false';
    app.dataset.hideEmpty = state.prefs.hideEmpty ? 'true' : 'false';
    app.dataset.phase = state.phase || 'boot';
    document.documentElement.dataset.theme = resolveTheme();
    document.documentElement.dataset.themeMode = state.prefs.theme || 'auto';
    document.documentElement.dataset.surface = state.surface || 'unknown';
  }

  function isRateLimited() {
    return state.rateUntil > 0 && Date.now() < state.rateUntil;
  }

  function rateRemainingSeconds() {
    if (!isRateLimited()) return 0;
    return Math.max(1, Math.ceil((state.rateUntil - Date.now()) / 1000));
  }

  // ── 定时器 / 限流 ─────────────────────────────────────────────────────────
  function clearAutoTimer() {
    if (autoTimer !== null) {
      clearTimeout(autoTimer);
      autoTimer = null;
    }
  }

  function clearRateTimer() {
    if (rateTimer !== null) {
      clearInterval(rateTimer);
      rateTimer = null;
    }
  }

  function ensureRateTicker() {
    if (rateTimer === null) rateTimer = setInterval(tickRate, RATE_TICK_MS);
  }

  function activateRate(seconds, source) {
    var safe = typeof seconds === 'number' && isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 30;
    var until = Date.now() + safe * 1000;
    if (!(state.rateUntil > until)) {
      state.rateUntil = until;
      state.rateReason = source || null;
    }
    state.rateCleared = false;
    clearAutoTimer();
  }

  function tickRate() {
    if (!isRateLimited()) {
      onRateExpired();
      return;
    }
    var remaining = rateRemainingSeconds();
    var countdown = byId('retry-countdown');
    if (countdown) countdown.textContent = String(remaining);
    var statusLine = byId('status-line');
    if (statusLine && state.hostState === 'ready' && !state.loading) {
      statusLine.textContent = '平台调用触发限流 · 约 ' + remaining + ' 秒后恢复';
    }
    var note = byId('auto-refresh-note');
    if (note && state.hostState === 'ready') note.textContent = '自动刷新已顺延 · 约 ' + remaining + ' 秒';
  }

  function onRateExpired() {
    clearRateTimer();
    state.rateUntil = 0;
    state.rateReason = null;
    state.rateCleared = true;
    renderAll();
    scheduleAutoRefresh();
  }

  function scheduleAutoRefresh() {
    clearAutoTimer();
    if (state.hostState !== 'ready' || state.loading || state.phase === 'booting') return;
    if (document.hidden) return;
    if (state.authRequired || isRateLimited()) return;
    var seconds = state.prefs.refreshSeconds;
    if (!(seconds > 0)) return;
    autoTimer = setTimeout(function () {
      autoTimer = null;
      if (!document.hidden) refresh();
    }, seconds * 1000);
  }

  // ── 状态行 / 自动刷新提示 ─────────────────────────────────────────────────
  function statusInfo() {
    if (state.fatal) return { tone: 'error', text: '面板发生错误 · 请查看上方提示' };
    if (state.hostState === 'missing') return { tone: 'warn', text: '未连接宿主 · 当前为静态预览' };
    if (state.hostState === 'incomplete') return { tone: 'error', text: '宿主桥不完整 · 未发起平台调用' };
    if (state.phase === 'booting' && !state.dashboard) return { tone: 'loading', text: '正在初始化：读取宿主上下文与本地设置…' };
    if (isRateLimited() && !state.loading) return { tone: 'warn', text: '平台调用触发限流 · 约 ' + rateRemainingSeconds() + ' 秒后恢复' };
    if (state.loading) return { tone: 'loading', text: state.dashboard ? '正在刷新…（保留上轮数据）' : '正在读取账号、角色与 ESI 数据…' };
    var dash = state.dashboard;
    if (!dash) return { tone: 'idle', text: '等待读取…' };
    if (dash.authRequired) return { tone: 'warn', text: '未登录或登录已失效 · 已暂停自动刷新' };
    if (state.rateCleared) return { tone: 'info', text: '限流已解除 · 可点击「刷新」重试' };
    var errorCount = currentErrorEntries().length;
    if (errorCount === 0) return { tone: 'ok', text: '已更新 · ' + Core.formatClock(dash.finishedAt) + ' · 本次调用 ' + dash.callCount + ' 次' };
    return { tone: 'warn', text: '部分数据未加载（' + errorCount + ' 项失败）· 本次调用 ' + dash.callCount + ' 次' };
  }

  function autoRefreshNoteText() {
    if (state.hostState !== 'ready') return '';
    if (isRateLimited()) return '自动刷新已顺延 · 约 ' + rateRemainingSeconds() + ' 秒';
    if (!state.dashboard) return state.prefs.refreshSeconds > 0 ? '自动刷新 · 每 ' + state.prefs.refreshSeconds + ' 秒' : '自动刷新已关闭';
    if (state.dashboard.authRequired) return '自动刷新已暂停（未登录）';
    if (state.prefs.refreshSeconds === 0) return '自动刷新已关闭';
    return '自动刷新 · 每 ' + state.prefs.refreshSeconds + ' 秒';
  }

  function renderStatus() {
    var info = statusInfo();
    var line = byId('status-line');
    var dot = byId('status-dot');
    var note = byId('auto-refresh-note');
    if (line) line.textContent = info.text;
    if (dot) dot.dataset.tone = info.tone;
    if (note) note.textContent = autoRefreshNoteText();
  }

  // ── 警报区 ────────────────────────────────────────────────────────────────
  function alertNode(options) {
    var opts = options || {};
    var wrap = el('div', { class: 'alert', role: 'alert', 'data-tone': opts.tone || 'info', 'data-testid': opts.testid || 'alert' });
    wrap.appendChild(el('span', { class: 'alert-icon', 'aria-hidden': 'true' }, [icon(opts.icon || (opts.tone === 'danger' ? 'alert' : 'info'))]));
    var body = el('div', { class: 'alert-body' });
    body.appendChild(el('span', { class: 'alert-title', text: opts.title || '' }));
    if (opts.text) body.appendChild(el('span', { class: 'alert-text', text: opts.text }));
    if (opts.children) appendChildren(body, opts.children);
    if (opts.actions && opts.actions.length > 0) body.appendChild(el('div', { class: 'alert-actions' }, opts.actions));
    wrap.appendChild(body);
    return wrap;
  }

  function renderAlerts() {
    var box = byId('alerts');
    if (!box) return;
    clear(box);
    var alerts = [];
    var dash = state.dashboard;

    if (state.fatal) {
      alerts.push(alertNode({
        tone: 'danger', icon: 'alert', testid: 'alert-fatal', title: '面板发生错误',
        text: state.fatal,
        actions: [button('重试', function () { boot(); }, { testid: 'fatal-retry-button', icon: 'refresh' })]
      }));
    }

    if (state.hostState === 'missing') {
      alerts.push(alertNode({
        tone: 'warn', icon: 'info', testid: 'alert-host-missing', title: '未检测到插件宿主',
        text: '当前为浏览器静态预览，或宿主尚未注入 window.ybbubbleHost。请从 YBBubble 客户端插件入口打开；页面不会显示任何伪造数据，也不会发起平台调用。',
        actions: [button('重新检测宿主', function () { boot(); }, { testid: 'retry-host-button', icon: 'refresh' })]
      }));
    } else if (state.hostState === 'incomplete') {
      alerts.push(alertNode({
        tone: 'warn', icon: 'alert', testid: 'alert-host-incomplete', title: '宿主桥不完整',
        text: '缺少必需方法：' + state.missing.join('、') + '。未发起任何平台调用；请升级客户端或检查宿主注入。',
        actions: [button('重新检测宿主', function () { boot(); }, { testid: 'retry-host-button', icon: 'refresh' })]
      }));
    }

    if (state.hostState === 'ready') {
      if (state.kvReadError) {
        alerts.push(alertNode({
          tone: 'warn', icon: 'alert', testid: 'alert-kv-read', title: '读取本地设置失败',
          text: (state.kvReadError.message || '读取本地 KV 失败') + ' 当前使用默认显示偏好，不会自动覆盖本地 KV。',
          actions: [button('重试读取', function () { reloadKv(); }, { testid: 'kv-retry-button', icon: 'refresh', disabled: state.kvBusy })]
        }));
      }

      if (dash) {
        if (dash.authRequired) {
          alerts.push(alertNode({
            tone: 'danger', icon: 'user', testid: 'alert-auth', title: '需要登录',
            text: '当前未登录或登录已失效（HTTP 401 / TOKEN_EXPIRED）。已暂停自动刷新与 ESI/enrich 调用；重新登录后点击「重试」即可恢复。',
            actions: [button('重试', function () { refresh(); }, { testid: 'auth-retry-button', icon: 'refresh' })]
          }));
        } else {
          var scopeErrors = currentErrorEntries().filter(function (entry) { return entry.error && entry.error.kind === 'scope'; });
          if (scopeErrors.length > 0) {
            var scopeNames = [];
            for (var i = 0; i < scopeErrors.length; i += 1) {
              var scopeId = scopeErrors[i].error.scope || (scopeErrors[i].source === 'esi' || scopeErrors[i].source === 'enrich' ? 'platform.esi.read' : '');
              if (scopeId && scopeNames.indexOf(scopeId) === -1) scopeNames.push(scopeId);
            }
            var scopeText = scopeNames.length > 0 ? scopeNames.join('、') : '部分只读范围';
            alerts.push(alertNode({
              tone: 'warn', icon: 'shield', testid: 'alert-scope', title: '部分只读范围未授权',
              text: '宿主报告 scope 未声明或安装时未授予：' + scopeText + '。请重新安装并授权该插件（scope 不可单独撤回；停用/卸载即停止调用）。其它已授权面板仍正常展示。',
              actions: [button('重试', function () { refresh(); }, { testid: 'scope-retry-button', icon: 'refresh' })]
            }));
          }
        }
      }

      if (isRateLimited()) {
        var remain = rateRemainingSeconds();
        var countdown = el('span', { id: 'retry-countdown', 'data-testid': 'retry-countdown', text: String(remain) });
        var rateLine = el('span', { class: 'alert-text' }, [
          '宿主/上游限流（60 次/分钟/插件）。已暂停自动刷新与新请求，约 ',
          countdown,
          ' 秒后自动恢复；不会自动重发失败请求。'
        ]);
        var rateWrap = el('div', { class: 'alert', role: 'alert', 'data-tone': 'danger', 'data-testid': 'alert-rate' }, [
          el('span', { class: 'alert-icon', 'aria-hidden': 'true' }, [icon('alert')]),
          el('div', { class: 'alert-body' }, [
            el('span', { class: 'alert-title', text: '平台调用触发限流' }),
            rateLine
          ])
        ]);
        alerts.push(rateWrap);
      }

      var warnings = Object.keys(state.kvWriteWarnings || {}).map(function (key) { return state.kvWriteWarnings[key]; });
      if (warnings.length > 0) {
        alerts.push(alertNode({
          tone: 'warn', icon: 'alert', testid: 'alert-kv-write', title: '部分本地状态未能写入 KV',
          text: warnings.join('；') + '。不影响只读数据展示；可稍后重试保存或重新读取。'
        }));
      }
    }

    for (var a = 0; a < alerts.length; a += 1) box.appendChild(alerts[a]);
  }

  // ── 顶栏 / 驻留区 / 页脚 ──────────────────────────────────────────────────
  function surfaceBadgeText() {
    if (!state.context) return '驻留区 · 未提供';
    var label = Core.surfaceLabel(state.context.surface);
    if (state.context.surface === 'window') return label + ' · 实例 ' + state.context.instanceId;
    if (state.context.surface === 'sidebar') return label + ' · 窄版';
    return label + ' · ' + state.context.instanceId;
  }

  function renderSurfaceStatus() {
    var node = byId('surface-status');
    if (!node) return;
    var info = state.surfaceStatus;
    if (!info || !info.text) {
      node.hidden = true;
      node.textContent = '';
      node.removeAttribute('data-tone');
      return;
    }
    node.hidden = false;
    node.textContent = info.text;
    node.dataset.tone = info.tone || 'info';
  }

  function renderFooter() {
    var last = byId('last-refresh');
    var hostCtx = byId('host-context');
    if (last) {
      last.textContent = '上次成功刷新：' + (state.lastRefreshAt ? Core.formatDateTime(state.lastRefreshAt) : '—');
      last.title = state.lastRefreshAt || '';
    }
    if (hostCtx) {
      if (state.context) {
        hostCtx.textContent = '宿主上下文：' + state.context.pluginId + ' v' + state.context.version + ' · ' + state.context.surface + ':' + state.context.instanceId;
      } else if (state.hostState === 'ready') {
        hostCtx.textContent = '宿主上下文：未提供';
      } else {
        hostCtx.textContent = '宿主上下文：—';
      }
    }
  }

  // ── 账号 / 权限 ───────────────────────────────────────────────────────────
  function renderAccount() {
    var body = byId('account-body');
    var permBody = byId('permissions-body');
    var pill = byId('account-state');
    if (!body || !permBody) return;
    clear(body);
    clear(permBody);

    if (state.hostState === 'missing') {
      setPill(pill, '未连接', 'muted');
      body.appendChild(stateBlock('未连接宿主', '连接 YBBubble 客户端后显示当前账号、马甲与权限快照；静态预览不会显示任何伪造数据。', 'user', { testid: 'account-placeholder', compact: true }));
      return;
    }
    if (state.hostState === 'incomplete') {
      setPill(pill, '宿主不完整', 'danger');
      body.appendChild(stateBlock('宿主桥不完整', '缺少必需方法：' + state.missing.join('、') + '。未发起平台调用。', 'alert', { testid: 'account-placeholder', compact: true }));
      return;
    }
    var dash = state.dashboard;
    if (!dash) {
      if (state.phase === 'booting' || state.loading) {
        setPill(pill, '读取中', 'info');
        body.appendChild(skeletonProfile());
      } else {
        setPill(pill, '—', 'muted');
      }
      return;
    }
    if (dash.authRequired) {
      setPill(pill, '需要登录', 'warn');
      body.appendChild(stateBlock('登录后显示当前账号', '当前未登录或登录已失效（HTTP 401 / TOKEN_EXPIRED）。登录后点击「刷新」重试。', 'user', { testid: 'account-auth' }));
      return;
    }
    if (!dash.me.ok || !dash.meView) {
      var meError = dash.me.error || { kind: 'unknown', code: 'UNKNOWN', message: '' };
      setPill(pill, Core.errorKindLabel(meError.kind), 'danger');
      body.appendChild(errorBlock({
        title: '读取当前账号失败', error: meError, help: accountErrorHelp(meError),
        onRetry: function () { refresh(); }, retryTestid: 'account-retry-button', testid: 'account-error'
      }));
    } else {
      var me = dash.meView;
      setPill(pill, Core.tierLabel(me.tier.global), Core.tierTone(me.tier.global));
      var avatar = el('span', { class: 'account-avatar', 'aria-hidden': 'true', text: Core.initialOf(me.displayName) });
      var nameRow = el('div', { class: 'account-name-row' }, [
        el('span', { class: 'account-name', text: me.displayName }),
        me.tag ? el('span', { class: 'pill pill-muted', 'data-testid': 'account-tag', text: '标签 ' + me.tag }) : null
      ]);
      var subParts = [];
      if (me.characterName && me.voiceName && me.characterName !== me.voiceName) subParts.push('语音昵称 ' + me.voiceName);
      subParts.push('用户 #' + me.userId);
      var idBox = el('div', { class: 'account-id' }, [nameRow, el('span', { class: 'account-sub', text: subParts.join(' · ') })]);
      body.appendChild(el('div', { class: 'account-main' }, [avatar, idBox]));
      var facts = el('div', { class: 'account-facts' }, [
        factNode('用户 ID', '#' + me.userId, true),
        factNode('角色 ID', me.characterId ? '#' + me.characterId : null, true),
        factNode('全局马甲', Core.tierLabel(me.tier.global)),
        factNode('语音昵称', me.voiceName || null),
        factNode('平台角色', me.roles.length > 0 ? me.roles.map(Core.roleLabel).join(' / ') : null),
        factNode('用户标签', me.tag)
      ]);
      body.appendChild(facts);
    }

    if (dash.permissions.ok && dash.permissionsView) {
      var perm = dash.permissionsView;
      var summary = '权限快照（/me/permissions）· 角色 ' + perm.roles.length + ' · 权限 ' + perm.scopes.length;
      var details = el('details', { 'data-testid': 'permissions-details' });
      details.appendChild(el('summary', { text: summary }));
      var grid = el('div', { class: 'perm-grid' }, [
        factNode('获取时间', Core.formatDateTime(perm.fetchedAt)),
        factNode('ETag', perm.etag, true),
        factNode('马甲', Core.tierLabel(perm.tier.global)),
        factNode('频道马甲', perm.channelTiers.length > 0 ? perm.channelTiers.map(function (item) { return '#' + item.channelId + ' → ' + item.tier; }).join('；') : null)
      ]);
      details.appendChild(grid);
      var roleTags = el('div', { class: 'permission-tags', 'aria-label': '权限快照角色' });
      if (perm.roles.length === 0) roleTags.appendChild(el('span', { class: 'muted small', text: '无角色声明' }));
      for (var r = 0; r < perm.roles.length; r += 1) roleTags.appendChild(el('span', { class: 'perm-tag', text: perm.roles[r] }));
      details.appendChild(el('div', { class: 'subhead', style: 'margin-top:6px' }, [el('span', { class: 'fact-label', text: '平台角色（原始值）' })]));
      details.appendChild(roleTags);
      var scopeTags = el('div', { class: 'permission-tags is-scroll', 'aria-label': '权限快照 scopes', 'data-testid': 'permission-scopes' });
      for (var s = 0; s < perm.scopes.length; s += 1) scopeTags.appendChild(el('span', { class: 'perm-tag', text: perm.scopes[s] }));
      details.appendChild(el('div', { class: 'subhead', style: 'margin-top:6px' }, [el('span', { class: 'fact-label', text: '平台 scopes（用户令牌权限，不等同于本插件可调用范围）' })]));
      details.appendChild(scopeTags);
      details.appendChild(el('p', { class: 'muted small', style: 'margin-top:6px', text: '以上为当前用户自己的权限快照，仅作展示；插件只能调用 manifest 声明且安装时授权的只读 scope，实际门禁由宿主与平台执行。' }));
      permBody.appendChild(details);
    } else if (dash.permissions.error && !dash.authRequired) {
      var permError = dash.permissions.error;
      permBody.appendChild(errorBlock({
        title: '读取权限快照失败', error: permError, help: accountErrorHelp(permError),
        onRetry: function () { refresh(); }, retryTestid: 'permissions-retry-button', testid: 'permissions-error'
      }));
    }
  }

  function accountErrorHelp(error) {
    if (!error) return '';
    if (error.kind === 'scope') return '未授予只读范围 ' + (error.scope || 'platform.me.read') + '：请重新安装并授权该插件。其它已授权面板仍可正常展示。';
    if (error.kind === 'forbidden') return '当前账号无权读取该只读资源（平台返回 403）；未绕过、未伪造。';
    if (error.kind === 'rate') return '触发限流：倒计时结束后可重试；不会自动重发失败请求。';
    if (error.kind === 'server') return '平台暂时不可用（5xx）；可稍后重试。';
    if (error.kind === 'network') return '宿主/平台网络异常或超时；可稍后重试。';
    if (error.kind === 'shape') return '返回数据形状不符合契约，未渲染为正常数据。';
    return '请稍后重试；若持续失败可查看宿主插件日志。';
  }

  function factNode(label, value, mono, options) {
    var opts = options || {};
    var isEmpty = value === null || value === undefined || value === '';
    var cls = 'fact' + (opts.wide ? ' fact-wide' : '');
    return el('div', { class: cls, 'data-fact': opts.key || undefined }, [
      el('span', { class: 'fact-label', text: label }),
      el('span', { class: 'fact-value' + (isEmpty ? ' is-empty' : '') + (mono ? ' mono' : ''), text: isEmpty ? '—' : String(value) })
    ]);
  }

  // ── 只读范围 ──────────────────────────────────────────────────────────────
  function scopePillTone(scopeState) {
    if (scopeState === 'granted') return 'ok';
    if (scopeState === 'unauthorized' || scopeState === 'rate') return 'warn';
    if (scopeState === 'auth') return 'warn';
    if (scopeState === 'error') return 'danger';
    return 'muted';
  }

  function computeCurrentScopes() {
    var hostReady = state.hostState === 'ready';
    if (!hostReady) {
      return Core.PLATFORM_SCOPES.map(function (meta) {
        return { id: meta.id, domain: meta.domain, title: meta.title, calls: meta.calls.slice(), state: 'idle', label: '未连接', note: '' };
      });
    }
    var dash = state.dashboard;
    if (!dash) {
      return Core.computeScopeStates({});
    }
    return Core.computeScopeStates({
      me: dash.me,
      permissions: dash.permissions,
      reports: dash.reports,
      esi: state.esi,
      enrich: state.enrich,
      names: state.names && state.names.result ? state.names.result : null
    });
  }

  function renderScopes() {
    var box = byId('scope-list');
    if (!box) return;
    clear(box);
    var rows = computeCurrentScopes();
    for (var i = 0; i < rows.length; i += 1) {
      var row = rows[i];
      var item = el('div', { class: 'scope-item', 'data-scope': row.id, 'data-state': row.state, 'data-testid': 'scope-' + row.domain });
      var head = el('div', { class: 'scope-head' }, [
        el('span', { class: 'scope-title', text: row.title }),
        el('span', { class: 'pill ' + (row.state === 'granted' ? 'pill-ok' : row.state === 'unauthorized' || row.state === 'rate' || row.state === 'auth' ? 'pill-warn' : row.state === 'error' ? 'pill-danger' : 'pill-muted'), text: row.label })
      ]);
      item.appendChild(head);
      item.appendChild(el('span', { class: 'scope-id', text: row.id }));
      item.appendChild(el('span', { class: 'scope-calls', text: row.calls.join(' · ') }));
      if (row.note) item.appendChild(el('span', { class: 'scope-calls', text: '说明：' + Core.truncate(row.note, 160) }));
      box.appendChild(item);
    }
  }

  // ── 统计 ──────────────────────────────────────────────────────────────────
  function renderStats() {
    var box = byId('stats');
    if (!box) return;
    clear(box);
    var hostReady = state.hostState === 'ready';
    var dash = state.dashboard;
    var loading = !dash;
    var charactersValue = '—';
    var favoritesValue = hostReady ? String(state.favorites.length) : '—';
    var enrichValue = '—';
    var callsValue = '—';
    var enrichTone = '';
    var charactersTone = '';

    if (hostReady && dash) {
      if (!dash.authRequired) {
        charactersValue = dash.reports.ok ? String(dash.characters.length) : '—';
        callsValue = String(dash.callCount);
        if (dash.reports.ok) charactersTone = dash.characters.length > 0 ? 'primary' : '';
      }
    }
    if (hostReady && dash && !dash.authRequired && state.enrich && state.enrich.ok && state.enrichView) {
      var enrichTotal = enrichIdsCount();
      enrichValue = state.enrichView.filledCount + '/' + enrichTotal;
      if (state.enrichView.stale || state.enrichView.failedCount > 0) enrichTone = 'warn';
      else if (state.enrichView.filledCount === enrichTotal && enrichTotal > 0) enrichTone = 'ok';
    }
    function tile(testid, value, label, tone) {
      return el('div', { class: 'stat', 'data-testid': testid, 'data-tone': tone || undefined }, [
        el('span', { class: 'stat-value', text: value }),
        el('span', { class: 'stat-label', text: label })
      ]);
    }
    box.appendChild(tile('stat-characters', charactersValue, '角色', charactersTone));
    box.appendChild(tile('stat-favorites', favoritesValue, '收藏角色'));
    box.appendChild(tile('stat-enriched', enrichValue, '名称已补全', enrichTone));
    box.appendChild(tile('stat-calls', callsValue, '本次只读调用', ''));
    if (loading && hostReady) addClass(box, 'is-loading');
  }

  function enrichIdsCount() {
    var dash = state.dashboard;
    if (!dash) return 0;
    if (Array.isArray(dash.enrichIds)) return dash.enrichIds.length;
    return Core.buildEnrichIds(getCharacters()).length;
  }

  // ── 角色报告 ──────────────────────────────────────────────────────────────
  function roleErrorHelp(error) {
    if (!error) return '';
    if (error.code === 'GREEN_IDENTITY_NOT_APPLICABLE') return '绿马身份不适用角色清单能力（平台返回 403 GREEN_IDENTITY_NOT_APPLICABLE）；未绕过。';
    if (error.kind === 'forbidden') return '当前账号无权读取角色清单（平台返回 403）。未绕过、未伪造；不显示空清单。';
    if (error.kind === 'scope') return '未授予只读范围 ' + (error.scope || 'platform.characters.read') + '：请重新安装并授权该插件。其它已授权面板仍可正常展示。';
    if (error.kind === 'rate') return '触发限流：已暂停自动刷新与新请求；倒计时结束后可重试。';
    if (error.kind === 'server') return '平台暂时不可用（5xx）；可稍后重试。';
    if (error.kind === 'network') return '宿主/平台网络异常或超时；可稍后重试。';
    if (error.kind === 'shape') return '响应数据形状不符合契约，未渲染为正常角色清单。';
    return '请稍后重试；若持续失败可查看宿主插件日志。';
  }

  function roleSubtitle(character) {
    var parts = ['#' + character.characterId, Core.serverLabel(character.server)];
    if (character.modifiedAt) parts.push('角色文件修改 ' + Core.formatShortDateTime(character.modifiedAt));
    return parts.join(' · ');
  }

  function roleOrgLine(character) {
    var item = enrichItemFor(character.characterId);
    var corpId = item && item.corporationId ? item.corporationId : character.corporationId;
    var corpName = item && item.corporationName ? item.corporationName : null;
    var allianceId = item && item.allianceId ? item.allianceId : null;
    var allianceName = item && item.allianceName ? item.allianceName : null;
    var corpText = corpId ? ('军团 ' + (corpName || ('#' + corpId))) : '军团 —';
    var allianceText = allianceId ? ('联盟 ' + (allianceName || ('#' + allianceId))) : null;
    if (!allianceText && allianceName) allianceText = '联盟 ' + allianceName;
    return allianceText ? corpText + ' · ' + allianceText : corpText;
  }

  function renderRoles() {
    var body = byId('roles-body');
    var summaryBox = byId('roles-summary');
    var pill = byId('roles-state');
    var filterBtn = byId('favorites-filter');
    var filterHint = byId('filter-hint');
    var historyDetails = byId('history-details');
    var historyList = byId('history-list');
    var historyCount = byId('history-count');
    if (!body || !summaryBox) return;
    clear(body);
    clear(summaryBox);
    clear(historyList);
    if (historyDetails) historyDetails.hidden = true;
    if (historyCount) historyCount.textContent = '';
    if (filterHint) filterHint.textContent = '';
    if (filterBtn) {
      filterBtn.setAttribute('aria-pressed', state.favoritesOnly ? 'true' : 'false');
      clear(filterBtn);
      filterBtn.appendChild(icon('star', 'star-glyph'));
      filterBtn.appendChild(document.createTextNode(state.favoritesOnly ? '仅看收藏（' + state.favorites.length + '）' : '全部角色'));
    }

    if (state.hostState === 'missing' || state.hostState === 'incomplete') {
      setPill(pill, '未连接', 'muted');
      body.appendChild(stateBlock('未连接宿主', '连接 YBBubble 客户端后展示当前账号的角色报告；静态预览不显示任何伪造角色。', 'inbox', { testid: 'roles-placeholder' }));
      return;
    }
    var dash = state.dashboard;
    if (!dash) {
      if (state.loading || state.phase === 'booting') {
        setPill(pill, '读取中', 'info');
        body.appendChild(skeletonRows(3));
      } else {
        setPill(pill, '—', 'muted');
      }
      return;
    }
    if (dash.authRequired) {
      setPill(pill, '需要登录', 'warn');
      body.appendChild(stateBlock('登录后查看角色清单', '当前未登录或登录已失效，未读取到角色报告；登录后点击「刷新」重试。', 'inbox', { testid: 'roles-auth' }));
      return;
    }
    if (!dash.reports.ok || !dash.reportsView) {
      var rError = dash.reports.error || { kind: 'unknown', code: 'UNKNOWN', message: '' };
      var pillText = rError.kind === 'forbidden' ? '无权限' : (rError.kind === 'rate' ? '限流中' : Core.errorKindLabel(rError.kind));
      setPill(pill, pillText, rError.kind === 'forbidden' ? 'warn' : 'danger');
      body.appendChild(errorBlock({
        title: '读取角色清单失败', error: rError, help: roleErrorHelp(rError),
        onRetry: function () { refresh(); }, retryTestid: 'roles-retry-button', testid: 'roles-error'
      }));
      return;
    }

    var view = dash.reportsView;
    var latest = view.latest;
    var allCharacters = view.characters || [];
    var favoriteSet = {};
    for (var f = 0; f < state.favorites.length; f += 1) favoriteSet[state.favorites[f]] = true;

    if (!latest) {
      setPill(pill, '空', 'muted');
      body.appendChild(stateBlock('暂无角色扫描记录', '后端 /characters/reports/me 返回空数组：当前账号尚无角色清单上报。在 YBBubble 客户端完成角色扫描后刷新即可；本样例不会伪造角色。', 'inbox', { testid: 'roles-empty' }));
      return;
    }

    summaryBox.appendChild(chips([
      { label: '角色', value: latest.characterCount },
      { label: '接收', value: latest.receivedCount },
      { label: '拒绝', value: latest.rejectedCount, tone: latest.rejectedCount > 0 ? 'warn' : undefined },
      { label: '扫描', value: null, text: Core.formatShortDateTime(latest.scannedAt), title: latest.scannedAt },
      { label: '来源', value: null, text: latest.source || 'client_scan' }
    ]));

    if (allCharacters.length === 0) {
      setPill(pill, '空', 'muted');
      body.appendChild(stateBlock('最新扫描没有可用角色', '最新角色报告的角色清单为空（可能全部被拒绝）；不发起 ESI / enrich 调用。', 'inbox', { testid: 'roles-empty' }));
      return;
    }

    var shown = state.favoritesOnly ? allCharacters.filter(function (character) { return !!favoriteSet[character.characterId]; }) : allCharacters;
    setPill(pill, (state.favoritesOnly ? shown.length + ' / ' : '') + allCharacters.length + ' 个角色', state.favoritesOnly ? 'info' : 'primary');
    if (filterHint) {
      filterHint.textContent = state.favoritesOnly
        ? '仅看收藏：显示 ' + shown.length + ' / ' + allCharacters.length + ' 个'
        : '共 ' + allCharacters.length + ' 个角色 · 收藏 ' + state.favorites.length + ' 个';
    }

    if (latest.rejectedCount > 0) {
      body.appendChild(el('p', { class: 'muted small', 'data-testid': 'rejected-note', text: '本次扫描有 ' + latest.rejectedCount + ' 条被平台拒绝（rejected_count）；页面只展示已接收的角色，未展示被拒绝条目。' }));
    }

    if (shown.length === 0) {
      body.appendChild(stateBlock('还没有收藏角色', '在角色列表点击右侧星标即可收藏；收藏即时写入 KV（favorites.v1），并会同步到同插件的其它驻留区。', 'star', {
        testid: 'roles-favorites-empty',
        actions: [button('查看全部角色', function () { state.favoritesOnly = false; renderRoles(); updateControls(); }, { testid: 'show-all-characters-button' })]
      }));
      return;
    }

    var rateLimited = isRateLimited();
    var list = el('ul', { class: 'character-list', 'data-testid': 'character-list', 'aria-label': '角色列表' });
    for (var i = 0; i < shown.length; i += 1) {
      var character = shown[i];
      var selected = state.selectedCharacterId === character.characterId;
      var isFav = !!favoriteSet[character.characterId];
      var enrichItem = enrichItemFor(character.characterId);
      var mainChildren = [
        el('span', { class: 'char-avatar ' + avatarTone(character.characterId), 'aria-hidden': 'true', text: Core.initialOf(character.name) })
      ];
      var nameRow = el('div', { class: 'char-name-row' }, [el('span', { class: 'char-name', text: character.name })]);
      if (selected) nameRow.appendChild(el('span', { class: 'row-flag is-current', text: '当前' }));
      if (enrichItem && enrichItem.stale) nameRow.appendChild(el('span', { class: 'row-flag is-stale', text: 'ESI 降级' }));
      if (enrichItem && enrichItem.errorCode === 'NOT_FOUND') nameRow.appendChild(el('span', { class: 'row-flag is-missing', text: '名称未找到' }));
      else if (enrichItem && enrichItem.errorCode) nameRow.appendChild(el('span', { class: 'row-flag is-missing', text: '补全失败' }));
      var mainBox = el('span', { class: 'char-main' }, [
        nameRow,
        el('span', { class: 'char-sub', text: roleSubtitle(character) }),
        el('span', { class: 'char-sub2', text: roleOrgLine(character) })
      ]);
      mainChildren.push(mainBox);
      var row = el('button', {
        type: 'button',
        class: 'char-row' + (selected ? ' is-selected' : ''),
        'data-character-id': String(character.characterId),
        'data-testid': 'character-row-' + character.characterId,
        'aria-pressed': selected ? 'true' : 'false',
        'aria-label': '查看 ' + character.name + ' 的 ESI 档案',
        disabled: rateLimited,
        onclick: (function (id) {
          return function () { selectCharacter(id); };
        })(character.characterId)
      }, mainChildren);
      var star = el('button', {
        type: 'button',
        class: 'star-btn' + (isFav ? ' is-fav' : ''),
        'data-testid': 'favorite-' + character.characterId,
        'data-character-id': String(character.characterId),
        'aria-pressed': isFav ? 'true' : 'false',
        'aria-label': (isFav ? '取消收藏 ' : '收藏 ') + character.name,
        title: isFav ? '取消收藏（写入 KV favorites.v1）' : '收藏（写入 KV favorites.v1）',
        disabled: state.favoritesBusy || !state.hostState || state.hostState !== 'ready',
        onclick: (function (id) {
          return function (event) {
            if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
            toggleFavorite(id);
          };
        })(character.characterId)
      }, [icon('star')]);
      list.appendChild(el('li', { class: 'char-item', 'data-character-id': String(character.characterId) }, [row, star]));
    }
    body.appendChild(list);

    if (historyDetails) {
      var history = view.history || [];
      if (history.length > 0) {
        historyDetails.hidden = false;
        if (historyCount) historyCount.textContent = '（' + history.length + ' 条 · 仅计数）';
        for (var h = 0; h < history.length; h += 1) {
          var entry = history[h];
          historyList.appendChild(el('div', { class: 'history-item', 'data-testid': 'history-item' }, [
            el('span', { class: 'history-time', text: Core.formatShortDateTime(entry.scannedAt), title: entry.scannedAt }),
            el('span', { class: 'history-counts' }, [
              el('span', { text: '角色 ' + entry.characterCount }),
              el('span', { text: '接收 ' + entry.receivedCount }),
              el('span', { text: '拒绝 ' + entry.rejectedCount })
            ])
          ]));
        }
      }
    }
  }

  // ── ESI 档案 ──────────────────────────────────────────────────────────────
  function esiErrorHelp(error) {
    if (!error) return '';
    if (error.code === 'GREEN_IDENTITY_NOT_APPLICABLE') return '绿马身份不适用 ESI/角色能力（平台返回 403 GREEN_IDENTITY_NOT_APPLICABLE）；未绕过。';
    if (error.kind === 'scope') return '未授予只读范围 ' + (error.scope || 'platform.esi.read') + '：请重新安装并授权该插件（scope 不可单独撤回；停用/卸载即停止调用）；未绕过、未伪造。其它面板仍可正常展示。';
    if (error.kind === 'auth') return '需要登录后重试；登录失效时不会请求 ESI。';
    if (error.kind === 'forbidden') return '当前账号无权读取该角色的 ESI 公开档案（平台返回 403，通常需要 esi:read 权限；绿马不适用）。未绕过、未伪造。';
    if (error.kind === 'notFound') return '未找到该角色的 ESI 档案（HTTP 404）：可能角色未收录或 ID 无效；可改选其他角色。';
    if (error.kind === 'rate') return '触发限流：已暂停新请求并显示倒计时；倒计时结束后可重试。';
    if (error.kind === 'server') return '平台或上游暂时不可用（5xx）；可稍后重试，不会自动重试失败请求。';
    if (error.kind === 'network') return '网络超时或宿主代理不可用；可稍后重试。';
    if (error.kind === 'shape') return '返回数据形状不符合契约（缺少 name 等），未渲染为正常档案。';
    return '请稍后重试；若持续失败可查看宿主插件日志。';
  }

  function esiFacts(view, selectedCharacter, hideEmpty) {
    var item = enrichItemFor(view.characterId);
    var corpId = view.corporationId;
    var corpName = item && item.corporationId === corpId ? item.corporationName : (item && item.corporationName ? item.corporationName : null);
    var allianceId = view.allianceId;
    var allianceName = item && item.allianceId === allianceId ? item.allianceName : (item && item.allianceName ? item.allianceName : null);
    var corpValue = corpId ? ('#' + corpId + (corpName ? ' · ' + corpName : '')) : null;
    var allianceValue = allianceId ? ('#' + allianceId + (allianceName ? ' · ' + allianceName : '')) : null;
    var gender = Core.genderLabel(view.gender);
    var birthday = view.birthday ? Core.formatDateTime(view.birthday) : null;
    var security = Core.formatSecurityStatus(view.securityStatus);
    var entries = [
      { key: 'character', label: '角色 ID', value: '#' + view.characterId, mono: true, always: true },
      { key: 'corporation', label: '军团', value: corpValue },
      { key: 'alliance', label: '联盟', value: allianceValue },
      { key: 'security', label: '安全等级', value: security, mono: true },
      { key: 'birthday', label: '生日', value: birthday, title: view.birthday || undefined },
      { key: 'gender', label: '性别', value: gender },
      { key: 'race', label: '种族 ID', value: view.raceId ? '#' + view.raceId : null, mono: true },
      { key: 'bloodline', label: '血脉 ID', value: view.bloodlineId ? '#' + view.bloodlineId : null, mono: true },
      { key: 'ancestry', label: '祖先 ID', value: view.ancestryId ? '#' + view.ancestryId : null, mono: true },
      { key: 'faction', label: '势力 ID', value: view.factionId ? '#' + view.factionId : null, mono: true },
      { key: 'title', label: '头衔', value: view.title },
      { key: 'description', label: '描述', value: view.description, wide: true }
    ];
    var out = [];
    for (var i = 0; i < entries.length; i += 1) {
      var entry = entries[i];
      var empty = entry.value === null || entry.value === undefined || entry.value === '';
      if (empty && hideEmpty && !entry.always) continue;
      out.push(factNode(entry.label, empty ? null : entry.value, entry.mono, { key: entry.key, wide: entry.wide }));
    }
    return { nodes: out, hiddenCount: entries.filter(function (entry) { return (entry.value === null || entry.value === undefined || entry.value === '') && !entry.always; }).length };
  }

  function renderEsi() {
    var body = byId('esi-body');
    var pill = byId('esi-state');
    if (!body) return;
    clear(body);

    if (state.hostState === 'missing' || state.hostState === 'incomplete') {
      setPill(pill, '未连接', 'muted');
      body.appendChild(stateBlock('未连接宿主', '连接 YBBubble 客户端后展示所选角色的 ESI 公开档案；静态预览不显示伪造档案。', 'shield', { testid: 'esi-placeholder', compact: true }));
      return;
    }
    var dash = state.dashboard;
    if (!dash) {
      if (state.loading || state.phase === 'booting') {
        setPill(pill, '读取中', 'info');
        body.appendChild(skeletonProfile());
      } else {
        setPill(pill, '—', 'muted');
      }
      return;
    }
    if (dash.authRequired) {
      setPill(pill, '需登录', 'warn');
      body.appendChild(stateBlock('登录后查看 ESI 档案', 'ESI 档案来自 /esi/characters/{id}，需要有效登录与 platform.esi.read 授权；当前未请求 ESI。', 'shield', { testid: 'esi-auth' }));
      return;
    }
    if (!dash.reports.ok || !dash.reportsView) {
      setPill(pill, '—', 'muted');
      body.appendChild(stateBlock('角色报告不可用', '角色清单读取失败时不请求 ESI 档案（不猜测角色、不伪造档案）。', 'shield', { testid: 'esi-no-roles', compact: true }));
      return;
    }
    var characters = getCharacters();
    if (characters.length === 0) {
      setPill(pill, '无角色', 'muted');
      body.appendChild(stateBlock('暂无可查询的角色', '角色报告为空，未发起 ESI 请求。完成角色扫描并刷新后再试。', 'shield', { testid: 'esi-empty', compact: true }));
      return;
    }
    var selectedCharacter = findCharacter(state.selectedCharacterId);
    if (!selectedCharacter) {
      setPill(pill, '待选择', 'muted');
      body.appendChild(stateBlock('请选择角色', '从角色报告中选择一个角色后读取 ESI 档案。', 'shield', { testid: 'esi-no-selection', compact: true }));
      return;
    }
    if (state.esiLoading) {
      setPill(pill, '读取中', 'info');
      body.appendChild(skeletonProfile());
      return;
    }
    var result = state.esi;
    if (!result) {
      setPill(pill, '待查询', 'muted');
      body.appendChild(stateBlock('尚未读取 ESI 档案', '点击角色列表中的角色即可读取 /esi/characters/{id}。', 'shield', { testid: 'esi-idle', compact: true }));
      return;
    }
    if (!result.ok || !state.esiView) {
      var error = result.error || { kind: 'unknown', code: 'UNKNOWN', message: '' };
      var labelText = error.kind === 'forbidden' ? '无权限' : error.kind === 'notFound' ? '未找到' : error.kind === 'scope' ? '未授权' : error.kind === 'rate' ? '限流中' : Core.errorKindLabel(error.kind);
      setPill(pill, labelText, error.kind === 'forbidden' || error.kind === 'notFound' ? 'warn' : 'danger');
      body.appendChild(errorBlock({
        title: '读取 ESI 档案失败', error: error, help: esiErrorHelp(error),
        onRetry: function () { retryEsi(); }, retryTestid: 'esi-retry-button', testid: 'esi-error'
      }));
      return;
    }

    var view = state.esiView;
    var stale = view.stale === true;
    setPill(pill, stale ? '降级缓存' : '已获取', stale ? 'warn' : 'ok');
    var card = el('div', { class: 'profile-card' + (stale ? ' is-stale' : ''), 'data-testid': 'esi-profile', 'data-stale': stale ? 'true' : 'false' });
    var headChildren = [
      el('span', { class: 'profile-avatar ' + avatarTone(view.characterId || selectedCharacter.characterId), 'aria-hidden': 'true', text: Core.initialOf(view.name) }),
      el('div', { class: 'profile-id' }, [
        el('div', { class: 'profile-name-row' }, [
          el('span', { class: 'profile-name', text: view.name }),
          stale ? el('span', { class: 'pill pill-warn', 'data-testid': 'esi-stale-pill', text: '降级缓存' }) : null,
          view.name !== selectedCharacter.name ? el('span', { class: 'pill pill-muted', text: '报告名 ' + selectedCharacter.name }) : null
        ]),
        el('span', { class: 'profile-sub', text: '#' + (view.characterId || selectedCharacter.characterId) + ' · ' + (stale ? '平台降级缓存' : 'ESI 公开档案') + (view.fetchedAt ? ' · 取数 ' + Core.formatShortDateTime(view.fetchedAt) : '') })
      ])
    ];
    card.appendChild(el('div', { class: 'profile-head' }, headChildren));
    if (stale) {
      card.appendChild(el('div', { class: 'stale-banner', 'data-testid': 'esi-stale-banner' }, [
        icon('alert'),
        el('span', { text: 'stale=true：当前为平台降级缓存（旧数据），取数时间 ' + Core.formatDateTime(view.fetchedAt) + '。ESI 故障/限流时平台可能返回过期缓存；可稍后点「重试」刷新。' })
      ]));
    }
    var hideEmpty = !!state.prefs.hideEmpty;
    var facts = esiFacts(view, selectedCharacter, hideEmpty);
    card.appendChild(el('div', { class: 'facts', 'data-testid': 'esi-facts' }, facts.nodes));
    if (hideEmpty && facts.hiddenCount > 0) {
      card.appendChild(el('p', { class: 'profile-empty-note', 'data-testid': 'esi-hidden-note', text: '已按「隐藏空字段」隐藏 ' + facts.hiddenCount + ' 个空字段；关闭该设置可显示 — 占位。' }));
    }
    card.appendChild(el('div', { class: 'profile-foot' }, [
      el('span', { text: '取数时间：' + (view.fetchedAt ? Core.formatDateTime(view.fetchedAt) : '—') + (stale ? '（stale=true）' : '') }),
      el('span', { text: '来源 /esi/characters/' + (view.characterId || selectedCharacter.characterId) + ' · 只读' })
    ]));
    body.appendChild(card);
  }

  // ── 名称补全（enrich）─────────────────────────────────────────────────────
  function enrichErrorHelp(error) {
    if (!error) return '';
    if (error.code === 'GREEN_IDENTITY_NOT_APPLICABLE') return '绿马身份不适用角色清单/补全能力（平台返回 403）；未绕过。';
    if (error.kind === 'forbidden') return '当前账号无权调用名称补全（平台返回 403）。角色清单与 ESI 档案可能仍可用；未绕过、未伪造。';
    if (error.kind === 'scope') return '未授予只读范围 ' + (error.scope || 'platform.characters.read') + '：请重新安装并授权该插件。';
    if (error.kind === 'rate') return '触发限流：倒计时结束后可点「重新补全」；不会自动重发失败请求。';
    if (error.kind === 'server' || error.kind === 'network') return '平台/网络暂时不可用；可稍后重试。';
    if (error.kind === 'invalid') return '请求参数被宿主/平台拒绝（/characters/enrich 仅接受 {character_ids:[1..100 个正整数]}）。';
    if (error.kind === 'shape') return '补全结果形状不符合契约，未按正常数据展示。';
    return '请稍后重试；名称补全失败不影响角色清单展示（名称回退为 ID）。';
  }

  function renderEnrich() {
    var statusNode = byId('enrich-status');
    var body = byId('enrich-body');
    if (!statusNode || !body) return;
    clear(statusNode);
    clear(body);
    if (state.hostState !== 'ready') {
      statusNode.appendChild(el('span', { text: '未连接宿主' }));
      return;
    }
    var dash = state.dashboard;
    if (!dash) {
      statusNode.appendChild(el('span', { text: state.loading || state.phase === 'booting' ? '等待角色数据…' : '—' }));
      return;
    }
    if (dash.authRequired) {
      statusNode.appendChild(el('span', { text: '登录后可用' }));
      return;
    }
    if (!dash.reports.ok) {
      statusNode.appendChild(el('span', { text: '角色清单不可用，未执行名称补全' }));
      return;
    }
    var characters = getCharacters();
    var idsCount = enrichIdsCount();
    if (characters.length === 0) {
      statusNode.appendChild(el('span', { text: '无角色，无需补全' }));
      return;
    }
    if (state.enrichLoading) {
      statusNode.appendChild(el('span', { text: '正在批量补全名称…' }));
      body.appendChild(el('div', { class: 'skel-fact' }, [el('div', { class: 'skeleton skel-line w-85' }), el('div', { class: 'skeleton skel-line w-55' })]));
      return;
    }
    var result = state.enrich;
    if (!result) {
      statusNode.appendChild(el('span', { text: '未执行' }));
      return;
    }
    if (!result.ok || !state.enrichView) {
      var error = result.error || { kind: 'unknown', code: 'UNKNOWN', message: '' };
      statusNode.appendChild(el('span', { class: 'pill pill-danger', text: '名称补全失败' }));
      body.appendChild(errorBlock({
        title: '批量名称补全失败', error: error, help: enrichErrorHelp(error),
        onRetry: function () { retryEnrich(); }, retryTestid: 'enrich-retry-button', testid: 'enrich-error'
      }));
      return;
    }
    var view = state.enrichView;
    statusNode.appendChild(el('span', { class: 'pill ' + (view.stale || view.failedCount > 0 ? 'pill-warn' : 'pill-ok'), 'data-testid': 'enrich-pill', text: view.stale ? '部分降级' : '已补全' }));
    statusNode.appendChild(el('span', { 'data-testid': 'enrich-summary', text: '已补全 ' + view.filledCount + ' / ' + idsCount + ' 个角色' }));
    var parts = [];
    if (view.staleCount > 0) parts.push('降级 ' + view.staleCount);
    if (view.notFoundCount > 0) parts.push('未找到 ' + view.notFoundCount);
    if (view.failedCount - view.notFoundCount > 0) parts.push('失败 ' + (view.failedCount - view.notFoundCount));
    if (parts.length > 0) statusNode.appendChild(el('span', { class: 'muted small', text: parts.join(' · ') }));
    if (dash.enrichTruncated) statusNode.appendChild(el('span', { class: 'muted small', text: '角色超过 100 个：仅补全前 100 个' }));
    statusNode.appendChild(button('重新补全', function () { retryEnrich(); }, { testid: 'enrich-refresh-button', title: '重新调用 POST /characters/enrich（≤100 个 ID）', icon: 'refresh' }));

    if (view.stale || view.failedCount > 0) {
      body.appendChild(el('p', { class: 'muted small', 'data-testid': 'enrich-degrade-note', text: '存在降级/未找到条目：ESI 故障或限流时平台返回部分结果并把条目标记 stale=true + error_code（不阻塞页面）。角色名称缺失时回退显示 ID。' }));
    }
  }

  // ── ID → 名称速查（universe/names）────────────────────────────────────────
  function namesErrorHelp(error) {
    if (!error) return '';
    if (error.code === 'GREEN_IDENTITY_NOT_APPLICABLE') return '绿马身份不适用 ESI 能力（平台返回 403）；未绕过。';
    if (error.kind === 'scope') return '未授予只读范围 ' + (error.scope || 'platform.esi.read') + '：请重新安装并授权该插件；未绕过、未伪造。';
    if (error.kind === 'forbidden') return '当前账号无权查询 EVE 名称（平台返回 403，通常需要 esi:read；绿马不适用）。未绕过。';
    if (error.kind === 'rate') return '触发限流：倒计时结束后可点「重试」；不会自动重发失败请求。';
    if (error.kind === 'server') return '平台或上游暂时不可用（5xx）；可稍后重试。';
    if (error.kind === 'network') return '网络超时或宿主代理不可用；可稍后重试。';
    if (error.kind === 'invalid') return 'ID 列表不符合 /esi/universe/names?ids=... 要求（1–100 个逗号分隔的正整数）。';
    if (error.kind === 'shape') return '返回的名称数据形状不符合契约，未按正常结果展示。';
    return '请稍后重试；若持续失败可查看宿主插件日志。';
  }

  function renderNames() {
    var box = byId('names-result');
    if (!box) return;
    clear(box);
    if (state.hostState !== 'ready') {
      box.appendChild(el('p', { class: 'muted small', text: '未连接宿主，无法查询名称；静态预览不发起请求。' }));
      return;
    }
    var names = state.names;
    if (!names || names.status === 'idle') {
      if (getCharacters().length > 0) box.appendChild(el('p', { class: 'muted small', 'data-testid': 'names-hint', text: '可点击「填入当前角色相关 ID」快速试用（角色 + 军团 + 联盟），或手动输入任意 EVE ID。' }));
      return;
    }
    if (names.status === 'invalid') {
      box.appendChild(el('p', { class: 'inline-note', 'data-tone': 'error', 'data-testid': 'names-validation', role: 'alert', text: names.error && names.error.message ? names.error.message : '输入无效。' }));
      return;
    }
    if (names.status === 'loading') {
      box.appendChild(el('p', { class: 'muted small', 'data-testid': 'names-loading', text: '正在解析 ' + names.ids.length + ' 个 ID…' }));
      bodySkeletonNames(box);
      return;
    }
    if (names.status === 'error') {
      var error = names.error || { kind: 'unknown', code: 'UNKNOWN', message: '' };
      box.appendChild(errorBlock({
        title: '名称解析失败', error: error, help: namesErrorHelp(error),
        onRetry: function () { queryNames(); }, retryTestid: 'names-retry-button', testid: 'names-error'
      }));
      return;
    }
    var view = names.view;
    if (!view) {
      box.appendChild(el('p', { class: 'muted small', text: '未返回名称数据。' }));
      return;
    }
    var summary = el('div', { class: 'enrich-status', 'data-testid': 'names-summary' }, [
      el('span', { class: 'pill ' + (view.stale ? 'pill-warn' : view.items.length > 0 ? 'pill-ok' : 'pill-muted'), text: view.stale ? '降级缓存' : (view.items.length > 0 ? '已解析' : '无结果') }),
      el('span', { text: '解析到 ' + view.items.length + ' / ' + names.ids.length + ' 个 ID' }),
      view.stale ? el('span', { class: 'muted small', text: 'stale=true · 取数 ' + Core.formatDateTime(view.fetchedAt) }) : null,
      view.items.length > 0 ? el('span', { class: 'muted small', text: '取数 ' + Core.formatDateTime(view.fetchedAt) }) : null
    ]);
    box.appendChild(summary);
    if (view.missingIds.length > 0) {
      box.appendChild(el('p', { class: 'inline-note', 'data-tone': 'warn', 'data-testid': 'names-missing', text: '未返回：' + view.missingIds.join(', ') + '（可能不存在或 ESI 未收录）。' }));
    }
    if (view.items.length === 0) {
      box.appendChild(stateBlock('未解析到名称', '平台返回空列表：请检查 ID 是否存在/是否属于可解析类别。', 'inbox', { testid: 'names-empty', compact: true }));
      return;
    }
    var list = el('div', { class: 'names-list', 'data-testid': 'names-list' });
    for (var i = 0; i < view.items.length; i += 1) {
      var item = view.items[i];
      list.appendChild(el('div', { class: 'name-item', 'data-id': String(item.id), 'data-testid': 'name-item-' + item.id }, [
        el('span', { class: 'name-id', text: '#' + item.id }),
        el('span', { class: 'name-text', text: item.name, title: item.name }),
        el('span', { class: 'name-cat', text: Core.nameCategoryLabel(item.category) })
      ]));
    }
    box.appendChild(list);
  }

  function bodySkeletonNames(box) {
    for (var i = 0; i < 2; i += 1) {
      box.appendChild(el('div', { class: 'name-item', 'aria-hidden': 'true' }, [
        el('div', { class: 'skeleton skel-line w-40', style: 'width:70px' }),
        el('div', { class: 'skeleton skel-line w-70' })
      ]));
    }
  }

  // ── 报告汇总 ────────────────────────────────────────────────────────────
  function adminErrorHelp(error) {
    if (!error) return '';
    if (error.kind === 'forbidden') {
      if (error.code === 'AUTH_FORBIDDEN' || error.status === 403) return '报告汇总仅橙/黄权限可读；当前账号无权查看，未绕过、未伪造。';
      return '当前账号无权读取报告汇总；未绕过、未伪造。';
    }
    if (error.kind === 'auth') return '需要登录后才能查询报告汇总。';
    if (error.kind === 'rate') return '触发限流：倒计时结束后可重试；不会自动重发失败请求。';
    if (error.kind === 'server') return '平台暂时不可用（5xx）；可稍后重试。';
    if (error.kind === 'network') return '网络/超时；可稍后重试。';
    if (error.kind === 'shape') return '返回的报告汇总列表形状不符合预期。';
    return '请稍后重试；若持续失败可查看宿主插件日志。';
  }

  function renderAdmin() {
    var box = byId('admin-result');
    if (!box) return;
    clear(box);
    var admin = state.admin;
    var hostReady = state.hostState === 'ready';
    if (!hostReady) return;
    if (state.dashboard && state.dashboard.authRequired) {
      box.appendChild(el('p', { class: 'muted small', text: '登录后可查询报告汇总；未登录时不会发起 /characters/reports 调用。' }));
      return;
    }
    if (admin.status === 'idle') return;
    if (admin.status === 'loading') {
      box.appendChild(el('p', { class: 'inline-status', 'data-tone': 'info', 'data-testid': 'admin-loading', text: '正在查询报告汇总…' }));
      return;
    }
    if (admin.status === 'forbidden') {
      box.appendChild(errorBlock({
        title: '报告汇总不可用（403）', error: admin.error || {}, help: adminErrorHelp(admin.error), testid: 'admin-error'
      }));
      return;
    }
    if (admin.status === 'error') {
      box.appendChild(errorBlock({
        title: '查询报告汇总失败', error: admin.error || {}, help: adminErrorHelp(admin.error),
        onRetry: function () { queryAdmin(); }, retryTestid: 'admin-retry-button', testid: 'admin-error'
      }));
      return;
    }
    var view = admin.view;
    if (!view) return;
    box.appendChild(el('div', { class: 'chips' }, [
      el('span', { class: 'chip', 'data-testid': 'admin-count', text: '共 ' + view.items.length + ' 条' }),
      el('span', { class: 'chip', text: '每个上传者最新快照' }),
      view.nextCursor ? el('span', { class: 'chip', 'data-tone': 'warn', text: '还有下一页（样例不翻页）' }) : null
    ]));
    if (view.items.length === 0) {
      box.appendChild(stateBlock('暂无上传者聚合', '报告汇总返回空列表：当前没有角色清单上报。', 'inbox', { testid: 'admin-empty', compact: true }));
      return;
    }
    for (var i = 0; i < view.items.length; i += 1) {
      var item = view.items[i];
      box.appendChild(el('div', { class: 'admin-item', 'data-testid': 'admin-item' }, [
        el('div', { class: 'admin-main' }, [
          el('span', { class: 'admin-account', text: '上传者 #' + (item.accountCharacterId || '—') }),
          el('span', { class: 'admin-meta', text: '扫描 ' + Core.formatDateTime(item.scannedAt) + ' · 报告 ' + Core.truncate(item.reportId, 18) })
        ]),
        el('div', { class: 'admin-counts' }, [
          el('span', { class: 'chip', text: '角色 ' + item.characterCount }),
          el('span', { class: 'chip', text: '接收 ' + item.receivedCount }),
          el('span', { class: 'chip', 'data-tone': item.rejectedCount > 0 ? 'warn' : undefined, text: '拒绝 ' + item.rejectedCount })
        ])
      ]));
    }
  }

  // ── 设置区（表单状态 / 收藏 / 通知）───────────────────────────────────────
  function renderSettingsState() {
    var hostReady = state.hostState === 'ready';
    var editPill = byId('prefs-edit-state');
    var status = byId('settings-status');
    var storageHint = byId('storage-hint');
    var favStatus = byId('favorites-status');
    var notifyStatus = byId('notify-status');
    var favManage = byId('favorites-manage');

    if (editPill) {
      if (!hostReady) setPill(editPill, '未连接', 'muted');
      else if (state.kvReadError && state.prefsStatus === 'error') setPill(editPill, '读取失败', 'danger');
      else if (state.prefsEdit === 'dirty') setPill(editPill, '未保存', 'warn');
      else if (state.prefsEdit === 'saving') setPill(editPill, '保存中…', 'info');
      else if (state.prefsStatus === 'default') setPill(editPill, '默认值', 'muted');
      else setPill(editPill, '已同步 KV', 'ok');
    }
    setInlineStatus(status, state.settingsStatus);

    if (storageHint) {
      if (!hostReady) {
        storageHint.textContent = '静态预览：不写入 KV、不发起平台调用；平台数据区不显示任何伪造内容。';
      } else {
        var parts = [];
        if (state.kvSubscribed) parts.push('变更订阅已启用：其他驻留区修改会同步；当前页面自身写入不回推。');
        else if (state.kvSubscribeError) parts.push('变更订阅不可用：' + (state.kvSubscribeError.message || '') + ' 可点击「重新读取」手动同步。');
        else parts.push('正在建立 KV 变更订阅…');
        if (state.prefsWarnings && state.prefsWarnings.length > 0) parts.push('本地设置提示：' + state.prefsWarnings.join('；'));
        if (state.kvReadError) parts.push('读取本地设置失败：' + state.kvReadError.message);
        storageHint.textContent = parts.join(' ');
      }
    }

    setInlineStatus(favStatus, state.favoritesStatus);
    setInlineStatus(notifyStatus, state.notifyStatus);

    if (favManage) {
      clear(favManage);
      if (!hostReady) {
        favManage.appendChild(el('span', { class: 'muted small', text: '未连接宿主：静态预览不读写收藏。' }));
      } else if (state.favorites.length === 0) {
        favManage.appendChild(el('span', { class: 'muted small', 'data-testid': 'favorites-empty', text: '暂无收藏：在角色列表点星标即可收藏。' }));
      } else {
        var characters = getCharacters();
        for (var i = 0; i < state.favorites.length; i += 1) {
          var id = state.favorites[i];
          var name = null;
          for (var c = 0; c < characters.length; c += 1) {
            if (characters[c].characterId === id) {
              name = characters[c].name;
              break;
            }
          }
          var chip = el('span', { class: 'fav-chip', 'data-testid': 'favorite-chip-' + id, title: '角色 #' + id }, [
            el('span', { class: 'fav-chip-name', text: name || ('角色 #' + id) }),
            el('span', { class: 'fav-chip-id', text: '#' + id }),
            el('button', {
              type: 'button',
              class: 'fav-remove',
              'data-testid': 'favorite-remove-' + id,
              'aria-label': '移除收藏 ' + (name || ('角色 #' + id)),
              title: '移除收藏',
              disabled: state.favoritesBusy,
              onclick: (function (characterId) {
                return function () { toggleFavorite(characterId); };
              })(id)
            }, ['×'])
          ]);
          favManage.appendChild(chip);
        }
      }
    }
  }

  // ── 汇总渲染 / 控件状态 ───────────────────────────────────────────────────
  function renderSurfaceTopbar() {
    var badge = byId('surface-badge');
    if (badge) {
      badge.textContent = surfaceBadgeText();
      badge.dataset.surface = state.surface || 'unknown';
      badge.title = state.context
        ? '当前驻留区来自 host.getContext()：' + state.context.surface + ' / ' + state.context.instanceId
        : '未取得宿主上下文（getContext 不可用或未就绪）';
    }
    renderSurfaceStatus();
  }

  function updateControls() {
    var hostReady = state.hostState === 'ready';
    var rateLimited = isRateLimited();
    var host = state.host;

    var refreshBtn = byId('btn-refresh');
    if (refreshBtn) {
      refreshBtn.disabled = !hostReady || state.loading || rateLimited || state.phase === 'booting';
      refreshBtn.setAttribute('aria-busy', state.loading ? 'true' : 'false');
      var refreshSvg = refreshBtn.querySelector('svg');
      if (refreshSvg) {
        if (state.loading) addClass(refreshSvg, 'spin');
        else refreshSvg.classList.remove('spin');
      }
    }

    var canSurface = hostReady && !!(host && host.surface && typeof host.surface.open === 'function') && !state.surfaceOpening;
    var openWindow = byId('btn-open-window');
    if (openWindow) {
      var windowLabel = state.surface === 'window' ? '再开一个窗口' : (state.surface === 'sidebar' ? '在独立窗口打开' : '打开独立窗口');
      var labelSpan = openWindow.querySelector('span');
      if (labelSpan) labelSpan.textContent = windowLabel;
      openWindow.disabled = !canSurface;
      openWindow.title = canSurface ? (state.surface === 'window' ? '通过 host.surface.open 再开一个独立窗口实例（multiOpen=true）' : '通过 host.surface.open 在独立窗口打开本面板（可多开）') : '当前宿主未提供 surface.open（旧宿主或静态预览）';
    }
    var openSidebar = byId('btn-open-sidebar');
    if (openSidebar) {
      openSidebar.hidden = state.surface === 'sidebar';
      openSidebar.disabled = !canSurface;
      openSidebar.title = canSurface ? '通过 host.surface.open 在侧栏打开本面板（单实例）' : '当前宿主未提供 surface.open（旧宿主或静态预览）';
    }

    var adminBtn = byId('btn-admin');
    if (adminBtn) {
      var adminBusy = state.admin && state.admin.status === 'loading';
      adminBtn.disabled = !hostReady || !state.dashboard || state.dashboard.authRequired || state.loading || rateLimited || adminBusy;
      adminBtn.textContent = adminBusy ? '正在查询…' : '查询报告汇总（橙/黄权限）';
      adminBtn.title = !hostReady ? '未连接宿主' : (state.dashboard && state.dashboard.authRequired ? '登录后可查询' : '点击后调用 GET /characters/reports；403 原样展示');
    }

    var booting = state.phase === 'booting';
    var saveBtn = byId('btn-save-prefs');
    if (saveBtn) {
      saveBtn.disabled = !hostReady || booting || state.prefsSaving || state.prefsEdit !== 'dirty';
      saveBtn.title = state.prefsEdit === 'dirty' ? '将当前表单保存到本地 KV（prefs.v1）' : '没有未保存的修改';
    }
    var reloadBtn = byId('btn-reload-prefs');
    if (reloadBtn) {
      reloadBtn.disabled = !hostReady || booting || state.kvBusy || state.prefsSaving;
      reloadBtn.title = '丢弃未保存修改并从本地 KV 重新读取';
    }
    var clearFavBtn = byId('btn-clear-favorites');
    if (clearFavBtn) {
      clearFavBtn.disabled = !hostReady || state.favoritesBusy || state.favorites.length === 0;
    }
    var notifyBtn = byId('btn-notify');
    if (notifyBtn) {
      var canNotify = hostReady && !!(host && host.notify && typeof host.notify.send === 'function');
      notifyBtn.disabled = !canNotify || state.notifySending;
      notifyBtn.title = canNotify ? '调用 host.notify.send 发送一条测试通知（可能被通知偏好跳过）' : '当前宿主未提供 notify.send 或未连接宿主';
    }
    var namesQuery = byId('names-query-button');
    if (namesQuery) {
      namesQuery.disabled = !hostReady || state.names.status === 'loading' || rateLimited;
      namesQuery.title = rateLimited ? '限流中，倒计时结束后可查询' : '调用 GET /esi/universe/names?ids=...';
    }
    var namesFill = byId('names-fill-button');
    if (namesFill) namesFill.disabled = !hostReady || !state.selectedCharacterId;
    var namesInput = byId('names-input');
    if (namesInput) namesInput.disabled = !hostReady;

    var filterBtn = byId('favorites-filter');
    if (filterBtn) {
      var hasChars = !!(state.dashboard && !state.dashboard.authRequired && state.dashboard.reports.ok && state.dashboard.reportsView && state.dashboard.reportsView.characters.length > 0);
      filterBtn.disabled = !hostReady || !hasChars;
    }

    var formIds = ['pref-theme', 'pref-refresh', 'pref-compact', 'pref-hide-empty', 'pref-notify-save'];
    for (var i = 0; i < formIds.length; i += 1) {
      var control = byId(formIds[i]);
      if (control) control.disabled = !hostReady || booting || state.prefsSaving;
    }
  }

  function renderAll() {
    applyDocumentFlags();
    renderSurfaceTopbar();
    renderAlerts();
    renderStatus();
    renderAccount();
    renderScopes();
    renderStats();
    renderRoles();
    renderEsi();
    renderEnrich();
    renderNames();
    renderAdmin();
    renderSettingsState();
    renderFooter();
    updateControls();
  }

  // ── 表单 / KV 流程 ────────────────────────────────────────────────────────
  function readFormDraft() {
    var theme = byId('pref-theme');
    var refresh = byId('pref-refresh');
    var compact = byId('pref-compact');
    var hideEmpty = byId('pref-hide-empty');
    var notifySave = byId('pref-notify-save');
    return {
      theme: theme ? theme.value : state.prefs.theme,
      refreshSeconds: refresh ? Number(refresh.value) : state.prefs.refreshSeconds,
      compact: compact ? !!compact.checked : state.prefs.compact,
      hideEmpty: hideEmpty ? !!hideEmpty.checked : state.prefs.hideEmpty,
      notifyOnSave: notifySave ? !!notifySave.checked : state.prefs.notifyOnSave
    };
  }

  function fillRefreshOptions(current) {
    var select = byId('pref-refresh');
    if (!select) return;
    clear(select);
    var options = Core.refreshOptions(current);
    var found = false;
    for (var i = 0; i < options.length; i += 1) {
      var option = el('option', { value: String(options[i].value), text: options[i].label });
      if (options[i].value === current) found = true;
      select.appendChild(option);
    }
    if (!found) select.appendChild(el('option', { value: String(current), text: '每 ' + current + ' 秒' }));
    select.value = String(current);
  }

  function syncFormFromPrefs() {
    var prefs = state.prefs;
    var theme = byId('pref-theme');
    var compact = byId('pref-compact');
    var hideEmpty = byId('pref-hide-empty');
    var notifySave = byId('pref-notify-save');
    if (theme) theme.value = prefs.theme;
    if (compact) compact.checked = !!prefs.compact;
    if (hideEmpty) hideEmpty.checked = !!prefs.hideEmpty;
    if (notifySave) notifySave.checked = !!prefs.notifyOnSave;
    fillRefreshOptions(prefs.refreshSeconds);
    state.prefsEdit = 'synced';
  }

  function formMatchesPrefs() {
    var draft = readFormDraft();
    var p = state.prefs;
    return draft.theme === p.theme && draft.refreshSeconds === p.refreshSeconds && draft.compact === !!p.compact && draft.hideEmpty === !!p.hideEmpty && draft.notifyOnSave === !!p.notifyOnSave;
  }

  function onFormChanged() {
    if (state.hostState !== 'ready' || state.prefsSaving) return;
    if (formMatchesPrefs()) {
      state.prefsEdit = 'synced';
      if (state.settingsStatus && state.settingsStatus.tone === 'info') state.settingsStatus = null;
    } else {
      state.prefsEdit = 'dirty';
      state.settingsStatus = null;
    }
    renderSettingsState();
    updateControls();
  }

  function applyPrefs(next) {
    state.prefs = Core.cloneValue(next);
    state.savedPrefs = Core.cloneValue(next);
    applyDocumentFlags();
    syncFormFromPrefs();
  }

  function applyKvSnapshot(prefsRes, favRes, lastRes) {
    if (prefsRes.ok) {
      state.prefsStatus = prefsRes.status;
      state.prefsWarnings = prefsRes.warnings || [];
      state.kvReadError = null;
      applyPrefs(prefsRes.prefs);
      state.prefsEdit = 'synced';
    } else {
      state.kvReadError = prefsRes.error;
      state.prefsStatus = 'error';
      state.prefsWarnings = [];
      applyPrefs(Core.defaultPrefs());
    }
    if (favRes.ok) {
      state.favorites = favRes.ids.slice();
      if (favRes.status === 'invalid') state.favoritesStatus = { tone: 'warn', text: '本地 favorites.v1 不是数组，已按空收藏处理（未自动覆盖）。' };
      else if (favRes.status === 'repaired') state.favoritesStatus = { tone: 'warn', text: '本地 favorites.v1 含非法/重复项，已忽略（未自动覆盖）。' };
    } else if (!state.kvReadError) {
      state.kvReadError = favRes.error;
    }
    if (lastRes.ok) state.lastRefreshAt = lastRes.value;
    else if (!state.kvReadError) state.kvReadError = lastRes.error;
  }

  function loadKvSnapshot() {
    return Promise.all([Core.loadPrefs(state.host), Core.loadFavorites(state.host), Core.loadLastRefresh(state.host)]).then(function (arr) {
      applyKvSnapshot(arr[0], arr[1], arr[2]);
    });
  }

  function reloadKv() {
    if (state.hostState !== 'ready' || state.kvBusy || state.prefsSaving) return Promise.resolve();
    state.kvBusy = true;
    state.settingsStatus = null;
    renderAlerts();
    renderSettingsState();
    updateControls();
    return Promise.all([Core.loadPrefs(state.host), Core.loadFavorites(state.host), Core.loadLastRefresh(state.host)]).then(function (arr) {
      state.kvBusy = false;
      var prefsRes = arr[0];
      var favRes = arr[1];
      var lastRes = arr[2];
      if (!prefsRes.ok) {
        state.kvReadError = prefsRes.error;
        state.settingsStatus = { tone: 'error', text: '读取本地设置失败：' + prefsRes.error.message + '（保留当前生效值）' };
        renderAll();
        return;
      }
      state.kvReadError = null;
      state.prefsStatus = prefsRes.status;
      state.prefsWarnings = prefsRes.warnings || [];
      applyPrefs(prefsRes.prefs);
      if (favRes.ok) {
        state.favorites = favRes.ids.slice();
        state.favoritesStatus = null;
      } else {
        state.favoritesStatus = { tone: 'error', text: '读取收藏失败：' + favRes.error.message + '（保留当前收藏）' };
      }
      if (lastRes.ok) state.lastRefreshAt = lastRes.value;
      if (prefsRes.status === 'default') state.settingsStatus = { tone: 'ok', text: '本地 KV 暂无设置，已恢复默认值' };
      else if (prefsRes.status === 'invalid') state.settingsStatus = { tone: 'warn', text: '已从本地 KV 重新读取：值非法，已使用默认值（未自动覆盖 KV）' };
      else if (prefsRes.status === 'repaired') state.settingsStatus = { tone: 'ok', text: '已从本地 KV 重新读取（部分字段非法已回退默认值）' };
      else state.settingsStatus = { tone: 'ok', text: '已从本地 KV 重新读取' };
      state.prefsEdit = 'synced';
      clearAutoTimer();
      renderAll();
      scheduleAutoRefresh();
    });
  }

  function savePrefsFlow() {
    if (state.hostState !== 'ready' || state.prefsSaving) return;
    var draft = readFormDraft();
    var checked = Core.validatePrefsDraft(draft);
    if (!checked.ok) {
      state.settingsStatus = { tone: 'error', text: '保存失败：' + checked.errors[0].message };
      renderSettingsState();
      return;
    }
    state.prefsSaving = true;
    state.prefsEdit = 'saving';
    state.settingsStatus = null;
    renderSettingsState();
    updateControls();
    Core.savePrefs(state.host, draft).then(function (res) {
      state.prefsSaving = false;
      if (!res.ok) {
        state.prefsEdit = formMatchesPrefs() ? 'synced' : 'dirty';
        state.settingsStatus = { tone: 'error', text: '保存失败：' + res.error.message + '（表单内容已保留；当前生效值未变）' };
        renderAll();
        return;
      }
      state.prefs = Core.cloneValue(res.prefs);
      state.savedPrefs = Core.cloneValue(res.prefs);
      state.prefsStatus = 'ok';
      state.prefsWarnings = [];
      state.kvReadError = null;
      state.prefsEdit = 'synced';
      state.settingsStatus = { tone: 'ok', text: '已保存到本地 KV（prefs.v1）' };
      syncFormFromPrefs();
      applyDocumentFlags();
      clearAutoTimer();
      renderAll();
      scheduleAutoRefresh();
      if (res.prefs.notifyOnSave) sendSaveNotification(res.prefs);
    });
  }

  function onKvChange(change) {
    if (!change || typeof change.key !== 'string') return;
    if (change.key === Core.PREF_KEY) {
      var dirty = state.prefsEdit === 'dirty' || state.prefsEdit === 'saving';
      if (change.kind === 'deleted') {
        if (dirty) {
          state.settingsStatus = { tone: 'info', text: '其他驻留区清除了设置，但当前表单有未保存修改，未被覆盖。' };
        } else {
          state.prefsStatus = 'default';
          state.prefsWarnings = [];
          applyPrefs(Core.defaultPrefs());
          state.settingsStatus = { tone: 'info', text: '其他驻留区清除了设置，已恢复默认值' };
          clearAutoTimer();
          scheduleAutoRefresh();
        }
      } else {
        var out = Core.sanitizePrefs(change.newValue);
        if (dirty) {
          state.settingsStatus = { tone: 'info', text: '其他驻留区更新了设置，但当前表单有未保存修改，未被覆盖；保存将以当前表单为准。' };
        } else {
          state.prefsStatus = out.status === 'invalid' ? 'default' : out.status;
          state.prefsWarnings = out.warnings || [];
          applyPrefs(out.prefs);
          state.settingsStatus = { tone: 'info', text: '已同步其他驻留区更新的设置' + (out.status === 'invalid' ? '（值非法，已使用默认值）' : '') + '。' };
          clearAutoTimer();
          scheduleAutoRefresh();
        }
      }
      renderAll();
      return;
    }
    if (change.key === Core.FAVORITES_KEY) {
      if (change.kind === 'deleted') {
        state.favorites = [];
      } else {
        var favOut = Core.sanitizeFavorites(change.newValue);
        state.favorites = favOut.ids;
      }
      state.favoritesStatus = { tone: 'info', text: '已同步其他驻留区更新的收藏' };
      renderAll();
      return;
    }
    if (change.key === Core.LAST_REFRESH_KEY) {
      if (change.kind === 'deleted') state.lastRefreshAt = null;
      else if (typeof change.newValue === 'string' && change.newValue) state.lastRefreshAt = change.newValue;
      else if (change.newValue === null) state.lastRefreshAt = null;
      renderFooter();
    }
  }

  // ── 收藏 ──────────────────────────────────────────────────────────────────
  function toggleFavorite(characterId) {
    if (state.hostState !== 'ready' || state.favoritesBusy || !Core.isPosInt(characterId)) return;
    var current = state.favorites.slice();
    var index = current.indexOf(characterId);
    var next;
    if (index === -1) {
      if (current.length >= Core.MAX_FAVORITES) {
        state.favoritesStatus = { tone: 'error', text: '收藏已达上限 100 个；请先取消部分收藏。' };
        renderSettingsState();
        return;
      }
      next = current.concat([characterId]);
    } else {
      next = current.filter(function (id) { return id !== characterId; });
    }
    state.favoritesBusy = true;
    state.favorites = next;
    state.favoritesStatus = null;
    renderAll();
    Core.saveFavorites(state.host, next).then(function (res) {
      state.favoritesBusy = false;
      if (!res.ok) {
        state.favorites = current;
        state.favoritesStatus = { tone: 'error', text: '收藏保存失败：' + res.error.message + '（已恢复原收藏）' };
        renderAll();
        return;
      }
      state.favorites = res.ids;
      state.favoritesStatus = { tone: 'ok', text: index === -1 ? '已收藏并写入 KV（favorites.v1）' : '已取消收藏并写入 KV（favorites.v1）' };
      renderAll();
    });
  }

  function clearFavorites() {
    if (state.hostState !== 'ready' || state.favoritesBusy || state.favorites.length === 0) return;
    var current = state.favorites.slice();
    state.favoritesBusy = true;
    state.favorites = [];
    state.favoritesStatus = null;
    renderAll();
    Core.saveFavorites(state.host, []).then(function (res) {
      state.favoritesBusy = false;
      if (!res.ok) {
        state.favorites = current;
        state.favoritesStatus = { tone: 'error', text: '清空收藏失败：' + res.error.message + '（已恢复原收藏）' };
        renderAll();
        return;
      }
      state.favorites = [];
      state.favoritesStatus = { tone: 'ok', text: '已清空收藏并写入 KV（favorites.v1）' };
      renderAll();
    });
  }

  // ── 通知 ──────────────────────────────────────────────────────────────────
  function sendTestNotification() {
    if (state.hostState !== 'ready' || state.notifySending) return;
    state.notifySending = true;
    state.notifyStatus = { tone: 'info', text: '测试通知：正在发送…' };
    renderSettingsState();
    updateControls();
    Core.sendNotification(state.host, Core.buildTestNotification()).then(function (res) {
      state.notifySending = false;
      if (res.ok && res.skipped) {
        state.notifyStatus = { tone: 'warn', text: '测试通知：已跳过 — ' + Core.skippedLabel(res.reason) + '（受通知偏好约束，属正常行为）' };
      } else if (res.ok) {
        state.notifyStatus = { tone: 'ok', text: '测试通知：已发送' + (res.id ? '（id: ' + res.id + '）' : '') };
      } else {
        state.notifyStatus = { tone: 'error', text: '测试通知：发送失败 — ' + (res.error ? res.error.message : '未知错误') };
      }
      renderSettingsState();
      updateControls();
    });
  }

  function sendSaveNotification(prefs) {
    if (state.hostState !== 'ready') return;
    state.notifySending = true;
    state.notifyStatus = { tone: 'info', text: '保存通知：正在发送…' };
    renderSettingsState();
    Core.sendNotification(state.host, Core.buildSaveNotification(prefs)).then(function (res) {
      state.notifySending = false;
      if (res.ok && res.skipped) {
        state.notifyStatus = { tone: 'warn', text: '保存通知：已跳过 — ' + Core.skippedLabel(res.reason) + '（受通知偏好约束，属正常行为）' };
      } else if (res.ok) {
        state.notifyStatus = { tone: 'ok', text: '保存通知：已发送' + (res.id ? '（id: ' + res.id + '）' : '') };
      } else {
        state.notifyStatus = { tone: 'warn', text: '设置已保存，但保存通知发送失败 — ' + (res.error ? res.error.message : '未知错误') };
      }
      renderSettingsState();
      updateControls();
    });
  }

  // ── 刷新 / 选择角色 / 报告汇总 / 名称 ──────────────────────────────────────
  function applyDashboardSideEffects(dash) {
    if (!dash.authRequired && (dash.me.ok || dash.reports.ok)) {
      state.lastRefreshAt = dash.finishedAt;
      Core.saveLastRefresh(state.host, dash.finishedAt).then(function (res) {
        if (!res.ok) {
          state.kvWriteWarnings = { lastRefresh: '刷新时间未能写入 KV（' + res.error.message + '）' };
        } else if (state.kvWriteWarnings && state.kvWriteWarnings.lastRefresh) {
          delete state.kvWriteWarnings.lastRefresh;
        }
        renderAlerts();
        renderFooter();
      });
    }
    Core.safeLog(state.host, 'info', 'data panel refreshed', {
      callCount: dash.callCount,
      authRequired: dash.authRequired,
      errorCount: (dash.errors || []).length,
      rateLimited: !!dash.rate
    });
  }

  function refresh() {
    if (state.hostState !== 'ready') return Promise.resolve();
    if (state.loading) return state.refreshPromise || Promise.resolve();
    if (isRateLimited()) return Promise.resolve();
    clearAutoTimer();
    state.loading = true;
    state.fatal = null;
    state.rateCleared = false;
    state.phase = state.dashboard ? 'refreshing' : 'loading';
    state.admin = { status: 'idle', result: null, view: null, error: null };
    state.enrichLoading = false;
    state.esiLoading = false;
    state.names = { status: 'idle', ids: [], raw: '', result: null, view: null, error: null };
    var seq = state.refreshSeq + 1;
    state.refreshSeq = seq;
    renderAll();
    var promise = Core.loadDashboard(state.host, { selectedCharacterId: state.selectedCharacterId }).then(function (dash) {
      if (seq !== state.refreshSeq) return dash;
      state.dashboard = dash;
      state.authRequired = dash.authRequired;
      state.selectedCharacterId = dash.selectedCharacterId;
      state.esi = dash.esi || null;
      state.esiView = dash.esiView || null;
      state.esiCharacterId = dash.selectedCharacterId;
      state.esiLoading = false;
      state.enrich = dash.enrich || null;
      state.enrichView = dash.enrichView || null;
      state.enrichLoading = false;
      state.names = { status: 'idle', ids: [], raw: '', result: null, view: null, error: null };
      state.loading = false;
      state.phase = 'ready';
      state.lastFinishedAtMs = Date.now();
      if (dash.rate) activateRate(dash.rate.retryAfter, dash.rate.source);
      applyDashboardSideEffects(dash);
      renderAll();
      if (isRateLimited()) ensureRateTicker();
      else scheduleAutoRefresh();
      return dash;
    }).catch(function (error) {
      if (seq !== state.refreshSeq) return;
      state.loading = false;
      state.phase = 'ready';
      state.fatal = '刷新数据时发生未预期错误：' + (error && error.message ? error.message : String(error));
      renderAll();
    });
    state.refreshPromise = promise;
    return promise;
  }

  function selectCharacter(characterId, force) {
    if (state.hostState !== 'ready' || state.loading || isRateLimited() || !Core.isPosInt(characterId)) return;
    if (!findCharacter(characterId)) return;
    if (!force && state.selectedCharacterId === characterId && state.esi && state.esi.ok && !state.esiLoading) return;
    state.selectedCharacterId = characterId;
    state.esiLoading = true;
    state.esiSeq += 1;
    var seq = state.esiSeq;
    renderAll();
    Core.loadEsiProfile(state.host, characterId).then(function (out) {
      if (seq !== state.esiSeq) return;
      state.esiLoading = false;
      state.esi = out.result;
      state.esiView = out.result.ok ? out.view : null;
      state.esiCharacterId = characterId;
      if (out.result.error && out.result.error.kind === 'rate') {
        activateRate(out.result.error.retryAfter, 'esi');
        ensureRateTicker();
      }
      renderAll();
    });
  }

  function retryEsi() {
    if (state.selectedCharacterId === null || state.selectedCharacterId === undefined) return;
    selectCharacter(state.selectedCharacterId, true);
  }

  function retryEnrich() {
    if (state.hostState !== 'ready' || state.loading || isRateLimited() || state.enrichLoading) return;
    var ids = Core.buildEnrichIds(getCharacters());
    if (ids.length === 0) return;
    state.enrichLoading = true;
    state.enrichSeq += 1;
    renderAll();
    Core.loadEnrichProfiles(state.host, ids).then(function (out) {
      state.enrichLoading = false;
      state.enrich = out.result;
      state.enrichView = out.result.ok ? out.view : null;
      if (out.result.error && out.result.error.kind === 'rate') {
        activateRate(out.result.error.retryAfter, 'enrich');
        ensureRateTicker();
      }
      renderAll();
    });
  }

  function queryAdmin() {
    if (state.hostState !== 'ready' || isRateLimited() || state.loading || state.admin.status === 'loading') return;
    if (state.dashboard && state.dashboard.authRequired) return;
    state.adminSeq += 1;
    var seq = state.adminSeq;
    state.admin = { status: 'loading', result: null, view: null, error: null };
    renderAdmin();
    updateControls();
    Core.loadAdminReports(state.host, { limit: 10 }).then(function (out) {
      if (seq !== state.adminSeq) return;
      if (out.result.ok) {
        state.admin = { status: 'ok', result: out.result, view: out.view, error: null };
      } else if (out.result.error && out.result.error.kind === 'forbidden') {
        state.admin = { status: 'forbidden', result: out.result, view: null, error: out.result.error };
      } else {
        state.admin = { status: 'error', result: out.result, view: null, error: out.result.error };
      }
      if (out.result.error && out.result.error.kind === 'rate') {
        activateRate(out.result.error.retryAfter, 'admin');
        ensureRateTicker();
      }
      renderAll();
    });
  }

  function queryNames() {
    if (state.hostState !== 'ready' || isRateLimited() || state.names.status === 'loading') return;
    var input = byId('names-input');
    var raw = input ? input.value : '';
    var parsed = Core.parseIdList(raw, Core.UNIVERSE_NAMES_MAX_IDS);
    if (!parsed.ok) {
      state.names = { status: 'invalid', ids: [], raw: raw, result: null, view: null, error: { message: parsed.error } };
      renderNames();
      updateControls();
      return;
    }
    state.namesSeq += 1;
    var seq = state.namesSeq;
    state.names = { status: 'loading', ids: parsed.ids, raw: raw, result: null, view: null, error: null };
    renderAll();
    Core.loadUniverseNames(state.host, parsed.ids).then(function (out) {
      if (seq !== state.namesSeq) return;
      if (out.result.ok) {
        state.names = { status: 'ok', ids: out.ids, raw: raw, result: out.result, view: out.view, error: null };
      } else {
        state.names = { status: 'error', ids: out.ids, raw: raw, result: out.result, view: null, error: out.result.error };
        if (out.result.error && out.result.error.kind === 'rate') {
          activateRate(out.result.error.retryAfter, 'names');
          ensureRateTicker();
        }
      }
      renderAll();
    });
  }

  function fillNamesFromCurrent() {
    var ids = [];
    var record = state.selectedCharacterId;
    if (record) ids.push(record);
    var view = state.esiView;
    var character = findCharacter(state.selectedCharacterId);
    var enrich = enrichItemFor(state.selectedCharacterId);
    var corpId = view && view.corporationId ? view.corporationId : (enrich && enrich.corporationId ? enrich.corporationId : (character ? character.corporationId : null));
    var allianceId = view && view.allianceId ? view.allianceId : (enrich && enrich.allianceId ? enrich.allianceId : null);
    if (corpId && ids.indexOf(corpId) === -1) ids.push(corpId);
    if (allianceId && ids.indexOf(allianceId) === -1) ids.push(allianceId);
    var input = byId('names-input');
    if (ids.length === 0) {
      state.names = { status: 'invalid', ids: [], raw: '', result: null, view: null, error: { message: '暂无可填入的角色：请先选择角色或手动输入 EVE ID。' } };
      renderNames();
      updateControls();
      return;
    }
    var text = ids.join(', ');
    if (input) input.value = text;
    state.names = { status: 'idle', ids: [], raw: text, result: null, view: null, error: null };
    renderNames();
    updateControls();
  }

  // ── 驻留区操作 ────────────────────────────────────────────────────────────
  function requestSurface(type) {
    if (state.hostState !== 'ready' || state.surfaceOpening) return;
    state.surfaceOpening = true;
    state.surfaceStatus = { tone: 'info', text: type === 'window' ? '正在请求打开独立窗口…' : '正在请求打开侧栏…' };
    renderSurfaceStatus();
    updateControls();
    Core.openSurface(state.host, { type: type, id: 'main' }).then(function (res) {
      state.surfaceOpening = false;
      if (res.ok) {
        var view = res.view || {};
        var kind = view.kind || type;
        var inst = view.instanceId || '—';
        if (type === 'window') {
          state.surfaceStatus = { tone: 'ok', text: '已请求打开独立窗口（' + Core.surfaceLabel(kind) + '，实例 ' + inst + '）。新窗口由宿主创建并加载同一页面；可继续「再开一个窗口」多开。' };
        } else {
          state.surfaceStatus = { tone: 'ok', text: '已请求打开侧栏（实例 ' + inst + '）。侧栏为单实例，同一时刻只显示一个侧栏面板。' };
        }
      } else {
        state.surfaceStatus = { tone: 'error', text: (type === 'window' ? '打开独立窗口失败：' : '打开侧栏失败：') + res.error.message + '（' + res.error.code + '）' };
      }
      renderSurfaceStatus();
      updateControls();
    });
  }

  // ── 启动 / 重试宿主 ───────────────────────────────────────────────────────
  function resetRuntimeState() {
    clearAutoTimer();
    clearRateTimer();
    state.prefs = Core.defaultPrefs();
    state.savedPrefs = Core.defaultPrefs();
    state.prefsStatus = 'default';
    state.prefsWarnings = [];
    state.prefsEdit = 'synced';
    state.lastRefreshAt = null;
    state.dashboard = null;
    state.loading = false;
    state.refreshSeq += 1;
    state.selectedCharacterId = null;
    state.esi = null;
    state.esiView = null;
    state.esiCharacterId = null;
    state.esiLoading = false;
    state.esiSeq += 1;
    state.enrich = null;
    state.enrichView = null;
    state.enrichLoading = false;
    state.enrichSeq += 1;
    state.admin = { status: 'idle', result: null, view: null, error: null };
    state.adminSeq += 1;
    state.names = { status: 'idle', ids: [], raw: '', result: null, view: null, error: null };
    state.namesSeq += 1;
    state.authRequired = false;
    state.rateUntil = 0;
    state.rateReason = null;
    state.rateCleared = false;
    state.lastFinishedAtMs = 0;
    state.kvWriteWarnings = {};
    state.surfaceStatus = null;
    state.surfaceOpening = false;
    state.favoritesOnly = false;
    state.kvSubscribed = false;
    state.kvSubscribeError = null;
    state.kvReadError = null;
  }

  function boot() {
    resetRuntimeState();
    state.fatal = null;
    var host = (typeof window !== 'undefined' && window.ybbubbleHost) ? window.ybbubbleHost : null;
    state.host = host;
    var detected = Core.detectHost(host);
    state.hostState = detected.state;
    state.missing = detected.missing || [];
    state.optionalMissing = detected.optionalMissing || [];
    state.context = null;
    state.contextError = null;
    state.surface = 'unknown';
    state.instanceId = null;
    state.favorites = [];
    state.favoritesStatus = null;
    state.notifyStatus = null;
    state.settingsStatus = null;
    state.prefsStatus = 'default';
    state.prefsWarnings = [];
    state.kvBusy = false;
    state.prefsSaving = false;
    state.notifySending = false;
    state.favoritesBusy = false;
    state.kvReadError = null;

    if (detected.state !== 'ready') {
      state.prefs = Core.defaultPrefs();
      state.savedPrefs = Core.defaultPrefs();
      state.prefsEdit = 'synced';
      state.lastRefreshAt = null;
      state.phase = 'ready';
      syncFormFromPrefs();
      renderAll();
      return;
    }

    state.phase = 'booting';
    state.host = host;
    renderAll();

    var ctxPromise = Core.loadHostContext(host).then(function (res) {
      if (res.ok && res.context) {
        state.context = res.context;
        state.surface = res.context.surface;
        state.instanceId = res.context.instanceId;
      } else {
        state.contextError = res.error;
        state.surface = 'unknown';
      }
    });

    var kvPromise = Promise.all([Core.loadPrefs(host), Core.loadFavorites(host), Core.loadLastRefresh(host)]).then(function (arr) {
      applyKvSnapshot(arr[0], arr[1], arr[2]);
    });

    Promise.all([ctxPromise, kvPromise]).then(function () {
      return Core.subscribeKvChanges(host, onKvChange);
    }).then(function (sub) {
      state.kvSubscribed = !!(sub && sub.ok);
      state.kvSubscribeError = sub && sub.ok ? null : (sub ? sub.error : null);
      state.phase = 'ready';
      if (state.prefsStatus === 'repaired' || state.prefsStatus === 'invalid') {
        state.settingsStatus = { tone: 'info', text: '本地设置含非法字段，已回退默认值（未自动覆盖 KV）：' + state.prefsWarnings.join('；') };
      }
      renderAll();
      return refresh();
    }).catch(function (error) {
      state.phase = 'ready';
      state.fatal = '启动时发生未预期错误：' + (error && error.message ? error.message : String(error));
      renderAll();
    });
  }

  // ── 事件绑定 ──────────────────────────────────────────────────────────────
  function bindEvents() {
    var handlers = [
      ['btn-refresh', function () { refresh(); }],
      ['btn-open-window', function () { requestSurface('window'); }],
      ['btn-open-sidebar', function () { requestSurface('sidebar'); }],
      ['btn-admin', function () { queryAdmin(); }],
      ['btn-save-prefs', function () { savePrefsFlow(); }],
      ['btn-reload-prefs', function () { reloadKv(); }],
      ['btn-clear-favorites', function () { clearFavorites(); }],
      ['btn-notify', function () { sendTestNotification(); }],
      ['names-query-button', function () { queryNames(); }],
      ['names-fill-button', function () { fillNamesFromCurrent(); }],
      ['favorites-filter', function () {
        if (state.hostState !== 'ready' || !state.dashboard) return;
        state.favoritesOnly = !state.favoritesOnly;
        renderRoles();
        updateControls();
      }]
    ];
    for (var i = 0; i < handlers.length; i += 1) {
      var node = byId(handlers[i][0]);
      if (node) node.addEventListener('click', handlers[i][1]);
    }
    var formIds = ['pref-theme', 'pref-refresh', 'pref-compact', 'pref-hide-empty', 'pref-notify-save'];
    for (var f = 0; f < formIds.length; f += 1) {
      var control = byId(formIds[f]);
      if (control) {
        control.addEventListener('change', onFormChanged);
        control.addEventListener('input', onFormChanged);
      }
    }
    var namesInput = byId('names-input');
    if (namesInput) {
      namesInput.addEventListener('keydown', function (event) {
        if (event && event.key === 'Enter') {
          event.preventDefault();
          queryNames();
        }
      });
      namesInput.addEventListener('input', function () {
        if (state.names && state.names.status === 'invalid') {
          state.names = { status: 'idle', ids: [], raw: namesInput.value, result: null, view: null, error: null };
          renderNames();
          updateControls();
        }
      });
    }

    if (window.matchMedia) {
      try {
        themeMedia = window.matchMedia('(prefers-color-scheme: light)');
        var onThemeChange = function () {
          if (state.prefs.theme === 'auto') applyDocumentFlags();
        };
        if (typeof themeMedia.addEventListener === 'function') themeMedia.addEventListener('change', onThemeChange);
        else if (typeof themeMedia.addListener === 'function') themeMedia.addListener(onThemeChange);
      } catch (error) {
        themeMedia = null;
      }
    }

    window.addEventListener('resize', function () {
      if (resizeTimer !== null) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        resizeTimer = null;
        applyDocumentFlags();
      }, 80);
    });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        clearAutoTimer();
        return;
      }
      if (state.hostState !== 'ready' || state.loading || state.phase === 'booting') return;
      if (isRateLimited()) {
        ensureRateTicker();
        return;
      }
      if (state.authRequired || state.prefs.refreshSeconds <= 0) return;
      var elapsed = Date.now() - state.lastFinishedAtMs;
      if (state.dashboard && elapsed >= state.prefs.refreshSeconds * 1000) refresh();
      else scheduleAutoRefresh();
    });
  }

  function init() {
    hydrateStaticIcons();
    bindEvents();
    boot();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
