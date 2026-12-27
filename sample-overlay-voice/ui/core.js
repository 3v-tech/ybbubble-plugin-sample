/*
 * sample-overlay-voice · core.js
 * ---------------------------------------------------------------------------
 * 纯逻辑层（无 DOM、无网络、无动态代码执行）：
 *   - 宿主探测 / 错误归一化 / 日志；
 *   - 本地事件上下文与四个约定 topic 的状态归约（voice.connection/channel/members +
 *     client.lifecycle）；展示模型派生（状态/频道/成员/空态/错误态/通知决策）；
 *   - KV 显示偏好（校验、回退、保存、kv.onChange 归一化）；
 *   - notify.send（断开提醒 / 测试通知）与 hotkey.register（toggle-compact）封装；
 *   - 展示辅助（成员徽标、头像配色、时间、主题）。
 * 浏览器中挂到 window.SampleOverlayVoiceCore；也支持 CommonJS 加载。
 *
 * 宿主桥接口（以实际代码为准）：
 *   - 桥：window.ybbubbleHost（由客户端注入）
 *       getContext() -> {pluginId, version, surface, instanceId}
 *       events.getContext() -> {voice:{...}, client:{loggedIn, lastLifecycleEvent}}
 *       events.subscribe(topics, handler) -> {topics}; 推送 handler(payload, {topic})
 *       kv.get(key) -> value|null；kv.set(key, value) -> null；
 *       kv.onChange(cb) -> null；推送 {key, oldValue?, newValue?, kind}
 *       notify.send({title, body}) -> {id, skipped:false} | {skipped:true, reason}
 *       hotkey.register({id, default?, purpose?, handler}) -> HotkeyBindingView；
 *       热键触发时宿主推送 hotkey.trigger，由本地 handler(payload) 处理。
 *   - 事件 payload（camelCase）：
 *       voice.connection.changed {connected, serverName?}
 *       voice.channel.changed    {channelId, channelName}
 *       voice.members.changed    {channelId, channelMemberCount, onlineMemberCount, members:[{userId,displayName,isSelf,selfMute,selfDeaf,serverMute,serverDeaf}]}
 *       client.lifecycle         {event: login|logout|account_switch|session_replaced|session_revoked|forced_offline|disconnect}
 *   - 本样例不调用 platform.* / fs.* / audio.* / openExternal / dialog.*；不读 localStorage。
 *     仅用 getContext、events.*、kv.*、notify.send、hotkey.register/unregister、log。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SampleOverlayVoiceCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // ── 常量 ────────────────────────────────────────────────────────────────
  var PREF_KEY = 'prefs.v1';
  var EVENT_TOPICS = Object.freeze([
    'voice.connection.changed',
    'voice.channel.changed',
    'voice.members.changed',
    'client.lifecycle'
  ]);
  var HOTKEY_ID = 'toggle-compact';
  var HOTKEY_DEFAULT = 'Ctrl+Alt+Shift+H';
  var HOTKEY_PURPOSE = '切换语音 HUD 紧凑/展开视图（写入共享 KV，多开 HUD 同步生效）';
  var THEMES = Object.freeze(['auto', 'light', 'dark']);
  var PREFS_LIMITS = Object.freeze({
    maxMembers: Object.freeze({ min: 3, max: 20, defaultValue: 6 }),
    opacityPercent: Object.freeze({ min: 60, max: 100, defaultValue: 90 })
  });
  var REQUIRED_HOST_METHODS = Object.freeze([
    'getContext',
    'events.getContext',
    'events.subscribe',
    'kv.get',
    'kv.set'
  ]);
  var OPTIONAL_HOST_METHODS = Object.freeze([
    'events.unsubscribe',
    'kv.onChange',
    'notify.send',
    'hotkey.register',
    'hotkey.unregister',
    'log'
  ]);
  var NOTIFY_LIMITS = Object.freeze({ title: 100, body: 500 });
  var NOTIFY_SKIP_LABELS = Object.freeze({
    MASTER_DISABLED: '通知总开关已关闭',
    DND: '勿扰模式开启中',
    PLUGIN_DISABLED: '该插件的通知已关闭'
  });

  // client.lifecycle 事件语义：是否清空语音显示、loggedIn 迁移、展示文案。
  var LIFECYCLE = Object.freeze({
    login: {
      text: '已登录，等待语音状态',
      tone: 'info',
      loggedIn: true,
      clearsVoice: false
    },
    account_switch: {
      text: '已切换账号，语音显示已清理',
      tone: 'info',
      loggedIn: true,
      clearsVoice: true
    },
    logout: {
      text: '已登出，语音显示已清理',
      tone: 'dim',
      loggedIn: false,
      clearsVoice: true
    },
    session_replaced: {
      text: '会话已在别处登录，语音显示已清理',
      tone: 'warn',
      loggedIn: false,
      clearsVoice: true
    },
    session_revoked: {
      text: '会话已失效，语音显示已清理',
      tone: 'warn',
      loggedIn: false,
      clearsVoice: true
    },
    forced_offline: {
      text: '已被强制下线，语音显示已清理',
      tone: 'warn',
      loggedIn: false,
      clearsVoice: true
    },
    disconnect: {
      text: '语音连接已断开，等待自动重连',
      tone: 'warn',
      loggedIn: null,
      clearsVoice: true
    }
  });

  // ── 基础工具 ────────────────────────────────────────────────────────────
  function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function hasOwn(object, key) {
    return Object.prototype.hasOwnProperty.call(object, key);
  }

  function isNonNegInt(value) {
    return typeof value === 'number' && isFinite(value) && Math.floor(value) === value && value >= 0;
  }

  function isIntInRange(value, min, max) {
    return typeof value === 'number' && isFinite(value) && Math.floor(value) === value && value >= min && value <= max;
  }

  function nonEmptyString(value) {
    if (typeof value !== 'string') {
      return null;
    }
    var trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
  }

  function clone(value) {
    if (value === undefined) {
      return undefined;
    }
    return JSON.parse(JSON.stringify(value));
  }

  function clipText(text, max) {
    var value = typeof text === 'string' ? text : '';
    var chars = Array.from(value);
    if (chars.length <= max) {
      return value;
    }
    if (max <= 1) {
      return chars.slice(0, Math.max(0, max)).join('');
    }
    return chars.slice(0, max - 1).join('') + '…';
  }

  function pad2(value) {
    return value < 10 ? '0' + value : String(value);
  }

  function formatClock(timestampMs) {
    if (typeof timestampMs !== 'number' || !isFinite(timestampMs)) {
      return '--:--:--';
    }
    var date = new Date(timestampMs);
    return pad2(date.getHours()) + ':' + pad2(date.getMinutes()) + ':' + pad2(date.getSeconds());
  }

  // ── 宿主探测 / 日志 ────────────────────────────────────────────────────
  function getPath(object, path) {
    var parts = String(path).split('.');
    var current = object;
    for (var index = 0; index < parts.length; index += 1) {
      if (current === null || current === undefined || typeof current !== 'object') {
        return undefined;
      }
      current = current[parts[index]];
    }
    return current;
  }

  function hasMethod(host, path) {
    return !!host && typeof getPath(host, path) === 'function';
  }

  /**
   * 探测 window.ybbubbleHost。返回：
   *   { available, incomplete, hasHost, host, missing, optionalMissing }
   * - 无宿主（浏览器静态预览）：available=false, incomplete=false, missing=全部必需方法；
   * - 宿主存在但缺必需方法：available=false, incomplete=true, missing=[缺失方法]；
   * - 仅缺可选方法（kv.onChange / notify.send / hotkey.* / log / events.unsubscribe）：仍 available，
   *   由 UI 按能力降级（不阻塞核心 HUD）。
   */
  function detectHost(win) {
    var target = win || (typeof window !== 'undefined' ? window : null);
    var host = target && target.ybbubbleHost ? target.ybbubbleHost : null;
    var missing = [];
    var optionalMissing = [];
    if (!host || typeof host !== 'object') {
      return {
        available: false,
        incomplete: false,
        hasHost: false,
        host: null,
        missing: REQUIRED_HOST_METHODS.slice(),
        optionalMissing: []
      };
    }
    REQUIRED_HOST_METHODS.forEach(function (path) {
      if (!hasMethod(host, path)) {
        missing.push(path);
      }
    });
    OPTIONAL_HOST_METHODS.forEach(function (path) {
      if (!hasMethod(host, path)) {
        optionalMissing.push(path);
      }
    });
    var available = missing.length === 0;
    return {
      available: available,
      incomplete: !available,
      hasHost: true,
      host: available ? host : null,
      missing: missing,
      optionalMissing: optionalMissing
    };
  }

  function safeLog(host, level, message, fields) {
    if (!hasMethod(host, 'log')) {
      return Promise.resolve();
    }
    try {
      var pending = host.log(level, message, fields);
      if (pending && typeof pending.then === 'function') {
        return pending.then(function () {}, function () {});
      }
    } catch (ignored) {
      /* 日志失败不影响 UI */
    }
    return Promise.resolve();
  }

  function normalizeError(error, fallbackCode) {
    var fallback = fallbackCode || 'UNKNOWN';
    if (error && typeof error === 'object') {
      var code = typeof error.code === 'string' && error.code ? error.code : fallback;
      var message = typeof error.message === 'string' && error.message ? error.message : '操作失败';
      var reason = null;
      var details = error.details;
      if (typeof details === 'string' && details) {
        try {
          details = JSON.parse(details);
        } catch (ignored) {
          details = null;
        }
      }
      if (details && typeof details === 'object' && typeof details.reason === 'string') {
        reason = details.reason;
      }
      var retryAfter = null;
      if (typeof error.retryAfter === 'number' && isFinite(error.retryAfter)) {
        retryAfter = error.retryAfter;
      } else if (details && typeof details.retryAfter === 'number' && isFinite(details.retryAfter)) {
        retryAfter = details.retryAfter;
      }
      return {
        code: code,
        message: message,
        reason: reason,
        retryAfter: retryAfter,
        details: details && typeof details === 'object' ? details : null
      };
    }
    return {
      code: fallback,
      message: typeof error === 'string' && error ? error : '操作失败',
      reason: null,
      retryAfter: null,
      details: null
    };
  }

  /** 把错误对象/字符串转为单行中文文案（带错误码，便于排障）。 */
  function describeError(error, fallback) {
    if (!error) {
      return fallback || '操作失败';
    }
    if (typeof error === 'string') {
      return error;
    }
    var code = typeof error.code === 'string' ? error.code : '';
    var message = typeof error.message === 'string' && error.message ? error.message : (fallback || '操作失败');
    if (code && message.indexOf(code) === -1) {
      return message + '（' + code + '）';
    }
    return message;
  }

  // ── KV 偏好 ─────────────────────────────────────────────────────────────
  function defaultPrefs() {
    return {
      compact: false,
      maxMembers: PREFS_LIMITS.maxMembers.defaultValue,
      opacityPercent: PREFS_LIMITS.opacityPercent.defaultValue,
      theme: 'auto',
      notifyOnDisconnect: false
    };
  }

  function clonePrefs(prefs) {
    var source = isObject(prefs) ? prefs : {};
    var defaults = defaultPrefs();
    return {
      compact: source.compact === true,
      maxMembers: source.maxMembers === undefined ? defaults.maxMembers : source.maxMembers,
      opacityPercent: source.opacityPercent === undefined ? defaults.opacityPercent : source.opacityPercent,
      theme: source.theme === undefined ? defaults.theme : source.theme,
      notifyOnDisconnect: source.notifyOnDisconnect === true
    };
  }

  function prefsEqual(left, right) {
    if (!left || !right) {
      return false;
    }
    return left.compact === right.compact &&
      left.maxMembers === right.maxMembers &&
      left.opacityPercent === right.opacityPercent &&
      left.theme === right.theme &&
      left.notifyOnDisconnect === right.notifyOnDisconnect;
  }

  /**
   * 宽容读取：缺失/未知字段回退默认；越界整数夹到范围；类型非法回退并记入 issues。
   * 返回 { prefs, repaired, issues[] }。不修改入参。
   */
  function sanitizePrefs(raw) {
    var issues = [];
    var out = defaultPrefs();
    if (!isObject(raw)) {
      issues.push('设置值不是对象，已回退默认值');
      return { prefs: out, repaired: true, issues: issues };
    }
    if (hasOwn(raw, 'compact')) {
      if (typeof raw.compact === 'boolean') {
        out.compact = raw.compact;
      } else {
        issues.push('compact 类型非法，已使用默认值');
      }
    }
    if (hasOwn(raw, 'maxMembers')) {
      if (typeof raw.maxMembers === 'number' && isFinite(raw.maxMembers) && Math.floor(raw.maxMembers) === raw.maxMembers) {
        var maxMembers = Math.min(PREFS_LIMITS.maxMembers.max, Math.max(PREFS_LIMITS.maxMembers.min, raw.maxMembers));
        if (maxMembers !== raw.maxMembers) {
          issues.push('显示成员上限超出 3–20，已夹到 ' + maxMembers);
        }
        out.maxMembers = maxMembers;
      } else {
        issues.push('maxMembers 类型非法，已使用默认值');
      }
    }
    if (hasOwn(raw, 'opacityPercent')) {
      if (typeof raw.opacityPercent === 'number' && isFinite(raw.opacityPercent) && Math.floor(raw.opacityPercent) === raw.opacityPercent) {
        var opacity = Math.min(PREFS_LIMITS.opacityPercent.max, Math.max(PREFS_LIMITS.opacityPercent.min, raw.opacityPercent));
        if (opacity !== raw.opacityPercent) {
          issues.push('不透明度超出 60–100，已夹到 ' + opacity);
        }
        out.opacityPercent = opacity;
      } else {
        issues.push('opacityPercent 类型非法，已使用默认值');
      }
    }
    if (hasOwn(raw, 'theme')) {
      if (THEMES.indexOf(raw.theme) !== -1) {
        out.theme = raw.theme;
      } else {
        issues.push('theme 不在 auto/light/dark 中，已使用默认值');
      }
    }
    if (hasOwn(raw, 'notifyOnDisconnect')) {
      if (typeof raw.notifyOnDisconnect === 'boolean') {
        out.notifyOnDisconnect = raw.notifyOnDisconnect;
      } else {
        issues.push('notifyOnDisconnect 类型非法，已使用默认值');
      }
    }
    return { prefs: out, repaired: issues.length > 0, issues: issues };
  }

  /** 表单草稿（maxMembers 为输入框原始字符串；其余为布尔/数字）。 */
  function draftFromPrefs(prefs) {
    var p = sanitizePrefs(prefs).prefs;
    return {
      compact: p.compact,
      maxMembers: String(p.maxMembers),
      opacityPercent: p.opacityPercent,
      theme: p.theme,
      notifyOnDisconnect: p.notifyOnDisconnect
    };
  }

  /**
   * 严格校验表单草稿（保存前）。返回 { ok, prefs?, errors: {field: message} }。
   */
  function validatePrefsDraft(draft) {
    var errors = {};
    var source = isObject(draft) ? draft : {};
    var maxRaw = typeof source.maxMembers === 'string' ? source.maxMembers.trim() : String(source.maxMembers === undefined ? '' : source.maxMembers);
    var maxMembers = null;
    if (!/^\d+$/.test(maxRaw)) {
      errors.maxMembers = '显示成员上限需为 3–20 的整数';
    } else {
      maxMembers = parseInt(maxRaw, 10);
      if (maxMembers < PREFS_LIMITS.maxMembers.min || maxMembers > PREFS_LIMITS.maxMembers.max) {
        errors.maxMembers = '显示成员上限需为 3–20 的整数';
        maxMembers = null;
      }
    }
    var percent = source.opacityPercent;
    var opacityPercent = null;
    if (typeof percent !== 'number' || !isFinite(percent) || Math.floor(percent) !== percent ||
      percent < PREFS_LIMITS.opacityPercent.min || percent > PREFS_LIMITS.opacityPercent.max) {
      errors.opacityPercent = '不透明度需为 60–100 的整数（百分比）';
    } else {
      opacityPercent = percent;
    }
    if (THEMES.indexOf(source.theme) === -1) {
      errors.theme = '主题只能为 auto / light / dark';
    }
    if (typeof source.compact !== 'boolean') {
      errors.compact = '紧凑模式取值非法';
    }
    if (typeof source.notifyOnDisconnect !== 'boolean') {
      errors.notifyOnDisconnect = '断开通知取值非法';
    }
    if (Object.keys(errors).length > 0) {
      return { ok: false, prefs: null, errors: errors };
    }
    return {
      ok: true,
      errors: {},
      prefs: {
        compact: source.compact,
        maxMembers: maxMembers,
        opacityPercent: opacityPercent,
        theme: source.theme,
        notifyOnDisconnect: source.notifyOnDisconnect
      }
    };
  }

  function isDraftDirty(draft, savedPrefs) {
    var checked = validatePrefsDraft(draft);
    if (!checked.ok) {
      return true;
    }
    return !prefsEqual(checked.prefs, sanitizePrefs(savedPrefs).prefs);
  }

  function resolveTheme(theme, prefersLight) {
    if (theme === 'light') {
      return 'light';
    }
    if (theme === 'dark') {
      return 'dark';
    }
    return prefersLight ? 'light' : 'dark';
  }

  /**
   * 读取 KV 偏好。永不 reject：
   *   { ok:true, prefs, repaired, issues, missing } | { ok:false, prefs:默认值, error }
   */
  function loadPrefs(host) {
    if (!hasMethod(host, 'kv.get')) {
      return Promise.resolve({
        ok: false,
        prefs: defaultPrefs(),
        repaired: false,
        issues: [],
        error: normalizeError({ code: 'HOST_UNAVAILABLE', message: '当前宿主未提供 kv.get' }, 'KV_READ_FAILED')
      });
    }
    return Promise.resolve()
      .then(function () { return host.kv.get(PREF_KEY); })
      .then(function (raw) {
        if (raw === null || raw === undefined) {
          return { ok: true, prefs: defaultPrefs(), repaired: false, issues: [], missing: true };
        }
        var sanitized = sanitizePrefs(raw);
        return { ok: true, prefs: sanitized.prefs, repaired: sanitized.repaired, issues: sanitized.issues, missing: false };
      }, function (error) {
        return { ok: false, prefs: defaultPrefs(), repaired: false, issues: [], error: normalizeError(error, 'KV_READ_FAILED') };
      });
  }

  /** 保存偏好；先 sanitize 再写；永不 reject。 */
  function savePrefs(host, prefs) {
    var clean = sanitizePrefs(prefs).prefs;
    if (!hasMethod(host, 'kv.set')) {
      return Promise.resolve({
        ok: false,
        prefs: clean,
        error: normalizeError({ code: 'HOST_UNAVAILABLE', message: '当前宿主未提供 kv.set' }, 'KV_WRITE_FAILED')
      });
    }
    return Promise.resolve()
      .then(function () { return host.kv.set(PREF_KEY, clean); })
      .then(function () { return { ok: true, prefs: clean }; }, function (error) {
        return { ok: false, prefs: clean, error: normalizeError(error, 'KV_WRITE_FAILED') };
      });
  }

  function subscribeKvChanges(host, callback) {
    if (!hasMethod(host, 'kv.onChange')) {
      return Promise.resolve({
        ok: false,
        unavailable: true,
        error: normalizeError({ code: 'HOST_UNAVAILABLE', message: '当前宿主未提供 kv.onChange' }, 'KV_SUBSCRIBE_FAILED')
      });
    }
    return Promise.resolve()
      .then(function () { return host.kv.onChange(callback); })
      .then(function () { return { ok: true, unavailable: false }; }, function (error) {
        return { ok: false, unavailable: false, error: normalizeError(error, 'KV_SUBSCRIBE_FAILED') };
      });
  }

  function storageErrorText(error) {
    var normalized = normalizeError(error, 'STORAGE_ERROR');
    var map = {
      CORRUPT_KV: '本地设置存储损坏，请在插件页清除该插件数据后重试',
      STORAGE_ERROR: '本地设置存储读写失败，请稍后重试',
      INTERNAL_ERROR: '插件存储服务暂不可用',
      INVALID_ARGUMENT: '设置参数不合法',
      HOST_UNAVAILABLE: '当前宿主未提供 KV 能力'
    };
    var text = map[normalized.code] || normalized.message || '本地设置读写失败';
    return normalized.code ? text + '（' + normalized.code + '）' : text;
  }

  /** 归一化 kv.onChange 推送 payload（{key, oldValue?, newValue?, kind?}；own write 不回推）。 */
  function normalizeKvChange(payload) {
    if (!isObject(payload)) {
      return { relevant: false };
    }
    if (payload.key !== PREF_KEY) {
      return { relevant: false, key: payload.key };
    }
    var kind = typeof payload.kind === 'string' ? payload.kind : null;
    var hasNewValue = hasOwn(payload, 'newValue') && payload.newValue !== undefined;
    var deleted = kind === 'deleted' || !hasNewValue;
    return {
      relevant: true,
      key: PREF_KEY,
      kind: kind,
      hasNewValue: hasNewValue,
      deleted: deleted,
      value: hasNewValue ? payload.newValue : undefined
    };
  }

  /**
   * 应用其他 surface 的 KV 变更：返回 { relevant, changed, deleted, prefs, repaired, issues }。
   * 删除（或 newValue 缺失）→ 默认值；非法值 → 逐字段回退并标记 repaired。
   */
  function applyKvChange(currentPrefs, payload) {
    var change = normalizeKvChange(payload);
    if (!change.relevant) {
      return { relevant: false, changed: false, deleted: false, prefs: currentPrefs, repaired: false, issues: [] };
    }
    var current = sanitizePrefs(currentPrefs).prefs;
    if (change.deleted) {
      var defaults = defaultPrefs();
      return {
        relevant: true,
        changed: !prefsEqual(current, defaults),
        deleted: true,
        prefs: defaults,
        repaired: false,
        issues: []
      };
    }
    var sanitized = sanitizePrefs(change.value);
    return {
      relevant: true,
      changed: !prefsEqual(current, sanitized.prefs),
      deleted: false,
      prefs: sanitized.prefs,
      repaired: sanitized.repaired,
      issues: sanitized.issues
    };
  }

  // ── 通知 ────────────────────────────────────────────────────────────────
  function notifySkipLabel(reason) {
    if (typeof reason === 'string' && hasOwn(NOTIFY_SKIP_LABELS, reason)) {
      return NOTIFY_SKIP_LABELS[reason];
    }
    return nonEmptyString(reason) || '受通知偏好约束';
  }

  function buildDisconnectNotification(serverName, channelName) {
    var server = nonEmptyString(serverName);
    var channel = nonEmptyString(channelName);
    var body;
    if (server && channel) {
      body = '已断开与服务器「' + server + '」的语音连接（原频道 #' + channel + '）。HUD 会继续等待重连。';
    } else if (server) {
      body = '已断开与服务器「' + server + '」的语音连接。HUD 会继续等待重连。';
    } else if (channel) {
      body = '已断开语音连接（原频道 #' + channel + '）。HUD 会继续等待重连。';
    } else {
      body = '语音连接已断开。HUD 会继续等待重连。';
    }
    return {
      title: clipText('语音 HUD · 语音已断开', NOTIFY_LIMITS.title),
      body: clipText(body, NOTIFY_LIMITS.body)
    };
  }

  function buildTestNotification() {
    return {
      title: '语音 HUD · 测试通知',
      body: '这是一条来自「语音 HUD」样例插件的测试通知。可在 HUD 设置中开启「断开时通知」，或在宿主通知设置中关闭本插件通知。'
    };
  }

  function charLength(text) {
    return Array.from(typeof text === 'string' ? text : '').length;
  }

  /**
   * 发送通知并归一化结果：{ ok, status:'sent'|'skipped'|'error', id?, reason?, label?, error? }。
   * skipped 属正常结果（不是错误）；成功/跳过/失败都不 reject。
   */
  function sendNotification(host, payload) {
    var title = payload && typeof payload.title === 'string' ? payload.title : '';
    var body = payload && typeof payload.body === 'string' ? payload.body : '';
    if (charLength(title) === 0 || charLength(title) > NOTIFY_LIMITS.title) {
      return Promise.resolve({
        ok: false,
        status: 'error',
        error: normalizeError({ code: 'TITLE_TOO_LONG', message: '通知标题需为 1–100 个字符' }, 'TITLE_TOO_LONG')
      });
    }
    if (charLength(body) === 0 || charLength(body) > NOTIFY_LIMITS.body) {
      return Promise.resolve({
        ok: false,
        status: 'error',
        error: normalizeError({ code: 'BODY_TOO_LONG', message: '通知正文需为 1–500 个字符' }, 'BODY_TOO_LONG')
      });
    }
    if (!hasMethod(host, 'notify.send')) {
      return Promise.resolve({
        ok: false,
        status: 'error',
        error: normalizeError({ code: 'CAPABILITY_NOT_DECLARED', message: '当前宿主未提供通知能力' }, 'NOTIFY_FAILED')
      });
    }
    return Promise.resolve()
      .then(function () { return host.notify.send({ title: title, body: body }); })
      .then(function (result) {
        if (result && result.skipped === true) {
          return {
            ok: true,
            status: 'skipped',
            reason: typeof result.reason === 'string' ? result.reason : '',
            label: notifySkipLabel(result.reason)
          };
        }
        if (result && result.skipped === false && result.id !== undefined && result.id !== null) {
          return { ok: true, status: 'sent', id: result.id };
        }
        return {
          ok: false,
          status: 'error',
          error: normalizeError({ code: 'BAD_BRIDGE_RESPONSE', message: '通知返回格式与预期不符' }, 'BAD_BRIDGE_RESPONSE')
        };
      }, function (error) {
        return { ok: false, status: 'error', error: normalizeError(error, 'NOTIFY_FAILED') };
      });
  }

  // ── 热键（toggle-compact） ──────────────────────────────────────────────
  function hotkeyHint(hotkey) {
    if (!hotkey || !hotkey.state || hotkey.state === 'idle') {
      return { text: '热键注册中…', tone: 'dim' };
    }
    if (hotkey.state === 'registered') {
      return { text: (hotkey.binding || HOTKEY_DEFAULT) + ' 切换紧凑', tone: 'ok' };
    }
    if (hotkey.state === 'disabled') {
      return { text: '热键已禁用 · 用按钮切换', tone: 'warn' };
    }
    if (hotkey.state === 'conflict') {
      return { text: '热键冲突 · 用按钮切换', tone: 'warn' };
    }
    if (hotkey.state === 'unavailable') {
      return { text: '热键不可用 · 用按钮切换', tone: 'dim' };
    }
    return { text: '热键未生效 · 用按钮切换', tone: 'warn' };
  }

  function classifyHotkeyError(error) {
    var normalized = normalizeError(error, 'HOTKEY_FAILED');
    var code = normalized.code;
    if (code === 'HOTKEY_CONFLICT') {
      var details = normalized.details || {};
      var source = typeof details.source === 'string' ? details.source : '';
      var chord = typeof details.chord === 'string' && details.chord ? details.chord : HOTKEY_DEFAULT;
      var reasonText;
      if (source === 'system') {
        reasonText = '已被系统或其他应用占用';
      } else if (source === 'reserved') {
        reasonText = '是系统保留快捷键';
      } else if (source === 'plugin') {
        reasonText = '已被其他插件或本插件其他热键占用';
      } else {
        reasonText = '与现有热键冲突';
      }
      return {
        ok: false,
        state: 'conflict',
        binding: null,
        code: code,
        message: '热键 ' + chord + ' ' + reasonText + '；可用 HUD 按钮切换，或在宿主热键设置中改绑/解除冲突'
      };
    }
    if (code === 'CAPABILITY_NOT_DECLARED') {
      return {
        ok: false,
        state: 'unavailable',
        binding: null,
        code: code,
        message: '插件未声明热键能力；可用 HUD 按钮切换'
      };
    }
    if (code === 'HOTKEY_BACKEND_UNAVAILABLE' || code === 'INTERNAL_ERROR') {
      return {
        ok: false,
        state: 'unavailable',
        binding: null,
        code: code,
        message: '热键服务暂不可用；可用 HUD 按钮切换'
      };
    }
    return {
      ok: false,
      state: 'error',
      binding: null,
      code: code,
      message: '热键注册失败：' + describeError(normalized, '热键注册失败')
    };
  }

  /**
   * 注册 toggle-compact 热键。宿主桥会剔除 handler、在调用成功后按 id 本地登记；宿主触发
   * 时向该插件所有已登记 surface 推送，由本地 handler(payload) 收到。永不 reject。
   */
  function registerToggleHotkey(host, handler) {
    if (!hasMethod(host, 'hotkey.register')) {
      return Promise.resolve({
        ok: false,
        state: 'unavailable',
        binding: null,
        code: 'HOST_UNAVAILABLE',
        message: '当前宿主未提供热键能力，可用 HUD 按钮切换'
      });
    }
    if (typeof handler !== 'function') {
      return Promise.resolve({
        ok: false,
        state: 'error',
        binding: null,
        code: 'INVALID_ARGUMENT',
        message: '热键处理器缺失'
      });
    }
    return Promise.resolve()
      .then(function () {
        return host.hotkey.register({
          id: HOTKEY_ID,
          default: HOTKEY_DEFAULT,
          purpose: HOTKEY_PURPOSE,
          handler: handler
        });
      })
      .then(function (view) {
        var state = view && typeof view.state === 'string' ? view.state : 'registered';
        var binding = view && typeof view.binding === 'string' && view.binding ? view.binding : null;
        if (state === 'registered') {
          return {
            ok: true,
            state: 'registered',
            binding: binding || HOTKEY_DEFAULT,
            code: null,
            message: '热键已注册：' + (binding || HOTKEY_DEFAULT)
          };
        }
        if (state === 'disabled') {
          return {
            ok: false,
            state: 'disabled',
            binding: null,
            code: null,
            message: '热键已被用户禁用，可在宿主热键设置中启用，或使用 HUD 按钮切换'
          };
        }
        if (state === 'conflict') {
          return {
            ok: false,
            state: 'conflict',
            binding: null,
            code: 'HOTKEY_CONFLICT',
            message: '热键 ' + HOTKEY_DEFAULT + ' 存在冲突；可用 HUD 按钮切换，或在宿主热键设置中改绑'
          };
        }
        return {
          ok: false,
          state: 'error',
          binding: null,
          code: null,
          message: '热键注册返回未知状态：' + state
        };
      }, function (error) {
        return classifyHotkeyError(error);
      });
  }

  function unregisterToggleHotkey(host) {
    if (!hasMethod(host, 'hotkey.unregister')) {
      return Promise.resolve({ ok: false, unavailable: true });
    }
    return Promise.resolve()
      .then(function () { return host.hotkey.unregister(HOTKEY_ID); })
      .then(function () { return { ok: true }; }, function (error) {
        return { ok: false, error: normalizeError(error, 'HOTKEY_UNREGISTER_FAILED') };
      });
  }

  // ── 事件订阅 / 上下文读取 ───────────────────────────────────────────────
  function subscribeEvents(host, handler) {
    if (!hasMethod(host, 'events.subscribe')) {
      return Promise.resolve({
        ok: false,
        error: normalizeError({ code: 'HOST_UNAVAILABLE', message: '当前宿主未提供 events.subscribe' }, 'SUBSCRIBE_FAILED')
      });
    }
    return Promise.resolve()
      .then(function () { return host.events.subscribe(EVENT_TOPICS.slice(), handler); })
      .then(function (result) {
        var topics = result && Array.isArray(result.topics) ? result.topics.filter(function (topic) {
          return typeof topic === 'string';
        }) : [];
        return { ok: true, topics: topics };
      }, function (error) {
        return { ok: false, error: normalizeError(error, 'SUBSCRIBE_FAILED') };
      });
  }

  function unsubscribeEvents(host) {
    if (!hasMethod(host, 'events.unsubscribe')) {
      return Promise.resolve({ ok: false, unavailable: true });
    }
    return Promise.resolve()
      .then(function () { return host.events.unsubscribe(EVENT_TOPICS.slice()); })
      .then(function () { return { ok: true }; }, function (error) {
        return { ok: false, error: normalizeError(error, 'UNSUBSCRIBE_FAILED') };
      });
  }

  function fetchContext(host) {
    if (!hasMethod(host, 'events.getContext')) {
      return Promise.resolve({
        ok: false,
        error: normalizeError({ code: 'HOST_UNAVAILABLE', message: '当前宿主未提供 events.getContext' }, 'CONTEXT_FETCH_FAILED')
      });
    }
    return Promise.resolve()
      .then(function () { return host.events.getContext(); })
      .then(function (raw) { return { ok: true, raw: raw }; }, function (error) {
        return { ok: false, error: normalizeError(error, 'CONTEXT_FETCH_FAILED') };
      });
  }

  /** 读取桥身份上下文 {pluginId, version, surface, instanceId}；失败返回 null（不阻塞 HUD）。 */
  function loadHostContext(host) {
    if (!hasMethod(host, 'getContext')) {
      return Promise.resolve(null);
    }
    return Promise.resolve()
      .then(function () { return host.getContext(); })
      .then(function (raw) {
        if (!isObject(raw)) {
          return null;
        }
        return {
          pluginId: typeof raw.pluginId === 'string' ? raw.pluginId : null,
          version: typeof raw.version === 'string' ? raw.version : null,
          surface: typeof raw.surface === 'string' ? raw.surface : null,
          instanceId: typeof raw.instanceId === 'string' ? raw.instanceId : null
        };
      }, function () {
        return null;
      });
  }

  // ── 成员 / 展示辅助 ─────────────────────────────────────────────────────
  function normalizeMember(raw) {
    if (!isObject(raw)) {
      return null;
    }
    var name = nonEmptyString(raw.displayName);
    return {
      userId: typeof raw.userId === 'string' && raw.userId.trim() !== '' ? raw.userId.trim() : null,
      displayName: name ? clipText(name, 80) : '未命名成员',
      isSelf: raw.isSelf === true,
      selfMute: raw.selfMute === true,
      selfDeaf: raw.selfDeaf === true,
      serverMute: raw.serverMute === true,
      serverDeaf: raw.serverDeaf === true
    };
  }

  function sanitizeMembers(raw) {
    if (!Array.isArray(raw)) {
      return [];
    }
    var out = [];
    for (var index = 0; index < raw.length; index += 1) {
      var member = normalizeMember(raw[index]);
      if (member) {
        out.push(member);
      }
    }
    return out;
  }

  function memberFlags(member) {
    var flags = [];
    if (!member) {
      return flags;
    }
    if (member.serverDeaf) {
      flags.push({ key: 'serverDeaf', text: '禁听', title: '被服务器闭麦（禁听）' });
    } else if (member.selfDeaf) {
      flags.push({ key: 'selfDeaf', text: '闭麦', title: '自己已闭麦' });
    }
    if (member.serverMute) {
      flags.push({ key: 'serverMute', text: '禁麦', title: '被服务器静音（禁麦）' });
    } else if (member.selfMute) {
      flags.push({ key: 'selfMute', text: '静音', title: '自己已静音' });
    }
    return flags;
  }

  function memberInitial(name) {
    var text = nonEmptyString(name) || '?';
    var chars = Array.from(text);
    return chars.length > 0 ? chars[0].toUpperCase() : '?';
  }

  function avatarTone(name) {
    var chars = Array.from(typeof name === 'string' ? name : '');
    var hash = 0;
    for (var index = 0; index < chars.length; index += 1) {
      hash = (hash * 31 + chars[index].codePointAt(0)) >>> 0;
    }
    return hash % 6;
  }

  function decorateMember(member) {
    return {
      userId: member.userId,
      displayName: member.displayName,
      isSelf: member.isSelf,
      selfMute: member.selfMute,
      selfDeaf: member.selfDeaf,
      serverMute: member.serverMute,
      serverDeaf: member.serverDeaf,
      flags: memberFlags(member),
      initial: memberInitial(member.displayName),
      tone: avatarTone(member.displayName)
    };
  }

  /**
   * 从频道成员中选择展开视图可见的成员：自己始终优先显示，其余按 host 的稳定顺序；
   * 最多 maxMembers 人。返回 { visible, hiddenCount, total, hasSelf }。
   */
  function selectVisibleMembers(members, maxMembers) {
    var list = Array.isArray(members) ? members : [];
    var limit = isNonNegInt(maxMembers) && maxMembers >= 1 ? maxMembers : PREFS_LIMITS.maxMembers.defaultValue;
    var self = null;
    var others = [];
    var index;
    for (index = 0; index < list.length; index += 1) {
      var member = list[index];
      if (!member || typeof member !== 'object') {
        continue;
      }
      if (member.isSelf && self === null) {
        self = member;
      } else {
        others.push(member);
      }
    }
    var ordered = [];
    if (self) {
      ordered.push(self);
    }
    ordered = ordered.concat(others);
    var visible = ordered.slice(0, limit);
    return {
      visible: visible,
      hiddenCount: Math.max(0, ordered.length - visible.length),
      total: ordered.length,
      hasSelf: !!self
    };
  }

  // ── 状态模型 ────────────────────────────────────────────────────────────
  function emptyVoice() {
    return {
      connected: false,
      serverName: null,
      channelId: null,
      channelName: null,
      channelMemberCount: 0,
      onlineMemberCount: 0,
      members: [],
      membersChannelId: null,
      hasMembers: false
    };
  }

  function createSync() {
    return {
      context: 'idle',
      contextError: null,
      subscription: 'idle',
      subscriptionError: null,
      subscriptionTopics: []
    };
  }

  function createState() {
    return {
      voice: emptyVoice(),
      client: { loggedIn: null, lastLifecycleEvent: null },
      notice: null,
      lastUpdatedAt: null,
      lastVoice: { serverName: null, channelName: null },
      sync: createSync(),
      eventCounts: { connection: 0, channel: 0, members: 0, lifecycle: 0, ignored: 0 }
    };
  }

  function cloneState(state) {
    var source = state && typeof state === 'object' ? state : createState();
    var copy = clone(source);
    if (!copy.sync) {
      copy.sync = createSync();
    }
    if (!copy.lastVoice) {
      copy.lastVoice = { serverName: null, channelName: null };
    }
    if (!copy.eventCounts) {
      copy.eventCounts = { connection: 0, channel: 0, members: 0, lifecycle: 0, ignored: 0 };
    }
    return copy;
  }

  function patchSync(state, patch) {
    var next = cloneState(state);
    if (isObject(patch)) {
      Object.keys(patch).forEach(function (key) {
        next.sync[key] = patch[key];
      });
    }
    return next;
  }

  /**
   * 归一化 events.getContext() 返回：{ voice, client }。
   * 字段缺失/类型不符 → { ok:false, reason }（不把异常形状当正常数据）。
   */
  function normalizeContext(raw) {
    if (!isObject(raw) || !isObject(raw.voice) || !isObject(raw.client)) {
      return { ok: false, reason: '响应缺少 voice/client 对象' };
    }
    var voiceRaw = raw.voice;
    var clientRaw = raw.client;
    if (typeof voiceRaw.connected !== 'boolean') {
      return { ok: false, reason: 'voice.connected 不是布尔值' };
    }
    if (!Array.isArray(voiceRaw.members)) {
      return { ok: false, reason: 'voice.members 不是数组' };
    }
    if (!isNonNegInt(voiceRaw.channelMemberCount) || !isNonNegInt(voiceRaw.onlineMemberCount)) {
      return { ok: false, reason: 'voice 成员计数不是非负整数' };
    }
    if (!(voiceRaw.channelId === null || voiceRaw.channelId === undefined || isNonNegInt(voiceRaw.channelId))) {
      return { ok: false, reason: 'voice.channelId 不是 null 或非负整数' };
    }
    if (!(voiceRaw.channelName === null || voiceRaw.channelName === undefined || typeof voiceRaw.channelName === 'string')) {
      return { ok: false, reason: 'voice.channelName 不是 null 或字符串' };
    }
    if (typeof clientRaw.loggedIn !== 'boolean') {
      return { ok: false, reason: 'client.loggedIn 不是布尔值' };
    }
    var connected = voiceRaw.connected;
    var voice = emptyVoice();
    var lastVoice = { serverName: null, channelName: null };
    if (connected) {
      var channelId = voiceRaw.channelId === null || voiceRaw.channelId === undefined ? null : voiceRaw.channelId;
      var channelName = channelId === null ? null : nonEmptyString(voiceRaw.channelName);
      voice.connected = true;
      voice.serverName = nonEmptyString(voiceRaw.serverName);
      voice.channelId = channelId;
      voice.channelName = channelName;
      voice.channelMemberCount = voiceRaw.channelMemberCount;
      voice.onlineMemberCount = voiceRaw.onlineMemberCount;
      voice.members = sanitizeMembers(voiceRaw.members);
      voice.membersChannelId = channelId;
      voice.hasMembers = true;
      lastVoice = { serverName: voice.serverName, channelName: channelName };
    }
    var lastLifecycleEvent = typeof clientRaw.lastLifecycleEvent === 'string' && clientRaw.lastLifecycleEvent
      ? clientRaw.lastLifecycleEvent
      : null;
    return {
      ok: true,
      snapshot: {
        voice: voice,
        client: { loggedIn: clientRaw.loggedIn, lastLifecycleEvent: lastLifecycleEvent },
        lastVoice: lastVoice
      }
    };
  }

  /**
   * 应用 getContext 快照。成功：context='ready'；失败：context='error' 且不覆盖已有数据。
   * 返回 { ok, state, reason? }。
   */
  function applySnapshot(state, raw, nowMs) {
    var normalized = normalizeContext(raw);
    if (!normalized.ok) {
      var failed = cloneState(state);
      failed.sync.context = 'error';
      failed.sync.contextError = normalizeError(
        { code: 'UNEXPECTED_SHAPE', message: '语音上下文格式与预期不符：' + normalized.reason },
        'UNEXPECTED_SHAPE'
      );
      return { ok: false, state: failed, reason: normalized.reason };
    }
    var next = cloneState(state);
    next.voice = normalized.snapshot.voice;
    next.client = normalized.snapshot.client;
    next.lastVoice = normalized.snapshot.lastVoice;
    next.notice = null;
    next.lastUpdatedAt = typeof nowMs === 'number' && isFinite(nowMs) ? nowMs : 0;
    next.sync.context = 'ready';
    next.sync.contextError = null;
    return { ok: true, state: next };
  }

  function applyContextError(state, error) {
    var next = cloneState(state);
    next.sync.context = 'error';
    next.sync.contextError = normalizeError(error, 'CONTEXT_FETCH_FAILED');
    return next;
  }

  function applySubscriptionOk(state, topics) {
    var next = cloneState(state);
    next.sync.subscription = 'subscribed';
    next.sync.subscriptionError = null;
    next.sync.subscriptionTopics = Array.isArray(topics) ? topics.slice() : [];
    return next;
  }

  function applySubscriptionError(state, error) {
    var next = cloneState(state);
    next.sync.subscription = 'error';
    next.sync.subscriptionError = normalizeError(error, 'SUBSCRIBE_FAILED');
    return next;
  }

  function ignoredResult(previous, topic, reason) {
    return { state: previous, changed: false, notification: null, topic: topic, reason: reason || 'IGNORED' };
  }

  /**
   * 状态归约：应用一条本地事件。纯函数（不修改 previous）。
   * 返回 { state, changed, notification, topic }；notification 仅在有「断开提醒」决策时为 {title, body}。
   *
   * 语义要点：
   *   - voice.connection.changed：connection 始终即时；connected=false 时清空频道/成员/服务器名
   *     （保留 lastVoice 供 lifecycle disconnect 的提醒文案）；connected=true 时不清空已有详情
   *     （serverName 可能后补）。
   *   - voice.channel.changed：仅在已连接时应用；channelId=null → channelName=null；
   *     频道切换后旧 members 的 channelId 不匹配 → deriveView 显示「同步中」，不把旧成员挂到新频道。
   *   - voice.members.changed：仅在已连接时应用；成员计数来自 payload；未知/非法事件忽略。
   *   - client.lifecycle：logout/session_replaced/session_revoked/forced_offline 清空语音显示并置 loggedIn=false；
   *     account_switch 清空并置 loggedIn=true；disconnect 清空、loggedIn 不变，并（仅此时）按偏好
   *     决定是否发断开提醒；login 置 loggedIn=true、不动语音。
   *     —— 断开提醒只在真正的 lifecycle `disconnect` 上触发，避免把登出/切号误报为「语音断开」。
   */
  function applyEvent(previous, topic, payload, prefs, nowMs) {
    var now = typeof nowMs === 'number' && isFinite(nowMs) ? nowMs : 0;
    if (EVENT_TOPICS.indexOf(topic) === -1) {
      return ignoredResult(previous, topic, 'UNKNOWN_TOPIC');
    }
    var state = cloneState(previous);
    var notification = null;

    if (topic === 'voice.connection.changed') {
      if (!isObject(payload) || typeof payload.connected !== 'boolean') {
        state.eventCounts.ignored += 1;
        return ignoredResult(previous, topic, 'BAD_PAYLOAD');
      }
      state.eventCounts.connection += 1;
      if (payload.connected) {
        var serverName = nonEmptyString(payload.serverName);
        if (!state.voice.connected) {
          state.voice = emptyVoice();
          state.voice.connected = true;
          state.voice.serverName = serverName;
          state.lastVoice = { serverName: serverName, channelName: null };
        } else {
          if (serverName) {
            state.voice.serverName = serverName;
            state.lastVoice.serverName = serverName;
          }
        }
        state.notice = null;
      } else {
        if (previous.voice.connected) {
          state.lastVoice = {
            serverName: previous.voice.serverName || previous.lastVoice.serverName || null,
            channelName: previous.voice.channelName || previous.lastVoice.channelName || null
          };
        }
        state.voice = emptyVoice();
        var existing = state.notice;
        if (!existing || existing.event === 'login' || existing.event === 'disconnect') {
          state.notice = { event: 'disconnect', text: LIFECYCLE.disconnect.text, tone: LIFECYCLE.disconnect.tone };
        }
      }
      state.lastUpdatedAt = now;
      return { state: state, changed: true, notification: null, topic: topic };
    }

    if (topic === 'voice.channel.changed') {
      if (!isObject(payload)) {
        state.eventCounts.ignored += 1;
        return ignoredResult(previous, topic, 'BAD_PAYLOAD');
      }
      var rawChannelId = payload.channelId;
      if (!(rawChannelId === null || rawChannelId === undefined || isNonNegInt(rawChannelId))) {
        state.eventCounts.ignored += 1;
        return ignoredResult(previous, topic, 'BAD_PAYLOAD');
      }
      if (!(payload.channelName === null || payload.channelName === undefined || typeof payload.channelName === 'string')) {
        state.eventCounts.ignored += 1;
        return ignoredResult(previous, topic, 'BAD_PAYLOAD');
      }
      if (!state.voice.connected) {
        // 已断开后迟到的频道事件：忽略，避免旧频道回显。
        state.eventCounts.ignored += 1;
        return ignoredResult(previous, topic, 'NOT_CONNECTED');
      }
      state.eventCounts.channel += 1;
      var nextChannelId = rawChannelId === undefined ? null : rawChannelId;
      var nextChannelName = nextChannelId === null ? null : nonEmptyString(payload.channelName);
      state.voice.channelId = nextChannelId;
      state.voice.channelName = nextChannelName;
      if (nextChannelId === null) {
        state.lastVoice.channelName = null;
      } else if (nextChannelName) {
        state.lastVoice.channelName = nextChannelName;
      }
      state.lastUpdatedAt = now;
      return { state: state, changed: true, notification: null, topic: topic };
    }

    if (topic === 'voice.members.changed') {
      if (!isObject(payload)) {
        state.eventCounts.ignored += 1;
        return ignoredResult(previous, topic, 'BAD_PAYLOAD');
      }
      var membersChannelId = payload.channelId;
      if (!(membersChannelId === null || membersChannelId === undefined || isNonNegInt(membersChannelId))) {
        state.eventCounts.ignored += 1;
        return ignoredResult(previous, topic, 'BAD_PAYLOAD');
      }
      if (!isNonNegInt(payload.channelMemberCount) || !isNonNegInt(payload.onlineMemberCount) || !Array.isArray(payload.members)) {
        state.eventCounts.ignored += 1;
        return ignoredResult(previous, topic, 'BAD_PAYLOAD');
      }
      if (!state.voice.connected) {
        state.eventCounts.ignored += 1;
        return ignoredResult(previous, topic, 'NOT_CONNECTED');
      }
      state.eventCounts.members += 1;
      state.voice.membersChannelId = membersChannelId === undefined ? null : membersChannelId;
      state.voice.channelMemberCount = payload.channelMemberCount;
      state.voice.onlineMemberCount = payload.onlineMemberCount;
      state.voice.members = sanitizeMembers(payload.members);
      state.voice.hasMembers = true;
      state.lastUpdatedAt = now;
      return { state: state, changed: true, notification: null, topic: topic };
    }

    // client.lifecycle
    if (!isObject(payload) || typeof payload.event !== 'string') {
      state.eventCounts.ignored += 1;
      return ignoredResult(previous, topic, 'BAD_PAYLOAD');
    }
    var event = payload.event;
    if (!hasOwn(LIFECYCLE, event)) {
      state.eventCounts.ignored += 1;
      return ignoredResult(previous, topic, 'UNKNOWN_LIFECYCLE');
    }
    var definition = LIFECYCLE[event];
    state.eventCounts.lifecycle += 1;
    state.client.lastLifecycleEvent = event;
    state.notice = { event: event, text: definition.text, tone: definition.tone };
    if (event === 'login') {
      state.client.loggedIn = true;
    } else if (event === 'disconnect') {
      var previousServer = state.voice.serverName || state.lastVoice.serverName || null;
      var previousChannel = state.voice.channelName || state.lastVoice.channelName || null;
      state.voice = emptyVoice();
      state.lastVoice = { serverName: previousServer, channelName: previousChannel };
      // 仅真正的 lifecycle disconnect（自动重连前的断开）触发提醒；登出/切号/会话结束不提醒。
      if (prefs && prefs.notifyOnDisconnect === true) {
        notification = buildDisconnectNotification(previousServer, previousChannel);
      }
    } else if (definition.clearsVoice) {
      state.client.loggedIn = definition.loggedIn;
      state.voice = emptyVoice();
      state.lastVoice = { serverName: null, channelName: null };
    } else {
      state.client.loggedIn = definition.loggedIn;
    }
    state.lastUpdatedAt = now;
    return { state: state, changed: true, notification: notification, topic: topic };
  }

  // ── 展示模型 ────────────────────────────────────────────────────────────
  function isConnectedStatus(status) {
    return status === 'connected' || status === 'connected-syncing' || status === 'connected-no-channel';
  }

  /**
   * 由 state/prefs/hostInfo 派生 UI 展示模型（纯函数，无 DOM）。
   * 关键字段：status/statusText/statusTone、stateTitle/stateDetail、showVoiceMeta、
   * channelLabel/counts、members（已装饰、已按上限/自己优先选择）、membersEmptyText、
   * alerts、notice、lastUpdatedAt/updatedTitle、canRetry/retryLabel、compact。
   */
  function deriveView(state, prefs, hostInfo) {
    var p = sanitizePrefs(prefs || {}).prefs;
    var info = hostInfo || { available: false, incomplete: false, hasHost: false, missing: REQUIRED_HOST_METHODS.slice() };
    var s = cloneState(state);
    var sync = s.sync;
    var voice = s.voice || emptyVoice();
    var alerts = [];
    var view = {
      hostAvailable: info.available === true,
      hostIncomplete: info.incomplete === true,
      compact: p.compact,
      maxMembers: p.maxMembers,
      status: 'loading',
      statusText: '同步中…',
      statusTone: 'info',
      stateTitle: '正在读取语音状态…',
      stateDetail: '通过宿主本地事件获取语音上下文',
      stateTone: 'info',
      canRetry: false,
      retryLabel: '重试',
      showVoiceMeta: false,
      showStateBlock: true,
      connected: false,
      serverName: null,
      channelLabel: null,
      channelHashtag: false,
      channelIsFallback: false,
      channelMemberCount: null,
      onlineMemberCount: null,
      members: [],
      memberTotal: 0,
      hiddenMemberCount: 0,
      membersSyncing: false,
      membersEmptyText: '',
      notice: s.notice || null,
      lastUpdatedAt: s.lastUpdatedAt === undefined ? null : s.lastUpdatedAt,
      updatedTitle: '尚未同步',
      alerts: alerts,
      loggedIn: s.client ? s.client.loggedIn : null,
      lifecycle: s.client ? s.client.lastLifecycleEvent : null,
      subscription: sync.subscription,
      context: sync.context
    };
    if (view.lastUpdatedAt !== null && typeof view.lastUpdatedAt === 'number') {
      view.updatedTitle = '最近更新 ' + formatClock(view.lastUpdatedAt);
    }

    if (!info.available) {
      view.status = info.incomplete ? 'host-incomplete' : 'host-missing';
      view.statusText = info.incomplete ? '宿主接口不完整' : '未连接宿主';
      view.statusTone = info.incomplete ? 'error' : 'dim';
      view.stateTitle = info.incomplete ? '插件宿主接口不完整' : '未检测到插件宿主';
      view.stateDetail = info.incomplete
        ? '缺少：' + (info.missing || []).join('、')
        : '浏览器静态预览 · 不显示真实语音数据';
      view.stateTone = info.incomplete ? 'error' : 'info';
      view.canRetry = true;
      view.retryLabel = '重新检测宿主';
      view.showStateBlock = true;
      view.showVoiceMeta = false;
      alerts.push(info.incomplete
        ? { tone: 'error', text: '宿主接口不完整：缺少 ' + (info.missing || []).join('、') }
        : { tone: 'info', text: '未检测到插件宿主 · 浏览器静态预览（不显示或伪造语音数据）' });
      return view;
    }

    var connected = voice.connected === true;
    var channelId = voice.channelId === null || voice.channelId === undefined ? null : voice.channelId;
    var membersSynced = voice.hasMembers === true && voice.membersChannelId === channelId;
    var syncing = connected && (!voice.hasMembers || !membersSynced);

    if (sync.context === 'error' && view.lastUpdatedAt === null) {
      view.status = 'context-error';
      view.statusText = '读取失败';
      view.statusTone = 'error';
      view.stateTitle = '无法读取语音状态';
      view.stateDetail = describeError(sync.contextError, '读取语音上下文失败');
      view.stateTone = 'error';
      view.canRetry = true;
      view.retryLabel = '重试';
      alerts.push({
        tone: 'warn',
        text: '读取语音状态失败：' + describeError(sync.contextError, '读取语音上下文失败')
      });
    } else if (view.lastUpdatedAt === null) {
      view.status = 'loading';
      view.statusText = '同步中…';
      view.statusTone = 'info';
      view.stateTitle = '正在读取语音状态…';
      view.stateDetail = '通过宿主本地事件获取语音上下文';
      view.stateTone = 'info';
      view.canRetry = false;
      if (sync.subscription === 'error') {
        alerts.push({
          tone: 'warn',
          text: '实时更新未启用：' + describeError(sync.subscriptionError, '事件订阅失败')
        });
      }
    } else if (connected) {
      view.connected = true;
      view.showVoiceMeta = true;
      view.showStateBlock = false;
      view.canRetry = true;
      view.retryLabel = '重试';
      view.serverName = nonEmptyString(voice.serverName);
      view.membersSyncing = syncing;
      view.onlineMemberCount = voice.hasMembers === true ? voice.onlineMemberCount : null;
      if (channelId !== null) {
        var channelName = nonEmptyString(voice.channelName);
        view.channelLabel = channelName || ('频道 #' + channelId);
        view.channelIsFallback = !channelName;
        view.channelHashtag = !!channelName;
      } else {
        view.channelLabel = syncing ? '正在同步…' : '未加入频道';
        view.channelIsFallback = true;
        view.channelHashtag = false;
      }
      view.channelMemberCount = syncing ? null : voice.channelMemberCount;
      if (syncing) {
        view.status = 'connected-syncing';
        view.statusText = '已连接 · 同步中';
        view.statusTone = 'ok';
        view.membersEmptyText = '正在同步频道成员…';
      } else if (channelId === null) {
        view.status = 'connected-no-channel';
        view.statusText = '已连接 · 未入频道';
        view.statusTone = 'ok';
        view.membersEmptyText = voice.members.length > 0 ? '正在同步频道成员…' : '未加入语音频道 · 暂无成员列表';
      } else {
        view.status = 'connected';
        view.statusText = '已连接';
        view.statusTone = 'ok';
        var picked = selectVisibleMembers(voice.members, p.maxMembers);
        view.memberTotal = picked.total;
        view.members = picked.visible.map(decorateMember);
        view.hiddenMemberCount = picked.hiddenCount;
        view.membersEmptyText = picked.total === 0 ? '频道内暂无成员' : '';
      }
      if (sync.context === 'error') {
        alerts.push({
          tone: 'warn',
          text: '刷新语音状态失败，显示上次快照：' + describeError(sync.contextError, '读取语音上下文失败')
        });
      }
      if (sync.subscription === 'error') {
        alerts.push({
          tone: 'warn',
          text: '实时更新未启用：' + describeError(sync.subscriptionError, '事件订阅失败') + '；当前显示上次快照'
        });
      }
    } else if (s.client && s.client.loggedIn === false) {
      view.status = 'logged-out';
      view.statusText = '未登录';
      view.statusTone = 'dim';
      view.stateTitle = '未登录';
      view.stateDetail = s.notice && s.notice.text ? s.notice.text : '登录后自动显示语音状态';
      view.stateTone = 'info';
      view.canRetry = true;
      view.retryLabel = '重试';
      if (sync.context === 'error') {
        alerts.push({
          tone: 'warn',
          text: '刷新语音状态失败，显示上次快照：' + describeError(sync.contextError, '读取语音上下文失败')
        });
      }
      if (sync.subscription === 'error') {
        alerts.push({
          tone: 'warn',
          text: '实时更新未启用：' + describeError(sync.subscriptionError, '事件订阅失败') + '；当前显示上次快照'
        });
      }
    } else {
      view.status = 'disconnected';
      view.statusText = '未连接语音';
      view.statusTone = 'dim';
      view.stateTitle = '未连接语音';
      view.stateDetail = s.notice && s.notice.text ? s.notice.text : '语音客户端未连接；连接后自动显示';
      view.stateTone = 'info';
      view.canRetry = true;
      view.retryLabel = '重试';
      if (sync.context === 'error') {
        alerts.push({
          tone: 'warn',
          text: '刷新语音状态失败，显示上次快照：' + describeError(sync.contextError, '读取语音上下文失败')
        });
      }
      if (sync.subscription === 'error') {
        alerts.push({
          tone: 'warn',
          text: '实时更新未启用：' + describeError(sync.subscriptionError, '事件订阅失败') + '；当前显示上次快照'
        });
      }
    }
    return view;
  }

  // ── 导出 ────────────────────────────────────────────────────────────────
  return {
    // 常量
    PREF_KEY: PREF_KEY,
    EVENT_TOPICS: EVENT_TOPICS,
    HOTKEY_ID: HOTKEY_ID,
    HOTKEY_DEFAULT: HOTKEY_DEFAULT,
    HOTKEY_PURPOSE: HOTKEY_PURPOSE,
    THEMES: THEMES,
    PREFS_LIMITS: PREFS_LIMITS,
    NOTIFY_LIMITS: NOTIFY_LIMITS,
    NOTIFY_SKIP_LABELS: NOTIFY_SKIP_LABELS,
    LIFECYCLE: LIFECYCLE,
    REQUIRED_HOST_METHODS: REQUIRED_HOST_METHODS,
    OPTIONAL_HOST_METHODS: OPTIONAL_HOST_METHODS,
    // 宿主/错误
    detectHost: detectHost,
    hasMethod: hasMethod,
    safeLog: safeLog,
    normalizeError: normalizeError,
    describeError: describeError,
    storageErrorText: storageErrorText,
    // 偏好 / KV
    defaultPrefs: defaultPrefs,
    clonePrefs: clonePrefs,
    prefsEqual: prefsEqual,
    sanitizePrefs: sanitizePrefs,
    draftFromPrefs: draftFromPrefs,
    validatePrefsDraft: validatePrefsDraft,
    isDraftDirty: isDraftDirty,
    resolveTheme: resolveTheme,
    loadPrefs: loadPrefs,
    savePrefs: savePrefs,
    subscribeKvChanges: subscribeKvChanges,
    normalizeKvChange: normalizeKvChange,
    applyKvChange: applyKvChange,
    // 通知
    buildDisconnectNotification: buildDisconnectNotification,
    buildTestNotification: buildTestNotification,
    sendNotification: sendNotification,
    notifySkipLabel: notifySkipLabel,
    // 热键
    registerToggleHotkey: registerToggleHotkey,
    unregisterToggleHotkey: unregisterToggleHotkey,
    classifyHotkeyError: classifyHotkeyError,
    hotkeyHint: hotkeyHint,
    // 事件 / 上下文
    subscribeEvents: subscribeEvents,
    unsubscribeEvents: unsubscribeEvents,
    fetchContext: fetchContext,
    loadHostContext: loadHostContext,
    // 状态 / 视图
    emptyVoice: emptyVoice,
    createState: createState,
    cloneState: cloneState,
    patchSync: patchSync,
    normalizeContext: normalizeContext,
    applySnapshot: applySnapshot,
    applyContextError: applyContextError,
    applySubscriptionOk: applySubscriptionOk,
    applySubscriptionError: applySubscriptionError,
    applyEvent: applyEvent,
    deriveView: deriveView,
    isConnectedStatus: isConnectedStatus,
    // 成员 / 展示辅助
    normalizeMember: normalizeMember,
    sanitizeMembers: sanitizeMembers,
    memberFlags: memberFlags,
    memberInitial: memberInitial,
    avatarTone: avatarTone,
    decorateMember: decorateMember,
    selectVisibleMembers: selectVisibleMembers,
    formatClock: formatClock,
    clipText: clipText
  };
});
