/*
 * YBBubble 官方样例「系统能力演示」— DOM / 交互层。
 *
 * 依赖 ui/core.js（window.YBCapCore，纯逻辑）与宿主注入的 window.ybbubbleHost。
 * 约定：
 *   - 所有动态文本一律 textContent / DOM API；不拼 HTML 字符串、不使用 HTML 注入 API；
 *   - 不发起网络请求、不读 cookie / storage / token；base64 只预览前缀，不展示全文；
 *   - 每次操作都写入本页「操作日志」并调用 host.log 记录脱敏摘要；
 *   - 宿主缺失（浏览器静态预览）时禁用全部能力按钮并给出说明，不伪造成功。
 *
 * 热键归属（按宿主实际语义）：host 把 hotkey.trigger 推送给该插件的**所有** surface，
 * 由各 surface 本地登记的回调处理。窗口可多开（multiOpen=true），若每个窗口都登记
 * handler 会把同一触发执行多次；因此本样例约定：**单实例的侧栏面板（sidebar）**在加载时
 * 注册两个 manifest 热键并承载回调；独立窗口只展示状态（不注册），需要时打开侧栏。
 */
(function () {
  'use strict';

  var Core = window.YBCapCore;
  if (!Core) {
    return;
  }

  var SVG_NS = 'http://www.w3.org/2000/svg';

  // ── 线性图标（内联 SVG 路径；不引远程/第三方资源） ──────────────────────────
  var ICONS = {
    zap: [['polygon', { points: '13 2 3 14 12 14 11 22 21 10 12 10 13 2' }]],
    refresh: [
      ['polyline', { points: '23 4 23 10 17 10' }],
      ['polyline', { points: '1 20 1 14 7 14' }],
      ['path', { d: 'M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15' }]
    ],
    bell: [
      ['path', { d: 'M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9' }],
      ['path', { d: 'M13.73 21a2 2 0 0 1-3.46 0' }]
    ],
    keyboard: [
      ['rect', { x: '2', y: '5', width: '20', height: '14', rx: '2' }],
      ['path', { d: 'M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M18 13h.01M9 16h6' }]
    ],
    external: [
      ['path', { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' }],
      ['polyline', { points: '15 3 21 3 21 9' }],
      ['line', { x1: '10', y1: '14', x2: '21', y2: '3' }]
    ],
    file: [
      ['path', { d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z' }],
      ['polyline', { points: '14 2 14 8 20 8' }],
      ['line', { x1: '16', y1: '13', x2: '8', y2: '13' }],
      ['line', { x1: '16', y1: '17', x2: '8', y2: '17' }]
    ],
    folder: [['path', { d: 'M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z' }]],
    volume: [
      ['polygon', { points: '11 5 6 9 2 9 2 15 6 15 11 19 11 5' }],
      ['path', { d: 'M15.54 8.46a5 5 0 0 1 0 7.07' }],
      ['path', { d: 'M19.07 4.93a10 10 0 0 1 0 14.14' }]
    ],
    list: [
      ['line', { x1: '8', y1: '6', x2: '21', y2: '6' }],
      ['line', { x1: '8', y1: '12', x2: '21', y2: '12' }],
      ['line', { x1: '8', y1: '18', x2: '21', y2: '18' }],
      ['line', { x1: '3', y1: '6', x2: '3.01', y2: '6' }],
      ['line', { x1: '3', y1: '12', x2: '3.01', y2: '12' }],
      ['line', { x1: '3', y1: '18', x2: '3.01', y2: '18' }]
    ],
    alert: [
      ['path', { d: 'M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z' }],
      ['line', { x1: '12', y1: '9', x2: '12', y2: '13' }],
      ['line', { x1: '12', y1: '17', x2: '12.01', y2: '17' }]
    ],
    send: [
      ['line', { x1: '22', y1: '2', x2: '11', y2: '13' }],
      ['polygon', { points: '22 2 15 22 11 13 2 9 22 2' }]
    ],
    trash: [
      ['polyline', { points: '3 6 5 6 21 6' }],
      ['path', { d: 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2' }]
    ],
    play: [['polygon', { points: '5 3 19 12 5 21 5 3' }]],
    square: [['rect', { x: '6', y: '6', width: '12', height: '12', rx: '1' }]],
    window: [
      ['rect', { x: '3', y: '3', width: '18', height: '18', rx: '2' }],
      ['line', { x1: '3', y1: '9', x2: '21', y2: '9' }]
    ],
    sidebar: [
      ['rect', { x: '3', y: '3', width: '18', height: '18', rx: '2' }],
      ['line', { x1: '15', y1: '3', x2: '15', y2: '21' }]
    ]
  };

  var CAP_LABELS = {
    notify: '通知',
    hotkey: '热键',
    external: '外链',
    dialog: '文件',
    fs: '目录',
    audio: '音频',
    surface: '窗口'
  };

  var PILL_TEXT = { ok: '成功', warn: '注意', info: '信息', error: '失败' };
  var TRIGGER_MAX = 5;
  var LOG_MAX = 30;

  var state = {
    host: null,
    detect: null,
    context: null,
    isOwner: false,
    hostReady: false,
    prefs: { theme: 'auto', sound: 'chime' },
    notifyOverLimit: false,
    audio: Core.idleAudioState(),
    audioTimer: null,
    hotkeyViews: [],
    triggerEntries: [],
    logEntries: [],
    logSeq: 0,
    alertKind: '',
    kvSubscribed: false,
    booted: false
  };

  var mediaQuery = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: light)') : null;

  // ── DOM 小工具 ──────────────────────────────────────────────────────────────
  function byId(id) {
    return document.getElementById(id);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) {
      node.className = className;
    }
    if (text !== undefined && text !== null) {
      node.textContent = text;
    }
    return node;
  }

  function clear(node) {
    if (!node) {
      return;
    }
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function sleep(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  function svgIcon(name) {
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    (ICONS[name] || []).forEach(function (spec) {
      var node = document.createElementNS(SVG_NS, spec[0]);
      Object.keys(spec[1]).forEach(function (key) {
        node.setAttribute(key, spec[1][key]);
      });
      svg.appendChild(node);
    });
    return svg;
  }

  function hydrateIcons() {
    var nodes = document.querySelectorAll('[data-icon]');
    for (var index = 0; index < nodes.length; index += 1) {
      var node = nodes[index];
      if (node.getAttribute('data-icon-ready') === '1') {
        continue;
      }
      node.setAttribute('data-icon-ready', '1');
      node.appendChild(svgIcon(node.getAttribute('data-icon')));
    }
  }

  function surfaceLabel() {
    if (state.context && state.context.surface) {
      return state.context.surface + ':' + (state.context.instanceId || '?');
    }
    return 'unknown';
  }

  // ── 状态 / 警报 / 按钮可用性 ────────────────────────────────────────────────
  function setStatus(tone, text) {
    var line = byId('status-line');
    if (line) {
      line.setAttribute('data-state', tone || 'idle');
    }
    var node = byId('status-text');
    if (node) {
      node.textContent = text;
    }
  }

  function showAlert(tone, title, detail, withRecheck, kind) {
    state.alertKind = kind || 'general';
    var box = byId('alert-box');
    box.setAttribute('data-tone', tone === 'error' ? 'error' : 'warn');
    byId('alert-title').textContent = title;
    byId('alert-detail').textContent = detail || '';
    byId('btn-alert-recheck').hidden = !withRecheck;
    byId('alerts').hidden = false;
  }

  function hideAlert() {
    state.alertKind = '';
    byId('alerts').hidden = true;
  }

  function capabilityAvailable(name) {
    return !!(state.detect && state.detect.capabilities && state.detect.capabilities[name]);
  }

  function syncButtons() {
    var nodes = document.querySelectorAll('[data-needs-host]');
    for (var index = 0; index < nodes.length; index += 1) {
      var node = nodes[index];
      var need = node.getAttribute('data-needs-host');
      var available = capabilityAvailable(need);
      var busy = node.getAttribute('data-busy') === '1';
      var extraBlocked = node.id === 'btn-notify-send' && state.notifyOverLimit;
      node.disabled = !available || busy || extraBlocked;
    }
  }

  /** 动作包装：busy 期间禁用按钮（防重复点击），结束后恢复；未预期异常转为可见警报。 */
  async function runAction(button, task) {
    if (button && button.getAttribute('data-busy') === '1') {
      return;
    }
    if (button) {
      button.setAttribute('data-busy', '1');
      button.setAttribute('aria-busy', 'true');
    }
    syncButtons();
    try {
      await task();
    } catch (error) {
      var norm = Core.normalizeError(error);
      showAlert('error', '操作出现未预期异常（已捕获）', norm.code + ' · ' + Core.truncateText(norm.message || String(error), 160).text + '；可重新打开插件或查看宿主日志。', false, 'general');
      logEvent('error', 'unexpected action error', { code: norm.code });
    } finally {
      if (button) {
        button.removeAttribute('data-busy');
        button.removeAttribute('aria-busy');
      }
      syncButtons();
    }
  }

  function logEvent(level, message, fields) {
    Core.safeLog(state.host, level, message, fields || {});
  }

  // ── 结果框 / 操作日志 ───────────────────────────────────────────────────────
  function renderResult(node, outcome) {
    if (!node) {
      return;
    }
    clear(node);
    if (!outcome || !outcome.kind) {
      node.setAttribute('data-state', 'idle');
      return;
    }
    node.setAttribute('data-state', outcome.kind);
    var line = el('div', 'result-line');
    line.appendChild(el('span', 'result-pill', outcome.pill || PILL_TEXT[outcome.kind] || '信息'));
    line.appendChild(el('span', 'result-title', outcome.title || '操作完成'));
    node.appendChild(line);
    if (outcome.detail) {
      node.appendChild(el('p', 'result-detail', outcome.detail));
    }
    if (outcome.hint) {
      node.appendChild(el('p', 'result-hint', '提示：' + outcome.hint));
    }
  }

  function addLog(cap, outcome) {
    if (!outcome) {
      return;
    }
    state.logSeq += 1;
    var tone = outcome.kind === 'ok' ? 'ok' : outcome.kind === 'warn' ? 'warn' : outcome.kind === 'error' ? 'error' : 'info';
    var message = outcome.title || '操作完成';
    if (outcome.kind === 'error' && outcome.code && message.indexOf(outcome.code) === -1) {
      message += ' · ' + outcome.code;
    } else if (outcome.kind === 'warn' && outcome.reason && message.indexOf(outcome.reason) === -1) {
      message += ' · ' + outcome.reason;
    }
    state.logEntries.unshift({
      seq: state.logSeq,
      time: Date.now(),
      cap: cap,
      tone: tone,
      message: message
    });
    if (state.logEntries.length > LOG_MAX) {
      state.logEntries.length = LOG_MAX;
    }
    renderLog();
  }

  function renderLog() {
    var list = byId('log-list');
    if (!list) {
      return;
    }
    clear(list);
    state.logEntries.forEach(function (entry) {
      var item = el('li', 'log-entry');
      item.setAttribute('data-tone', entry.tone);
      item.setAttribute('data-cap', entry.cap);
      item.appendChild(el('span', 'log-dot'));
      item.appendChild(el('span', 'log-time', Core.formatClock(entry.time)));
      item.appendChild(el('span', 'log-cap', CAP_LABELS[entry.cap] || entry.cap));
      item.appendChild(el('span', 'log-msg', entry.message));
      list.appendChild(item);
    });
    var empty = byId('log-empty');
    if (empty) {
      empty.hidden = state.logEntries.length > 0;
    }
  }

  // ── 主题 / 偏好 ─────────────────────────────────────────────────────────────
  function applyTheme() {
    var prefersLight = !!(mediaQuery && mediaQuery.matches);
    var resolved = Core.resolveTheme(state.prefs.theme, prefersLight);
    document.documentElement.setAttribute('data-theme', resolved);
    var select = byId('theme-select');
    if (select && select.value !== state.prefs.theme) {
      select.value = state.prefs.theme;
    }
  }

  function syncPrefsControls() {
    var themeSelect = byId('theme-select');
    if (themeSelect) {
      themeSelect.value = state.prefs.theme;
    }
    var soundSelect = byId('audio-asset');
    if (soundSelect) {
      soundSelect.value = state.prefs.sound;
    }
    renderAssetMeta();
  }

  function renderAssetMeta() {
    var node = byId('audio-asset-meta');
    if (!node) {
      return;
    }
    var asset = Core.AUDIO_ASSETS[state.prefs.sound] || Core.AUDIO_ASSETS.chime;
    node.textContent = asset.path + ' · ' + asset.label + '（' + asset.description + '）· 16 kHz 单声道 16-bit PCM';
  }

  function populateAudioSelect() {
    var select = byId('audio-asset');
    if (!select) {
      return;
    }
    clear(select);
    Core.AUDIO_ASSET_LIST.forEach(function (asset) {
      var option = document.createElement('option');
      option.value = asset.key;
      option.textContent = asset.label + '（' + asset.path + '）';
      select.appendChild(option);
    });
    select.value = state.prefs.sound;
    renderAssetMeta();
  }

  async function savePrefs() {
    if (!state.host || !capabilityAvailable('kv')) {
      return;
    }
    try {
      await state.host.kv.set(Core.PREFS_KV_KEY, { theme: state.prefs.theme, sound: state.prefs.sound });
      if (state.alertKind === 'prefs') {
        hideAlert();
      }
    } catch (error) {
      var norm = Core.normalizeError(error);
      showAlert('warn', '偏好保存失败（本次选择仅本页生效）', 'host.kv.set(' + Core.PREFS_KV_KEY + ') 失败：' + norm.code + (norm.reason ? ' · ' + norm.reason : '') + '；主题 / 提示音不会被记住。', false, 'prefs');
      logEvent('warn', 'prefs save failed', { capability: 'kv.set', code: norm.code });
    }
  }

  async function loadPrefs() {
    state.prefs = Core.sanitizePrefs(null);
    if (state.host && capabilityAvailable('kv')) {
      try {
        var raw = await state.host.kv.get(Core.PREFS_KV_KEY);
        state.prefs = Core.sanitizePrefs(raw);
      } catch (error) {
        var norm = Core.normalizeError(error);
        state.prefs = Core.sanitizePrefs(null);
        if (state.alertKind !== 'general' && state.alertKind !== 'incomplete') {
          showAlert('warn', '读取偏好失败，已使用默认值', 'host.kv.get(' + Core.PREFS_KV_KEY + ') 失败：' + norm.code + (norm.reason ? ' · ' + norm.reason : '') + '；主题 / 提示音回到默认值，不影响能力演示。', false, 'prefs');
        }
        logEvent('warn', 'prefs load failed', { capability: 'kv.get', code: norm.code });
      }
    }
    applyTheme();
    syncPrefsControls();
  }

  function onThemeChange() {
    var select = byId('theme-select');
    if (!select) {
      return;
    }
    state.prefs.theme = select.value;
    applyTheme();
    savePrefs();
  }

  function onSoundChange() {
    var select = byId('audio-asset');
    if (!select) {
      return;
    }
    state.prefs.sound = select.value;
    renderAssetMeta();
    savePrefs();
  }

  // ── 通知 ────────────────────────────────────────────────────────────────────
  function updateNotifyValidationUi() {
    var titleInput = byId('notify-title-input');
    var bodyInput = byId('notify-body-input');
    if (!titleInput || !bodyInput) {
      return;
    }
    var validation = Core.validateNotifyDraft({ title: titleInput.value, body: bodyInput.value });
    var titleCount = byId('notify-title-count');
    var bodyCount = byId('notify-body-count');
    titleCount.textContent = validation.counts.title + '/' + Core.NOTIFY_TITLE_MAX;
    bodyCount.textContent = validation.counts.body + '/' + Core.NOTIFY_BODY_MAX;
    titleCount.classList.toggle('is-over', validation.counts.title > Core.NOTIFY_TITLE_MAX);
    bodyCount.classList.toggle('is-over', validation.counts.body > Core.NOTIFY_BODY_MAX);
    var over = validation.errors.filter(function (item) {
      return item.code === 'TITLE_TOO_LONG' || item.code === 'BODY_TOO_LONG';
    });
    state.notifyOverLimit = over.length > 0;
    var warning = byId('notify-overlimit');
    if (over.length > 0) {
      warning.hidden = false;
      warning.textContent = over.map(function (item) { return item.message; }).join('；') + '。超出上限时按钮禁用，请缩短后再发送（宿主同样会以 INVALID_ARGUMENT 拒绝）。';
    } else {
      warning.hidden = true;
      warning.textContent = '';
    }
    syncButtons();
  }

  function fillNotifyExample() {
    byId('notify-title-input').value = 'YBBubble 系统能力演示';
    byId('notify-body-input').value = '来自「系统能力演示」样例：这条通知通过 host.notify.send 发送。\n不限频，但受用户通知总开关、勿扰模式与单插件通知开关约束。';
    updateNotifyValidationUi();
  }

  async function onNotifySend(button) {
    await runAction(button, async function () {
      var outcome = await Core.sendNotify(state.host, {
        title: byId('notify-title-input').value,
        body: byId('notify-body-input').value
      });
      renderResult(byId('notify-result'), outcome);
      addLog('notify', outcome);
      logEvent(
        outcome.kind === 'error' ? 'warn' : 'info',
        'notify ' + (outcome.kind === 'ok' ? 'sent' : outcome.kind === 'warn' ? 'skipped' : 'failed'),
        { capability: 'notify.send', result: outcome.kind, reason: outcome.reason || null }
      );
    });
  }

  // ── 打开外链 ────────────────────────────────────────────────────────────────
  async function onExternalOpen(button, rawUrl) {
    await runAction(button, async function () {
      var outcome = await Core.openExternalUrl(state.host, rawUrl);
      renderResult(byId('external-result'), outcome);
      addLog('external', outcome);
      logEvent(
        outcome.kind === 'error' ? 'warn' : 'info',
        'external ' + (outcome.ok ? 'opened' : outcome.code === 'INVALID_URL' ? 'rejected' : 'failed'),
        { capability: 'external.open', result: outcome.ok ? 'ok' : 'error', reason: outcome.reason || null }
      );
    });
  }

  // ── 文件选择（只读预览） ────────────────────────────────────────────────────
  function renderPickedFiles(files) {
    var container = byId('pick-files');
    clear(container);
    if (!files || files.length === 0) {
      return;
    }
    files.forEach(function (file) {
      var item = el('article', 'picked-file');
      item.setAttribute('data-kind', file.kind || 'binary');
      item.setAttribute('data-name', file.name || '');
      var head = el('div', 'picked-file-head');
      head.appendChild(el('span', 'picked-file-name', file.name || '未命名文件'));
      head.appendChild(
        el(
          'span',
          'tag ' + (file.kind === 'text' ? 'tag-text' : file.kind === 'binary' ? 'tag-binary' : ''),
          file.kind === 'text' ? '文本预览' : file.kind === 'binary' ? '二进制摘要' : '无法预览'
        )
      );
      item.appendChild(head);

      var meta = el('div', 'picked-file-meta');
      meta.appendChild(el('span', 'tag', file.sizeText || Core.formatBytes(file.size || 0)));
      meta.appendChild(el('span', 'tag', file.mimeText || '未知 mime'));
      meta.appendChild(el('span', 'tag', 'dataBase64：' + file.base64Length + ' 字符（未展示全文）'));
      item.appendChild(meta);

      if (file.kind === 'text') {
        var pre = el('pre', 'preview');
        pre.setAttribute('tabindex', '0');
        pre.textContent = file.previewText === '' ? '（空文本）' : file.previewText;
        item.appendChild(pre);
        item.appendChild(
          el(
            'div',
            'picked-file-foot',
            '仅预览前 8 行 / 最多 4 KiB；' + (file.truncated ? '内容已截断，实际 ' + file.sizeText + '。' : '已显示全部内容。') +
              '只读：不写回、不落盘、不向任何地方上传；真实路径未提供给插件。'
          )
        );
      } else if (file.kind === 'binary') {
        var bin = el('pre', 'preview is-binary');
        bin.setAttribute('tabindex', '0');
        bin.textContent = file.summary || '（空文件）';
        item.appendChild(bin);
        item.appendChild(
          el(
            'div',
            'picked-file-foot',
            '二进制仅展示文件头摘要（前 32 字节 hex + 魔数），不尝试整段解码；dataBase64 共 ' + file.base64Length + ' 字符。只读：不写回、不落盘、不上传；真实路径未提供给插件。'
          )
        );
      } else {
        item.appendChild(el('div', 'preview-empty', file.summary || '无法预览该文件'));
        item.appendChild(el('div', 'picked-file-foot', '只读：未写回、未落盘。'));
      }
      container.appendChild(item);
    });
  }

  async function onPickFiles(button) {
    await runAction(button, async function () {
      var multiple = byId('pick-multiple').checked;
      var acceptKind = byId('pick-accept').value;
      var accept = Core.pickAcceptFor(acceptKind);
      var outcome = await Core.pickReadFiles(state.host, { multiple: multiple, accept: accept });
      renderResult(byId('pick-result'), outcome);
      addLog('dialog', outcome);
      var files = outcome.ok && outcome.data && outcome.data.files ? outcome.data.files : [];
      renderPickedFiles(files);
      logEvent(
        outcome.kind === 'error' ? 'warn' : 'info',
        'files ' + (outcome.kind === 'ok' ? 'picked' : outcome.kind === 'info' ? 'cancelled' : 'failed'),
        {
          capability: 'dialog.openFiles',
          multiple: multiple,
          accept: accept,
          result: outcome.kind,
          count: files.length,
          reason: outcome.reason || null
        }
      );
    });
  }

  // ── 专属目录 ────────────────────────────────────────────────────────────────
  function clearFsPreview() {
    var wrap = byId('fs-preview-wrap');
    if (wrap) {
      wrap.hidden = true;
    }
    byId('fs-preview').textContent = '';
    byId('fs-preview-meta').textContent = '';
  }

  function clearFsEntries() {
    clear(byId('fs-entries'));
    byId('fs-output').hidden = true;
  }

  function clearFsOutput() {
    clearFsPreview();
    clearFsEntries();
  }

  function renderFsPreview(data) {
    var wrap = byId('fs-preview-wrap');
    byId('fs-preview').textContent = data.text === '' ? '（空文件）' : data.text;
    byId('fs-preview-meta').textContent =
      data.path + ' · ' + data.size + ' 字节 · ' + (data.truncated ? '预览前 ' + data.lines + ' 行（已截断显示）' : '完整内容，共 ' + data.lines + ' 行');
    wrap.hidden = false;
    byId('fs-output').hidden = false;
  }

  function renderFsEntries(entries, path) {
    var container = byId('fs-entries');
    clear(container);
    byId('fs-output').hidden = false;
    if (!entries || entries.length === 0) {
      container.appendChild(el('div', 'fs-entry-empty', '（空目录：' + (path || '数据根目录') + '）'));
      return;
    }
    entries.forEach(function (entry) {
      var row = el('div', 'fs-entry');
      row.setAttribute('data-type', entry.type);
      row.setAttribute('data-name', entry.name);
      row.appendChild(el('span', 'tag', entry.type === 'dir' ? '目录' : '文件'));
      row.appendChild(el('span', 'fs-entry-name', entry.name + (entry.type === 'dir' ? '/' : '')));
      row.appendChild(el('span', 'fs-entry-size', entry.type === 'dir' ? '—' : Core.formatBytes(entry.size)));
      container.appendChild(row);
    });
  }

  async function onFsWrite(button) {
    await runAction(button, async function () {
      var outcome = await Core.fsWriteText(state.host, byId('fs-path').value, byId('fs-content').value);
      renderResult(byId('fs-result'), outcome);
      addLog('fs', outcome);
      if (outcome.ok) {
        clearFsOutput();
      }
      logEvent(outcome.kind === 'error' ? 'warn' : 'info', 'fs write ' + (outcome.ok ? 'ok' : 'failed'), {
        capability: 'fs.writeFile',
        result: outcome.kind,
        reason: outcome.reason || null
      });
    });
  }

  async function onFsRead(button) {
    await runAction(button, async function () {
      var outcome = await Core.fsReadText(state.host, byId('fs-path').value);
      renderResult(byId('fs-result'), outcome);
      addLog('fs', outcome);
      if (outcome.ok && outcome.data) {
        clearFsEntries();
        renderFsPreview(outcome.data);
      }
      logEvent(outcome.kind === 'error' ? 'warn' : 'info', 'fs read ' + (outcome.ok ? 'ok' : 'failed'), {
        capability: 'fs.readFile',
        result: outcome.kind,
        reason: outcome.reason || null
      });
    });
  }

  async function onFsDelete(button) {
    await runAction(button, async function () {
      var outcome = await Core.fsDelete(state.host, byId('fs-path').value);
      renderResult(byId('fs-result'), outcome);
      addLog('fs', outcome);
      if (outcome.ok) {
        clearFsOutput();
      }
      logEvent(outcome.kind === 'error' ? 'warn' : 'info', 'fs delete ' + (outcome.ok ? (outcome.data && outcome.data.deleted ? 'ok' : 'miss') : 'failed'), {
        capability: 'fs.delete',
        result: outcome.kind,
        reason: outcome.reason || null
      });
    });
  }

  async function onFsMkdir(button) {
    await runAction(button, async function () {
      var outcome = await Core.fsMkdir(state.host, byId('fs-dir').value);
      renderResult(byId('fs-result'), outcome);
      addLog('fs', outcome);
      if (outcome.ok) {
        clearFsOutput();
      }
      logEvent(outcome.kind === 'error' ? 'warn' : 'info', 'fs mkdir ' + (outcome.ok ? 'ok' : 'failed'), {
        capability: 'fs.mkdir',
        result: outcome.kind,
        reason: outcome.reason || null
      });
    });
  }

  async function onFsList(button) {
    await runAction(button, async function () {
      var outcome = await Core.fsList(state.host, byId('fs-dir').value);
      renderResult(byId('fs-result'), outcome);
      addLog('fs', outcome);
      if (outcome.ok && outcome.data) {
        clearFsPreview();
        renderFsEntries(outcome.data.entries, outcome.data.path);
      }
      logEvent(outcome.kind === 'error' ? 'warn' : 'info', 'fs list ' + (outcome.ok ? 'ok' : 'failed'), {
        capability: 'fs.list',
        result: outcome.kind,
        reason: outcome.reason || null
      });
    });
  }

  // ── 音频 ────────────────────────────────────────────────────────────────────
  function clearAudioTimer() {
    if (state.audioTimer) {
      clearTimeout(state.audioTimer);
      state.audioTimer = null;
    }
  }

  function renderAudioState() {
    var box = byId('audio-state');
    var pill = byId('audio-state-pill');
    var text = byId('audio-state-text');
    if (!box || !pill || !text) {
      return;
    }
    var audio = state.audio || Core.idleAudioState();
    if (audio.status === 'playing') {
      box.setAttribute('data-state', 'playing');
      pill.className = 'pill pill-info';
      pill.textContent = '播放中';
      var label = audio.label || (Core.AUDIO_ASSETS[audio.assetKey] ? Core.AUDIO_ASSETS[audio.assetKey].label : '') || audio.path || '音频';
      text.textContent =
        '正在播放：' + label + ' · 路径：' + (audio.path || '—') + ' · 来源 ' + Core.audioSourceLabel(audio.source) + ' · id ' + (audio.id || '—') + ' · 约 ' + audio.durationMs + ' ms' +
        (audio.by ? ' · 由 ' + audio.by + ' 发起' : '') + '（宿主无「结束」事件，状态按内置时长估算）';
    } else if (audio.status === 'finished') {
      box.setAttribute('data-state', 'finished');
      pill.className = 'pill pill-ok';
      pill.textContent = '已结束';
      var finishedLabel = audio.label || audio.path || '音频';
      text.textContent = '上次播放：' + finishedLabel + ' · 路径：' + (audio.path || '—') + ' · 约 ' + audio.durationMs + ' ms，已按内置时长估算结束' + (audio.by ? '（由 ' + audio.by + ' 发起）' : '') + '。';
    } else {
      box.setAttribute('data-state', 'idle');
      pill.className = 'pill pill-muted';
      pill.textContent = '未播放';
      text.textContent = '当前没有播放中的音频。';
    }
  }

  function applyAudioState(next) {
    clearAudioTimer();
    state.audio = next || Core.idleAudioState();
    if (state.audio.status === 'playing' && state.audio.remainingMs > 0) {
      var startedAt = state.audio.startedAt;
      var remaining = state.audio.remainingMs;
      state.audioTimer = setTimeout(function () {
        state.audioTimer = null;
        if (state.audio && state.audio.status === 'playing' && state.audio.startedAt === startedAt) {
          state.audio = {
            status: 'finished',
            id: state.audio.id,
            assetKey: state.audio.assetKey,
            label: state.audio.label,
            path: state.audio.path,
            source: state.audio.source,
            durationMs: state.audio.durationMs,
            startedAt: startedAt,
            by: state.audio.by,
            remainingMs: 0
          };
          renderAudioState();
        }
      }, remaining + 20);
    }
    renderAudioState();
  }

  async function writeAudioShared(raw) {
    if (!state.host || !capabilityAvailable('kv')) {
      return;
    }
    try {
      await state.host.kv.set(Core.AUDIO_KV_KEY, raw);
    } catch (ignore) {
      /* 跨窗口状态同步失败不影响本页播放/停止结果。 */
    }
  }

  async function readAudioShared() {
    if (!state.host || !capabilityAvailable('kv')) {
      applyAudioState(Core.idleAudioState());
      return;
    }
    try {
      var raw = await state.host.kv.get(Core.AUDIO_KV_KEY);
      var shared = Core.sanitizeAudioShared(raw, Date.now());
      applyAudioState(shared || Core.idleAudioState());
    } catch (ignore) {
      applyAudioState(Core.idleAudioState());
    }
  }

  function isPlaybackStartFailure(outcome) {
    var reason = outcome && outcome.reason;
    return reason === 'AUDIO_DEVICE_UNAVAILABLE' || reason === 'AUDIO_BACKEND_FAILED' || reason === 'AUDIO_DECODE_FAILED';
  }

  /** 统一的「开始播放」结果处理：结果框 + 操作日志 + 共享音频状态。 */
  async function applyPlayOutcome(outcome) {
    renderResult(byId('audio-result'), outcome);
    addLog('audio', outcome);
    if (outcome.ok) {
      var raw = Core.audioSharedFromPlay(outcome, surfaceLabel());
      applyAudioState(Core.sanitizeAudioShared(raw, Date.now()));
      await writeAudioShared(raw);
    } else if (isPlaybackStartFailure(outcome)) {
      // play 校验通过后若设备/解码启动失败，宿主已停止旧实例 → 本页也回到未播放。
      applyAudioState(Core.idleAudioState());
      await writeAudioShared(Core.audioSharedStopped(surfaceLabel()));
    }
  }

  async function applyStopOutcome(outcome) {
    renderResult(byId('audio-result'), outcome);
    addLog('audio', outcome);
    if (outcome.ok) {
      applyAudioState(Core.idleAudioState());
      await writeAudioShared(Core.audioSharedStopped(surfaceLabel()));
    }
  }

  async function onAudioPlay(button) {
    await runAction(button, async function () {
      var asset = Core.AUDIO_ASSETS[state.prefs.sound] || Core.AUDIO_ASSETS.chime;
      var outcome = await Core.playAudio(state.host, {
        source: 'plugin-asset',
        path: asset.path,
        assetKey: asset.key,
        label: asset.label,
        durationMs: asset.durationMs
      });
      await applyPlayOutcome(outcome);
      logEvent(outcome.kind === 'error' ? 'warn' : 'info', 'audio ' + (outcome.ok ? 'played' : 'failed'), {
        capability: 'audio.play',
        source: 'plugin-asset',
        result: outcome.kind,
        reason: outcome.reason || null
      });
    });
  }

  async function onAudioStop(button) {
    await runAction(button, async function () {
      var outcome = await Core.stopAudio(state.host);
      await applyStopOutcome(outcome);
      logEvent('info', 'audio stop ' + (outcome.ok ? (outcome.data && outcome.data.stopped ? 'stopped' : 'idle') : 'failed'), {
        capability: 'audio.stop',
        result: outcome.kind,
        reason: outcome.reason || null
      });
    });
  }

  async function onAudioDataDemo(button) {
    await runAction(button, async function () {
      var fsOutcome = await Core.writeDemoWav(state.host);
      addLog('fs', fsOutcome);
      logEvent(fsOutcome.kind === 'error' ? 'warn' : 'info', 'fs write wav ' + (fsOutcome.ok ? 'ok' : 'failed'), {
        capability: 'fs.writeFile',
        encoding: 'base64',
        result: fsOutcome.kind,
        reason: fsOutcome.reason || null
      });
      if (!fsOutcome.ok) {
        renderResult(byId('audio-result'), fsOutcome);
        return;
      }
      var outcome = await Core.playAudio(state.host, {
        source: 'plugin-data',
        path: Core.AUDIO_DATA_PATH,
        assetKey: 'data-tone',
        label: '专属目录合成音',
        durationMs: Core.AUDIO_DATA_TONE.durationMs
      });
      await applyPlayOutcome(outcome);
      logEvent(outcome.kind === 'error' ? 'warn' : 'info', 'audio ' + (outcome.ok ? 'played' : 'failed'), {
        capability: 'audio.play',
        source: 'plugin-data',
        result: outcome.kind,
        reason: outcome.reason || null
      });
    });
  }

  // ── 热键 ────────────────────────────────────────────────────────────────────
  var HOTKEY_STATE_PILL = {
    registered: { className: 'pill pill-ok', text: '已注册' },
    conflict: { className: 'pill pill-error', text: '冲突' },
    disabled: { className: 'pill pill-warn', text: '已禁用' },
    unregistered: { className: 'pill pill-muted', text: '未注册' },
    unknown: { className: 'pill pill-muted', text: '状态未知' }
  };

  function renderDeclaredHotkeys() {
    var list = byId('hotkey-declared');
    if (!list) {
      return;
    }
    clear(list);
    Core.HOTKEYS.forEach(function (decl) {
      var row = el('li', 'declared-row');
      row.appendChild(el('span', 'declared-id', decl.id));
      row.appendChild(el('span', 'kbd', decl.default));
      row.appendChild(el('span', 'declared-purpose', decl.purpose || ''));
      list.appendChild(row);
    });
  }

  function hotkeyRows() {
    return Core.mergeHotkeyViews(state.hotkeyViews);
  }

  function renderHotkeyRows(views) {
    var list = byId('hotkey-list');
    if (!list) {
      return;
    }
    clear(list);
    var rows = Core.mergeHotkeyViews(views);
    rows.forEach(function (row) {
      var item = el('div', 'hotkey-row');
      item.setAttribute('data-hotkey-id', row.id);
      item.setAttribute('data-state', row.state);
      var head = el('div', 'hotkey-row-head');
      head.appendChild(el('span', 'hotkey-id', row.id));
      var pillInfo = HOTKEY_STATE_PILL[row.state] || HOTKEY_STATE_PILL.unknown;
      head.appendChild(el('span', 'pill hotkey-state ' + pillInfo.className.replace('pill ', ''), pillInfo.text));
      item.appendChild(head);
      item.appendChild(el('p', 'hotkey-purpose', row.purpose));

      var keys = el('div', 'hotkey-keys');
      keys.appendChild(el('span', 'hotkey-keys-label', '默认'));
      keys.appendChild(el('span', 'kbd', row.defaultChord));
      keys.appendChild(el('span', 'hotkey-keys-label', '当前生效'));
      keys.appendChild(row.binding ? el('span', 'kbd', row.binding) : el('span', 'hotkey-keys-label', '—'));
      if (row.override) {
        keys.appendChild(el('span', 'hotkey-bind-note', '用户改绑：override=' + row.override + '（默认 ' + row.defaultChord + '；由宿主设置页管理）'));
      }
      item.appendChild(keys);

      if (row.state === 'conflict') {
        item.appendChild(el('p', 'hotkey-conflict', '冲突明细：' + Core.describeHotkeyConflict(row.conflict, row.defaultChord) + '。可在宿主设置页改绑 / 禁用本插件热键，或关闭占用程序后点「注册 / 重试热键」。'));
      } else if (row.state === 'disabled') {
        item.appendChild(el('p', 'hotkey-bind-note', '已被用户在宿主设置中禁用：不会注册到系统，也不会触发；可在宿主设置页重新启用或改绑。'));
      } else if (row.state === 'unregistered') {
        item.appendChild(
          el(
            'p',
            'hotkey-bind-note',
            state.isOwner
              ? '尚未注册：点击下方「注册 / 重试热键」，或确认宿主热键后端可用。'
              : '尚未注册：热键由单实例侧栏面板承载；点击「打开侧栏并启用热键」。'
          )
        );
      }
      list.appendChild(item);
    });
  }

  function updateHotkeySummary() {
    var summary = byId('hotkey-summary');
    if (!summary) {
      return;
    }
    var rows = hotkeyRows();
    var registered = rows.filter(function (row) { return row.state === 'registered'; }).length;
    var conflicts = rows.filter(function (row) { return row.state === 'conflict'; }).length;
    var disabled = rows.filter(function (row) { return row.state === 'disabled'; }).length;
    var total = Core.HOTKEYS.length;
    var extras = [];
    if (conflicts > 0) {
      extras.push('冲突 ' + conflicts);
    }
    if (disabled > 0) {
      extras.push('已禁用 ' + disabled);
    }
    var ownerText = state.isOwner ? '本页承载' : '由侧栏承载';
    summary.textContent = '已注册 ' + registered + '/' + total + (extras.length ? ' · ' + extras.join(' · ') : '') + ' · ' + ownerText;
    summary.className = 'pill ' + (conflicts > 0 ? 'pill-error' : registered === total ? 'pill-ok' : registered > 0 ? 'pill-warn' : 'pill-muted');
  }

  function triggerNoteForSurface() {
    var node = byId('hotkey-role-note');
    if (!node) {
      return;
    }
    if (!state.hostReady) {
      node.textContent = '未连接宿主：无法注册或读取热键。';
      return;
    }
    if (state.isOwner) {
      node.textContent =
        '热键由单实例侧栏面板（' + surfaceLabel() + '）承载：页面加载时自动调用 host.hotkey.register 注册 manifest 声明的两个热键并登记 handler，并接收 hotkey.trigger 推送。' +
        '独立窗口可多开，只展示状态、不重复注册 / 响应，避免同一触发被执行多次。';
    } else {
      node.textContent =
        '当前是独立窗口（' + surfaceLabel() + '）：本窗口不注册热键 handler，只展示共享状态；热键由单实例侧栏面板（sidebar:default）承载，避免多开窗口重复响应同一触发。若热键尚未注册，请点击「打开侧栏并启用热键」。';
    }
  }

  function applySurfaceUi() {
    var owner = state.isOwner;
    var register = byId('btn-hotkey-register');
    var openSidebar = byId('btn-open-sidebar');
    var openWindow = byId('btn-open-window');
    var openWindowLabel = byId('btn-open-window-label');
    if (register) {
      register.hidden = !owner;
    }
    if (openSidebar) {
      openSidebar.hidden = owner ? true : !state.hostReady || !capabilityAvailable('surface');
      openSidebar.hidden = owner;
    }
    if (openWindow) {
      openWindow.hidden = false;
    }
    if (openWindowLabel) {
      openWindowLabel.textContent = owner ? '打开独立窗口' : '多开一个独立窗口';
    }
    triggerNoteForSurface();
  }

  function renderTriggerLog() {
    var list = byId('hotkey-trigger-log');
    if (!list) {
      return;
    }
    clear(list);
    state.triggerEntries.forEach(function (entry) {
      var item = el('li', 'trigger-item');
      item.setAttribute('data-hotkey-id', entry.id);
      item.setAttribute('data-tone', entry.tone || 'info');
      item.appendChild(el('span', 'trigger-time', Core.formatClock(entry.time)));
      item.appendChild(el('span', 'trigger-id', entry.id));
      item.appendChild(el('span', 'trigger-chord', entry.chord || ''));
      var outcome = el('span', 'trigger-outcome', entry.outcome || '');
      outcome.setAttribute('data-tone', entry.tone || 'info');
      item.appendChild(outcome);
      list.appendChild(item);
    });
    var empty = byId('hotkey-trigger-empty');
    if (empty) {
      empty.hidden = state.triggerEntries.length > 0;
    }
  }

  function pushTriggerEntry(decl, chord) {
    var entry = {
      id: decl.id,
      chord: chord || decl.default || '',
      time: Date.now(),
      tone: 'info',
      outcome: '处理中…'
    };
    state.triggerEntries.unshift(entry);
    if (state.triggerEntries.length > TRIGGER_MAX) {
      state.triggerEntries.length = TRIGGER_MAX;
    }
    renderTriggerLog();
    return entry;
  }

  function finishTriggerEntry(entry, tone, text) {
    entry.tone = tone;
    entry.outcome = text;
    renderTriggerLog();
  }

  async function refreshHotkeys() {
    var outcome = await Core.listHotkeys(state.host);
    if (outcome.ok) {
      state.hotkeyViews = outcome.data.views;
      renderHotkeyRows(state.hotkeyViews);
      updateHotkeySummary();
    }
    return outcome;
  }

  /** 注册全部声明热键（仅单实例侧栏调用）。handler 由 Core 传入 register（脚本本地登记）。 */
  async function registerHotkeys() {
    var summary = await Core.registerAllHotkeys(state.host, function (decl) {
      return makeHotkeyHandler(decl);
    });
    var errors = summary.results.filter(function (item) { return item.kind === 'error'; });
    var warns = summary.results.filter(function (item) { return item.kind === 'warn'; });
    errors.forEach(function (item) { addLog('hotkey', item); });
    warns.forEach(function (item) { addLog('hotkey', item); });
    // 先刷新列表（hotkey.list）再渲染结果：保证结果框出现时，行状态 / 汇总已与宿主一致。
    var listOutcome = await refreshHotkeys();
    if (errors.length > 0) {
      renderResult(byId('hotkey-result'), errors[0]);
      logEvent('warn', 'hotkey register failed', { capability: 'hotkey.global', result: 'error', reason: errors[0].reason || null });
    } else if (warns.length > 0) {
      renderResult(byId('hotkey-result'), {
        ok: true,
        kind: 'warn',
        title: '热键已注册，但 ' + warns.length + ' 个已被用户禁用（未生效）',
        detail: warns.map(function (item) { return item.detail; }).join('；'),
        hint: '被用户禁用的热键不会注册到系统也不会触发；可在宿主设置页重新启用或改绑后点「注册 / 重试热键」。',
        reason: 'USER_DISABLED'
      });
      addLog('hotkey', { kind: 'warn', title: '部分热键已被用户禁用', reason: 'USER_DISABLED' });
      logEvent('info', 'hotkey register partial', { capability: 'hotkey.global', result: 'warn', disabled: warns.length });
    } else {
      var bindings = summary.results.map(function (item) {
        var view = item.data && item.data.view ? item.data.view : {};
        return (view.id || item.hotkeyId) + ' → ' + (view.binding || '—');
      });
      var okOutcome = {
        ok: true,
        kind: 'ok',
        title: '热键已注册 ' + summary.okCount + '/' + Core.HOTKEYS.length,
        detail: bindings.join('；') + ' · 由 ' + surfaceLabel() + ' 承载',
        hint: '按默认键（或宿主设置中改绑后的键）即可触发。隐藏侧栏 / 关闭窗口后 handler 仍在，热键继续有效；插件停用 / 卸载 / 更新时由宿主释放热键。',
        data: { okCount: summary.okCount }
      };
      renderResult(byId('hotkey-result'), okOutcome);
      addLog('hotkey', okOutcome);
      logEvent('info', 'hotkey registered', { capability: 'hotkey.global', result: 'ok', count: summary.okCount });
    }
    if (!listOutcome.ok) {
      addLog('hotkey', listOutcome);
      renderResult(byId('hotkey-result'), listOutcome);
    }
    return summary;
  }

  function onHotkeyRegister(button) {
    return runAction(button, async function () {
      await registerHotkeys();
    });
  }

  function onHotkeyRefresh(button) {
    return runAction(button, async function () {
      var outcome = await refreshHotkeys();
      if (outcome.ok) {
        var rows = hotkeyRows();
        var registered = rows.filter(function (row) { return row.state === 'registered'; }).length;
        var conflicts = rows.filter(function (row) { return row.state === 'conflict'; }).length;
        var disabled = rows.filter(function (row) { return row.state === 'disabled'; }).length;
        var refreshOutcome = {
          ok: true,
          kind: conflicts > 0 ? 'warn' : 'ok',
          title: '热键列表已刷新',
          detail: '已注册 ' + registered + '/' + Core.HOTKEYS.length + ' · 冲突 ' + conflicts + ' · 已禁用 ' + disabled + ' · 仅本插件条目',
          hint: conflicts > 0 ? '存在冲突条目：可在宿主设置页改绑 / 禁用，或关闭占用程序后点「注册 / 重试热键」。' : null
        };
        renderResult(byId('hotkey-result'), refreshOutcome);
        addLog('hotkey', refreshOutcome);
      } else {
        renderResult(byId('hotkey-result'), outcome);
        addLog('hotkey', outcome);
      }
      logEvent(outcome.ok ? 'info' : 'warn', 'hotkey list ' + (outcome.ok ? 'refreshed' : 'failed'), {
        capability: 'hotkey.list',
        result: outcome.kind
      });
    });
  }

  async function onOpenWindow(button) {
    await runAction(button, async function () {
      var outcome = await Core.openSurface(state.host, { type: 'window', id: 'main' });
      renderResult(byId('surface-result'), outcome);
      addLog('surface', outcome);
      logEvent(outcome.ok ? 'info' : 'warn', 'surface open window ' + (outcome.ok ? 'ok' : 'failed'), {
        capability: 'surface.open',
        kind: 'window',
        result: outcome.kind
      });
    });
  }

  async function waitForHotkeys(maxAttempts) {
    for (var attempt = 0; attempt < maxAttempts; attempt += 1) {
      var outcome = await refreshHotkeys();
      if (outcome.ok) {
        var rows = hotkeyRows();
        if (rows.some(function (row) { return row.state === 'registered'; })) {
          return true;
        }
      }
      await sleep(280);
    }
    return false;
  }

  async function onOpenSidebar(button) {
    await runAction(button, async function () {
      var outcome = await Core.openSurface(state.host, { type: 'sidebar', id: 'main' });
      renderResult(byId('surface-result'), outcome);
      addLog('surface', outcome);
      logEvent(outcome.ok ? 'info' : 'warn', 'surface open sidebar ' + (outcome.ok ? 'ok' : 'failed'), {
        capability: 'surface.open',
        kind: 'sidebar',
        result: outcome.kind
      });
      if (!outcome.ok) {
        return;
      }
      var ready = await waitForHotkeys(10);
      if (ready) {
        var okOutcome = {
          ok: true,
          kind: 'ok',
          title: '侧栏已打开，热键已启用',
          detail: '热键由侧栏（sidebar:default）承载；本窗口只展示状态。已注册 ' + hotkeyRows().filter(function (row) { return row.state === 'registered'; }).length + '/' + Core.HOTKEYS.length,
          hint: '按 Ctrl+Shift+F10 / Ctrl+Shift+F9（或宿主设置中改绑后的键）即可触发；结果会显示在侧栏的操作日志里。'
        };
        renderResult(byId('hotkey-result'), okOutcome);
        addLog('hotkey', okOutcome);
      } else {
        var pending = {
          ok: false,
          kind: 'warn',
          title: '侧栏已打开，但尚未读取到已注册热键',
          detail: 'host.hotkey.list() 仍为空；侧栏页面可能还在加载，或热键被冲突 / 用户禁用。',
          hint: '稍候点击「刷新状态」；若仍为空，请查看侧栏面板中的热键状态。',
          reason: 'HOTKEY_NOT_REGISTERED_YET'
        };
        renderResult(byId('hotkey-result'), pending);
        addLog('hotkey', pending);
      }
    });
  }

  // 热键触发回调（由宿主在页面侧调用；payload={pluginId,hotkeyId,chord}）。
  async function handleHotkeyTrigger(decl, chord) {
    var entry = pushTriggerEntry(decl, chord);
    if (decl.id === 'notify-demo') {
      var outcome = await Core.sendNotify(state.host, {
        title: '全局热键已触发',
        body: '热键 notify-demo（' + chord + '）触发了这条演示通知。'
      });
      renderResult(byId('notify-result'), outcome);
      addLog('notify', outcome);
      var text;
      if (outcome.kind === 'ok') {
        text = '通知已发送（' + (outcome.data && outcome.data.id ? outcome.data.id : '无 id') + '）';
      } else if (outcome.kind === 'warn') {
        text = '通知被用户偏好跳过（' + (outcome.reason || '?') + '）';
      } else {
        text = '通知发送失败：' + outcome.title;
      }
      finishTriggerEntry(entry, outcome.kind === 'ok' ? 'ok' : outcome.kind === 'warn' ? 'warn' : 'error', text);
      logEvent(outcome.kind === 'error' ? 'warn' : 'info', 'hotkey notify-demo triggered', {
        capability: 'hotkey.global',
        hotkeyId: 'notify-demo',
        result: outcome.kind,
        reason: outcome.reason || null
      });
      return;
    }
    if (decl.id === 'toggle-play') {
      if (state.audio && state.audio.status === 'playing') {
        var stopOutcome = await Core.stopAudio(state.host);
        await applyStopOutcome(stopOutcome);
        var stopText;
        if (!stopOutcome.ok) {
          stopText = '停止失败：' + stopOutcome.title;
        } else if (stopOutcome.data && stopOutcome.data.stopped) {
          stopText = '已停止播放（' + (stopOutcome.data.id || '当前实例') + '）';
        } else {
          stopText = '当前没有活动播放（stopped=false，可能已自然结束）';
        }
        finishTriggerEntry(entry, stopOutcome.kind === 'error' ? 'error' : 'ok', stopText);
        logEvent(stopOutcome.ok ? 'info' : 'warn', 'hotkey toggle-play triggered', {
          capability: 'hotkey.global',
          hotkeyId: 'toggle-play',
          action: 'stop',
          result: stopOutcome.kind
        });
      } else {
        var asset = Core.AUDIO_ASSETS[state.prefs.sound] || Core.AUDIO_ASSETS.chime;
        var playOutcome = await Core.playAudio(state.host, {
          source: 'plugin-asset',
          path: asset.path,
          assetKey: asset.key,
          label: asset.label,
          durationMs: asset.durationMs
        });
        await applyPlayOutcome(playOutcome);
        finishTriggerEntry(
          entry,
          playOutcome.ok ? 'ok' : 'error',
          playOutcome.ok ? '已开始播放 ' + asset.key + '（' + (playOutcome.data && playOutcome.data.id ? playOutcome.data.id : '无 id') + '）' : '播放失败：' + playOutcome.title
        );
        logEvent(playOutcome.ok ? 'info' : 'warn', 'hotkey toggle-play triggered', {
          capability: 'hotkey.global',
          hotkeyId: 'toggle-play',
          action: 'play',
          result: playOutcome.kind
        });
      }
    }
  }

  function makeHotkeyHandler(decl) {
    return function (payload) {
      var chord = payload && typeof payload.chord === 'string' ? payload.chord : decl.default;
      handleHotkeyTrigger(decl, chord).catch(function (error) {
        var norm = Core.normalizeError(error);
        showAlert('error', '处理热键触发时出现异常（已捕获）', norm.code + ' · ' + Core.truncateText(norm.message || String(error), 160).text, false, 'general');
      });
    };
  }

  // ── KV 变更推送（其他 surface 的偏好 / 音频状态） ───────────────────────────
  function onKvChange(payload) {
    if (!payload || typeof payload.key !== 'string') {
      return;
    }
    var deleted = payload.kind === 'deleted' || payload.newValue === undefined;
    if (payload.key === Core.PREFS_KV_KEY) {
      state.prefs = Core.sanitizePrefs(deleted ? null : payload.newValue);
      applyTheme();
      var themeSelect = byId('theme-select');
      if (themeSelect) {
        themeSelect.value = state.prefs.theme;
      }
      var soundSelect = byId('audio-asset');
      if (soundSelect) {
        soundSelect.value = state.prefs.sound;
      }
      renderAssetMeta();
      return;
    }
    if (payload.key === Core.AUDIO_KV_KEY) {
      if (deleted || payload.newValue === null) {
        applyAudioState(Core.idleAudioState());
        return;
      }
      var shared = Core.sanitizeAudioShared(payload.newValue, Date.now());
      applyAudioState(shared || Core.idleAudioState());
    }
  }

  async function subscribeKv() {
    if (!state.host || !capabilityAvailable('kv') || state.kvSubscribed) {
      return;
    }
    try {
      await state.host.kv.onChange(onKvChange);
      state.kvSubscribed = true;
    } catch (error) {
      var norm = Core.normalizeError(error);
      logEvent('warn', 'kv subscribe failed', { capability: 'kv.onChange', code: norm.code });
    }
  }

  // ── 宿主缺失 / 不完整 / 窗口信息 ────────────────────────────────────────────
  function hostMissingOutcome(what) {
    return {
      kind: 'info',
      title: '未连接宿主：' + what + '不可用',
      detail: 'window.ybbubbleHost 未注入（浏览器静态预览，或宿主尚未就绪）',
      hint: '请在 YBBubble 桌面客户端中打开本插件（侧栏「能力演示」或独立窗口「系统能力演示」）；本页未发起任何调用，也未伪造成功。'
    };
  }

  function windowHotkeyInfoOutcome() {
    return {
      ok: true,
      kind: 'info',
      title: '本窗口不注册热键（避免多开重复触发）',
      detail: '热键由单实例侧栏面板（sidebar:default）承载并接收 hotkey.trigger；独立窗口只展示共享状态。',
      hint: '若热键尚未注册，请点击「打开侧栏并启用热键」；多开窗口不会重复响应同一触发。'
    };
  }

  // ── 宿主刷新 / 启动 ─────────────────────────────────────────────────────────
  async function refreshHost() {
    hideAlert();
    var detect = Core.detectHost(window);
    state.detect = detect;
    state.host = detect.host;
    state.hostReady = detect.status === 'ready';
    state.context = null;
    state.isOwner = false;
    state.hotkeyViews = [];
    state.triggerEntries = [];
    state.kvSubscribed = false;
    state.notifyOverLimit = false;

    var app = byId('app');
    var badge = byId('surface-badge');
    var contextNode = byId('host-context');

    if (detect.status === 'missing') {
      applyTheme();
      setStatus('warn', '未连接宿主 · 当前为静态预览');
      badge.textContent = 'surface —';
      contextNode.textContent = '宿主上下文：未连接宿主（静态预览，无能力调用）';
      app.setAttribute('data-surface', 'unknown');
      showAlert(
        'warn',
        '未检测到插件宿主（window.ybbubbleHost）',
        '当前为浏览器静态预览：5 项系统能力不可用，仅展示界面与说明。请在 YBBubble 桌面客户端中打开本插件（侧栏「能力演示」或独立窗口「系统能力演示」）；若在客户端中仍看到此提示，请确认插件已启用并重新打开。',
        true,
        'missing'
      );
      renderDeclaredHotkeys();
      renderTriggerLog();
      renderResult(byId('notify-result'), hostMissingOutcome('通知'));
      renderResult(byId('hotkey-result'), hostMissingOutcome('全局热键'));
      renderResult(byId('surface-result'), hostMissingOutcome('窗口控制'));
      renderResult(byId('external-result'), hostMissingOutcome('打开外链'));
      renderResult(byId('pick-result'), hostMissingOutcome('文件选择'));
      renderResult(byId('fs-result'), hostMissingOutcome('专属目录读写'));
      renderResult(byId('audio-result'), hostMissingOutcome('音频播放'));
      renderHotkeyRows([]);
      byId('hotkey-summary').textContent = '未连接宿主';
      byId('hotkey-summary').className = 'pill pill-muted';
      byId('hotkey-role-note').textContent = '未连接宿主：无法注册或读取热键。';
      var audioPill = byId('audio-state-pill');
      audioPill.className = 'pill pill-muted';
      audioPill.textContent = '未播放';
      byId('audio-state-text').textContent = '未连接宿主：当前没有可播放的音频。';
      clearFsOutput();
      renderPickedFiles([]);
      clearAudioTimer();
      state.audio = Core.idleAudioState();
      updateCapOverview();
      syncButtons();
      return;
    }

    updateCapOverview();
    applySurfaceUi();

    if (detect.status === 'incomplete') {
      showAlert(
        'warn',
        '宿主能力不完整：部分方法缺失',
        '缺少：' + detect.missing.join('、') + '。对应按钮已禁用；其余已提供的能力仍可使用。请更新 YBBubble 客户端。',
        false,
        'incomplete'
      );
    }

    setStatus('busy', '宿主已连接 · 正在读取上下文与偏好…');

    // 1) 上下文（surface / instanceId）→ 决定热键由谁承载
    if (capabilityAvailable('getContext')) {
      try {
        var ctx = await state.host.getContext();
        if (ctx && typeof ctx === 'object') {
          state.context = {
            pluginId: typeof ctx.pluginId === 'string' ? ctx.pluginId : Core.PLUGIN_ID,
            version: typeof ctx.version === 'string' ? ctx.version : Core.PLUGIN_VERSION,
            surface: typeof ctx.surface === 'string' ? ctx.surface : '',
            instanceId: typeof ctx.instanceId === 'string' ? ctx.instanceId : ''
          };
        }
      } catch (error) {
        logEvent('warn', 'getContext failed', { capability: 'getContext', code: Core.normalizeError(error).code });
      }
    }
    var surfaceKind = state.context && state.context.surface ? state.context.surface : '';
    state.isOwner = surfaceKind ? surfaceKind === 'sidebar' : true;
    app.setAttribute('data-surface', surfaceKind || 'unknown');
    badge.textContent = state.context ? surfaceLabel() : 'surface …';
    badge.className = 'pill ' + (state.isOwner ? 'pill-info' : 'pill-muted');
    contextNode.textContent = state.context
      ? '宿主上下文：' + state.context.pluginId + ' v' + state.context.version + ' · ' + surfaceLabel() + '（' + (state.isOwner ? '侧栏承载热键' : '独立窗口，多开不重复响应热键') + '）'
      : '宿主上下文：已连接（getContext 未返回，按侧栏承载处理）';
    applySurfaceUi();

    // 2) 偏好 + 音频状态（KV，可失败降级）
    await loadPrefs();
    await readAudioShared();

    // 3) KV 推送订阅（偏好 / 共享音频状态）
    await subscribeKv();

    // 4) 热键：仅单实例侧栏注册；独立窗口只读列表
    renderHotkeyRows([]);
    updateHotkeySummary();
    if (state.isOwner) {
      await registerHotkeys();
    } else {
      var listOutcome = await refreshHotkeys();
      renderResult(byId('hotkey-result'), windowHotkeyInfoOutcome());
      if (!listOutcome.ok) {
        addLog('hotkey', listOutcome);
      }
      updateHotkeySummary();
    }

    if (detect.status === 'ready') {
      setStatus('ok', '宿主已连接 · 5 项能力就绪 · 全部经 window.ybbubbleHost');
    } else {
      setStatus('warn', '宿主已连接 · 部分能力不可用（' + detect.missing.join(' / ') + '）');
    }
    syncButtons();
  }

  function updateCapOverview() {
    var detect = state.detect || Core.detectHost(window);
    var caps = detect.capabilities || {};
    var nodes = document.querySelectorAll('[data-cap-state]');
    for (var index = 0; index < nodes.length; index += 1) {
      var node = nodes[index];
      var cap = node.getAttribute('data-cap-state');
      var ok = detect.status !== 'missing' && !!caps[cap];
      node.textContent = ok ? '已声明' : detect.status === 'missing' ? '宿主不可用' : '宿主未提供';
      node.classList.toggle('is-unavailable', !ok);
    }
  }

  // ── 事件绑定 / 启动 ─────────────────────────────────────────────────────────
  function bindEvents() {
    byId('theme-select').addEventListener('change', onThemeChange);
    byId('btn-recheck-host').addEventListener('click', function () {
      refreshHost();
    });
    byId('btn-alert-recheck').addEventListener('click', function () {
      refreshHost();
    });

    var chips = document.querySelectorAll('.cap-chip');
    for (var c = 0; c < chips.length; c += 1) {
      chips[c].addEventListener('click', function (event) {
        var targetId = event.currentTarget.getAttribute('data-target');
        var target = byId(targetId);
        if (!target) {
          return;
        }
        if (typeof target.scrollIntoView === 'function') {
          target.scrollIntoView({ block: 'start' });
        }
        target.classList.remove('is-flash');
        /* 重新触发高亮动画 */
        void target.offsetWidth;
        target.classList.add('is-flash');
        setTimeout(function () {
          target.classList.remove('is-flash');
        }, 1200);
      });
    }

    byId('notify-title-input').addEventListener('input', updateNotifyValidationUi);
    byId('notify-body-input').addEventListener('input', updateNotifyValidationUi);
    byId('btn-notify-example').addEventListener('click', fillNotifyExample);
    byId('btn-notify-send').addEventListener('click', function (event) {
      onNotifySend(event.currentTarget);
    });

    byId('btn-hotkey-register').addEventListener('click', function (event) {
      onHotkeyRegister(event.currentTarget);
    });
    byId('btn-hotkey-refresh').addEventListener('click', function (event) {
      onHotkeyRefresh(event.currentTarget);
    });
    byId('btn-open-window').addEventListener('click', function (event) {
      onOpenWindow(event.currentTarget);
    });
    byId('btn-open-sidebar').addEventListener('click', function (event) {
      onOpenSidebar(event.currentTarget);
    });

    byId('btn-external-open').addEventListener('click', function (event) {
      onExternalOpen(event.currentTarget, byId('external-url').value);
    });
    byId('external-url').addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        var button = byId('btn-external-open');
        if (!button.disabled) {
          onExternalOpen(button, byId('external-url').value);
        }
      }
    });
    var examples = document.querySelectorAll('.example-link');
    for (var e = 0; e < examples.length; e += 1) {
      examples[e].addEventListener('click', function (event) {
        var button = event.currentTarget;
        var url = button.getAttribute('data-url') || '';
        byId('external-url').value = url;
        onExternalOpen(button, url);
      });
    }

    byId('btn-pick-files').addEventListener('click', function (event) {
      onPickFiles(event.currentTarget);
    });

    byId('btn-fs-write').addEventListener('click', function (event) {
      onFsWrite(event.currentTarget);
    });
    byId('btn-fs-read').addEventListener('click', function (event) {
      onFsRead(event.currentTarget);
    });
    byId('btn-fs-delete').addEventListener('click', function (event) {
      onFsDelete(event.currentTarget);
    });
    byId('btn-fs-mkdir').addEventListener('click', function (event) {
      onFsMkdir(event.currentTarget);
    });
    byId('btn-fs-list').addEventListener('click', function (event) {
      onFsList(event.currentTarget);
    });

    byId('btn-audio-play').addEventListener('click', function (event) {
      onAudioPlay(event.currentTarget);
    });
    byId('btn-audio-stop').addEventListener('click', function (event) {
      onAudioStop(event.currentTarget);
    });
    byId('btn-audio-data-demo').addEventListener('click', function (event) {
      onAudioDataDemo(event.currentTarget);
    });
    byId('audio-asset').addEventListener('change', onSoundChange);

    byId('btn-log-clear').addEventListener('click', function () {
      state.logEntries = [];
      renderLog();
    });

    if (mediaQuery) {
      var onMedia = function () {
        if (state.prefs.theme === 'auto') {
          applyTheme();
        }
      };
      if (typeof mediaQuery.addEventListener === 'function') {
        mediaQuery.addEventListener('change', onMedia);
      } else if (typeof mediaQuery.addListener === 'function') {
        mediaQuery.addListener(onMedia);
      }
    }

    window.addEventListener('focus', function () {
      if (state.hostReady && !state.isOwner) {
        refreshHotkeys();
      }
    });

    window.addEventListener('error', function (event) {
      var message = event && event.message ? String(event.message) : '未知脚本错误';
      showAlert('error', '页面脚本异常（已捕获）', Core.truncateText(message, 160).text + '；若功能不可用请重新打开插件。', false, 'general');
    });
  }

  async function boot() {
    if (state.booted) {
      return;
    }
    state.booted = true;
    hydrateIcons();
    renderDeclaredHotkeys();
    populateAudioSelect();
    bindEvents();
    applyTheme();
    updateNotifyValidationUi();
    renderTriggerLog();
    renderLog();
    renderAudioState();
    renderHotkeyRows([]);
    await refreshHost();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      boot();
    });
  } else {
    boot();
  }
})();
