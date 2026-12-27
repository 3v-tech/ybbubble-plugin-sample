/*
 * sample-sidebar-api · core.js
 * ---------------------------------------------------------------------------
 * 纯逻辑层：宿主探测、平台只读 API 调用与错误归一化、仪表盘数据编排、KV 偏好读写、
 * 通知调用、展示辅助。无 DOM、无网络、无动态代码执行；所有平台数据只来自
 * window.ybbubbleHost（浏览器中挂到 window.SampleSidebarApiCore，也支持 CommonJS 加载）。
 *
 * 契约依据：
 * - 平台只读代理：host.platform.request({method, path, query?, body?}) -> {status, data}；
 *   上游 HTTP 状态（401/403/429/5xx）原样透传，host 本地门禁错误 reject {code,message,details?,retryAfter?}。
 *   本文件只使用允许清单中的 5 个只读端点（见 PLATFORM_ENDPOINTS）。
 * - KV：host.kv.get/set/onChange；key 规则 [A-Za-z0-9._-]{1,128}；值为任意 JSON。
 * - 通知：host.notify.send({title, body}) -> {id, skipped:false} | {skipped:true, reason}；
 *   title ≤ 100、body ≤ 500 字符（Unicode 码点）。
 * - 本样例不调用 fs / hotkey / audio / openExternal / dialog / surface / events。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SampleSidebarApiCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // ── 常量 ────────────────────────────────────────────────────────────────
  var PREF_KEY = 'prefs.v1';
  var LAST_REFRESH_KEY = 'meta.lastRefreshAt';

  var REFRESH_MIN_ON_SECONDS = 15;
  var REFRESH_MAX_SECONDS = 3600;
  var REFRESH_PRESETS = [0, 15, 30, 60, 120, 300];
  var THEMES = ['auto', 'light', 'dark'];

  var NOTIFY_LIMITS = Object.freeze({ title: 100, body: 500 });
  var NOTIFY_SKIP_LABELS = Object.freeze({
    MASTER_DISABLED: '通知总开关已关闭',
    DND: '勿扰模式开启中',
    PLUGIN_DISABLED: '该插件的通知已关闭'
  });

  var DEFAULT_REQUEST_TIMEOUT_MS = 25000;
  var RATE_LIMIT_DEFAULT_RETRY_SECONDS = 30;

  // 与 manifest.platformScopes 一一对应（仅用于 UI 展示；实际门禁由宿主 + manifest 决定）。
  var PLATFORM_SCOPES = Object.freeze([
    Object.freeze({
      id: 'platform.me.read',
      domain: 'me',
      title: '账号与权限',
      calls: ['GET /me', 'GET /me/permissions']
    }),
    Object.freeze({
      id: 'platform.characters.read',
      domain: 'characters',
      title: '角色清单',
      calls: ['GET /characters/reports/me', 'GET /characters/reports（仅橙/黄马）']
    }),
    Object.freeze({
      id: 'platform.esi.read',
      domain: 'esi',
      title: 'ESI 角色档案',
      calls: ['GET /esi/characters/{id}']
    })
  ]);

  // 本文件出现的全部平台路径（相对 /api/v1；宿主拼接前缀并按允许清单校验）。
  var PLATFORM_ENDPOINTS = Object.freeze({
    me: '/me',
    permissions: '/me/permissions',
    myReports: '/characters/reports/me',
    adminReports: '/characters/reports',
    esiCharacterPrefix: '/esi/characters/'
  });

  var TIER_LABELS = Object.freeze({
    orange: '橙马 · 管理员',
    yellow: '黄马 · 领队',
    blue: '蓝马 · 成员',
    green: '绿马 · 成员'
  });
  var ROLE_LABELS = Object.freeze({
    admin: '管理员',
    leader: '领队',
    member: '成员'
  });
  var SERVER_LABELS = Object.freeze({
    tranquility: '世界服',
    serenity: '国服'
  });

  // ── 小工具 ──────────────────────────────────────────────────────────────
  function hasOwn(object, key) {
    return Object.prototype.hasOwnProperty.call(object, key);
  }

  function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function stringOrNull(value) {
    return typeof value === 'string' ? value : null;
  }

  function nonEmptyStringOrNull(value) {
    return typeof value === 'string' && value.trim() !== '' ? value : null;
  }

  function stringArray(value) {
    if (!Array.isArray(value)) {
      return [];
    }
    return value.filter(function (item) {
      return typeof item === 'string';
    });
  }

  function asSafeInt(value) {
    if (typeof value !== 'number' || !isFinite(value) || Math.floor(value) !== value) {
      return null;
    }
    if (value > 9007199254740991 || value < -9007199254740991) {
      return null;
    }
    return value;
  }

  function asPositiveInt(value) {
    var number = asSafeInt(value);
    return number !== null && number > 0 ? number : null;
  }

  function asNonNegativeInt(value) {
    var number = asSafeInt(value);
    return number !== null && number >= 0 ? number : null;
  }

  function charLength(text) {
    return Array.from(text).length;
  }

  function defaultPrefs() {
    return { compact: false, refreshSeconds: 60, theme: 'auto', notifyOnSave: false };
  }

  // ── 宿主探测 ────────────────────────────────────────────────────────────
  /**
   * 检测 window.ybbubbleHost 是否可用。
   * 返回 { status: 'ready' | 'missing' | 'incompatible', host, missing, optional }。
   * 必需：platform.request、kv.get、kv.set；其余（kv.onChange / notify.send / log / getContext）为可选。
   */
  function detectHost(win) {
    var scope = win || (typeof window !== 'undefined' ? window : null);
    var host = scope ? scope.ybbubbleHost : null;
    if (!host || typeof host !== 'object') {
      return { status: 'missing', host: null, missing: ['window.ybbubbleHost'], optional: null };
    }
    var missing = [];
    if (!host.platform || typeof host.platform.request !== 'function') {
      missing.push('platform.request');
    }
    if (!host.kv || typeof host.kv.get !== 'function') {
      missing.push('kv.get');
    }
    if (!host.kv || typeof host.kv.set !== 'function') {
      missing.push('kv.set');
    }
    var optional = {
      kvOnChange: !!(host.kv && typeof host.kv.onChange === 'function'),
      notifySend: !!(host.notify && typeof host.notify.send === 'function'),
      log: typeof host.log === 'function',
      getContext: typeof host.getContext === 'function' || typeof host.ready === 'function'
    };
    if (missing.length > 0) {
      return { status: 'incompatible', host: host, missing: missing, optional: optional };
    }
    return { status: 'ready', host: host, missing: [], optional: optional };
  }

  function safeLog(host, level, message, fields) {
    try {
      if (!host || typeof host.log !== 'function') {
        return;
      }
      var pending = host.log(level, message, fields);
      if (pending && typeof pending.then === 'function') {
        pending.then(function () {}, function () {});
      }
    } catch (ignored) {
      /* 调试日志失败不影响任何功能。 */
    }
  }

  // ── 错误归一化 ──────────────────────────────────────────────────────────
  function makeError(kind, code, message, extra) {
    var error = {
      kind: kind,
      code: code || 'UNKNOWN',
      message: message || '调用失败，请稍后重试。',
      detail: null,
      reason: null,
      status: null,
      requestId: null,
      scope: null,
      retryAfter: null
    };
    if (extra) {
      Object.keys(extra).forEach(function (key) {
        if (extra[key] !== undefined) {
          error[key] = extra[key];
        }
      });
    }
    return error;
  }

  /** 把宿主桥抛出的错误（含 details 为 JSON 字符串的旧形态）拆成普通字段。 */
  function unpackHostError(error) {
    var out = { code: 'BRIDGE_ERROR', message: '', reason: null, scope: null, retryAfter: null };
    if (typeof error === 'string') {
      out.message = error;
      return out;
    }
    if (!error || typeof error !== 'object') {
      return out;
    }
    if (typeof error.code === 'string' && error.code !== '') {
      out.code = error.code;
    }
    if (typeof error.message === 'string') {
      out.message = error.message;
    }
    var details = error.details;
    if (typeof details === 'string') {
      try {
        details = JSON.parse(details);
      } catch (ignored) {
        details = null;
      }
    }
    if (isObject(details)) {
      if (typeof details.reason === 'string') {
        out.reason = details.reason;
      }
      if (typeof details.scope === 'string') {
        out.scope = details.scope;
      }
      if (typeof details.retryAfter === 'number' && isFinite(details.retryAfter)) {
        out.retryAfter = Math.max(1, Math.ceil(details.retryAfter));
      }
    }
    if (typeof error.retryAfter === 'number' && isFinite(error.retryAfter)) {
      out.retryAfter = Math.max(1, Math.ceil(error.retryAfter));
    }
    return out;
  }

  var UPSTREAM_REASON_MAP = {
    TIMEOUT: ['network', '请求超时，请检查网络后重试。'],
    NETWORK: ['network', '网络异常，无法连接平台服务，请检查网络后重试。'],
    TOKEN_NETWORK: ['network', '获取登录凭据时网络失败，请稍后重试。'],
    TRANSPORT_UNAVAILABLE: ['network', '平台上游传输暂不可用，请稍后重试。'],
    TOKEN_UNAVAILABLE: ['auth', '当前登录凭据暂不可用，请重新登录后再试。'],
    TOKEN_INVALID: ['auth', '当前登录凭据无效，请重新登录后再试。'],
    RESPONSE_TOO_LARGE: ['server', '平台响应数据超过宿主允许的大小上限。'],
    PLATFORM_NOT_CONFIGURED: ['server', '平台只读代理尚未就绪（宿主未配置平台地址）。'],
    PLATFORM_PROXY_UNAVAILABLE: ['server', '平台只读代理尚未就绪（宿主未能初始化平台客户端）。']
  };

  /** 把宿主桥错误（reject 值）映射为面向用户的 {kind, code, message, ...}。 */
  function classifyHostError(error) {
    var raw = unpackHostError(error);
    var code = raw.code;
    var detail = raw.message || null;
    var base = { detail: detail, reason: raw.reason, scope: raw.scope, retryAfter: raw.retryAfter };
    if (code === 'TOKEN_EXPIRED') {
      return makeError('auth', code, '尚未登录或登录已失效，请重新登录后再试。', base);
    }
    if (code === 'SCOPE_NOT_GRANTED') {
      var scopeText = raw.scope || '未知范围';
      var scopeMessage = raw.reason === 'SCOPE_NOT_DECLARED'
        ? '插件 manifest 未声明所需只读范围：' + scopeText + '。'
        : '安装时未授予只读范围：' + scopeText + '；请重新安装并授权该插件。';
      return makeError('scope', code, scopeMessage, base);
    }
    if (code === 'RATE_LIMITED') {
      var seconds = raw.retryAfter || RATE_LIMIT_DEFAULT_RETRY_SECONDS;
      return makeError(
        'rate_limited',
        code,
        '平台调用过于频繁（宿主限制 60 次/分钟/插件），请在 ' + seconds + ' 秒后重试。',
        { detail: detail, reason: raw.reason, retryAfter: seconds, scope: raw.scope }
      );
    }
    if (code === 'PERMISSION_DENIED') {
      var deniedMessage;
      if (raw.reason === 'PLATFORM_TARGET_NOT_ALLOWED') {
        deniedMessage = '该平台 API 目标不在宿主只读允许清单内，已被宿主在本地拦截。';
      } else if (raw.reason === 'PLUGINS_DISABLED' || raw.reason === 'PLUGIN_DISABLED') {
        deniedMessage = '插件功能当前未启用（PLUGINS_DISABLED / PLUGIN_DISABLED）。';
      } else if (raw.reason === 'UNKNOWN_SURFACE' || raw.reason === 'INVALID_CALLER') {
        deniedMessage = '宿主未能识别当前插件表面，请关闭后重新打开侧栏。';
      } else {
        deniedMessage = '宿主拒绝了本次调用' + (detail ? '：' + detail : '。');
      }
      return makeError('host', code, deniedMessage, base);
    }
    if (code === 'CAPABILITY_NOT_DECLARED') {
      return makeError('capability', code, '插件 manifest 未声明所需能力' + (detail ? '：' + detail : '。'), base);
    }
    if (code === 'NOT_IMPLEMENTED') {
      return makeError('not_implemented', code, '当前宿主版本尚未实现该接口，请更新客户端后重试。', base);
    }
    if (code === 'UPSTREAM_ERROR') {
      var mapped = UPSTREAM_REASON_MAP[raw.reason];
      if (mapped) {
        return makeError(mapped[0], code, mapped[1], { detail: detail, reason: raw.reason, scope: raw.scope, retryAfter: raw.retryAfter });
      }
      return makeError('server', code, '平台只读代理暂时不可用，请稍后重试。', base);
    }
    if (code === 'INVALID_ARGUMENT') {
      return makeError('invalid', code, '请求参数被宿主拒绝' + (detail ? '：' + detail : '。'), base);
    }
    if (code === 'NOT_FOUND') {
      return makeError('not_found', code, '宿主未找到所需资源' + (detail ? '：' + detail : '。'), base);
    }
    if (code === 'INTERNAL_ERROR') {
      return makeError('host', code, '宿主发生异常' + (detail ? '：' + detail : '，请稍后重试。'), base);
    }
    return makeError('unknown', code, detail || '调用失败，请稍后重试。', base);
  }

  /** 本地 KV 读写错误映射（StorageError 码原样透传）。 */
  function classifyStorageError(error, action) {
    var raw = unpackHostError(error);
    var verb = action === 'write' ? '写入' : '读取';
    var message;
    if (raw.code === 'CORRUPT_KV') {
      message = '本地设置存储损坏（CORRUPT_KV）。请在插件页清除该插件数据后重试。';
    } else if (raw.code === 'STORAGE_ERROR') {
      message = '本地设置' + verb + '失败（STORAGE_ERROR），请稍后重试。';
    } else if (raw.code === 'INTERNAL_ERROR') {
      message = '插件存储服务尚未就绪（INTERNAL_ERROR），请重新打开侧栏或重启客户端。';
    } else if (raw.code === 'INVALID_ARGUMENT') {
      message = '本地设置请求参数不合法（INVALID_ARGUMENT）。';
    } else {
      message = '本地设置' + verb + '失败（' + raw.code + '），请稍后重试。';
    }
    return makeError('storage', raw.code, message, { detail: raw.message || null, reason: raw.reason });
  }

  function notifySkipLabel(reason) {
    if (typeof reason !== 'string' || reason === '') {
      return '未知原因';
    }
    return NOTIFY_SKIP_LABELS[reason] || ('未知原因：' + reason);
  }

  function classifyNotifyError(error) {
    var raw = unpackHostError(error);
    var detail = raw.message || null;
    var base = { detail: detail, reason: raw.reason };
    if (raw.code === 'CAPABILITY_NOT_DECLARED') {
      return makeError('capability', raw.code, '插件 manifest 未声明 notify.send 能力，宿主已拒绝发送通知。', base);
    }
    if (raw.code === 'INVALID_ARGUMENT') {
      if (raw.reason === 'TITLE_TOO_LONG') {
        return makeError('invalid', raw.code, '通知标题超过 100 字符上限。', base);
      }
      if (raw.reason === 'BODY_TOO_LONG') {
        return makeError('invalid', raw.code, '通知正文超过 500 字符上限。', base);
      }
      if (raw.reason === 'MISSING_TITLE' || raw.reason === 'INVALID_TITLE') {
        return makeError('invalid', raw.code, '通知标题缺失或不是字符串。', base);
      }
      if (raw.reason === 'MISSING_BODY' || raw.reason === 'INVALID_BODY') {
        return makeError('invalid', raw.code, '通知正文缺失或不是字符串。', base);
      }
      return makeError('invalid', raw.code, '通知参数被宿主拒绝' + (detail ? '：' + detail : '。'), base);
    }
    if (raw.code === 'INTERNAL_ERROR') {
      if (raw.reason === 'NOTIFICATION_BACKEND_FAILED') {
        return makeError('host', raw.code, '系统通知发送失败（宿主通知后端不可用，可能未授予系统通知权限）。', base);
      }
      return makeError('host', raw.code, '通知发送失败' + (detail ? '：' + detail : '。'), base);
    }
    if (raw.code === 'PERMISSION_DENIED') {
      return makeError('host', raw.code, '插件未启用或当前宿主拒绝发送通知。', base);
    }
    return makeError('unknown', raw.code, '通知发送失败' + (detail ? '：' + detail : '。'), base);
  }

  // ── 平台只读 API ────────────────────────────────────────────────────────
  /**
   * 把 host.platform.request 的结果 {status, data} 归一化。
   * 2xx → ok；401/403/404/429/5xx 等 → 结构化 error（上游 message/request_id 仅作展示与排障）。
   */
  function classifyPlatformResponse(response, request) {
    var scope = request && typeof request.scope === 'string' ? request.scope : null;
    if (!isObject(response) || typeof response.status !== 'number' || !isFinite(response.status) || !hasOwn(response, 'data')) {
      return {
        ok: false,
        status: null,
        data: null,
        error: makeError('invalid', 'BAD_BRIDGE_RESPONSE', '宿主返回了无法识别的平台响应（预期 {status, data}）。', { scope: scope })
      };
    }
    var status = response.status;
    var data = response.data;
    if (status >= 200 && status < 300) {
      return { ok: true, status: status, data: data, error: null };
    }
    var body = isObject(data) ? data : {};
    var code = typeof body.code === 'string' ? body.code : 'HTTP_' + status;
    var upstreamMessage = typeof body.message === 'string' ? body.message : null;
    var requestId = typeof body.request_id === 'string'
      ? body.request_id
      : (typeof body.requestId === 'string' ? body.requestId : null);
    var retryAfter = null;
    if (isObject(body.details) && typeof body.details.retryAfter === 'number' && isFinite(body.details.retryAfter)) {
      retryAfter = Math.max(1, Math.ceil(body.details.retryAfter));
    }
    function upstreamError(kind, message) {
      return {
        ok: false,
        status: status,
        data: data,
        error: makeError(kind, code, message, {
          detail: upstreamMessage,
          status: status,
          requestId: requestId,
          scope: scope,
          retryAfter: retryAfter,
          reason: typeof body.reason === 'string' ? body.reason : null
        })
      };
    }
    if (status === 401) {
      return upstreamError('auth', '尚未登录或登录已失效（HTTP 401），请重新登录后再试。');
    }
    if (status === 403) {
      return upstreamError('forbidden', '权限不足（HTTP 403）：当前账号没有读取该数据的权限。');
    }
    if (status === 404) {
      return upstreamError('not_found', '未找到对应数据（HTTP 404）。');
    }
    if (status === 429) {
      return upstreamError(
        'rate_limited',
        retryAfter !== null
          ? '上游平台限流（HTTP 429），请在 ' + retryAfter + ' 秒后重试。'
          : '上游平台限流（HTTP 429），请稍后重试。'
      );
    }
    if (status >= 500) {
      return upstreamError('server', '平台服务暂时不可用（HTTP ' + status + '），请稍后重试。');
    }
    return upstreamError('http', '平台返回了非成功状态（HTTP ' + status + '）。');
  }

  /**
   * 调用 host.platform.request。永不 reject：总是 resolve 为
   * { ok, status, data, error, elapsedMs }。
   */
  function requestPlatform(host, request, options) {
    var opts = options || {};
    var timeoutMs = typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_REQUEST_TIMEOUT_MS;
    var startedAt = Date.now();
    return new Promise(function (resolve) {
      var settled = false;
      var timer = null;
      function finish(result) {
        if (settled) {
          return;
        }
        settled = true;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        result.elapsedMs = Math.max(0, Date.now() - startedAt);
        resolve(result);
      }
      try {
        if (!host || !host.platform || typeof host.platform.request !== 'function') {
          finish({
            ok: false,
            status: null,
            data: null,
            error: makeError('host_missing', 'HOST_UNAVAILABLE', '未检测到 window.ybbubbleHost 的 platform.request，当前页面可能不在 YBBubble 插件宿主中运行。', {})
          });
          return;
        }
        var params = { method: request.method || 'GET', path: request.path };
        if (request.query !== undefined && request.query !== null) {
          params.query = request.query;
        }
        if (request.body !== undefined && request.body !== null) {
          params.body = request.body;
        }
        timer = setTimeout(function () {
          finish({
            ok: false,
            status: null,
            data: null,
            error: makeError(
              'network',
              'CLIENT_TIMEOUT',
              '等待宿主响应超时（' + Math.round(timeoutMs / 1000) + ' 秒），请稍后重试。',
              { reason: 'CLIENT_TIMEOUT' }
            )
          });
        }, timeoutMs);
        Promise.resolve(host.platform.request(params)).then(function (response) {
          finish(classifyPlatformResponse(response, request));
        }, function (error) {
          finish({ ok: false, status: null, data: null, error: classifyHostError(error) });
        });
      } catch (error) {
        finish({ ok: false, status: null, data: null, error: classifyHostError(error) });
      }
    });
  }

  // ── 平台 DTO → 视图模型（对平台返回做形状防御；不伪造字段） ─────────────
  function normalizeMe(data) {
    if (!isObject(data)) {
      return null;
    }
    var tier = isObject(data.tier) ? data.tier : {};
    var userId = asPositiveInt(data.user_id);
    var characterName = nonEmptyStringOrNull(data.character_name);
    var voiceName = nonEmptyStringOrNull(data.voice_name);
    var displayName = characterName || voiceName || (userId !== null ? '用户 #' + userId : '当前用户');
    return {
      userId: userId,
      characterId: asPositiveInt(data.character_id),
      characterName: characterName,
      voiceName: voiceName,
      displayName: displayName,
      tag: nonEmptyStringOrNull(data.tag),
      tierGlobal: stringOrNull(tier.global),
      tierChannel: stringOrNull(tier.channel),
      channelId: asPositiveInt(tier.channel_id),
      roles: stringArray(data.roles),
      scopes: stringArray(data.scopes)
    };
  }

  function normalizePermissions(data) {
    if (!isObject(data)) {
      return null;
    }
    var tier = isObject(data.tier) ? data.tier : {};
    return {
      userId: asPositiveInt(data.user_id),
      characterId: asPositiveInt(data.character_id),
      roles: stringArray(data.roles),
      scopes: stringArray(data.scopes),
      tierGlobal: stringOrNull(tier.global),
      tierChannel: stringOrNull(tier.channel),
      channelTiers: Array.isArray(data.channel_tiers) ? data.channel_tiers.length : 0,
      fetchedAt: stringOrNull(data.fetched_at),
      etag: stringOrNull(data.etag)
    };
  }

  function normalizeCharacter(raw) {
    if (!isObject(raw)) {
      return null;
    }
    var id = asPositiveInt(raw.character_id);
    if (id === null) {
      return null;
    }
    return {
      characterId: id,
      name: nonEmptyStringOrNull(raw.name) || ('角色 #' + id),
      corporationId: asPositiveInt(raw.corporation_id),
      server: nonEmptyStringOrNull(raw.server),
      modifiedAt: stringOrNull(raw.modified_at)
    };
  }

  function normalizeReportSummary(raw) {
    if (!isObject(raw)) {
      return null;
    }
    var characters = null;
    if (Array.isArray(raw.characters)) {
      characters = raw.characters.map(normalizeCharacter).filter(function (item) {
        return item !== null;
      });
    }
    return {
      reportId: stringOrNull(raw.report_id),
      accountCharacterId: asPositiveInt(raw.account_character_id),
      source: stringOrNull(raw.source),
      scannedAt: stringOrNull(raw.scanned_at),
      receivedCount: asNonNegativeInt(raw.received_count),
      rejectedCount: asNonNegativeInt(raw.rejected_count),
      characterCount: asNonNegativeInt(raw.character_count),
      characters: characters
    };
  }

  /** GET /characters/reports/me → { latest, characters, history }；非数组返回 null。 */
  function normalizeReports(data) {
    if (!Array.isArray(data)) {
      return null;
    }
    var reports = data.map(normalizeReportSummary).filter(function (item) {
      return item !== null;
    });
    var latest = reports.length > 0 ? reports[0] : null;
    var characters = latest && Array.isArray(latest.characters) ? latest.characters : [];
    var seen = {};
    characters = characters.filter(function (item) {
      var key = String(item.characterId);
      if (hasOwn(seen, key)) {
        return false;
      }
      seen[key] = true;
      return true;
    });
    return { latest: latest, characters: characters, history: reports.slice(1) };
  }

  /** GET /esi/characters/{id} → { stale, fetchedAt, profile }；形状不符返回 null。 */
  function normalizeEsiResponse(data, requestedCharacterId) {
    if (!isObject(data) || !isObject(data.data)) {
      return null;
    }
    var raw = data.data;
    var fallbackId = asPositiveInt(requestedCharacterId);
    var securityStatus = null;
    if (typeof raw.security_status === 'number' && isFinite(raw.security_status)) {
      securityStatus = raw.security_status;
    }
    return {
      stale: data.stale === true,
      fetchedAt: stringOrNull(data.fetched_at),
      profile: {
        characterId: asPositiveInt(raw.character_id) || fallbackId,
        name: nonEmptyStringOrNull(raw.name),
        description: nonEmptyStringOrNull(raw.description),
        birthday: stringOrNull(raw.birthday),
        title: nonEmptyStringOrNull(raw.title),
        gender: stringOrNull(raw.gender),
        corporationId: asPositiveInt(raw.corporation_id),
        allianceId: asPositiveInt(raw.alliance_id),
        raceId: asPositiveInt(raw.race_id),
        bloodlineId: asPositiveInt(raw.bloodline_id),
        securityStatus: securityStatus
      }
    };
  }

  /** GET /characters/reports（报告汇总）→ { items, nextCursor }；形状不符返回 null。 */
  function normalizeAdminReports(data) {
    if (!isObject(data) || !Array.isArray(data.items)) {
      return null;
    }
    var items = data.items.map(function (raw) {
      if (!isObject(raw)) {
        return null;
      }
      return {
        reportId: stringOrNull(raw.report_id),
        accountCharacterId: asPositiveInt(raw.account_character_id),
        source: stringOrNull(raw.source),
        scannedAt: stringOrNull(raw.scanned_at),
        receivedCount: asNonNegativeInt(raw.received_count),
        rejectedCount: asNonNegativeInt(raw.rejected_count),
        characterCount: asNonNegativeInt(raw.character_count)
      };
    }).filter(function (item) {
      return item !== null;
    });
    return { items: items, nextCursor: stringOrNull(data.next_cursor) };
  }

  // ── 数据编排 ────────────────────────────────────────────────────────────
  /**
   * 首次/刷新读取：并行 GET /me、/me/permissions、/characters/reports/me，
   * 若最新快照有角色则再 GET /esi/characters/{selected}（选中角色优先，否则第一个）。
   * 每次调用 3 或 4 次，全部只读；不重试、不绕过 429/401/403。
   * 返回视图（不做 DOM）；所有错误保留在各自结果中，部分失败不影响其它面板。
   */
  async function loadDashboard(host, options) {
    var opts = options || {};
    var nowFn = typeof opts.now === 'function' ? opts.now : function () { return Date.now(); };
    var requestOptions = { timeoutMs: opts.timeoutMs };
    var preferredId = asPositiveInt(opts.selectedCharacterId);

    var results = await Promise.all([
      requestPlatform(host, { method: 'GET', path: PLATFORM_ENDPOINTS.me, scope: 'platform.me.read' }, requestOptions),
      requestPlatform(host, { method: 'GET', path: PLATFORM_ENDPOINTS.permissions, scope: 'platform.me.read' }, requestOptions),
      requestPlatform(host, { method: 'GET', path: PLATFORM_ENDPOINTS.myReports, query: { limit: 10 }, scope: 'platform.characters.read' }, requestOptions)
    ]);
    var meResult = results[0];
    var permissionsResult = results[1];
    var reportsResult = results[2];
    var callCount = 3;

    var authRequired = [meResult, permissionsResult, reportsResult].some(function (result) {
      return !result.ok && result.error && result.error.kind === 'auth';
    });

    var reportsView = null;
    var reportsShapeError = null;
    if (reportsResult.ok) {
      reportsView = normalizeReports(reportsResult.data);
      if (reportsView === null) {
        reportsShapeError = makeError('invalid', 'UNEXPECTED_SHAPE', '角色清单响应格式与预期不符（预期为数组）。', { scope: 'platform.characters.read' });
      }
    }
    var characters = reportsView ? reportsView.characters : [];
    var selectedCharacterId = null;
    if (characters.length > 0) {
      var preferredAvailable = preferredId !== null && characters.some(function (item) {
        return item.characterId === preferredId;
      });
      selectedCharacterId = preferredAvailable ? preferredId : characters[0].characterId;
    }

    var esiResult = null;
    var esiView = null;
    var esiShapeError = null;
    if (!authRequired && reportsResult.ok && reportsView !== null && selectedCharacterId !== null) {
      esiResult = await requestPlatform(host, {
        method: 'GET',
        path: PLATFORM_ENDPOINTS.esiCharacterPrefix + String(selectedCharacterId),
        scope: 'platform.esi.read'
      }, requestOptions);
      callCount += 1;
      if (esiResult.ok) {
        esiView = normalizeEsiResponse(esiResult.data, selectedCharacterId);
        if (esiView === null) {
          esiShapeError = makeError('invalid', 'UNEXPECTED_SHAPE', 'ESI 角色档案响应格式与预期不符（预期 {data:{name,...}, stale, fetched_at}）。', { scope: 'platform.esi.read' });
        }
      }
    }

    return {
      session: authRequired ? 'unauthenticated' : (meResult.ok ? 'authenticated' : 'unavailable'),
      authRequired: authRequired,
      me: meResult,
      permissions: permissionsResult,
      reports: reportsResult,
      meView: meResult.ok ? normalizeMe(meResult.data) : null,
      permissionsView: permissionsResult.ok ? normalizePermissions(permissionsResult.data) : null,
      reportsView: reportsView,
      reportsShapeError: reportsShapeError,
      latest: reportsView ? reportsView.latest : null,
      history: reportsView ? reportsView.history : [],
      characters: characters,
      selectedCharacterId: selectedCharacterId,
      esi: esiResult,
      esiView: esiView,
      esiShapeError: esiShapeError,
      callCount: callCount,
      finishedAt: new Date(nowFn()).toISOString()
    };
  }

  /** 点选角色：GET /esi/characters/{id}；返回与 requestPlatform 相同形状并附 view/shapeError。 */
  async function loadEsiForCharacter(host, characterId, options) {
    var id = asPositiveInt(characterId);
    if (id === null) {
      return {
        ok: false,
        status: null,
        data: null,
        characterId: null,
        view: null,
        shapeError: null,
        error: makeError('invalid', 'INVALID_CHARACTER_ID', '无效的角色 ID，无法查询 ESI 档案。', { scope: 'platform.esi.read' })
      };
    }
    var result = await requestPlatform(host, {
      method: 'GET',
      path: PLATFORM_ENDPOINTS.esiCharacterPrefix + String(id),
      scope: 'platform.esi.read'
    }, { timeoutMs: options && options.timeoutMs });
    var view = null;
    var shapeError = null;
    if (result.ok) {
      view = normalizeEsiResponse(result.data, id);
      if (view === null) {
        shapeError = makeError('invalid', 'UNEXPECTED_SHAPE', 'ESI 角色档案响应格式与预期不符（预期 {data:{name,...}, stale, fetched_at}）。', { scope: 'platform.esi.read' });
      }
    }
    return {
      ok: result.ok,
      status: result.status,
      data: result.data,
      error: result.error,
      elapsedMs: result.elapsedMs,
      characterId: id,
      view: view,
      shapeError: shapeError
    };
  }

  /**
   * 查询报告汇总视图（GET /characters/reports?limit=10）。
   * 仅橙马/黄马可读；其他账号收到平台返回 403 原样展示，不做任何绕过或降级伪造。
   */
  async function loadAdminReports(host, options) {
    var opts = options || {};
    var result = await requestPlatform(host, {
      method: 'GET',
      path: PLATFORM_ENDPOINTS.adminReports,
      query: { limit: 10 },
      scope: 'platform.characters.read'
    }, { timeoutMs: opts.timeoutMs });
    if (!result.ok) {
      return result;
    }
    var view = normalizeAdminReports(result.data);
    if (view === null) {
      return {
        ok: false,
        status: result.status,
        data: result.data,
        error: makeError('invalid', 'UNEXPECTED_SHAPE', '报告汇总响应格式与预期不符（预期 {items, next_cursor}）。', { scope: 'platform.characters.read' })
      };
    }
    return { ok: true, status: result.status, data: result.data, view: view, error: null, elapsedMs: result.elapsedMs };
  }

  /** 读取宿主注入的上下文（ready/getContext → {pluginId, version, surface, instanceId}）。 */
  async function loadHostContext(host) {
    try {
      var fn = null;
      if (host) {
        if (typeof host.getContext === 'function') {
          fn = host.getContext;
        } else if (typeof host.ready === 'function') {
          fn = host.ready;
        }
      }
      if (!fn) {
        return { ok: false, context: null, error: '宿主未提供 getContext/ready。' };
      }
      var raw = await fn.call(host);
      if (!isObject(raw)) {
        return { ok: false, context: null, error: '宿主上下文格式与预期不符。' };
      }
      return {
        ok: true,
        context: {
          pluginId: stringOrNull(raw.pluginId),
          version: stringOrNull(raw.version),
          surface: stringOrNull(raw.surface),
          instanceId: stringOrNull(raw.instanceId)
        },
        error: null
      };
    } catch (error) {
      var rawError = unpackHostError(error);
      return { ok: false, context: null, error: rawError.message || rawError.code };
    }
  }

  // ── KV 偏好 ─────────────────────────────────────────────────────────────
  function normalizeRefreshSeconds(value) {
    if (typeof value !== 'number' || !isFinite(value) || Math.floor(value) !== value) {
      return null;
    }
    if (value === 0) {
      return 0;
    }
    if (value < 0) {
      return null;
    }
    if (value < REFRESH_MIN_ON_SECONDS) {
      return REFRESH_MIN_ON_SECONDS;
    }
    if (value > REFRESH_MAX_SECONDS) {
      return REFRESH_MAX_SECONDS;
    }
    return value;
  }

  /** 宽松清洗已存储/外部传入的偏好：未知字段丢弃、非法值回退默认、小间隔夹到 15 秒。 */
  function sanitizePrefs(raw) {
    if (!isObject(raw)) {
      return defaultPrefs();
    }
    var refresh = normalizeRefreshSeconds(raw.refreshSeconds);
    return {
      compact: typeof raw.compact === 'boolean' ? raw.compact : false,
      refreshSeconds: refresh === null ? 60 : refresh,
      theme: THEMES.indexOf(raw.theme) !== -1 ? raw.theme : 'auto',
      notifyOnSave: typeof raw.notifyOnSave === 'boolean' ? raw.notifyOnSave : false
    };
  }

  /** 表单草稿校验（严格）：不静默夹值；失败返回 errors，供 UI 明示。 */
  function validatePrefsDraft(raw) {
    var source = isObject(raw) ? raw : {};
    var errors = [];
    var refresh = source.refreshSeconds;
    var refreshValid = typeof refresh === 'number' && isFinite(refresh) && Math.floor(refresh) === refresh && (refresh === 0 || (refresh >= REFRESH_MIN_ON_SECONDS && refresh <= REFRESH_MAX_SECONDS));
    if (!refreshValid) {
      errors.push({ field: 'refreshSeconds', message: '自动刷新间隔需为 0（关闭）或 ' + REFRESH_MIN_ON_SECONDS + '–' + REFRESH_MAX_SECONDS + ' 秒的整数。' });
    }
    if (THEMES.indexOf(source.theme) === -1) {
      errors.push({ field: 'theme', message: '主题只能为 auto / light / dark。' });
    }
    if (typeof source.compact !== 'boolean') {
      errors.push({ field: 'compact', message: '紧凑模式必须为布尔值。' });
    }
    if (typeof source.notifyOnSave !== 'boolean') {
      errors.push({ field: 'notifyOnSave', message: '保存后通知必须为布尔值。' });
    }
    if (errors.length > 0) {
      return { ok: false, prefs: null, errors: errors };
    }
    return {
      ok: true,
      prefs: {
        compact: source.compact,
        refreshSeconds: refresh,
        theme: source.theme,
        notifyOnSave: source.notifyOnSave
      },
      errors: []
    };
  }

  function prefsFromKvValue(value) {
    if (value === null || value === undefined) {
      return { prefs: defaultPrefs(), hadValue: false, valid: true };
    }
    if (!isObject(value)) {
      return { prefs: defaultPrefs(), hadValue: true, valid: false };
    }
    return { prefs: sanitizePrefs(value), hadValue: true, valid: true };
  }

  async function loadPrefs(host) {
    try {
      if (!host || !host.kv || typeof host.kv.get !== 'function') {
        throw { code: 'HOST_UNAVAILABLE', message: '宿主 KV 不可用' };
      }
      var raw = await host.kv.get(PREF_KEY);
      var parsed = prefsFromKvValue(raw);
      return { ok: true, prefs: parsed.prefs, hadValue: parsed.hadValue, valid: parsed.valid, raw: raw, error: null };
    } catch (error) {
      return { ok: false, prefs: defaultPrefs(), hadValue: false, valid: false, raw: null, error: classifyStorageError(error, 'read') };
    }
  }

  async function savePrefs(host, prefs) {
    var validation = validatePrefsDraft(prefs);
    if (!validation.ok) {
      return { ok: false, prefs: null, error: makeError('invalid', 'INVALID_PREFS', validation.errors[0].message, {}) };
    }
    try {
      if (!host || !host.kv || typeof host.kv.set !== 'function') {
        throw { code: 'HOST_UNAVAILABLE', message: '宿主 KV 不可用' };
      }
      await host.kv.set(PREF_KEY, validation.prefs);
      return { ok: true, prefs: validation.prefs, error: null };
    } catch (error) {
      return { ok: false, prefs: null, error: classifyStorageError(error, 'write') };
    }
  }

  async function loadLastRefresh(host) {
    try {
      if (!host || !host.kv || typeof host.kv.get !== 'function') {
        throw { code: 'HOST_UNAVAILABLE', message: '宿主 KV 不可用' };
      }
      var raw = await host.kv.get(LAST_REFRESH_KEY);
      return { ok: true, value: typeof raw === 'string' && raw !== '' ? raw : null, error: null };
    } catch (error) {
      return { ok: false, value: null, error: classifyStorageError(error, 'read') };
    }
  }

  async function saveLastRefresh(host, isoString) {
    try {
      if (!host || !host.kv || typeof host.kv.set !== 'function') {
        throw { code: 'HOST_UNAVAILABLE', message: '宿主 KV 不可用' };
      }
      var value = typeof isoString === 'string' && isoString !== '' ? isoString : new Date().toISOString();
      await host.kv.set(LAST_REFRESH_KEY, value);
      return { ok: true, value: value, error: null };
    } catch (error) {
      return { ok: false, value: null, error: classifyStorageError(error, 'write') };
    }
  }

  /** 订阅同插件其他 surface 的 KV 变更；host 不回推本 surface 自身写入。 */
  async function subscribeKvChanges(host, handler) {
    if (!host || !host.kv || typeof host.kv.onChange !== 'function') {
      return {
        ok: false,
        supported: false,
        error: makeError('unsupported', 'KV_ONCHANGE_UNAVAILABLE', '当前宿主未提供 kv.onChange；可手动重新读取设置。', {})
      };
    }
    try {
      await host.kv.onChange(function (payload) {
        try {
          handler(payload);
        } catch (ignored) {
          /* 回调异常不影响桥；下次刷新仍会校准。 */
        }
      });
      return { ok: true, supported: true, error: null };
    } catch (error) {
      return { ok: false, supported: true, error: classifyStorageError(error, 'read') };
    }
  }

  /** kv.onChange 推送 payload → {key, kind, hasNewValue, newValue, hasOldValue, oldValue}。 */
  function normalizeKvChange(payload) {
    if (!isObject(payload) || typeof payload.key !== 'string' || payload.key === '') {
      return null;
    }
    var hasNew = hasOwn(payload, 'newValue');
    var hasOld = hasOwn(payload, 'oldValue');
    return {
      key: payload.key,
      kind: stringOrNull(payload.kind),
      hasNewValue: hasNew,
      newValue: hasNew ? payload.newValue : undefined,
      hasOldValue: hasOld,
      oldValue: hasOld ? payload.oldValue : undefined
    };
  }

  // ── 通知 ────────────────────────────────────────────────────────────────
  function buildTestNotification() {
    return {
      title: 'YBBubble 样例 · 测试通知',
      body: '来自「账号与角色」侧栏样例的测试通知。若你看到这条消息，说明 notify.send 可用且未被通知偏好或勿扰模式拦截。'
    };
  }

  function buildSaveNotification(prefs) {
    var clean = sanitizePrefs(prefs);
    var parts = [clean.compact ? '紧凑模式已开启' : '紧凑模式已关闭'];
    parts.push(clean.refreshSeconds === 0 ? '自动刷新已关闭' : '自动刷新 ' + clean.refreshSeconds + ' 秒');
    return {
      title: 'YBBubble 样例 · 设置已保存',
      body: '侧栏显示偏好已保存：' + parts.join('，') + '。'
    };
  }

  /**
   * 调用 host.notify.send({title, body})。
   * 返回 {ok, skipped, id, reason, error}；skipped=true 是正常结果（用户关闭了通知/勿扰）。
   */
  async function sendNotification(host, payload) {
    var title = isObject(payload) && typeof payload.title === 'string' ? payload.title : '';
    var body = isObject(payload) && typeof payload.body === 'string' ? payload.body : '';
    if (title === '' || body === '') {
      return { ok: false, skipped: false, id: null, reason: null, error: makeError('invalid', 'NOTIFY_EMPTY', '通知标题与正文不能为空。', {}) };
    }
    if (charLength(title) > NOTIFY_LIMITS.title) {
      return { ok: false, skipped: false, id: null, reason: null, error: makeError('invalid', 'TITLE_TOO_LONG', '通知标题超过 ' + NOTIFY_LIMITS.title + ' 字符上限。', {}) };
    }
    if (charLength(body) > NOTIFY_LIMITS.body) {
      return { ok: false, skipped: false, id: null, reason: null, error: makeError('invalid', 'BODY_TOO_LONG', '通知正文超过 ' + NOTIFY_LIMITS.body + ' 字符上限。', {}) };
    }
    if (!host || !host.notify || typeof host.notify.send !== 'function') {
      return {
        ok: false,
        skipped: false,
        id: null,
        reason: null,
        error: makeError('capability', 'CAPABILITY_NOT_DECLARED', '当前宿主未提供 host.notify.send（manifest 需声明 notify.send 能力）。', {})
      };
    }
    try {
      var raw = await host.notify.send({ title: title, body: body });
      if (isObject(raw) && raw.skipped === true) {
        return { ok: true, skipped: true, id: null, reason: stringOrNull(raw.reason) || 'UNKNOWN', error: null };
      }
      var id = isObject(raw) && (typeof raw.id === 'string' || typeof raw.id === 'number') ? raw.id : null;
      return { ok: true, skipped: false, id: id, reason: null, error: null };
    } catch (error) {
      return { ok: false, skipped: false, id: null, reason: null, error: classifyNotifyError(error) };
    }
  }

  // ── 展示辅助（纯函数） ───────────────────────────────────────────────────
  function toDate(value) {
    if (value instanceof Date) {
      return isNaN(value.getTime()) ? null : value;
    }
    if (typeof value === 'string' || typeof value === 'number') {
      var parsed = new Date(value);
      return isNaN(parsed.getTime()) ? null : parsed;
    }
    return null;
  }

  function pad2(number) {
    return number < 10 ? '0' + number : String(number);
  }

  /** ISO/时间值 → 本地时间 "YYYY-MM-DD HH:mm:ss"；无法解析时原样截断展示（不抛错）。 */
  function formatDateTime(value) {
    if (value === null || value === undefined || value === '') {
      return '—';
    }
    var date = toDate(value);
    if (date !== null) {
      return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate()) + ' ' + pad2(date.getHours()) + ':' + pad2(date.getMinutes()) + ':' + pad2(date.getSeconds());
    }
    var text = String(value);
    return text.length <= 40 ? text : text.slice(0, 40) + '…';
  }

  /** 本地时间 "HH:mm:ss"；接受 Date/ISO；无法解析返回 "—"。 */
  function formatClock(value) {
    var date = value === undefined ? new Date() : toDate(value);
    if (date === null) {
      return '—';
    }
    return pad2(date.getHours()) + ':' + pad2(date.getMinutes()) + ':' + pad2(date.getSeconds());
  }

  function tierLabel(tier) {
    if (!tier) {
      return '未知身份';
    }
    return TIER_LABELS[tier] || String(tier);
  }

  function tierTone(tier) {
    return tier === 'orange' || tier === 'yellow' || tier === 'blue' || tier === 'green' ? tier : 'neutral';
  }

  function roleLabel(role) {
    return ROLE_LABELS[role] || String(role);
  }

  function serverLabel(server) {
    if (!server) {
      return '';
    }
    return SERVER_LABELS[server] || String(server);
  }

  function scopeInfo(scopeId) {
    for (var index = 0; index < PLATFORM_SCOPES.length; index += 1) {
      if (PLATFORM_SCOPES[index].id === scopeId) {
        return PLATFORM_SCOPES[index];
      }
    }
    return null;
  }

  return {
    // 常量
    PREF_KEY: PREF_KEY,
    LAST_REFRESH_KEY: LAST_REFRESH_KEY,
    REFRESH_MIN_ON_SECONDS: REFRESH_MIN_ON_SECONDS,
    REFRESH_MAX_SECONDS: REFRESH_MAX_SECONDS,
    REFRESH_PRESETS: REFRESH_PRESETS,
    THEMES: THEMES,
    NOTIFY_LIMITS: NOTIFY_LIMITS,
    DEFAULT_REQUEST_TIMEOUT_MS: DEFAULT_REQUEST_TIMEOUT_MS,
    RATE_LIMIT_DEFAULT_RETRY_SECONDS: RATE_LIMIT_DEFAULT_RETRY_SECONDS,
    PLATFORM_SCOPES: PLATFORM_SCOPES,
    PLATFORM_ENDPOINTS: PLATFORM_ENDPOINTS,
    // 宿主/日志
    detectHost: detectHost,
    safeLog: safeLog,
    // 平台
    requestPlatform: requestPlatform,
    classifyPlatformResponse: classifyPlatformResponse,
    classifyHostError: classifyHostError,
    loadDashboard: loadDashboard,
    loadEsiForCharacter: loadEsiForCharacter,
    loadAdminReports: loadAdminReports,
    loadHostContext: loadHostContext,
    normalizeMe: normalizeMe,
    normalizePermissions: normalizePermissions,
    normalizeReports: normalizeReports,
    normalizeEsiResponse: normalizeEsiResponse,
    normalizeAdminReports: normalizeAdminReports,
    // KV / 偏好
    defaultPrefs: defaultPrefs,
    sanitizePrefs: sanitizePrefs,
    validatePrefsDraft: validatePrefsDraft,
    prefsFromKvValue: prefsFromKvValue,
    loadPrefs: loadPrefs,
    savePrefs: savePrefs,
    loadLastRefresh: loadLastRefresh,
    saveLastRefresh: saveLastRefresh,
    subscribeKvChanges: subscribeKvChanges,
    normalizeKvChange: normalizeKvChange,
    classifyStorageError: classifyStorageError,
    // 通知
    buildTestNotification: buildTestNotification,
    buildSaveNotification: buildSaveNotification,
    sendNotification: sendNotification,
    notifySkipLabel: notifySkipLabel,
    // 展示辅助
    formatDateTime: formatDateTime,
    formatClock: formatClock,
    tierLabel: tierLabel,
    tierTone: tierTone,
    roleLabel: roleLabel,
    serverLabel: serverLabel,
    scopeInfo: scopeInfo
  };
});
