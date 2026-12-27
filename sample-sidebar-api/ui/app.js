/*
 * sample-sidebar-api · app.js
 * ---------------------------------------------------------------------------
 * 视图/交互层：只通过 window.SampleSidebarApiCore 访问宿主桥；所有平台数据用 DOM API +
 * textContent 渲染（不拼接 HTML 字符串，不做动态代码执行，不加载远程资源，不直连网络）。
 *
 * 行为边界：
 * - 宿主缺失（浏览器静态预览）：显示友好提示 + 重试检测；不伪造任何账号/角色数据；
 * - 平台错误：401 / 登录失效 → 登录提示并暂停自动刷新；403 → 权限不足；429/限流 →
 *   倒计时并顺延自动刷新；scope 未声明/未授权 → 明确提示；空数据 → 诚实空态；
 * - 显示偏好持久化到 host.kv（prefs.v1；最后成功刷新时间 meta.lastRefreshAt）；
 *   订阅 kv.onChange 同步其他 surface 的修改（本 surface 自身写入不回推，自行更新状态）。
 */
(function () {
  'use strict';

  var Core = window.SampleSidebarApiCore;
  var doc = document;
  var dom = null;

  if (!Core) {
    var broken = doc.getElementById('status-line');
    if (broken) {
      broken.textContent = '核心脚本未能加载，请重新打开插件侧栏。';
    }
    return;
  }

  // ── 图标（内联 SVG；全部硬编码路径，不引入图标库/远程资源） ────────────────
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var ICON_PATHS = {
    refresh: ['M20 11a8 8 0 1 0-2.34 5.66', 'M20 4v7h-7'],
    compact: ['M4 6h16', 'M4 12h11', 'M4 18h16'],
    alert: ['M12 9v4', 'M12 17h.01', 'M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h16.9a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z'],
    info: ['M12 16v-4', 'M12 8h.01', 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z'],
    check: ['M20 6 9 17l-5-5'],
    chevron: ['M9 18l6-6-6-6'],
    shield: ['M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z', 'M9 12l2 2 4-4'],
    users: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M9 7a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z', 'M22 21v-2a4 4 0 0 0-3-3.87', 'M16 3.13a4 4 0 0 1 0 7.75'],
    inbox: ['M22 12h-6l-2 3h-4l-2-3H2', 'M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11Z'],
    bell: ['M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9', 'M13.73 21a2 2 0 0 1-3.46 0'],
    settings: ['M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z'],
    host: ['M3 11 12 3l9 8', 'M5 10v10h14V10', 'M9 20v-6h6v6'],
    lock: ['M5 11h14v10H5z', 'M8 11V7a4 4 0 0 1 8 0v4']
  };

  function icon(name, className) {
    var svg = doc.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('class', 'icon' + (className ? ' ' + className : ''));
    (ICON_PATHS[name] || []).forEach(function (d) {
      var path = doc.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', d);
      svg.appendChild(path);
    });
    return svg;
  }

  // ── 状态 ──────────────────────────────────────────────────────────────────
  var state = {
    host: null,
    hostStatus: 'detecting',
    hostMissing: [],
    hostOptional: {},
    hostInfo: null,
    hostInfoError: null,
    loading: false,
    loadedOnce: false,
    dashboard: null,
    fatalError: null,
    lastRefreshAt: null,
    metaError: null,
    selectedCharacterId: null,
    esi: null,
    esiLoading: false,
    esiSeq: 0,
    admin: null,
    prefs: Core.defaultPrefs(),
    prefsDirty: false,
    prefsLoading: false,
    prefsSaving: false,
    prefsLoadError: null,
    prefsSource: 'defaults',
    prefsMessage: null,
    externalNotice: null,
    kvSubscribed: false,
    kvSubscribeError: null,
    notifyBusy: false,
    notifyMessage: null,
    retryUntil: 0,
    autoTimer: null,
    tickTimer: null,
    connectSeq: 0,
    now: function () {
      return Date.now();
    }
  };

  // ── DOM 小工具（只用 textContent / 属性，绝不拼接 HTML） ───────────────────
  function byId(id) {
    return doc.getElementById(id);
  }

  function appendChildren(parent, children) {
    children.forEach(function (child) {
      if (child === null || child === undefined || child === false) {
        return;
      }
      if (Array.isArray(child)) {
        appendChildren(parent, child);
      } else if (child instanceof Node) {
        parent.appendChild(child);
      } else {
        parent.appendChild(doc.createTextNode(String(child)));
      }
    });
  }

  function h(tag, attrs) {
    var element = doc.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var value = attrs[key];
        if (value === null || value === undefined || value === false) {
          return;
        }
        if (key === 'class') {
          element.className = value;
        } else if (key === 'text') {
          element.textContent = value;
        } else if (/^on[A-Z]/.test(key) && typeof value === 'function') {
          element.addEventListener(key.slice(2).toLowerCase(), value);
        } else if (key === 'disabled' || key === 'hidden' || key === 'checked' || key === 'selected') {
          element[key] = Boolean(value);
        } else {
          element.setAttribute(key, value === true ? '' : String(value));
        }
      });
    }
    appendChildren(element, Array.prototype.slice.call(arguments, 2));
    return element;
  }

  function setChildren(element, children) {
    while (element.firstChild) {
      element.removeChild(element.firstChild);
    }
    appendChildren(element, Array.isArray(children) ? children : [children]);
  }

  function setPill(element, text, tone) {
    element.textContent = text;
    element.className = 'pill pill--' + (tone || 'idle');
  }

  function firstChar(text) {
    var chars = Array.from(String(text === null || text === undefined ? '' : text).trim());
    return chars.length > 0 ? chars[0].toUpperCase() : '';
  }

  // ── 渲染片段 ──────────────────────────────────────────────────────────────
  function skeletonBlock() {
    return h('div', { class: 'skeleton', 'aria-hidden': 'true' }, h('div', { class: 'skeleton-line' }), h('div', { class: 'skeleton-line' }), h('div', { class: 'skeleton-line' }));
  }

  function emptyState(iconName, title, hintText, action) {
    return h(
      'div',
      { class: 'empty' },
      h('div', { class: 'empty-icon' }, icon(iconName)),
      h('div', { class: 'empty-title', text: title }),
      hintText ? h('p', { class: 'empty-hint', text: hintText }) : null,
      action ? h('div', { class: 'empty-action' }, action) : null
    );
  }

  function errorBlock(error, options) {
    var opts = options || {};
    var message = error && error.message ? error.message : '调用失败，请稍后重试。';
    var metaParts = [];
    if (error && error.status) {
      metaParts.push('HTTP ' + error.status);
    }
    if (error && error.code) {
      metaParts.push(error.code);
    }
    if (error && error.requestId) {
      metaParts.push('请求 ID ' + error.requestId);
    }
    if (error && error.reason && error.reason !== error.code && error.kind !== 'rate_limited') {
      metaParts.push('原因 ' + error.reason);
    }
    var children = [
      h('div', { class: 'error-head' }, icon('alert', 'icon--sm'), h('span', { text: opts.title || '读取失败' })),
      h('p', { class: 'error-text', text: message })
    ];
    if (error && error.detail && error.detail !== message) {
      children.push(h('p', { class: 'error-detail', text: '宿主/平台说明：' + error.detail }));
    }
    if (metaParts.length > 0) {
      children.push(h('p', { class: 'error-meta', text: metaParts.join(' · ') }));
    }
    if (opts.retry) {
      children.push(
        h(
          'div',
          { class: 'error-actions' },
          h('button', { class: 'btn btn--small', type: 'button', onClick: opts.retry }, icon('refresh', 'icon--sm'), '重试')
        )
      );
    }
    return h('div', { class: 'error-block', role: 'group', 'aria-label': opts.title || '读取失败' }, children);
  }

  function alertNode(tone, title, text, action) {
    var children = [
      icon(tone === 'error' || tone === 'warn' ? 'alert' : 'info', 'icon--sm'),
      h('div', { class: 'alert-main' }, h('div', { class: 'alert-title', text: title }), h('p', { class: 'alert-text', text: text }))
    ];
    if (action) {
      children.push(h('button', { class: 'btn btn--small', type: 'button', onClick: action.onClick, text: action.label }));
    }
    return h('div', { class: 'alert alert--' + tone, role: 'alert' }, children);
  }

  function renderFacts(pairs) {
    var items = pairs
      .filter(function (pair) {
        return pair && pair[1] !== null && pair[1] !== undefined && pair[1] !== '';
      })
      .map(function (pair) {
        return h('div', { class: 'fact' + (pair[2] ? ' compact-hide' : '') }, h('dt', { text: pair[0] }), h('dd', { text: String(pair[1]) }));
      });
    return h('dl', { class: 'facts' }, items);
  }

  function formatSecurityStatus(value) {
    if (typeof value !== 'number' || !isFinite(value)) {
      return '—';
    }
    var fixed = value.toFixed(2);
    return value > 0 ? '+' + fixed : fixed;
  }

  // ── 错误/状态派生 ─────────────────────────────────────────────────────────
  function currentErrors() {
    var errors = [];
    var dashboard = state.dashboard;
    if (dashboard) {
      [dashboard.me, dashboard.permissions, dashboard.reports].forEach(function (result) {
        if (result && result.ok === false && result.error) {
          errors.push(result.error);
        }
      });
      if (dashboard.reportsShapeError) {
        errors.push(dashboard.reportsShapeError);
      }
    }
    if (state.esi && state.esi.ok === false && state.esi.error) {
      errors.push(state.esi.error);
    } else if (state.esi && state.esi.shapeError) {
      errors.push(state.esi.shapeError);
    }
    if (state.admin && state.admin.result && state.admin.result.ok === false && state.admin.result.error) {
      errors.push(state.admin.result.error);
    }
    return errors;
  }

  function hasAuthError() {
    return currentErrors().some(function (error) {
      return error && error.kind === 'auth';
    });
  }

  function retryRemaining() {
    return Math.max(0, Math.ceil((state.retryUntil - Date.now()) / 1000));
  }

  function noteRateLimit(error) {
    if (!error || error.kind !== 'rate_limited') {
      return;
    }
    var seconds = typeof error.retryAfter === 'number' && error.retryAfter > 0 ? error.retryAfter : Core.RATE_LIMIT_DEFAULT_RETRY_SECONDS;
    state.retryUntil = Math.max(state.retryUntil, Date.now() + seconds * 1000);
    startCountdown();
  }

  function startCountdown() {
    if (state.tickTimer !== null) {
      clearInterval(state.tickTimer);
      state.tickTimer = null;
    }
    if (state.retryUntil <= Date.now()) {
      state.retryUntil = 0;
      return;
    }
    state.tickTimer = setInterval(function () {
      if (state.retryUntil <= Date.now()) {
        clearInterval(state.tickTimer);
        state.tickTimer = null;
        state.retryUntil = 0;
        render();
        return;
      }
      var node = doc.getElementById('retry-countdown');
      if (node) {
        node.textContent = String(retryRemaining());
      }
      renderHeaderActions();
      syncAdminButton();
    }, 500);
    renderHeaderActions();
  }

  function clearAutoTimer() {
    if (state.autoTimer !== null) {
      clearTimeout(state.autoTimer);
      state.autoTimer = null;
    }
  }

  function clearAllTimers() {
    clearAutoTimer();
    if (state.tickTimer !== null) {
      clearInterval(state.tickTimer);
      state.tickTimer = null;
    }
  }

  /** ESI scope 行的状态：已授权 / 未授权 / 无权限 / 需登录 / 限流中 / 待调用 / 调用失败。 */
  function scopePresentation(scopeId) {
    if (state.hostStatus !== 'ready') {
      return { tone: 'idle', text: '未连接', note: '' };
    }
    var dashboard = state.dashboard;
    if (!dashboard) {
      return { tone: 'idle', text: state.loading ? '检测中' : '待检测', note: '' };
    }
    if (state.fatalError) {
      return { tone: 'error', text: '调用失败', note: state.fatalError.message };
    }
    var relevant = [];
    if (scopeId === 'platform.me.read') {
      relevant = [dashboard.me, dashboard.permissions];
    } else if (scopeId === 'platform.characters.read') {
      relevant = [dashboard.reports];
    } else if (scopeId === 'platform.esi.read') {
      if (state.esi) {
        relevant = [state.esi];
      } else if (state.esiLoading) {
        return { tone: 'idle', text: '读取中', note: '' };
      } else if (dashboard.authRequired) {
        return { tone: 'warn', text: '需登录', note: '登录后恢复。' };
      } else if (currentErrors().some(function (error) { return error && error.kind === 'rate_limited'; })) {
        return { tone: 'warn', text: '限流中', note: '基础数据被限流，ESI 档案暂未请求；请稍后重试。' };
      } else {
        return { tone: 'idle', text: '待调用', note: '有角色可查时按需调用。' };
      }
    }
    var okCount = 0;
    var errors = [];
    relevant.forEach(function (result) {
      if (result && result.ok) {
        okCount += 1;
      } else if (result && result.error) {
        errors.push(result.error);
      }
    });
    if (okCount > 0) {
      return { tone: 'ok', text: '已授权', note: '' };
    }
    var first = errors[0] || null;
    var scopeError = errors.filter(function (e) {
      return e.kind === 'scope';
    })[0];
    if (scopeError) {
      return { tone: 'denied', text: '未授权', note: scopeError.message };
    }
    if (errors.some(function (e) { return e.kind === 'forbidden'; })) {
      return { tone: 'warn', text: '无权限', note: first ? first.message : '' };
    }
    if (errors.some(function (e) { return e.kind === 'rate_limited'; })) {
      return { tone: 'warn', text: '限流中', note: first ? first.message : '' };
    }
    if (errors.some(function (e) { return e.kind === 'auth'; })) {
      return { tone: 'warn', text: '需登录', note: '登录后恢复。' };
    }
    return { tone: 'error', text: '调用失败', note: first ? first.message : '' };
  }

  // ── 渲染：头部 / 警报 / 状态 ───────────────────────────────────────────────
  function renderHeaderActions() {
    if (!dom) {
      return;
    }
    var ready = state.hostStatus === 'ready';
    var remaining = retryRemaining();
    dom.btnRefresh.disabled = !ready || state.loading || remaining > 0;
    dom.btnRefresh.classList.toggle('is-loading', state.loading);
    dom.btnRefresh.setAttribute('aria-busy', state.loading ? 'true' : 'false');
    dom.btnRefresh.title = !ready
      ? '未连接宿主'
      : state.loading
        ? '正在刷新…'
        : remaining > 0
          ? '限流中，' + remaining + ' 秒后可重试'
          : '刷新数据（重新读取平台只读 API）';
    dom.btnCompact.disabled = state.prefsSaving || state.prefsLoading || state.hostStatus === 'detecting';
    dom.btnCompact.setAttribute('aria-pressed', state.prefs.compact ? 'true' : 'false');
    dom.btnCompact.title = state.prefs.compact ? '关闭紧凑模式（写入 KV）' : '开启紧凑模式（写入 KV）';
  }

  function renderAlerts() {
    var nodes = [];
    if (state.hostStatus === 'missing') {
      nodes.push(
        alertNode(
          'warn',
          '未检测到插件宿主',
          '当前页面不在 YBBubble 插件宿主中运行（window.ybbubbleHost 不可用），可能是浏览器静态预览。平台只读数据与 KV 设置在此状态下不可用；安装到客户端后从侧栏打开即可。',
          { label: '重新检测宿主', onClick: retryHostDetection }
        )
      );
    } else if (state.hostStatus === 'incompatible') {
      nodes.push(
        alertNode(
          'warn',
          '宿主桥不完整',
          '检测到 window.ybbubbleHost，但缺少必需方法：' + state.hostMissing.join('、') + '。请确认客户端版本、插件桥已启用且当前 surface 已正确登记。',
          { label: '重新检测宿主', onClick: retryHostDetection }
        )
      );
    }
    if (state.hostStatus === 'ready') {
      var errors = currentErrors();
      if (state.fatalError) {
        nodes.push(alertNode('error', '读取数据失败', state.fatalError.message, { label: '重试', onClick: manualRefresh }));
      }
      var authErrors = errors.filter(function (error) {
        return error && error.kind === 'auth';
      });
      if (authErrors.length > 0) {
        nodes.push(
          alertNode(
            'warn',
            '需要登录',
            '当前未登录或登录已失效，平台只读 API 无法代发请求。请先在 YBBubble 客户端登录，再点击「刷新」。平台凭据由宿主保管，插件不会接触 token；自动刷新已暂停。',
            { label: '重试', onClick: manualRefresh }
          )
        );
      }
      var seenScopes = {};
      var scopeErrors = errors.filter(function (error) {
        if (!error || error.kind !== 'scope') {
          return false;
        }
        var key = error.scope || error.code;
        if (seenScopes[key]) {
          return false;
        }
        seenScopes[key] = true;
        return true;
      });
      if (scopeErrors.length > 0) {
        var scopeNames = scopeErrors.map(function (error) {
          return error.scope || '未知范围';
        });
        nodes.push(
          alertNode(
            'warn',
            '部分只读范围未授权',
            '未授予：' + scopeNames.join('、') + '。请在插件页重新安装/更新并授权该插件；相关面板不会绕过宿主权限门，也不会触达平台。'
          )
        );
      }
      var remaining = retryRemaining();
      if (remaining > 0) {
        nodes.push(
          h(
            'div',
            { class: 'alert alert--warn', role: 'alert' },
            icon('alert', 'icon--sm'),
            h(
              'div',
              { class: 'alert-main' },
              h('div', { class: 'alert-title', text: '平台调用触发限流' }),
              h(
                'p',
                { class: 'alert-text' },
                '请在 ',
                h('span', { id: 'retry-countdown', class: 'countdown', text: String(remaining) }),
                ' 秒后重试。宿主限制 60 次/分钟/插件；自动刷新已顺延，期间不会继续发起平台调用。'
              )
            )
          )
        );
      }
      if (state.prefsLoadError) {
        nodes.push(
          alertNode(
            'warn',
            '读取本地设置失败',
            state.prefsLoadError.message + ' 当前显示默认值；保存将写入当前表单值。',
            { label: '重试读取', onClick: reloadPrefs }
          )
        );
      }
    }
    dom.alerts.hidden = nodes.length === 0;
    setChildren(dom.alerts, nodes);
  }

  function renderStatusLine() {
    var text = '等待刷新';
    var tone = 'idle';
    if (state.hostStatus === 'missing') {
      text = '未连接宿主 · 当前为静态预览';
      tone = 'warn';
    } else if (state.hostStatus === 'incompatible') {
      text = '宿主桥不完整 · 缺少 ' + state.hostMissing.join('、');
      tone = 'warn';
    } else if (state.hostStatus === 'detecting') {
      text = '正在连接宿主…';
      tone = 'info';
    } else if (state.loading) {
      text = '正在读取账号与角色数据…';
      tone = 'info';
    } else if (!state.loadedOnce) {
      text = '正在读取本地设置…';
      tone = 'info';
    } else if (state.fatalError) {
      text = '读取失败：' + state.fatalError.message;
      tone = 'error';
    } else if (state.dashboard) {
      var errors = currentErrors();
      if (state.dashboard.authRequired) {
        text = '未登录或登录已失效 · 已暂停自动刷新';
        tone = 'warn';
      } else if (errors.length > 0) {
        text = '部分数据未加载（' + errors.length + ' 项失败）· ' + Core.formatClock(state.dashboard.finishedAt) + ' · 本次调用 ' + state.dashboard.callCount + ' 次';
        tone = 'warn';
      } else {
        text = '已更新 · ' + Core.formatClock(state.dashboard.finishedAt) + ' · 本次调用 ' + state.dashboard.callCount + ' 次';
        tone = 'ok';
      }
    }
    dom.statusLine.textContent = text;
    dom.statusLine.dataset.tone = tone;
  }

  // ── 渲染：当前账号 ────────────────────────────────────────────────────────
  function renderIdentity() {
    var nodes = [];
    if (state.hostStatus !== 'ready') {
      setPill(dom.identityState, state.hostStatus === 'incompatible' ? '桥不完整' : '未连接', 'idle');
      nodes.push(emptyState('host', '未连接宿主', '安装到 YBBubble 并在侧栏打开后，这里会显示当前登录账号；浏览器静态预览不会伪造数据。'));
      setChildren(dom.identityBody, nodes);
      return;
    }
    var dashboard = state.dashboard;
    if (state.loading && !dashboard) {
      setPill(dom.identityState, '读取中', 'idle');
      setChildren(dom.identityBody, [skeletonBlock()]);
      return;
    }
    if (state.fatalError) {
      setPill(dom.identityState, '不可用', 'error');
      setChildren(dom.identityBody, [errorBlock(state.fatalError, { title: '读取当前账号失败', retry: manualRefresh })]);
      return;
    }
    if (!dashboard || !dashboard.me) {
      setPill(dom.identityState, '等待中', 'idle');
      setChildren(dom.identityBody, [skeletonBlock()]);
      return;
    }
    if (!dashboard.me.ok) {
      var meError = dashboard.me.error || { kind: 'unknown', code: 'UNKNOWN', message: '读取当前账号失败。' };
      if (meError.kind === 'auth') {
        setPill(dom.identityState, '需登录', 'warn');
        nodes.push(emptyState('lock', '登录后显示当前账号', '请先在 YBBubble 客户端登录，再点击右上角刷新。平台只读 API 使用当前登录用户的凭据，插件不会接触 token。'));
      } else {
        setPill(dom.identityState, meError.kind === 'scope' ? '未授权' : '不可用', meError.kind === 'scope' ? 'denied' : 'error');
        nodes.push(errorBlock(meError, { title: '读取当前账号失败', retry: manualRefresh }));
      }
      setChildren(dom.identityBody, nodes);
      return;
    }
    var view = dashboard.meView;
    if (!view) {
      setPill(dom.identityState, '格式异常', 'error');
      setChildren(dom.identityBody, [errorBlock({ kind: 'invalid', code: 'UNEXPECTED_SHAPE', message: '账号响应格式与预期不符（缺少 user_id 等字段）。' }, { title: '读取当前账号失败', retry: manualRefresh })]);
      return;
    }
    var tierTone = view.tierGlobal ? 'tier-' + Core.tierTone(view.tierGlobal) : 'idle';
    setPill(dom.identityState, Core.tierLabel(view.tierGlobal), tierTone);
    var subParts = [];
    if (view.characterName && view.voiceName && view.characterName !== view.voiceName) {
      subParts.push('语音昵称 ' + view.voiceName);
    }
    if (view.userId !== null) {
      subParts.push('用户 #' + view.userId);
    }
    if (view.characterId !== null) {
      subParts.push('角色 #' + view.characterId);
    }
    nodes.push(
      h(
        'div',
        { class: 'identity' },
        h('div', { class: 'avatar', 'aria-hidden': 'true', text: firstChar(view.displayName) || '?' }),
        h(
          'div',
          { class: 'identity-main' },
          h(
            'div',
            { class: 'identity-name-row' },
            h('span', { class: 'identity-name', text: view.displayName }),
            view.tag ? h('span', { class: 'tag', text: view.tag }) : null
          ),
          subParts.length > 0 ? h('div', { class: 'identity-sub', text: subParts.join(' · ') }) : null
        )
      )
    );
    nodes.push(
      renderFacts([
        ['用户 ID', view.userId !== null ? '#' + view.userId : '—'],
        ['角色 ID', view.characterId !== null ? '#' + view.characterId : '无（绿马 / 无角色）'],
        ['全局马甲', Core.tierLabel(view.tierGlobal)],
        ['频道马甲', view.tierChannel ? Core.tierLabel(view.tierChannel) + (view.channelId !== null ? ' · 频道 #' + view.channelId : '') : '—（当前无频道）', true],
        ['平台角色', view.roles.length > 0 ? view.roles.map(Core.roleLabel).join(' / ') : '—', true],
        ['标签', view.tag || '—', true]
      ])
    );
    if (view.tierGlobal === 'green') {
      nodes.push(h('p', { class: 'hint', text: '绿马身份没有 EVE 角色语义；角色清单 / ESI 接口可能返回 403，以平台实际结果为准。' }));
    }
    setChildren(dom.identityBody, nodes);
  }

  // ── 渲染：只读范围 + 权限快照 ─────────────────────────────────────────────
  function renderPermissions() {
    var dashboard = state.dashboard;
    if (state.hostStatus !== 'ready') {
      setChildren(dom.permissionsBody, [h('p', { class: 'placeholder', text: '未连接宿主，无法读取权限快照。' })]);
      return;
    }
    if (state.fatalError) {
      setChildren(dom.permissionsBody, [h('p', { class: 'placeholder', text: '数据读取失败，请刷新重试。' })]);
      return;
    }
    if (!dashboard) {
      setChildren(dom.permissionsBody, [h('p', { class: 'placeholder', text: state.loading ? '正在读取权限快照…' : '等待刷新。' })]);
      return;
    }
    if (!dashboard.permissions.ok) {
      var error = dashboard.permissions.error || { kind: 'unknown', code: 'UNKNOWN', message: '读取权限快照失败。' };
      if (error.kind === 'auth') {
        setChildren(dom.permissionsBody, [h('p', { class: 'placeholder', text: '登录后显示权限快照。' })]);
      } else {
        setChildren(dom.permissionsBody, [errorBlock(error, { title: '读取权限快照失败', retry: manualRefresh })]);
      }
      return;
    }
    var view = dashboard.permissionsView;
    if (!view) {
      setChildren(dom.permissionsBody, [h('p', { class: 'placeholder', text: '权限快照响应格式与预期不符（缺少 roles/scopes 等字段）。' })]);
      return;
    }
    var nodes = [];
    var meta = [];
    if (view.fetchedAt) {
      meta.push('获取于 ' + Core.formatDateTime(view.fetchedAt));
    }
    if (view.etag) {
      meta.push('ETag ' + view.etag);
    }
    if (view.channelTiers > 0) {
      meta.push('频道马甲映射 ' + view.channelTiers + ' 条');
    }
    if (meta.length > 0) {
      nodes.push(h('p', { class: 'permission-meta', text: meta.join(' · ') }));
    }
    nodes.push(
      h(
        'div',
        { class: 'chip-row' },
        h('span', { class: 'chip-label', text: '角色' }),
        view.roles.length > 0
          ? view.roles.map(function (role) {
              return h('span', { class: 'chip', title: role, text: Core.roleLabel(role) });
            })
          : [h('span', { class: 'chip', text: '无' })]
      )
    );
    nodes.push(
      h(
        'div',
        { class: 'chip-row' },
        h('span', { class: 'chip-label', text: 'Scopes' }),
        view.scopes.length > 0
          ? view.scopes.map(function (scope) {
              return h('span', { class: 'chip', text: scope });
            })
          : [h('span', { class: 'chip', text: '无' })]
      )
    );
    nodes.push(h('p', { class: 'hint', text: '仅展示当前账号的平台角色/scope 快照；不等同于本插件可调用的范围（以 manifest 声明 + 安装授权为准）。' }));
    setChildren(dom.permissionsBody, nodes);
  }

  function renderScopes() {
    var items = Core.PLATFORM_SCOPES.map(function (scope) {
      var presentation = scopePresentation(scope.id);
      return h(
        'li',
        { class: 'scope-item' },
        h('div', { class: 'scope-top' }, h('span', { class: 'scope-name', text: scope.title }), h('span', { class: 'pill pill--' + presentation.tone, text: presentation.text })),
        h('code', { class: 'scope-id', text: scope.id }),
        h('p', { class: 'scope-calls', text: scope.calls.join(' · ') }),
        presentation.note ? h('p', { class: 'scope-note', text: presentation.note }) : null
      );
    });
    setChildren(dom.scopeList, items);
    renderPermissions();
  }

  // ── 渲染：角色清单 ────────────────────────────────────────────────────────
  function charactersPill() {
    if (state.hostStatus !== 'ready') {
      return ['未连接', 'idle'];
    }
    var dashboard = state.dashboard;
    if (!dashboard) {
      return [state.loading ? '读取中' : '待读取', 'idle'];
    }
    if (state.fatalError) {
      return ['不可用', 'error'];
    }
    if (!dashboard.reports.ok) {
      var kind = dashboard.reports.error && dashboard.reports.error.kind;
      if (kind === 'auth') {
        return ['需登录', 'warn'];
      }
      if (kind === 'scope') {
        return ['未授权', 'denied'];
      }
      if (kind === 'forbidden') {
        return ['无权限', 'warn'];
      }
      if (kind === 'rate_limited') {
        return ['限流中', 'warn'];
      }
      return ['失败', 'error'];
    }
    if (dashboard.reportsShapeError || !dashboard.reportsView) {
      return ['格式异常', 'error'];
    }
    if (!dashboard.reportsView.latest) {
      return ['空', 'idle'];
    }
    if (dashboard.reportsView.characters.length === 0) {
      return ['无角色', 'idle'];
    }
    return [dashboard.reportsView.characters.length + ' 个角色', 'ok'];
  }

  function renderCharacters() {
    var nodes = [];
    if (state.hostStatus !== 'ready') {
      setPill(dom.charactersState, '未连接', 'idle');
      setChildren(dom.charactersBody, [emptyState('host', '未连接宿主', '安装到 YBBubble 并在侧栏打开后，这里会显示角色扫描快照。')]);
      return;
    }
    var dashboard = state.dashboard;
    if (state.loading && !dashboard) {
      setPill(dom.charactersState, '读取中', 'idle');
      setChildren(dom.charactersBody, [skeletonBlock()]);
      return;
    }
    if (state.fatalError) {
      setPill(dom.charactersState, '不可用', 'error');
      setChildren(dom.charactersBody, [errorBlock(state.fatalError, { title: '读取角色清单失败', retry: manualRefresh })]);
      return;
    }
    if (!dashboard) {
      setPill(dom.charactersState, '待读取', 'idle');
      setChildren(dom.charactersBody, [skeletonBlock()]);
      return;
    }
    var pill = charactersPill();
    setPill(dom.charactersState, pill[0], pill[1]);
    if (!dashboard.reports.ok) {
      var error = dashboard.reports.error || { kind: 'unknown', code: 'UNKNOWN', message: '读取角色清单失败。' };
      if (error.kind === 'auth') {
        nodes.push(emptyState('lock', '登录后查看角色清单', '请先登录，再点击右上角刷新。'));
      } else {
        nodes.push(errorBlock(error, { title: '读取角色清单失败', retry: manualRefresh }));
        if (error.kind === 'forbidden') {
          nodes.push(h('p', { class: 'hint', text: '平台仍按当前用户真实权限鉴权；插件只读 scope 不等于平台管理权限，样例不会绕过 403。' }));
        } else if (error.kind === 'scope') {
          nodes.push(h('p', { class: 'hint', text: 'scope 不可单独撤回；请在插件页重新安装/更新并授权，或停用/卸载插件以停止调用。' }));
        }
      }
      setChildren(dom.charactersBody, nodes);
      return;
    }
    if (dashboard.reportsShapeError) {
      setChildren(dom.charactersBody, [errorBlock(dashboard.reportsShapeError, { title: '角色清单格式异常', retry: manualRefresh })]);
      return;
    }
    var view = dashboard.reportsView;
    if (!view) {
      setChildren(dom.charactersBody, [errorBlock({ kind: 'invalid', code: 'UNEXPECTED_SHAPE', message: '角色清单响应格式与预期不符。' }, { title: '角色清单格式异常', retry: manualRefresh })]);
      return;
    }
    if (!view.latest) {
      nodes.push(emptyState('inbox', '暂无角色扫描记录', '在客户端完成一次角色扫描后，最新快照会显示在这里。样例不会伪造平台数据。'));
      setChildren(dom.charactersBody, nodes);
      return;
    }
    var latest = view.latest;
    var chips = [];
    if (latest.characterCount !== null) {
      chips.push('角色 ' + latest.characterCount);
    }
    if (latest.receivedCount !== null) {
      chips.push('接收 ' + latest.receivedCount);
    }
    if (latest.rejectedCount !== null) {
      chips.push('拒绝 ' + latest.rejectedCount);
    }
    nodes.push(
      h(
        'div',
        { class: 'report-head' },
        h('div', { class: 'report-when' }, h('span', { class: 'eyebrow', text: '最新扫描' }), h('span', { class: 'report-time', text: Core.formatDateTime(latest.scannedAt) })),
        h(
          'div',
          { class: 'chip-row' },
          chips.map(function (text) {
            return h('span', { class: 'chip', text: text });
          })
        )
      )
    );
    if (latest.rejectedCount !== null && latest.rejectedCount > 0) {
      nodes.push(h('p', { class: 'hint hint--warn', text: '本次扫描有 ' + latest.rejectedCount + ' 条被平台拒绝；这里只展示已接受的角色。' }));
    }
    if (view.characters.length > 0) {
      nodes.push(
        h(
          'ul',
          { class: 'char-list', 'aria-label': '角色清单' },
          view.characters.map(function (character) {
            var selected = character.characterId === state.selectedCharacterId;
            var sub = '#' + character.characterId + (character.corporationId !== null ? ' · 军团 #' + character.corporationId : '') + (character.server ? ' · ' + Core.serverLabel(character.server) : '');
            return h(
              'li',
              null,
              h(
                'button',
                {
                  type: 'button',
                  class: 'char-row' + (selected ? ' is-selected' : ''),
                  'data-character-id': String(character.characterId),
                  'aria-pressed': selected ? 'true' : 'false',
                  title: character.name + ' · ' + sub,
                  onClick: function () {
                    selectCharacter(character.characterId);
                  }
                },
                h('span', { class: 'avatar avatar--sm', 'aria-hidden': 'true', text: firstChar(character.name) || '#' }),
                h('span', { class: 'char-main' }, h('span', { class: 'char-name', text: character.name }), h('span', { class: 'char-sub', text: sub })),
                h('span', { class: 'char-side' }, selected ? icon('check', 'icon--sm icon--accent') : icon('chevron', 'icon--sm icon--muted'))
              )
            );
          })
        )
      );
      nodes.push(h('p', { class: 'hint compact-hide', text: '点选角色查看 ESI 档案（GET /esi/characters/{id}）；每次点选消耗 1 次只读调用额度。' }));
    } else {
      nodes.push(
        h(
          'div',
          { class: 'empty empty--sm' },
          h('div', { class: 'empty-icon' }, icon('inbox')),
          h('div', { class: 'empty-title', text: '最新扫描未包含角色列表' }),
          h('p', { class: 'empty-hint', text: '可能尚未完成角色扫描；历史摘要只含计数。' })
        )
      );
    }
    if (view.history.length > 0) {
      nodes.push(
        h(
          'details',
          { class: 'details compact-hide' },
          h('summary', { text: '历史扫描（' + view.history.length + '）' }),
          h(
            'ul',
            { class: 'history-list' },
            view.history.map(function (item) {
              return h(
                'li',
                { class: 'history-item' },
                h('span', { class: 'history-time', text: Core.formatDateTime(item.scannedAt) }),
                h(
                  'span',
                  { class: 'history-meta', text: '角色 ' + (item.characterCount === null ? '—' : item.characterCount) + ' · 接收 ' + (item.receivedCount === null ? '—' : item.receivedCount) + ' · 拒绝 ' + (item.rejectedCount === null ? '—' : item.rejectedCount) }
                )
              );
            })
          )
        )
      );
    }
    setChildren(dom.charactersBody, nodes);
  }

  // ── 渲染：ESI 档案 ────────────────────────────────────────────────────────
  function renderEsi() {
    var nodes = [];
    if (state.hostStatus !== 'ready' || !state.dashboard || state.fatalError) {
      setChildren(dom.esiBody, nodes);
      return;
    }
    var hasCharacters = state.dashboard.reports.ok && !state.dashboard.reportsShapeError && state.dashboard.reportsView && state.dashboard.reportsView.characters.length > 0;
    if (!hasCharacters || state.selectedCharacterId === null) {
      setChildren(dom.esiBody, nodes);
      return;
    }
    if (state.esiLoading) {
      nodes.push(h('div', { class: 'esi-card esi-card--loading' }, skeletonBlock()));
      setChildren(dom.esiBody, nodes);
      return;
    }
    var esi = state.esi;
    if (!esi) {
      setChildren(dom.esiBody, nodes);
      return;
    }
    if (!esi.ok) {
      var error = esi.error || { kind: 'unknown', code: 'UNKNOWN', message: '读取 ESI 角色档案失败。' };
      nodes.push(
        h(
          'div',
          { class: 'esi-wrap' },
          errorBlock(error, {
            title: '读取 ESI 角色档案失败',
            retry: function () {
              selectCharacter(esi.characterId);
            }
          }),
          error.kind === 'forbidden' ? h('p', { class: 'hint', text: '说明：ESI 档案由平台按当前账号权限判定；绿马身份可能不具备 EVE 角色语义，平台会返回 403。' }) : null,
          error.kind === 'not_found' ? h('p', { class: 'hint', text: '该角色可能未被 ESI 收录或 ID 无效；可改选其他角色。' }) : null
        )
      );
      setChildren(dom.esiBody, nodes);
      return;
    }
    if (esi.shapeError) {
      setChildren(dom.esiBody, [
        errorBlock(esi.shapeError, {
          title: 'ESI 角色档案格式异常',
          retry: function () {
            selectCharacter(esi.characterId);
          }
        })
      ]);
      return;
    }
    var view = esi.view;
    if (!view) {
      setChildren(dom.esiBody, [
        errorBlock({ kind: 'invalid', code: 'UNEXPECTED_SHAPE', message: 'ESI 角色档案响应格式与预期不符。' }, { title: 'ESI 角色档案格式异常', retry: function () { selectCharacter(esi.characterId); } })
      ]);
      return;
    }
    var profile = view.profile;
    var characterId = profile.characterId !== null ? profile.characterId : esi.characterId;
    var displayName = profile.name || '角色 #' + characterId;
    nodes.push(
      h(
        'div',
        { class: 'esi-card' + (view.stale ? ' is-stale' : '') },
        h(
          'div',
          { class: 'profile-head' },
          h('div', null, h('div', { class: 'eyebrow', text: 'ESI 角色档案' }), h('div', { class: 'profile-name', text: displayName })),
          h('span', { class: 'pill pill--' + (view.stale ? 'warn' : 'ok'), text: view.stale ? '降级缓存' : '已获取' })
        ),
        renderFacts([
          ['角色 ID', '#' + characterId],
          ['军团 ID', profile.corporationId !== null ? '#' + profile.corporationId : '—'],
          ['联盟 ID', profile.allianceId !== null ? '#' + profile.allianceId : '—'],
          ['安全等级', formatSecurityStatus(profile.securityStatus)],
          ['生日', profile.birthday ? Core.formatDateTime(profile.birthday) : '—'],
          ['种族 ID', profile.raceId !== null ? '#' + profile.raceId : '—'],
          ['血脉 ID', profile.bloodlineId !== null ? '#' + profile.bloodlineId : '—', true],
          ['性别', profile.gender === 'male' ? '男' : profile.gender === 'female' ? '女' : profile.gender || '—', true],
          ['头衔', profile.title || '—', true]
        ]),
        profile.description ? h('blockquote', { class: 'profile-desc', text: profile.description }) : null,
        h('p', { class: 'profile-foot', text: 'ESI 取数时间：' + Core.formatDateTime(view.fetchedAt) + ' · 数据经宿主只读代理获取，插件未直连 ESI' }),
        view.stale ? h('p', { class: 'hint hint--warn', text: 'stale=true：ESI 故障或限流时平台返回的降级缓存，不保证为实时数据。' }) : null
      )
    );
    setChildren(dom.esiBody, nodes);
  }

  // ── 渲染：报告汇总 ──────────────────────────────────────────────────────
  function adminDisabledReason() {
    if (state.hostStatus !== 'ready') {
      return '未连接宿主';
    }
    if (state.loading) {
      return '正在刷新数据…';
    }
    if (state.admin && state.admin.loading) {
      return '正在查询…';
    }
    if (state.retryUntil > Date.now()) {
      return '限流中，' + retryRemaining() + ' 秒后可重试';
    }
    if (hasAuthError()) {
      return '登录后可用';
    }
    return '';
  }

  function syncAdminButton() {
    var reason = adminDisabledReason();
    dom.btnAdminReports.disabled = reason !== '';
    dom.btnAdminReports.title = reason || '查询 GET /characters/reports?limit=10（仅橙/黄马；其他账号会收到 403）';
    dom.btnAdminReports.textContent = state.admin && state.admin.loading ? '正在查询…' : '查询报告汇总（橙/黄权限）';
  }

  function renderAdminReports() {
    syncAdminButton();
    var admin = state.admin;
    if (!admin) {
      dom.adminReportsBody.hidden = true;
      setChildren(dom.adminReportsBody, []);
      return;
    }
    dom.adminReportsBody.hidden = false;
    if (admin.loading) {
      setChildren(dom.adminReportsBody, [h('p', { class: 'placeholder', text: '正在查询报告汇总（GET /characters/reports?limit=10）…' })]);
      return;
    }
    var result = admin.result;
    if (!result) {
      setChildren(dom.adminReportsBody, []);
      return;
    }
    if (!result.ok) {
      var error = result.error || { kind: 'unknown', code: 'UNKNOWN', message: '查询报告汇总失败。' };
      var nodes = [errorBlock(error, { title: '查询报告汇总失败', retry: requestAdminReports })];
      if (error.kind === 'forbidden') {
        nodes.push(h('p', { class: 'hint', text: '报告汇总仅橙/黄权限可读；当前账号无权查看，样例未绕过权限，也未伪造数据。' }));
      } else if (error.kind === 'auth') {
        nodes.push(h('p', { class: 'hint', text: '登录已失效：重新登录后点击刷新。' }));
      }
      setChildren(dom.adminReportsBody, nodes);
      return;
    }
    var view = result.view;
    if (!view || view.items.length === 0) {
      setChildren(dom.adminReportsBody, [h('p', { class: 'placeholder', text: '报告汇总暂无上传者数据。' })]);
      return;
    }
    var list = h(
      'ul',
      { class: 'admin-list', 'aria-label': '报告汇总结果' },
      view.items.map(function (item) {
        var who = item.accountCharacterId !== null ? '上传者 #' + item.accountCharacterId : '未知上传者';
        var meta = '角色 ' + (item.characterCount === null ? '—' : item.characterCount) + ' · 扫描 ' + Core.formatDateTime(item.scannedAt);
        return h('li', { class: 'admin-item' }, h('span', { class: 'admin-who', text: who }), h('span', { class: 'admin-meta', text: meta }));
      })
    );
    var extra = [];
    if (view.nextCursor) {
      extra.push('还有下一页（样例只取前 10 条，不自动翻页）。');
    }
    setChildren(dom.adminReportsBody, [
      h('div', { class: 'report-when' }, h('span', { class: 'eyebrow', text: '报告汇总结果' }), h('span', { class: 'report-time', text: '共 ' + view.items.length + ' 条' })),
      list,
      extra.length > 0 ? h('p', { class: 'hint', text: extra.join(' ') }) : null
    ]);
  }

  // ── 渲染：设置 / 通知 / 页脚 ──────────────────────────────────────────────
  function setSelectValue(select, value) {
    var wanted = String(value);
    var exists = false;
    for (var index = 0; index < select.options.length; index += 1) {
      if (select.options[index].value === wanted) {
        exists = true;
        break;
      }
    }
    if (!exists) {
      var option = doc.createElement('option');
      option.value = wanted;
      option.textContent = wanted + ' 秒';
      select.appendChild(option);
    }
    select.value = wanted;
  }

  function syncFormFromPrefs() {
    dom.prefCompact.checked = !!state.prefs.compact;
    setSelectValue(dom.prefRefresh, state.prefs.refreshSeconds);
    dom.prefTheme.value = state.prefs.theme;
    dom.prefNotifySave.checked = !!state.prefs.notifyOnSave;
  }

  function readFormDraft() {
    var rawRefresh = dom.prefRefresh.value;
    return {
      compact: dom.prefCompact.checked,
      refreshSeconds: rawRefresh === '' ? NaN : Number(rawRefresh),
      theme: dom.prefTheme.value,
      notifyOnSave: dom.prefNotifySave.checked
    };
  }

  function renderSettingsMeta() {
    var ready = state.hostStatus === 'ready';
    var busy = state.prefsLoading || state.prefsSaving;
    var lock = !ready || busy;
    dom.prefCompact.disabled = lock;
    dom.prefRefresh.disabled = lock;
    dom.prefTheme.disabled = lock;
    dom.prefNotifySave.disabled = lock;
    dom.btnSavePrefs.disabled = lock || !state.prefsDirty;
    dom.btnReloadPrefs.disabled = lock;
    dom.btnSavePrefs.textContent = state.prefsSaving ? '正在保存…' : '保存设置';

    var editText = '默认值';
    var editTone = 'idle';
    if (state.hostStatus === 'missing' || state.hostStatus === 'incompatible') {
      editText = '未连接';
      editTone = 'warn';
    } else if (state.hostStatus === 'detecting') {
      editText = '连接中';
      editTone = 'idle';
    } else if (state.prefsLoading) {
      editText = '读取中';
      editTone = 'idle';
    } else if (state.prefsSaving) {
      editText = '保存中';
      editTone = 'info';
    } else if (state.prefsDirty) {
      editText = '未保存';
      editTone = 'warn';
    } else if (state.prefsLoadError) {
      editText = '默认值';
      editTone = 'error';
    } else if (state.prefsSource === 'host') {
      editText = '已同步 KV';
      editTone = 'ok';
    }
    dom.prefsEditState.textContent = editText;
    dom.prefsEditState.className = 'pill pill--' + editTone;

    var message = '';
    var messageTone = 'idle';
    if (state.prefsMessage) {
      message = state.prefsMessage.text;
      messageTone = state.prefsMessage.tone;
    } else if (state.externalNotice) {
      message = state.externalNotice;
      messageTone = 'info';
    }
    dom.settingsStatus.textContent = message;
    dom.settingsStatus.dataset.tone = messageTone;

    var hints = [];
    if (ready) {
      if (state.prefsLoadError) {
        hints.push(state.prefsLoadError.message + (state.prefsDirty ? ' 保存将覆盖当前显示的默认值。' : ' 当前未自动覆盖已保存数据。'));
      }
      if (state.kvSubscribed) {
        hints.push('变更订阅已启用：其他表面修改会同步；当前表面自身写入不回推。');
      } else if (state.kvSubscribeError) {
        hints.push('变更订阅不可用：' + state.kvSubscribeError.message + ' 可点击「重新读取」手动同步。');
      }
      if (state.metaError) {
        hints.push('刷新时间未能写入 KV：' + state.metaError.message);
      }
    } else if (state.hostStatus === 'missing') {
      hints.push('未连接宿主：设置在静态预览中不可用；安装到 YBBubble 后从侧栏打开即可读写本地 KV。');
    } else if (state.hostStatus === 'incompatible') {
      hints.push('宿主桥不完整，KV 设置不可用。');
    }
    dom.storageHint.textContent = hints.join(' ');
  }

  function renderNotify() {
    var ready = state.hostStatus === 'ready';
    var bridgeHasNotify = !state.hostOptional || state.hostOptional.notifySend !== false;
    var available = ready && bridgeHasNotify;
    dom.btnNotify.disabled = !available || state.notifyBusy;
    dom.btnNotify.textContent = state.notifyBusy ? '正在发送…' : '发送测试通知';
    dom.btnNotify.title = !ready ? '未连接宿主' : !bridgeHasNotify ? '当前宿主未提供 notify.send' : '调用 host.notify.send 发送一条测试通知';
    var message = '';
    var tone = 'idle';
    if (state.notifyMessage) {
      message = state.notifyMessage.text;
      tone = state.notifyMessage.tone;
    } else if (ready && !bridgeHasNotify) {
      message = '当前宿主未提供 host.notify.send；需要 manifest 声明 notify.send 且客户端已实现该能力。';
      tone = 'warn';
    }
    dom.notifyStatus.textContent = message;
    dom.notifyStatus.dataset.tone = tone;
  }

  function renderFooter() {
    dom.lastRefresh.textContent = state.lastRefreshAt ? '上次成功刷新：' + Core.formatDateTime(state.lastRefreshAt) : '上次成功刷新：—';
    dom.lastRefresh.title = state.lastRefreshAt ? '保存在 KV ' + Core.LAST_REFRESH_KEY + '：' + state.lastRefreshAt : '';
    if (state.hostStatus !== 'ready') {
      dom.hostContext.textContent = '宿主：未连接';
      return;
    }
    if (state.hostInfo) {
      var parts = [];
      if (state.hostInfo.pluginId) {
        parts.push(state.hostInfo.pluginId + (state.hostInfo.version ? ' v' + state.hostInfo.version : ''));
      }
      if (state.hostInfo.surface) {
        parts.push(state.hostInfo.surface + ':' + (state.hostInfo.instanceId || 'default'));
      }
      dom.hostContext.textContent = '宿主上下文：' + (parts.length > 0 ? parts.join(' · ') : '已连接');
    } else if (state.hostInfoError) {
      dom.hostContext.textContent = '宿主上下文：未提供（' + String(state.hostInfoError).slice(0, 48) + '）';
    } else {
      dom.hostContext.textContent = '宿主上下文：读取中…';
    }
  }

  function render() {
    if (!dom || !dom.app) {
      return;
    }
    dom.app.dataset.compact = state.prefs.compact ? 'true' : 'false';
    renderHeaderActions();
    renderAlerts();
    renderStatusLine();
    renderIdentity();
    renderScopes();
    renderCharacters();
    renderEsi();
    renderAdminReports();
    renderSettingsMeta();
    renderNotify();
    renderFooter();
  }

  // ── 主题 ──────────────────────────────────────────────────────────────────
  function resolveTheme(mode) {
    if (mode === 'light' || mode === 'dark') {
      return mode;
    }
    if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      return 'dark';
    }
    return 'light';
  }

  function applyTheme() {
    doc.documentElement.setAttribute('data-theme', resolveTheme(state.prefs.theme));
  }

  // ── 自动刷新 ──────────────────────────────────────────────────────────────
  function scheduleAutoRefresh() {
    clearAutoTimer();
    if (state.hostStatus !== 'ready' || state.loading || !state.loadedOnce || state.fatalError) {
      return;
    }
    if (state.prefs.refreshSeconds <= 0) {
      return;
    }
    if (doc.hidden) {
      return;
    }
    if (hasAuthError()) {
      return;
    }
    var delay = state.prefs.refreshSeconds * 1000;
    if (state.retryUntil > Date.now()) {
      delay = Math.max(delay, state.retryUntil - Date.now() + 300);
    }
    state.autoTimer = setTimeout(function () {
      state.autoTimer = null;
      refreshDashboard({ reason: 'auto' });
    }, delay);
  }

  function onVisibilityChange() {
    if (doc.hidden) {
      clearAutoTimer();
    } else {
      scheduleAutoRefresh();
    }
  }

  // ── 读取本地偏好 / 宿主上下文 ─────────────────────────────────────────────
  async function loadPrefsAndMeta() {
    state.prefsLoading = true;
    state.prefsMessage = null;
    state.externalNotice = null;
    state.prefsLoadError = null;
    state.metaError = null;
    render();
    var results = await Promise.all([Core.loadPrefs(state.host), Core.loadLastRefresh(state.host)]);
    var prefsResult = results[0];
    var lastResult = results[1];
    state.prefsLoading = false;
    if (state.hostStatus !== 'ready') {
      return;
    }
    if (prefsResult.ok) {
      state.prefs = prefsResult.prefs;
      state.prefsDirty = false;
      state.prefsSource = prefsResult.hadValue ? 'host' : 'defaults';
      state.prefsLoadError = prefsResult.valid
        ? null
        : { kind: 'storage', code: 'INVALID_PREFS', message: '已保存的设置格式无法识别，已回退默认值；保存后将覆盖原值。' };
      state.externalNotice = null;
      applyTheme();
      syncFormFromPrefs();
    } else {
      state.prefsLoadError = prefsResult.error;
      state.prefsSource = 'error';
    }
    if (lastResult.ok) {
      state.lastRefreshAt = lastResult.value;
    } else {
      state.metaError = lastResult.error;
    }
    render();
  }

  async function refreshHostContext() {
    var result = await Core.loadHostContext(state.host);
    if (state.hostStatus !== 'ready') {
      return;
    }
    if (result.ok) {
      state.hostInfo = result.context;
      state.hostInfoError = null;
    } else {
      state.hostInfo = null;
      state.hostInfoError = result.error || 'unavailable';
    }
    renderFooter();
  }

  async function subscribeKv() {
    if (state.hostStatus !== 'ready' || state.kvSubscribed) {
      return;
    }
    var result = await Core.subscribeKvChanges(state.host, onKvChange);
    if (state.hostStatus !== 'ready') {
      return;
    }
    if (result.ok) {
      state.kvSubscribed = true;
      state.kvSubscribeError = null;
    } else {
      state.kvSubscribed = false;
      state.kvSubscribeError = result.error || { code: 'KV_ONCHANGE_UNAVAILABLE', message: '变更订阅不可用。' };
    }
    renderSettingsMeta();
  }

  function onKvChange(raw) {
    var change = Core.normalizeKvChange(raw);
    if (!change) {
      return;
    }
    if (change.key === Core.PREF_KEY) {
      if (state.prefsSaving || state.prefsLoading) {
        return;
      }
      if (state.prefsDirty) {
        state.externalNotice = '检测到其他窗口更新了设置；当前表单有未保存修改，未被覆盖。保存将以当前表单为准。';
        renderSettingsMeta();
        return;
      }
      if (change.hasNewValue) {
        var parsed = Core.prefsFromKvValue(change.newValue);
        applyExternalPrefs(parsed.prefs, parsed.valid ? '已同步其他窗口更新的设置。' : '其他窗口写入了无法识别的设置，已回退默认值。');
      } else {
        Core.loadPrefs(state.host).then(function (result) {
          if (state.hostStatus !== 'ready' || !result.ok) {
            return;
          }
          applyExternalPrefs(result.prefs, result.hadValue ? '已同步其他窗口更新的设置。' : '其他窗口清除了设置，已恢复默认值。');
        });
      }
      return;
    }
    if (change.key === Core.LAST_REFRESH_KEY) {
      if (change.hasNewValue) {
        state.lastRefreshAt = typeof change.newValue === 'string' && change.newValue !== '' ? change.newValue : null;
      } else {
        state.lastRefreshAt = null;
      }
      renderFooter();
    }
  }

  function applyExternalPrefs(prefs, note) {
    state.prefs = Core.sanitizePrefs(prefs);
    state.prefsDirty = false;
    state.prefsLoadError = null;
    state.prefsSource = 'host';
    state.externalNotice = null;
    state.prefsMessage = { tone: 'info', text: note };
    applyTheme();
    syncFormFromPrefs();
    render();
    scheduleAutoRefresh();
  }

  // ── 平台数据刷新 / 点选角色 / 报告汇总 ──────────────────────────────────
  async function refreshDashboard(options) {
    var opts = options || {};
    if (state.hostStatus !== 'ready' || state.loading) {
      return;
    }
    if (!opts.force && state.retryUntil > Date.now()) {
      render();
      return;
    }
    clearAutoTimer();
    state.loading = true;
    state.fatalError = null;
    state.esiSeq += 1;
    state.esiLoading = false;
    // 保留上一轮 ESI 档案，避免自动刷新期间卡片闪烁；结果返回后整体替换。
    state.admin = null;
    render();
    var dashboard = null;
    var crash = null;
    try {
      dashboard = await Core.loadDashboard(state.host, { selectedCharacterId: state.selectedCharacterId, now: state.now });
    } catch (error) {
      crash = error;
    }
    state.loading = false;
    state.loadedOnce = true;
    if (state.hostStatus !== 'ready') {
      return;
    }
    if (crash || !dashboard) {
      state.dashboard = null;
      state.esi = null;
      state.fatalError = {
        kind: 'unknown',
        code: 'CLIENT_ERROR',
        message: '读取数据时发生未预期的脚本错误，请点击刷新重试。',
        detail: crash && crash.message ? String(crash.message) : null
      };
      render();
      scheduleAutoRefresh();
      return;
    }
    state.dashboard = dashboard;
    state.fatalError = null;
    state.selectedCharacterId = dashboard.selectedCharacterId;
    if (dashboard.esi && dashboard.selectedCharacterId !== null) {
      state.esi = {
        characterId: dashboard.selectedCharacterId,
        ok: dashboard.esi.ok,
        status: dashboard.esi.status,
        error: dashboard.esi.error || null,
        view: dashboard.esiView || null,
        shapeError: dashboard.esiShapeError || null
      };
    } else {
      state.esi = null;
    }
    var errors = currentErrors();
    var rateError = errors.filter(function (error) {
      return error && error.kind === 'rate_limited';
    })[0];
    if (rateError) {
      noteRateLimit(rateError);
    }
    if (!dashboard.authRequired && (dashboard.me.ok || dashboard.reports.ok)) {
      var saved = await Core.saveLastRefresh(state.host, dashboard.finishedAt);
      if (state.hostStatus !== 'ready') {
        return;
      }
      if (saved.ok) {
        state.lastRefreshAt = saved.value;
        state.metaError = null;
      } else {
        state.metaError = saved.error;
      }
    }
    Core.safeLog(state.host, 'info', 'sidebar dashboard refreshed', {
      callCount: dashboard.callCount,
      authRequired: dashboard.authRequired,
      errorCount: errors.length
    });
    render();
    scheduleAutoRefresh();
  }

  async function selectCharacter(characterId) {
    if (state.hostStatus !== 'ready' || state.loading) {
      return;
    }
    var id = Number(characterId);
    if (!isFinite(id) || Math.floor(id) !== id || id <= 0) {
      return;
    }
    if (state.retryUntil > Date.now()) {
      return;
    }
    clearAutoTimer();
    state.esiSeq += 1;
    var seq = state.esiSeq;
    state.selectedCharacterId = id;
    state.esiLoading = true;
    state.esi = null;
    render();
    var result = null;
    try {
      result = await Core.loadEsiForCharacter(state.host, id, {});
    } catch (error) {
      result = {
        ok: false,
        status: null,
        error: { kind: 'unknown', code: 'CLIENT_ERROR', message: '读取 ESI 角色档案时发生未预期的脚本错误，请重试。', detail: error && error.message ? String(error.message) : null },
        view: null,
        shapeError: null,
        characterId: id
      };
    }
    if (seq !== state.esiSeq || state.hostStatus !== 'ready') {
      return;
    }
    state.esiLoading = false;
    state.esi = { characterId: id, ok: result.ok, status: result.status, error: result.error || null, view: result.view || null, shapeError: result.shapeError || null };
    if (!result.ok) {
      noteRateLimit(result.error);
    }
    Core.safeLog(state.host, 'debug', 'sidebar esi lookup', {
      ok: result.ok,
      status: result.status || null,
      errorCode: result.error ? result.error.code : null
    });
    render();
    scheduleAutoRefresh();
  }

  async function requestAdminReports() {
    if (state.hostStatus !== 'ready' || state.loading || (state.admin && state.admin.loading)) {
      return;
    }
    if (state.retryUntil > Date.now()) {
      return;
    }
    clearAutoTimer();
    state.admin = { loading: true, result: null };
    render();
    var result = null;
    try {
      result = await Core.loadAdminReports(state.host, {});
    } catch (error) {
      result = {
        ok: false,
        status: null,
        error: { kind: 'unknown', code: 'CLIENT_ERROR', message: '查询报告汇总时发生未预期的脚本错误，请重试。', detail: error && error.message ? String(error.message) : null }
      };
    }
    if (state.hostStatus !== 'ready') {
      return;
    }
    state.admin = { loading: false, result: result };
    if (!result.ok) {
      noteRateLimit(result.error);
    }
    render();
    scheduleAutoRefresh();
  }

  async function manualRefresh() {
    if (state.hostStatus !== 'ready' || state.loading || state.retryUntil > Date.now()) {
      return;
    }
    await refreshDashboard({ reason: 'manual', force: true });
  }

  // ── 偏好保存 / 读取 / 紧凑切换 ────────────────────────────────────────────
  async function persistPrefs(nextPrefs, origin) {
    if (state.hostStatus !== 'ready' || state.prefsSaving || state.prefsLoading) {
      return false;
    }
    state.prefsSaving = true;
    state.prefsMessage = null;
    state.externalNotice = null;
    render();
    var result = await Core.savePrefs(state.host, nextPrefs);
    state.prefsSaving = false;
    if (state.hostStatus !== 'ready') {
      render();
      return false;
    }
    if (!result.ok) {
      state.prefsMessage = { tone: 'error', text: '保存失败：' + result.error.message };
      render();
      return false;
    }
    state.prefs = result.prefs;
    state.prefsDirty = false;
    state.prefsLoadError = null;
    state.prefsSource = 'host';
    state.externalNotice = null;
    applyTheme();
    syncFormFromPrefs();
    state.prefsMessage = { tone: 'ok', text: '已保存到本地 KV · ' + Core.formatClock(new Date()) };
    render();
    scheduleAutoRefresh();
    Core.safeLog(state.host, 'info', 'sidebar prefs saved', {
      refreshSeconds: result.prefs.refreshSeconds,
      compact: result.prefs.compact,
      theme: result.prefs.theme,
      notifyOnSave: result.prefs.notifyOnSave,
      origin: origin
    });
    if (result.prefs.notifyOnSave) {
      await sendNotification(Core.buildSaveNotification(result.prefs), '保存通知');
    }
    return true;
  }

  async function toggleCompact() {
    if (state.hostStatus !== 'ready') {
      if (state.hostStatus === 'missing' || state.hostStatus === 'incompatible') {
        state.prefs = {
          compact: !state.prefs.compact,
          refreshSeconds: state.prefs.refreshSeconds,
          theme: state.prefs.theme,
          notifyOnSave: state.prefs.notifyOnSave
        };
        syncFormFromPrefs();
        render();
      }
      return;
    }
    if (state.prefsSaving || state.prefsLoading) {
      return;
    }
    var base = Core.sanitizePrefs(state.prefs);
    if (state.prefsDirty) {
      var draft = Core.validatePrefsDraft(readFormDraft());
      if (draft.ok) {
        base = draft.prefs;
      }
    }
    var next = {
      compact: !base.compact,
      refreshSeconds: base.refreshSeconds,
      theme: base.theme,
      notifyOnSave: base.notifyOnSave
    };
    await persistPrefs(next, 'compact');
  }

  async function reloadPrefs() {
    if (state.hostStatus !== 'ready' || state.prefsLoading || state.prefsSaving) {
      return;
    }
    state.prefsLoading = true;
    state.prefsMessage = null;
    state.externalNotice = null;
    render();
    var results = await Promise.all([Core.loadPrefs(state.host), Core.loadLastRefresh(state.host)]);
    if (state.hostStatus !== 'ready') {
      return;
    }
    state.prefsLoading = false;
    var prefsResult = results[0];
    var lastResult = results[1];
    if (prefsResult.ok) {
      state.prefs = prefsResult.prefs;
      state.prefsDirty = false;
      state.prefsSource = prefsResult.hadValue ? 'host' : 'defaults';
      state.prefsLoadError = prefsResult.valid
        ? null
        : { kind: 'storage', code: 'INVALID_PREFS', message: '已保存的设置格式无法识别，已回退默认值；保存后将覆盖原值。' };
      applyTheme();
      syncFormFromPrefs();
      state.prefsMessage = prefsResult.hadValue
        ? { tone: 'ok', text: '已从本地 KV 重新读取 · ' + Core.formatClock(new Date()) }
        : { tone: 'info', text: '本地 KV 尚无保存的设置，当前为默认值。' };
    } else {
      state.prefsLoadError = prefsResult.error;
      state.prefsSource = 'error';
      state.prefsMessage = { tone: 'error', text: '读取失败：' + prefsResult.error.message };
    }
    if (lastResult.ok) {
      state.lastRefreshAt = lastResult.value;
      state.metaError = null;
    } else {
      state.metaError = lastResult.error;
    }
    render();
    scheduleAutoRefresh();
  }

  function onFormChanged() {
    state.prefsDirty = true;
    state.prefsMessage = null;
    renderSettingsMeta();
  }

  async function onSavePrefs(event) {
    if (event) {
      event.preventDefault();
    }
    if (state.hostStatus !== 'ready' || state.prefsSaving || state.prefsLoading) {
      return;
    }
    var validation = Core.validatePrefsDraft(readFormDraft());
    if (!validation.ok) {
      state.prefsMessage = { tone: 'error', text: validation.errors[0].message };
      renderSettingsMeta();
      return;
    }
    await persistPrefs(validation.prefs, 'form');
  }

  // ── 通知 ──────────────────────────────────────────────────────────────────
  async function sendNotification(payload, label) {
    if (state.notifyBusy) {
      return;
    }
    state.notifyBusy = true;
    state.notifyMessage = null;
    renderNotify();
    var result = null;
    try {
      result = await Core.sendNotification(state.host, payload);
    } catch (error) {
      result = {
        ok: false,
        skipped: false,
        id: null,
        reason: null,
        error: { kind: 'unknown', code: 'CLIENT_ERROR', message: '发送通知时发生未预期的脚本错误，请重试。' }
      };
    }
    state.notifyBusy = false;
    var prefix = label ? label + '：' : '';
    if (result.ok && result.skipped) {
      state.notifyMessage = { tone: 'warn', text: prefix + '已跳过 — ' + Core.notifySkipLabel(result.reason) + '（受通知偏好约束，属正常行为）' };
    } else if (result.ok) {
      state.notifyMessage = { tone: 'ok', text: prefix + '已发送' + (result.id !== null && result.id !== undefined ? '（id: ' + String(result.id).slice(0, 32) + '）' : '') };
    } else {
      state.notifyMessage = { tone: 'error', text: prefix + '发送失败：' + (result.error ? result.error.message : '未知错误') };
    }
    renderNotify();
    Core.safeLog(state.host, 'info', 'sidebar notification attempt', {
      ok: result.ok,
      skipped: !!result.skipped,
      skipReason: result.reason || null,
      errorCode: result.error ? result.error.code : null
    });
  }

  async function sendTestNotification() {
    if (state.hostStatus !== 'ready' || state.notifyBusy) {
      return;
    }
    await sendNotification(Core.buildTestNotification(), '测试通知');
  }

  // ── 连接宿主 ──────────────────────────────────────────────────────────────
  async function connectHost() {
    state.connectSeq += 1;
    var seq = state.connectSeq;
    var detected = Core.detectHost(window);
    state.host = detected.host;
    state.hostStatus = detected.status;
    state.hostMissing = detected.missing || [];
    state.hostOptional = detected.optional || {};
    state.hostInfo = null;
    state.hostInfoError = null;
    state.fatalError = null;
    state.loadedOnce = false;
    state.dashboard = null;
    state.esi = null;
    state.esiLoading = false;
    state.admin = null;
    state.kvSubscribed = false;
    state.kvSubscribeError = null;
    state.retryUntil = 0;
    if (state.tickTimer !== null) {
      clearInterval(state.tickTimer);
      state.tickTimer = null;
    }
    clearAutoTimer();
    if (detected.status !== 'ready') {
      render();
      return;
    }
    render();
    await loadPrefsAndMeta();
    if (seq !== state.connectSeq || state.hostStatus !== 'ready') {
      return;
    }
    subscribeKv();
    refreshHostContext();
    await refreshDashboard({ reason: 'init', force: true });
  }

  async function retryHostDetection() {
    if (state.hostStatus === 'ready' && state.loading) {
      return;
    }
    await connectHost();
  }

  // ── 启动 ──────────────────────────────────────────────────────────────────
  function hydrateIcons() {
    Array.prototype.forEach.call(doc.querySelectorAll('[data-icon]'), function (slot) {
      var name = slot.getAttribute('data-icon');
      if (name && ICON_PATHS[name]) {
        slot.appendChild(icon(name));
      }
    });
  }

  function cacheDom() {
    dom = {
      app: byId('app'),
      alerts: byId('alerts'),
      statusLine: byId('status-line'),
      btnCompact: byId('btn-compact'),
      btnRefresh: byId('btn-refresh'),
      identityState: byId('identity-state'),
      identityBody: byId('identity-body'),
      scopeList: byId('scope-list'),
      permissionsBody: byId('permissions-body'),
      charactersState: byId('characters-state'),
      charactersBody: byId('characters-body'),
      esiBody: byId('esi-body'),
      btnAdminReports: byId('btn-admin-reports'),
      adminReportsBody: byId('admin-reports-body'),
      settingsForm: byId('settings-form'),
      prefCompact: byId('pref-compact'),
      prefRefresh: byId('pref-refresh'),
      prefTheme: byId('pref-theme'),
      prefNotifySave: byId('pref-notify-save'),
      prefsEditState: byId('prefs-edit-state'),
      btnSavePrefs: byId('btn-save-prefs'),
      btnReloadPrefs: byId('btn-reload-prefs'),
      settingsStatus: byId('settings-status'),
      storageHint: byId('storage-hint'),
      btnNotify: byId('btn-notify'),
      notifyStatus: byId('notify-status'),
      lastRefresh: byId('last-refresh'),
      hostContext: byId('host-context')
    };
  }

  function bindEvents() {
    dom.btnRefresh.addEventListener('click', manualRefresh);
    dom.btnCompact.addEventListener('click', toggleCompact);
    // 插件页面 CSP 为 form-action 'none'（侧栏 sandbox iframe 也无 allow-forms），不能依赖表单提交；
    // 保存按钮为 type="button"，直接监听 click 调用 onSavePrefs。
    dom.btnSavePrefs.addEventListener('click', onSavePrefs);
    dom.settingsForm.addEventListener('input', onFormChanged);
    dom.settingsForm.addEventListener('change', onFormChanged);
    dom.btnReloadPrefs.addEventListener('click', reloadPrefs);
    dom.btnNotify.addEventListener('click', sendTestNotification);
    dom.btnAdminReports.addEventListener('click', requestAdminReports);
    // 角色行的点击回调在 renderCharacters 创建按钮时直接绑定（onClick）；此处不再重复委托，
    // 否则一次点击会触发两次 selectCharacter → 重复的 ESI 调用。
    if (typeof window.matchMedia === 'function') {
      var media = window.matchMedia('(prefers-color-scheme: dark)');
      var onMediaChange = function () {
        if (state.prefs.theme === 'auto') {
          applyTheme();
        }
      };
      if (typeof media.addEventListener === 'function') {
        media.addEventListener('change', onMediaChange);
      } else if (typeof media.addListener === 'function') {
        media.addListener(onMediaChange);
      }
    }
    doc.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', clearAllTimers);
  }

  function boot() {
    cacheDom();
    if (!dom.app) {
      return;
    }
    hydrateIcons();
    bindEvents();
    applyTheme();
    render();
    connectHost();
  }

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
