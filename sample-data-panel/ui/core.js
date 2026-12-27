/*
 * sample-data-panel · core.js
 * ---------------------------------------------------------------------------
 * 纯逻辑层：宿主探测、平台只读 API 调用与错误归一化、角色数据面板数据编排、KV 偏好/收藏、
 * 通知、surface.open 调用、展示辅助。无 DOM、无网络、无动态代码执行；所有平台数据只来自
 * window.ybbubbleHost（浏览器中挂到 window.SampleDataPanelCore，也支持 CommonJS 加载）。
 *
 * 接口说明：
 * - 平台只读代理：host.platform.request({method, path, query?, body?}) -> {status, data}；
 *   上游 HTTP 状态（401/403/404/429/5xx）原样透传；host 本地门禁/限流错误 reject
 *   {code, message, details?, retryAfter?}。
 *   本文件只使用只读允许清单中的 7 个平台目标（见 PLATFORM_ENDPOINTS / PLATFORM_CALLS）：
 *     GET  /me、/me/permissions、/characters/reports/me、/characters/reports、
 *          /esi/characters/{id}、/esi/universe/names?ids=...
 *     POST /characters/enrich（body 仅 {character_ids:[...]}，1..100 个）
 * - KV：host.kv.get/set/onChange；key 规则 [A-Za-z0-9._-]{1,128}；值为任意 JSON。
 * - 通知：host.notify.send({title, body}) -> {id, skipped:false} | {skipped:true, reason}；
 *   title ≤ 100、body ≤ 500 字符（Unicode 码点）。
 * - 驻留区：host.surface.open({type:"window"|"sidebar", id}) -> SurfaceView（可选能力）。
 * - 不调用 fs / hotkey / audio / openExternal / dialog / events；不写平台数据。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SampleDataPanelCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // ── 常量 ────────────────────────────────────────────────────────────────
  var PREF_KEY = 'prefs.v1';
  var FAVORITES_KEY = 'favorites.v1';
  var LAST_REFRESH_KEY = 'meta.lastRefreshAt';

  var REFRESH_MIN_ON_SECONDS = 15;
  var REFRESH_MAX_SECONDS = 3600;
  var REFRESH_PRESETS = [0, 15, 30, 60, 120, 300];
  var THEMES = ['auto', 'light', 'dark'];
  var MAX_FAVORITES = 100;
  var ENRICH_MAX_IDS = 100;
  var UNIVERSE_NAMES_MAX_IDS = 100;
  var MAX_SAFE_INTEGER = 9007199254740991;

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
      title: '角色报告与名称补全',
      calls: ['GET /characters/reports/me', 'POST /characters/enrich', 'GET /characters/reports（仅橙/黄马）']
    }),
    Object.freeze({
      id: 'platform.esi.read',
      domain: 'esi',
      title: 'ESI 档案与名称',
      calls: ['GET /esi/characters/{id}', 'GET /esi/universe/names?ids=…']
    })
  ]);

  // 本文件出现的全部平台路径（相对 /api/v1；宿主拼接前缀并按允许清单校验）。
  var PLATFORM_ENDPOINTS = Object.freeze({
    me: '/me',
    permissions: '/me/permissions',
    myReports: '/characters/reports/me',
    adminReports: '/characters/reports',
    enrich: '/characters/enrich',
    esiCharacterPrefix: '/esi/characters/',
    universeNames: '/esi/universe/names'
  });

  // 全部会发出的平台请求（静态检查核对调用面；无允许清单外目标、无写操作）。
  var PLATFORM_CALLS = Object.freeze([
    Object.freeze({ method: 'GET', path: '/me', scope: 'platform.me.read' }),
    Object.freeze({ method: 'GET', path: '/me/permissions', scope: 'platform.me.read' }),
    Object.freeze({ method: 'GET', path: '/characters/reports/me', scope: 'platform.characters.read' }),
    Object.freeze({ method: 'GET', path: '/characters/reports', scope: 'platform.characters.read' }),
    Object.freeze({ method: 'POST', path: '/characters/enrich', scope: 'platform.characters.read' }),
    Object.freeze({ method: 'GET', path: '/esi/characters/{id}', scope: 'platform.esi.read' }),
    Object.freeze({ method: 'GET', path: '/esi/universe/names', scope: 'platform.esi.read' })
  ]);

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
  var GENDER_LABELS = Object.freeze({
    male: '男',
    female: '女'
  });
  var NAME_CATEGORY_LABELS = Object.freeze({
    character: '角色',
    corporation: '军团',
    alliance: '联盟',
    faction: '势力',
    solar_system: '星系',
    constellation: '星座',
    region: '星域',
    station: '空间站',
    inventory_type: '物品',
    structure: '建筑'
  });
  var THEME_LABELS = Object.freeze({ auto: '跟随系统', light: '浅色', dark: '深色' });
  var SURFACE_LABELS = Object.freeze({ sidebar: '侧栏', window: '独立窗口', overlay: 'Overlay' });
  var ERROR_KIND_LABELS = Object.freeze({
    auth: '需要登录',
    scope: '未授权只读范围',
    rate: '限流中',
    forbidden: '无权限',
    notFound: '未找到',
    server: '服务异常',
    network: '网络/超时',
    unavailable: '平台代理未就绪',
    shape: '响应形状异常',
    invalid: '参数无效',
    unsupported: '宿主不支持',
    kv: '本地 KV 错误',
    notify: '通知错误',
    'host-missing': '未连接宿主',
    unknown: '未知错误'
  });

  // ── 基础判断 ────────────────────────────────────────────────────────────
  function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }
  function hasOwn(object, key) {
    return Object.prototype.hasOwnProperty.call(object, key);
  }
  function isPosInt(value) {
    return typeof value === 'number' && isFinite(value) && Math.floor(value) === value && value >= 1 && value <= MAX_SAFE_INTEGER;
  }
  function isInt(value) {
    return typeof value === 'number' && isFinite(value) && Math.floor(value) === value;
  }
  function intOrNull(value) {
    return isPosInt(value) ? value : null;
  }
  function stringOrNull(value) {
    return typeof value === 'string' && value.length > 0 ? value : null;
  }
  function stringList(value) {
    if (!Array.isArray(value)) return null;
    var out = [];
    for (var i = 0; i < value.length; i += 1) {
      if (typeof value[i] !== 'string') return null;
      out.push(value[i]);
    }
    return out;
  }
  function cloneValue(value) {
    if (value === undefined) return undefined;
    return JSON.parse(JSON.stringify(value));
  }
  function extend(target, extra) {
    var out = {};
    var key;
    for (key in target) {
      if (hasOwn(target, key)) out[key] = target[key];
    }
    if (extra) {
      for (key in extra) {
        if (hasOwn(extra, key) && extra[key] !== undefined) out[key] = extra[key];
      }
    }
    return out;
  }
  function truncate(text, max) {
    var chars = Array.from(String(text === null || text === undefined ? '' : text));
    if (chars.length <= max) return chars.join('');
    return chars.slice(0, Math.max(0, max - 1)).join('') + '…';
  }

  // ── 错误模型 ────────────────────────────────────────────────────────────
  function makeError(kind, code, message, extra) {
    var out = {
      kind: kind,
      code: code || 'UNKNOWN',
      message: message || '',
      status: null,
      requestId: null,
      retryAfter: null,
      scope: null,
      reason: null,
      details: null
    };
    if (extra) {
      for (var key in extra) {
        if (hasOwn(extra, key) && extra[key] !== undefined) out[key] = extra[key];
      }
    }
    return out;
  }

  function parseRetryAfter(value, fallback) {
    var number = null;
    if (typeof value === 'number' && isFinite(value)) number = value;
    else if (typeof value === 'string' && /^[0-9]+$/.test(value.trim())) number = Number(value.trim());
    if (number === null || number <= 0) return fallback;
    return Math.min(3600, Math.max(1, Math.ceil(number)));
  }

  function parseDetails(raw) {
    var details = raw;
    if (typeof details === 'string') {
      try {
        details = JSON.parse(details);
      } catch (error) {
        details = null;
      }
    }
    return isObject(details) ? details : null;
  }

  function classifyHostError(error) {
    var raw = isObject(error) ? error : {};
    var code = typeof raw.code === 'string' && raw.code ? raw.code : (isObject(error) ? 'BRIDGE_ERROR' : 'UNKNOWN');
    var message = typeof raw.message === 'string' ? raw.message : '';
    var details = parseDetails(raw.details);
    var reason = details && typeof details.reason === 'string' ? details.reason : null;
    var scope = details && typeof details.scope === 'string' ? details.scope : null;
    var retryAfter = parseRetryAfter(raw.retryAfter, null);
    if (retryAfter === null) retryAfter = parseRetryAfter(details && details.retryAfter, null);
    var base = { details: details, reason: reason, scope: scope, retryAfter: retryAfter };

    if (code === 'TOKEN_EXPIRED') {
      return makeError('auth', code, message || '登录已过期或当前未登录，请重新登录后再试。', base);
    }
    if (code === 'SCOPE_NOT_GRANTED' || code === 'SCOPE_NOT_DECLARED') {
      return makeError('scope', code, message || '该只读范围未在 manifest 声明或安装时未授予。', extend(base, { scope: scope || null }));
    }
    if (code === 'RATE_LIMITED') {
      return makeError('rate', code, message || '平台调用触发限流，请稍后重试。', extend(base, { retryAfter: retryAfter === null ? RATE_LIMIT_DEFAULT_RETRY_SECONDS : retryAfter }));
    }
    if (code === 'UPSTREAM_ERROR') {
      if (reason === 'TOKEN_UNAVAILABLE' || reason === 'TOKEN_INVALID' || reason === 'NOT_AUTHENTICATED' || reason === 'TOKEN_NETWORK') {
        return makeError('auth', code, message || '当前登录凭据不可用，请重新登录后再试。', base);
      }
      if (reason === 'PLATFORM_NOT_CONFIGURED' || reason === 'PLATFORM_PROXY_UNAVAILABLE' || reason === 'TRANSPORT_UNAVAILABLE') {
        return makeError('unavailable', code, message || '平台只读代理尚未就绪，请稍后重试。', base);
      }
      return makeError('network', code, message || '平台只读代理请求失败（网络/超时/响应异常），请稍后重试。', base);
    }
    if (code === 'PERMISSION_DENIED') {
      if (reason === 'PLATFORM_TARGET_NOT_ALLOWED') {
        return makeError('forbidden', code, message || '宿主拒绝：目标不在只读允许清单内。', base);
      }
      if (reason === 'PLUGIN_DISABLED') {
        return makeError('forbidden', code, '插件已停用或未启用，无法调用平台只读接口。', base);
      }
      return makeError('forbidden', code, message || '宿主拒绝本次调用（权限不足）。', base);
    }
    if (code === 'NOT_IMPLEMENTED') {
      return makeError('unsupported', code, message || '当前宿主未实现该能力（需要较新客户端）。', base);
    }
    if (code === 'INVALID_ARGUMENT') {
      return makeError('invalid', code, message || '请求参数不被宿主接受。', base);
    }
    if (code === 'CAPABILITY_NOT_DECLARED') {
      return makeError('forbidden', code, message || '插件未声明对应能力。', base);
    }
    if (code === 'NOT_FOUND') {
      return makeError('notFound', code, message || '请求的目标不存在。', base);
    }
    if (code === 'BRIDGE_ERROR') {
      return makeError('network', code, message || '宿主桥通信失败。', base);
    }
    return makeError('unknown', code, message || '宿主返回未知错误。', base);
  }

  // 分类 HTTP 响应：2xx -> {ok:true,...}；其余 -> {ok:false, error}（不把 401/403 等当异常吞掉）。
  function classifyPlatformResponse(response) {
    if (!isObject(response) || typeof response.status !== 'number' || !isFinite(response.status)) {
      return {
        ok: false,
        status: null,
        data: null,
        error: makeError('shape', 'UNEXPECTED_RESPONSE', '宿主返回的响应不是 {status, data} 形状，未按正常数据渲染。', { reason: 'UNEXPECTED_RESPONSE' })
      };
    }
    var status = response.status;
    var data = response.data === undefined ? null : response.data;
    if (status >= 200 && status < 300) {
      return { ok: true, status: status, data: data, error: null };
    }
    var body = isObject(data) ? data : {};
    var code = typeof body.code === 'string' && body.code ? body.code : null;
    var message = typeof body.message === 'string' && body.message ? body.message : null;
    var requestId = typeof body.request_id === 'string' && body.request_id ? body.request_id : null;
    var details = isObject(body.details) ? body.details : null;
    var reason = details && typeof details.reason === 'string' ? details.reason : null;
    var retryAfter = parseRetryAfter(details && details.retryAfter, null);
    if (retryAfter === null) retryAfter = parseRetryAfter(body.retryAfter, null);
    var extra = { status: status, requestId: requestId, reason: reason, details: details };

    if (status === 401) {
      return { ok: false, status: status, data: data, error: makeError('auth', code || 'AUTH_REQUIRED', message || '未登录或登录已失效，请重新登录后重试。', extra) };
    }
    if (status === 403) {
      return { ok: false, status: status, data: data, error: makeError('forbidden', code || 'AUTH_FORBIDDEN', message || '当前账号无权访问该资源（平台返回 403）。', extra) };
    }
    if (status === 404) {
      return { ok: false, status: status, data: data, error: makeError('notFound', code || 'NOT_FOUND', message || '未找到数据（HTTP 404）。', extra) };
    }
    if (status === 429) {
      return {
        ok: false,
        status: status,
        data: data,
        error: makeError('rate', code || 'RATE_LIMITED', message || '平台/上游触发限流（HTTP 429），请稍后重试。', extend(extra, { retryAfter: retryAfter === null ? RATE_LIMIT_DEFAULT_RETRY_SECONDS : retryAfter }))
      };
    }
    if (status >= 500) {
      return { ok: false, status: status, data: data, error: makeError('server', code || ('HTTP_' + status), message || ('平台暂时不可用（HTTP ' + status + '），请稍后重试。'), extra) };
    }
    if (status === 400 || status === 422) {
      return { ok: false, status: status, data: data, error: makeError('invalid', code || 'VALIDATION_ERROR', message || '请求参数被平台拒绝（HTTP ' + status + '）。', extra) };
    }
    return { ok: false, status: status, data: data, error: makeError('unknown', code || ('HTTP_' + status), message || ('平台返回 HTTP ' + status + '。'), extra) };
  }

  function shapeFail(result, label) {
    var messages = {
      ME: '/me 返回的账号数据形状异常',
      PERMISSIONS: '/me/permissions 返回的权限数据形状异常',
      REPORTS: '/characters/reports/me 返回的角色报告形状异常',
      ESI: '/esi/characters/{id} 返回的 ESI 档案形状异常',
      ENRICH: '/characters/enrich 返回的补全结果形状异常',
      NAMES: '/esi/universe/names 返回的名称数据形状异常',
      ADMIN: '/characters/reports 返回的报告汇总列表形状异常'
    };
    return {
      ok: false,
      status: result && typeof result.status === 'number' ? result.status : null,
      data: result ? result.data : null,
      error: makeError('shape', label + '_SHAPE', (messages[label] || (label + ' 响应形状异常')) + '，未渲染为正常数据。', { reason: label + '_SHAPE' })
    };
  }

  // ── 平台只读调用 ────────────────────────────────────────────────────────
  function buildEsiPath(characterId) {
    if (!isPosInt(characterId)) return null;
    return PLATFORM_ENDPOINTS.esiCharacterPrefix + String(characterId);
  }

  // 统一发请求：{method, path, query?, body?} -> {ok, status, data, error}；永不 reject。
  function requestPlatform(host, request, options) {
    var opts = options || {};
    return new Promise(function (resolve) {
      if (!host || !host.platform || typeof host.platform.request !== 'function') {
        resolve({
          ok: false,
          status: null,
          data: null,
          error: makeError('host-missing', 'HOST_MISSING', '未检测到插件宿主，无法调用平台只读接口。', { reason: 'HOST_MISSING' })
        });
        return;
      }
      var payload = { method: request.method, path: request.path };
      if (request.query !== undefined) payload.query = request.query;
      if (request.body !== undefined) payload.body = request.body;
      var timeoutMs = typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_REQUEST_TIMEOUT_MS;
      var settled = false;
      var timer = null;
      function finish(result) {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        resolve(result);
      }
      timer = setTimeout(function () {
        finish({
          ok: false,
          status: null,
          data: null,
          error: makeError('network', 'CLIENT_TIMEOUT', '请求超过 ' + Math.max(1, Math.round(timeoutMs / 1000)) + ' 秒未返回，已停止等待；可稍后重试。', { reason: 'CLIENT_TIMEOUT' })
        });
      }, timeoutMs);
      var pending;
      try {
        pending = host.platform.request(payload);
      } catch (error) {
        finish({ ok: false, status: null, data: null, error: classifyHostError(error) });
        return;
      }
      Promise.resolve(pending).then(function (response) {
        finish(classifyPlatformResponse(response));
      }, function (error) {
        finish({ ok: false, status: null, data: null, error: classifyHostError(error) });
      });
    });
  }

  // ── 数据归一化（防御读取；形状不符返回 null，由调用方转成 shape 错误）────────
  function normalizeTier(raw) {
    if (!isObject(raw)) return null;
    if (typeof raw.global !== 'string' || !raw.global) return null;
    return {
      global: raw.global,
      channel: typeof raw.channel === 'string' && raw.channel ? raw.channel : null,
      channelId: isPosInt(raw.channel_id) ? raw.channel_id : null
    };
  }

  function normalizeMe(raw) {
    if (!isObject(raw)) return null;
    if (!isPosInt(raw.user_id)) return null;
    var voiceName = typeof raw.voice_name === 'string' ? raw.voice_name : '';
    var characterName = stringOrNull(raw.character_name);
    var tier = normalizeTier(raw.tier);
    var roles = stringList(raw.roles);
    var scopes = stringList(raw.scopes);
    if (tier === null || roles === null || scopes === null) return null;
    return {
      userId: raw.user_id,
      characterId: intOrNull(raw.character_id),
      characterName: characterName,
      voiceName: voiceName,
      displayName: characterName || voiceName || ('用户 #' + raw.user_id),
      tier: tier,
      roles: roles,
      scopes: scopes,
      tag: typeof raw.tag === 'string' && raw.tag ? raw.tag : null
    };
  }

  function normalizePermissions(raw) {
    if (!isObject(raw)) return null;
    if (!isPosInt(raw.user_id)) return null;
    var tier = normalizeTier(raw.tier);
    var roles = stringList(raw.roles);
    var scopes = stringList(raw.scopes);
    if (tier === null || roles === null || scopes === null) return null;
    if (typeof raw.fetched_at !== 'string' || !raw.fetched_at) return null;
    if (typeof raw.etag !== 'string' || !raw.etag) return null;
    var channelTiers = [];
    if (raw.channel_tiers !== undefined && raw.channel_tiers !== null) {
      if (!Array.isArray(raw.channel_tiers)) return null;
      for (var i = 0; i < raw.channel_tiers.length; i += 1) {
        var item = raw.channel_tiers[i];
        if (!isObject(item) || !isPosInt(item.channel_id) || typeof item.tier !== 'string') return null;
        channelTiers.push({ channelId: item.channel_id, tier: item.tier });
      }
    }
    return {
      userId: raw.user_id,
      characterId: intOrNull(raw.character_id),
      roles: roles,
      scopes: scopes,
      tier: tier,
      channelTiers: channelTiers,
      fetchedAt: raw.fetched_at,
      etag: raw.etag
    };
  }

  function normalizeCharacterItem(raw) {
    if (!isObject(raw)) return null;
    if (!isPosInt(raw.character_id)) return null;
    if (typeof raw.name !== 'string') return null;
    if (typeof raw.server !== 'string') return null;
    return {
      characterId: raw.character_id,
      name: raw.name,
      corporationId: intOrNull(raw.corporation_id),
      server: raw.server,
      modifiedAt: typeof raw.modified_at === 'string' && raw.modified_at ? raw.modified_at : null
    };
  }

  function normalizeReportSummary(raw, index, strictCharacters) {
    if (!isObject(raw)) return null;
    if (typeof raw.scanned_at !== 'string' || !raw.scanned_at) return null;
    if (!isInt(raw.received_count) || !isInt(raw.rejected_count) || !isInt(raw.character_count)) return null;
    var characters = null;
    if (raw.characters !== undefined && raw.characters !== null) {
      if (!Array.isArray(raw.characters)) return null;
      characters = [];
      for (var i = 0; i < raw.characters.length; i += 1) {
        var character = normalizeCharacterItem(raw.characters[i]);
        if (character === null) return null;
        characters.push(character);
      }
    } else if (strictCharacters) {
      return null;
    }
    return {
      reportId: typeof raw.report_id === 'string' ? raw.report_id : (index === 0 ? 'latest' : 'report-' + index),
      accountCharacterId: intOrNull(raw.account_character_id),
      source: typeof raw.source === 'string' && raw.source ? raw.source : 'client_scan',
      scannedAt: raw.scanned_at,
      receivedCount: raw.received_count,
      rejectedCount: raw.rejected_count,
      characterCount: raw.character_count,
      characters: characters
    };
  }

  function normalizeReports(raw) {
    if (!Array.isArray(raw)) return null;
    var reports = [];
    for (var i = 0; i < raw.length; i += 1) {
      var summary = normalizeReportSummary(raw[i], i, i === 0);
      if (summary === null) return null;
      reports.push(summary);
    }
    var latest = reports.length > 0 ? reports[0] : null;
    var characters = latest && latest.characters ? latest.characters : [];
    return {
      reports: reports,
      latest: latest,
      history: reports.slice(1),
      characters: characters
    };
  }

  function normalizeEsiCharacter(raw, requestedId) {
    if (!isObject(raw) || !isObject(raw.data)) return null;
    var data = raw.data;
    if (typeof data.name !== 'string') return null;
    var stale = raw.stale === true;
    var securityStatus = null;
    if (data.security_status !== undefined && data.security_status !== null) {
      if (typeof data.security_status !== 'number' || !isFinite(data.security_status)) return null;
      securityStatus = data.security_status;
    }
    function optString(key) {
      var value = data[key];
      if (value === undefined || value === null) return null;
      if (typeof value !== 'string') return undefined;
      return value;
    }
    var description = optString('description');
    var birthday = optString('birthday');
    var gender = optString('gender');
    var title = optString('title');
    if (description === undefined || birthday === undefined || gender === undefined || title === undefined) return null;
    function optId(key) {
      var value = data[key];
      if (value === undefined || value === null) return null;
      if (!isPosInt(value)) return undefined;
      return value;
    }
    var corporationId = optId('corporation_id');
    var allianceId = optId('alliance_id');
    var ancestryId = optId('ancestry_id');
    var factionId = optId('faction_id');
    var bloodlineId = optId('bloodline_id');
    var raceId = optId('race_id');
    if (corporationId === undefined || allianceId === undefined || ancestryId === undefined || factionId === undefined || bloodlineId === undefined || raceId === undefined) return null;
    return {
      characterId: isPosInt(requestedId) ? requestedId : null,
      name: data.name,
      description: description,
      birthday: birthday,
      bloodlineId: bloodlineId,
      corporationId: corporationId,
      allianceId: allianceId,
      ancestryId: ancestryId,
      factionId: factionId,
      gender: gender,
      raceId: raceId,
      securityStatus: securityStatus,
      title: title,
      stale: stale,
      fetchedAt: typeof raw.fetched_at === 'string' && raw.fetched_at ? raw.fetched_at : null
    };
  }

  function normalizeEnrich(raw) {
    if (!isObject(raw) || !Array.isArray(raw.characters)) return null;
    var items = [];
    var byId = {};
    for (var i = 0; i < raw.characters.length; i += 1) {
      var entry = raw.characters[i];
      if (!isObject(entry) || !isPosInt(entry.character_id)) continue;
      var item = {
        characterId: entry.character_id,
        name: typeof entry.name === 'string' && entry.name ? entry.name : null,
        corporationId: intOrNull(entry.corporation_id),
        corporationName: typeof entry.corporation_name === 'string' && entry.corporation_name ? entry.corporation_name : null,
        allianceId: intOrNull(entry.alliance_id),
        allianceName: typeof entry.alliance_name === 'string' && entry.alliance_name ? entry.alliance_name : null,
        stale: entry.stale === true,
        errorCode: typeof entry.error_code === 'string' && entry.error_code ? entry.error_code : null
      };
      items.push(item);
      byId[String(item.characterId)] = item;
    }
    var filled = 0;
    var staleCount = 0;
    var notFound = 0;
    var failed = 0;
    for (var j = 0; j < items.length; j += 1) {
      if (items[j].name || items[j].corporationName || items[j].allianceName) filled += 1;
      if (items[j].stale) staleCount += 1;
      if (items[j].errorCode) {
        failed += 1;
        if (items[j].errorCode === 'NOT_FOUND') notFound += 1;
      }
    }
    return {
      items: items,
      byId: byId,
      stale: raw.stale === true,
      filledCount: filled,
      staleCount: staleCount,
      notFoundCount: notFound,
      failedCount: failed
    };
  }

  function normalizeUniverseNames(raw, requestedIds) {
    if (!isObject(raw) || !Array.isArray(raw.data)) return null;
    var items = [];
    var byId = {};
    for (var i = 0; i < raw.data.length; i += 1) {
      var entry = raw.data[i];
      if (!isObject(entry) || !isPosInt(entry.id) || typeof entry.name !== 'string') continue;
      var item = {
        id: entry.id,
        name: entry.name,
        category: typeof entry.category === 'string' && entry.category ? entry.category : null
      };
      items.push(item);
      byId[String(item.id)] = item;
    }
    var requested = Array.isArray(requestedIds) ? requestedIds.filter(isPosInt) : [];
    var missingIds = [];
    for (var j = 0; j < requested.length; j += 1) {
      if (!hasOwn(byId, String(requested[j]))) missingIds.push(requested[j]);
    }
    return {
      items: items,
      byId: byId,
      stale: raw.stale === true,
      fetchedAt: typeof raw.fetched_at === 'string' && raw.fetched_at ? raw.fetched_at : null,
      missingIds: missingIds
    };
  }

  function normalizeAdminReports(raw) {
    if (!isObject(raw) || !Array.isArray(raw.items)) return null;
    var items = [];
    for (var i = 0; i < raw.items.length; i += 1) {
      var entry = raw.items[i];
      if (!isObject(entry)) return null;
      if (typeof entry.scanned_at !== 'string' || !entry.scanned_at) return null;
      if (!isInt(entry.received_count) || !isInt(entry.rejected_count) || !isInt(entry.character_count)) return null;
      items.push({
        reportId: typeof entry.report_id === 'string' ? entry.report_id : 'admin-' + i,
        accountCharacterId: intOrNull(entry.account_character_id),
        scannedAt: entry.scanned_at,
        receivedCount: entry.received_count,
        rejectedCount: entry.rejected_count,
        characterCount: entry.character_count
      });
    }
    return {
      items: items,
      nextCursor: typeof raw.next_cursor === 'string' && raw.next_cursor ? raw.next_cursor : null
    };
  }

  // ── 业务调用（每个都返回 {result, view?}；result 为 {ok,status,data,error}）────
  function loadEsiProfile(host, characterId, options) {
    var path = buildEsiPath(characterId);
    if (path === null) {
      return Promise.resolve({
        characterId: characterId,
        view: null,
        result: { ok: false, status: null, data: null, error: makeError('invalid', 'INVALID_CHARACTER_ID', '角色 ID 非法，未发起 ESI 请求。', { reason: 'INVALID_CHARACTER_ID' }) }
      });
    }
    return requestPlatform(host, { method: 'GET', path: path }, options).then(function (result) {
      var view = result.ok ? normalizeEsiCharacter(result.data, characterId) : null;
      var finalResult = result.ok && view === null ? shapeFail(result, 'ESI') : result;
      return { characterId: characterId, view: finalResult.ok ? view : null, result: finalResult };
    });
  }

  function normalizeEnrichIds(ids) {
    if (!Array.isArray(ids)) return null;
    var seen = {};
    var out = [];
    for (var i = 0; i < ids.length; i += 1) {
      if (!isPosInt(ids[i])) return null;
      if (!seen[ids[i]]) {
        seen[ids[i]] = true;
        out.push(ids[i]);
      }
    }
    if (out.length === 0 || out.length > ENRICH_MAX_IDS) return null;
    return out;
  }

  function loadEnrichProfiles(host, characterIds, options) {
    var ids = normalizeEnrichIds(characterIds);
    if (ids === null) {
      return Promise.resolve({
        ids: [],
        view: null,
        result: { ok: false, status: null, data: null, error: makeError('invalid', 'INVALID_ENRICH_IDS', '批量补全需要 1–' + ENRICH_MAX_IDS + ' 个正整数角色 ID（去重后）。', { reason: 'INVALID_ENRICH_IDS' }) }
      });
    }
    return requestPlatform(host, { method: 'POST', path: PLATFORM_ENDPOINTS.enrich, body: { character_ids: ids } }, options).then(function (result) {
      var view = result.ok ? normalizeEnrich(result.data) : null;
      var finalResult = result.ok && view === null ? shapeFail(result, 'ENRICH') : result;
      return { ids: ids, view: finalResult.ok ? view : null, result: finalResult };
    });
  }

  // 解析用户输入的角色 ID 列表（逗号/空白分隔；去重保序；1..max 个正整数）。
  function parseIdList(text, max) {
    var limit = typeof max === 'number' && max > 0 ? max : UNIVERSE_NAMES_MAX_IDS;
    if (typeof text !== 'string') return { ok: false, ids: [], error: '请输入逗号分隔的正整数 ID。' };
    var trimmed = text.trim();
    if (!trimmed) return { ok: false, ids: [], error: '请输入至少 1 个 EVE ID（逗号或空格分隔）。' };
    var parts = trimmed.split(/[\s,，;；]+/).filter(function (part) { return part.length > 0; });
    if (parts.length > limit) return { ok: false, ids: [], error: '一次最多查询 ' + limit + ' 个 ID（当前 ' + parts.length + ' 个）。' };
    var seen = {};
    var ids = [];
    for (var i = 0; i < parts.length; i += 1) {
      var part = parts[i];
      if (!/^[1-9][0-9]{0,18}$/.test(part)) {
        return { ok: false, ids: [], error: '“' + truncate(part, 24) + '” 不是正整数 ID；仅支持十进制正整数，多个 ID 用逗号分隔。' };
      }
      var value = Number(part);
      if (!isPosInt(value)) return { ok: false, ids: [], error: 'ID “' + truncate(part, 24) + '” 超出可安全表示的正整数范围。' };
      if (!seen[value]) {
        seen[value] = true;
        ids.push(value);
      }
    }
    if (ids.length === 0) return { ok: false, ids: [], error: '请输入至少 1 个 EVE ID。' };
    return { ok: true, ids: ids, error: null };
  }

  function loadUniverseNames(host, idsInput, options) {
    var ids;
    if (typeof idsInput === 'string') {
      var parsed = parseIdList(idsInput, UNIVERSE_NAMES_MAX_IDS);
      if (!parsed.ok) {
        return Promise.resolve({
          ids: [],
          view: null,
          result: { ok: false, status: null, data: null, error: makeError('invalid', 'INVALID_NAMES_IDS', parsed.error, { reason: 'INVALID_NAMES_IDS' }) }
        });
      }
      ids = parsed.ids;
    } else {
      var normalized = normalizeEnrichIds(idsInput);
      if (normalized === null) {
        return Promise.resolve({
          ids: [],
          view: null,
          result: { ok: false, status: null, data: null, error: makeError('invalid', 'INVALID_NAMES_IDS', '名称查询需要 1–' + UNIVERSE_NAMES_MAX_IDS + ' 个正整数 ID。', { reason: 'INVALID_NAMES_IDS' }) }
        });
      }
      ids = normalized;
    }
    return requestPlatform(host, { method: 'GET', path: PLATFORM_ENDPOINTS.universeNames, query: { ids: ids.join(',') } }, options).then(function (result) {
      var view = result.ok ? normalizeUniverseNames(result.data, ids) : null;
      var finalResult = result.ok && view === null ? shapeFail(result, 'NAMES') : result;
      return { ids: ids, view: finalResult.ok ? view : null, result: finalResult };
    });
  }

  function loadAdminReports(host, options) {
    var opts = options || {};
    var limit = isInt(opts.limit) ? Math.min(200, Math.max(1, opts.limit)) : 10;
    return requestPlatform(host, { method: 'GET', path: PLATFORM_ENDPOINTS.adminReports, query: { limit: limit } }, opts).then(function (result) {
      var view = result.ok ? normalizeAdminReports(result.data) : null;
      var finalResult = result.ok && view === null ? shapeFail(result, 'ADMIN') : result;
      return { limit: limit, view: finalResult.ok ? view : null, result: finalResult };
    });
  }

  // 选中的角色：优先沿用上次选中（仍在清单中），否则第一个；无角色返回 null。
  function pickSelectedCharacter(characters, preferredId) {
    if (!Array.isArray(characters) || characters.length === 0) return null;
    if (isPosInt(preferredId)) {
      for (var i = 0; i < characters.length; i += 1) {
        if (characters[i] && characters[i].characterId === preferredId) return preferredId;
      }
    }
    return characters[0] && isPosInt(characters[0].characterId) ? characters[0].characterId : null;
  }

  function buildEnrichIds(characters) {
    var ids = [];
    var seen = {};
    if (!Array.isArray(characters)) return ids;
    for (var i = 0; i < characters.length && ids.length < ENRICH_MAX_IDS; i += 1) {
      var id = characters[i] && characters[i].characterId;
      if (isPosInt(id) && !seen[id]) {
        seen[id] = true;
        ids.push(id);
      }
    }
    return ids;
  }

  function errorList(list) {
    var out = [];
    for (var i = 0; i < list.length; i += 1) {
      var entry = list[i];
      if (entry && entry.result && entry.result.error) out.push({ source: entry.source, error: entry.result.error });
    }
    return out;
  }

  function rateFromErrors(errors) {
    var max = null;
    var source = null;
    if (!Array.isArray(errors)) return null;
    for (var i = 0; i < errors.length; i += 1) {
      var error = errors[i] && errors[i].error ? errors[i].error : errors[i];
      if (!error || error.kind !== 'rate') continue;
      var seconds = parseRetryAfter(error.retryAfter, RATE_LIMIT_DEFAULT_RETRY_SECONDS);
      if (max === null || seconds > max) {
        max = seconds;
        source = errors[i] && errors[i].source ? errors[i].source : null;
      }
    }
    return max === null ? null : { retryAfter: max, source: source };
  }

  function computeScopeStates(input) {
    var calls = {
      me: input && input.me ? input.me : null,
      permissions: input && input.permissions ? input.permissions : null,
      reports: input && input.reports ? input.reports : null,
      esi: input && input.esi ? input.esi : null,
      enrich: input && input.enrich ? input.enrich : null,
      names: input && input.names ? input.names : null
    };
    function pick(keys) {
      var okCount = 0;
      var errors = [];
      for (var i = 0; i < keys.length; i += 1) {
        var result = calls[keys[i]];
        if (!result) continue;
        if (result.ok) okCount += 1;
        else if (result.error) errors.push(result.error);
      }
      if (okCount > 0) return { state: 'granted', label: '已授权', note: '' };
      if (errors.length > 0) {
        var kinds = errors.map(function (error) { return error.kind; });
        if (kinds.indexOf('auth') !== -1) return { state: 'auth', label: '需登录', note: '' };
        if (kinds.indexOf('scope') !== -1) {
          var scopeError = errors.filter(function (error) { return error.kind === 'scope'; })[0];
          return { state: 'unauthorized', label: '未授权', note: scopeError.message || '' };
        }
        if (kinds.indexOf('rate') !== -1) return { state: 'rate', label: '限流中', note: '' };
        return { state: 'error', label: '调用异常', note: errors[0].message || '' };
      }
      return { state: 'idle', label: '待调用', note: '' };
    }
    var baseAuth = ['me', 'permissions', 'reports'].some(function (key) {
      return calls[key] && !calls[key].ok && calls[key].error && calls[key].error.kind === 'auth';
    });
    var anyRate = Object.keys(calls).some(function (key) {
      return calls[key] && !calls[key].ok && calls[key].error && calls[key].error.kind === 'rate';
    });
    var rows = [];
    for (var i = 0; i < PLATFORM_SCOPES.length; i += 1) {
      var meta = PLATFORM_SCOPES[i];
      var keys = meta.domain === 'me' ? ['me', 'permissions'] : meta.domain === 'characters' ? ['reports', 'enrich'] : ['esi', 'names'];
      var picked = pick(keys);
      if (baseAuth) picked = { state: 'auth', label: '需登录', note: '' };
      else if (anyRate && picked.state === 'idle') picked = { state: 'rate', label: '限流中', note: '' };
      rows.push({
        id: meta.id,
        domain: meta.domain,
        title: meta.title,
        calls: meta.calls.slice(),
        state: picked.state,
        label: picked.label,
        note: picked.note
      });
    }
    return rows;
  }

  // 首屏/刷新数据编排：
  //  1) 并行 GET /me、/me/permissions、/characters/reports/me；
  //  2) 无 auth 且最新快照有角色时：并行 GET /esi/characters/{selected} 与 POST /characters/enrich；
  //  3) 任一基础调用为 auth → 不再发 ESI/enrich；其它面板错误互不拖垮。
  function loadDashboard(host, options) {
    var opts = options || {};
    var preferredId = isPosInt(opts.selectedCharacterId) ? opts.selectedCharacterId : null;
    var reqOpts = {};
    if (typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0) reqOpts.timeoutMs = opts.timeoutMs;

    var requests = [
      requestPlatform(host, { method: 'GET', path: PLATFORM_ENDPOINTS.me }, reqOpts),
      requestPlatform(host, { method: 'GET', path: PLATFORM_ENDPOINTS.permissions }, reqOpts),
      requestPlatform(host, { method: 'GET', path: PLATFORM_ENDPOINTS.myReports, query: { limit: 10 } }, reqOpts)
    ];
    return Promise.all(requests).then(function (base) {
      var me = base[0];
      var permissions = base[1];
      var reports = base[2];
      var meView = me.ok ? normalizeMe(me.data) : null;
      if (me.ok && meView === null) me = shapeFail(me, 'ME');
      var permissionsView = permissions.ok ? normalizePermissions(permissions.data) : null;
      if (permissions.ok && permissionsView === null) permissions = shapeFail(permissions, 'PERMISSIONS');
      var reportsView = reports.ok ? normalizeReports(reports.data) : null;
      if (reports.ok && reportsView === null) reports = shapeFail(reports, 'REPORTS');

      var authRequired = [me, permissions, reports].some(function (result) {
        return result.error && result.error.kind === 'auth';
      });
      var characters = reportsView ? reportsView.characters : [];
      var selectedCharacterId = pickSelectedCharacter(characters, preferredId);
      var enrichIds = buildEnrichIds(characters);
      var enrichTruncated = characters.length > ENRICH_MAX_IDS;
      var callCount = 3;
      var state = {
        authRequired: authRequired,
        me: me,
        permissions: permissions,
        reports: reports,
        esi: null,
        enrich: null,
        meView: me.ok ? meView : null,
        permissionsView: permissions.ok ? permissionsView : null,
        reportsView: reports.ok ? reportsView : null,
        esiView: null,
        enrichView: null,
        characters: characters,
        latest: reportsView ? reportsView.latest : null,
        history: reportsView ? reportsView.history : [],
        selectedCharacterId: selectedCharacterId,
        enrichIds: enrichIds,
        enrichTruncated: enrichTruncated,
        callCount: callCount,
        finishedAt: new Date().toISOString(),
        errors: [],
        rate: null
      };

      if (authRequired || characters.length === 0) {
        state.errors = errorList([
          { source: 'me', result: me },
          { source: 'permissions', result: permissions },
          { source: 'reports', result: reports }
        ]);
        state.rate = rateFromErrors(state.errors);
        state.scopeStates = computeScopeStates({ me: me, permissions: permissions, reports: reports, esi: null, enrich: null, names: null });
        return state;
      }

      callCount += 2;
      state.callCount = callCount;
      var followUps = [
        selectedCharacterId === null ? Promise.resolve(null) : loadEsiProfile(host, selectedCharacterId, reqOpts),
        enrichIds.length === 0 ? Promise.resolve(null) : loadEnrichProfiles(host, enrichIds, reqOpts)
      ];
      return Promise.all(followUps).then(function (follow) {
        var esi = follow[0];
        var enrich = follow[1];
        state.esi = esi ? esi.result : null;
        state.esiView = esi && esi.result.ok ? esi.view : null;
        state.enrich = enrich ? enrich.result : null;
        state.enrichView = enrich && enrich.result.ok ? enrich.view : null;
        state.errors = errorList([
          { source: 'me', result: me },
          { source: 'permissions', result: permissions },
          { source: 'reports', result: reports },
          { source: 'esi', result: state.esi },
          { source: 'enrich', result: state.enrich }
        ]);
        state.rate = rateFromErrors(state.errors);
        state.scopeStates = computeScopeStates({ me: me, permissions: permissions, reports: reports, esi: state.esi, enrich: state.enrich, names: null });
        state.finishedAt = new Date().toISOString();
        return state;
      });
    });
  }

  // ── KV 设置（prefs.v1）──────────────────────────────────────────────────
  function defaultPrefs() {
    return { theme: 'auto', compact: false, hideEmpty: false, refreshSeconds: 60, notifyOnSave: false };
  }

  function sanitizePrefs(raw) {
    var warnings = [];
    if (raw === null || raw === undefined) return { prefs: defaultPrefs(), status: 'default', warnings: warnings };
    if (!isObject(raw)) {
      return { prefs: defaultPrefs(), status: 'invalid', warnings: ['本地 KV 中的设置值不是对象，已使用默认值（不会自动覆盖 KV）。'] };
    }
    var prefs = defaultPrefs();
    if (hasOwn(raw, 'theme')) {
      if (THEMES.indexOf(raw.theme) !== -1) prefs.theme = raw.theme;
      else warnings.push('theme 非法，已回退 auto');
    }
    ['compact', 'hideEmpty', 'notifyOnSave'].forEach(function (key) {
      if (!hasOwn(raw, key)) return;
      if (typeof raw[key] === 'boolean') prefs[key] = raw[key];
      else warnings.push(key + ' 非法，已回退默认值');
    });
    if (hasOwn(raw, 'refreshSeconds')) {
      var seconds = raw.refreshSeconds;
      if (isInt(seconds)) {
        if (seconds === 0) prefs.refreshSeconds = 0;
        else if (seconds >= 1 && seconds < REFRESH_MIN_ON_SECONDS) {
          prefs.refreshSeconds = REFRESH_MIN_ON_SECONDS;
          warnings.push('refreshSeconds=' + seconds + ' 小于最小值，已按 ' + REFRESH_MIN_ON_SECONDS + ' 秒处理');
        } else if (seconds > REFRESH_MAX_SECONDS) {
          prefs.refreshSeconds = REFRESH_MAX_SECONDS;
          warnings.push('refreshSeconds 超出上限，已按 ' + REFRESH_MAX_SECONDS + ' 秒处理');
        } else prefs.refreshSeconds = seconds;
      } else {
        warnings.push('refreshSeconds 非法，已回退 60 秒');
      }
    }
    return { prefs: prefs, status: warnings.length > 0 ? 'repaired' : 'ok', warnings: warnings };
  }

  // 保存前严格校验：不静默夹值；非法草稿不写 KV。
  function validatePrefsDraft(draft) {
    var errors = [];
    if (!isObject(draft)) return { ok: false, prefs: null, errors: [{ field: 'prefs', message: '设置草稿必须是对象。' }] };
    var clean = {};
    if (THEMES.indexOf(draft.theme) === -1) errors.push({ field: 'theme', message: '主题必须是 auto / light / dark 之一。' });
    else clean.theme = draft.theme;
    ['compact', 'hideEmpty', 'notifyOnSave'].forEach(function (key) {
      if (typeof draft[key] !== 'boolean') errors.push({ field: key, message: key + ' 必须为布尔值。' });
      else clean[key] = draft[key];
    });
    var seconds = draft.refreshSeconds;
    if (!isInt(seconds) || (seconds !== 0 && (seconds < REFRESH_MIN_ON_SECONDS || seconds > REFRESH_MAX_SECONDS))) {
      errors.push({ field: 'refreshSeconds', message: '自动刷新间隔必须为 0（关闭）或 15–3600 的整数秒。' });
    } else clean.refreshSeconds = seconds;
    if (errors.length > 0) return { ok: false, prefs: null, errors: errors };
    return { ok: true, prefs: clean, errors: [] };
  }

  function classifyStorageError(error, op) {
    var raw = isObject(error) ? error : {};
    var code = typeof raw.code === 'string' && raw.code ? raw.code : (op === 'read' ? 'KV_READ_FAILED' : 'KV_WRITE_FAILED');
    var detail = typeof raw.message === 'string' ? raw.message : '';
    var reason = null;
    var details = parseDetails(raw.details);
    if (details && typeof details.reason === 'string') reason = details.reason;
    var message;
    if (code === 'CORRUPT_KV') message = '本地 KV 数据损坏，无法读取；可在插件管理中清除该插件数据后重试。';
    else if (op === 'read') message = '读取本地 KV 失败' + (detail ? '：' + detail : '。');
    else message = '写入本地 KV 失败' + (detail ? '：' + detail : '。');
    return makeError('kv', code, message, { reason: reason });
  }

  function kvAvailable(host) {
    return !!(host && host.kv && typeof host.kv.get === 'function' && typeof host.kv.set === 'function');
  }

  function loadPrefs(host) {
    if (!kvAvailable(host)) {
      return Promise.resolve({ ok: false, prefs: defaultPrefs(), status: 'error', warnings: [], error: makeError('host-missing', 'KV_UNAVAILABLE', '当前宿主未提供 kv.get / kv.set。', { reason: 'KV_UNAVAILABLE' }) });
    }
    return Promise.resolve().then(function () { return host.kv.get(PREF_KEY); }).then(function (raw) {
      var out = sanitizePrefs(raw);
      return { ok: true, prefs: out.prefs, status: out.status, warnings: out.warnings, error: null };
    }, function (error) {
      return { ok: false, prefs: defaultPrefs(), status: 'error', warnings: [], error: classifyStorageError(error, 'read') };
    });
  }

  function savePrefs(host, draft) {
    var checked = validatePrefsDraft(draft);
    if (!checked.ok) {
      return Promise.resolve({ ok: false, prefs: null, error: makeError('invalid', 'INVALID_PREFS', checked.errors[0].message, { details: { errors: checked.errors }, reason: 'INVALID_PREFS' }) });
    }
    if (!kvAvailable(host)) {
      return Promise.resolve({ ok: false, prefs: null, error: makeError('host-missing', 'KV_UNAVAILABLE', '当前宿主未提供 kv.set。', { reason: 'KV_UNAVAILABLE' }) });
    }
    return Promise.resolve().then(function () { return host.kv.set(PREF_KEY, checked.prefs); }).then(function () {
      return { ok: true, prefs: checked.prefs, error: null };
    }, function (error) {
      return { ok: false, prefs: null, error: classifyStorageError(error, 'write') };
    });
  }

  // ── KV 收藏（favorites.v1）──────────────────────────────────────────────
  function sanitizeFavorites(value) {
    if (value === null || value === undefined) return { ids: [], dropped: 0, invalid: false };
    if (!Array.isArray(value)) return { ids: [], dropped: 0, invalid: true };
    var seen = {};
    var ids = [];
    var dropped = 0;
    for (var i = 0; i < value.length; i += 1) {
      var item = value[i];
      if (isPosInt(item) && !seen[item]) {
        seen[item] = true;
        ids.push(item);
      } else dropped += 1;
    }
    if (ids.length > MAX_FAVORITES) {
      dropped += ids.length - MAX_FAVORITES;
      ids = ids.slice(0, MAX_FAVORITES);
    }
    return { ids: ids, dropped: dropped, invalid: false };
  }

  function loadFavorites(host) {
    if (!kvAvailable(host)) {
      return Promise.resolve({ ok: false, ids: [], status: 'error', dropped: 0, invalid: false, error: makeError('host-missing', 'KV_UNAVAILABLE', '当前宿主未提供 kv.get / kv.set。', { reason: 'KV_UNAVAILABLE' }) });
    }
    return Promise.resolve().then(function () { return host.kv.get(FAVORITES_KEY); }).then(function (raw) {
      var out = sanitizeFavorites(raw);
      var status = raw === null || raw === undefined ? 'empty' : (out.invalid ? 'invalid' : (out.dropped > 0 ? 'repaired' : 'ok'));
      return { ok: true, ids: out.ids, status: status, dropped: out.dropped, invalid: out.invalid, error: null };
    }, function (error) {
      return { ok: false, ids: [], status: 'error', dropped: 0, invalid: false, error: classifyStorageError(error, 'read') };
    });
  }

  function saveFavorites(host, ids) {
    var out = sanitizeFavorites(ids);
    if (out.invalid || out.dropped > 0) {
      return Promise.resolve({ ok: false, ids: null, error: makeError('invalid', 'INVALID_FAVORITES', '收藏列表格式非法（仅支持 1–' + MAX_FAVORITES + ' 个正整数角色 ID，自动去重）。', { reason: 'INVALID_FAVORITES' }) });
    }
    if (!kvAvailable(host)) {
      return Promise.resolve({ ok: false, ids: null, error: makeError('host-missing', 'KV_UNAVAILABLE', '当前宿主未提供 kv.set。', { reason: 'KV_UNAVAILABLE' }) });
    }
    return Promise.resolve().then(function () { return host.kv.set(FAVORITES_KEY, out.ids); }).then(function () {
      return { ok: true, ids: out.ids, error: null };
    }, function (error) {
      return { ok: false, ids: null, error: classifyStorageError(error, 'write') };
    });
  }

  // ── 上次成功刷新时间（meta.lastRefreshAt）────────────────────────────────
  function loadLastRefresh(host) {
    if (!kvAvailable(host)) {
      return Promise.resolve({ ok: false, value: null, error: makeError('host-missing', 'KV_UNAVAILABLE', '当前宿主未提供 kv.get。', { reason: 'KV_UNAVAILABLE' }) });
    }
    return Promise.resolve().then(function () { return host.kv.get(LAST_REFRESH_KEY); }).then(function (raw) {
      if (raw === null || raw === undefined) return { ok: true, value: null, error: null };
      if (typeof raw === 'string' && raw.length > 0) return { ok: true, value: raw, error: null };
      return { ok: true, value: null, error: null };
    }, function (error) {
      return { ok: false, value: null, error: classifyStorageError(error, 'read') };
    });
  }

  function saveLastRefresh(host, isoTimestamp) {
    if (!kvAvailable(host)) {
      return Promise.resolve({ ok: false, error: makeError('host-missing', 'KV_UNAVAILABLE', '当前宿主未提供 kv.set。', { reason: 'KV_UNAVAILABLE' }) });
    }
    if (typeof isoTimestamp !== 'string' || !isoTimestamp) {
      return Promise.resolve({ ok: false, error: makeError('invalid', 'INVALID_TIMESTAMP', '刷新时间必须是 ISO 字符串。', { reason: 'INVALID_TIMESTAMP' }) });
    }
    return Promise.resolve().then(function () { return host.kv.set(LAST_REFRESH_KEY, isoTimestamp); }).then(function () {
      return { ok: true, error: null };
    }, function (error) {
      return { ok: false, error: classifyStorageError(error, 'write') };
    });
  }

  // ── KV 变更订阅 ─────────────────────────────────────────────────────────
  function normalizeKvChange(payload) {
    if (!isObject(payload) || typeof payload.key !== 'string' || !payload.key) return null;
    var hasNew = hasOwn(payload, 'newValue');
    var kind = typeof payload.kind === 'string' && payload.kind ? payload.kind : (hasNew ? 'updated' : 'deleted');
    return {
      key: payload.key,
      kind: kind,
      hasNewValue: hasNew,
      newValue: hasNew ? payload.newValue : undefined,
      oldValue: hasOwn(payload, 'oldValue') ? payload.oldValue : undefined
    };
  }

  function subscribeKvChanges(host, handler) {
    if (!host || !host.kv || typeof host.kv.onChange !== 'function') {
      return Promise.resolve({ ok: false, error: makeError('unsupported', 'KV_ONCHANGE_UNAVAILABLE', '当前宿主不支持 kv.onChange；可点击「重新读取」手动同步。', { reason: 'KV_ONCHANGE_UNAVAILABLE' }) });
    }
    return Promise.resolve().then(function () {
      return host.kv.onChange(function (payload) {
        if (typeof handler !== 'function') return;
        try {
          handler(normalizeKvChange(payload));
        } catch (error) {
          /* 订阅回调异常不影响宿主推送 */
        }
      });
    }).then(function () {
      return { ok: true, error: null };
    }, function (error) {
      return { ok: false, error: classifyStorageError(error, 'read') };
    });
  }

  // ── 通知（notify.send）──────────────────────────────────────────────────
  function validateNotification(payload) {
    if (!isObject(payload) || typeof payload.title !== 'string' || typeof payload.body !== 'string') {
      return { ok: false, error: makeError('notify', 'NOTIFY_EMPTY', '通知标题与正文不能为空。', { reason: 'NOTIFY_EMPTY' }) };
    }
    if (!payload.title.trim() || !payload.body.trim()) {
      return { ok: false, error: makeError('notify', 'NOTIFY_EMPTY', '通知标题与正文不能为空。', { reason: 'NOTIFY_EMPTY' }) };
    }
    if (Array.from(payload.title).length > NOTIFY_LIMITS.title) {
      return { ok: false, error: makeError('notify', 'TITLE_TOO_LONG', '通知标题超过 ' + NOTIFY_LIMITS.title + ' 字符上限。', { reason: 'TITLE_TOO_LONG' }) };
    }
    if (Array.from(payload.body).length > NOTIFY_LIMITS.body) {
      return { ok: false, error: makeError('notify', 'BODY_TOO_LONG', '通知正文超过 ' + NOTIFY_LIMITS.body + ' 字符上限。', { reason: 'BODY_TOO_LONG' }) };
    }
    return { ok: true, error: null };
  }

  function buildTestNotification() {
    return {
      title: '角色数据面板 · 测试通知',
      body: '来自角色数据面板的测试通知：数据经宿主只读代理获取，不接触 token。可在设置中关闭保存后通知。'
    };
  }

  function describePrefs(prefs) {
    var p = prefs || defaultPrefs();
    var parts = [];
    parts.push('主题：' + (THEME_LABELS[p.theme] || p.theme));
    parts.push('紧凑模式：' + (p.compact ? '开启' : '关闭'));
    parts.push('隐藏空字段：' + (p.hideEmpty ? '开启' : '关闭'));
    parts.push(p.refreshSeconds === 0 ? '自动刷新：关闭' : '自动刷新：' + p.refreshSeconds + ' 秒');
    return parts.join(' · ');
  }

  function buildSaveNotification(prefs) {
    return {
      title: '角色数据面板 · 设置已保存',
      body: describePrefs(prefs) + '。数据只读，来自当前登录用户的授权范围。'
    };
  }

  function classifyNotifyError(error) {
    var raw = isObject(error) ? error : {};
    var code = typeof raw.code === 'string' && raw.code ? raw.code : 'NOTIFY_FAILED';
    var reason = null;
    var details = parseDetails(raw.details);
    if (details && typeof details.reason === 'string') reason = details.reason;
    var message = '';
    if (code === 'CAPABILITY_NOT_DECLARED') message = '插件 manifest 未声明 notify.send 能力。';
    else if (code === 'PERMISSION_DENIED') message = '宿主拒绝通知（插件可能已停用，或通知权限被拒绝）。';
    else if (code === 'NOT_IMPLEMENTED') message = '当前宿主未实现通知能力。';
    else if (code === 'INVALID_ARGUMENT') {
      if (reason === 'TITLE_TOO_LONG') message = '通知标题超过 100 字符上限。';
      else if (reason === 'BODY_TOO_LONG') message = '通知正文超过 500 字符上限。';
      else message = typeof raw.message === 'string' && raw.message ? raw.message : '通知参数不被宿主接受。';
    } else if (code === 'INTERNAL_ERROR' || reason === 'NOTIFICATION_BACKEND_FAILED') {
      message = '系统通知发送失败（宿主通知后端不可用，可能未授予系统通知权限）。';
    } else message = typeof raw.message === 'string' && raw.message ? '发送通知失败：' + raw.message : '发送通知失败。';
    return makeError('notify', code, message, { reason: reason });
  }

  function sendNotification(host, payload) {
    return new Promise(function (resolve) {
      var notify = host && host.notify;
      if (!notify || typeof notify.send !== 'function') {
        resolve({ ok: false, skipped: false, id: null, reason: null, error: makeError('notify', 'NOTIFY_UNAVAILABLE', '当前宿主未提供通知能力（notify.send）。', { reason: 'NOTIFY_UNAVAILABLE' }) });
        return;
      }
      var checked = validateNotification(payload);
      if (!checked.ok) {
        resolve({ ok: false, skipped: false, id: null, reason: null, error: checked.error });
        return;
      }
      Promise.resolve().then(function () {
        return notify.send({ title: payload.title, body: payload.body });
      }).then(function (raw) {
        if (isObject(raw) && raw.skipped === true) {
          resolve({ ok: true, skipped: true, id: null, reason: typeof raw.reason === 'string' && raw.reason ? raw.reason : 'UNKNOWN', error: null });
          return;
        }
        var id = isObject(raw) && (typeof raw.id === 'string' || typeof raw.id === 'number') ? String(raw.id) : null;
        resolve({ ok: true, skipped: false, id: id, reason: null, error: null });
      }, function (error) {
        resolve({ ok: false, skipped: false, id: null, reason: null, error: classifyNotifyError(error) });
      });
    });
  }

  function skippedLabel(reason) {
    return NOTIFY_SKIP_LABELS[reason] || ('原因：' + (reason || '未知'));
  }

  // ── 宿主探测 / 上下文 / 驻留区 / 日志 ────────────────────────────────────
  function methodAt(host, path) {
    if (!host || typeof host !== 'object') return false;
    var parts = path.split('.');
    var value = host;
    for (var i = 0; i < parts.length; i += 1) {
      if (value === null || value === undefined || typeof value !== 'object') return false;
      value = value[parts[i]];
    }
    return typeof value === 'function';
  }

  var REQUIRED_METHODS = Object.freeze(['platform.request', 'kv.get', 'kv.set']);
  var OPTIONAL_METHODS = Object.freeze(['kv.onChange', 'notify.send', 'log', 'getContext', 'surface.open']);

  function detectHost(host) {
    if (!host || typeof host !== 'object') {
      return { state: 'missing', missing: REQUIRED_METHODS.slice(), optionalMissing: [], host: null };
    }
    var missing = REQUIRED_METHODS.filter(function (path) { return !methodAt(host, path); });
    if (missing.length > 0) return { state: 'incomplete', missing: missing, optionalMissing: [], host: host };
    var optionalMissing = OPTIONAL_METHODS.filter(function (path) { return !methodAt(host, path); });
    return { state: 'ready', missing: [], optionalMissing: optionalMissing, host: host };
  }

  function loadHostContext(host) {
    if (!host || typeof host.getContext !== 'function') {
      return Promise.resolve({ ok: false, context: null, error: makeError('unsupported', 'CONTEXT_UNAVAILABLE', '当前宿主未提供 getContext()。', { reason: 'CONTEXT_UNAVAILABLE' }) });
    }
    return Promise.resolve().then(function () { return host.getContext(); }).then(function (raw) {
      if (!isObject(raw) || typeof raw.pluginId !== 'string') {
        return { ok: false, context: null, error: makeError('shape', 'CONTEXT_SHAPE', 'getContext() 返回了意外形状。', { reason: 'CONTEXT_SHAPE' }) };
      }
      return {
        ok: true,
        context: {
          pluginId: raw.pluginId,
          version: typeof raw.version === 'string' ? raw.version : '',
          surface: typeof raw.surface === 'string' && raw.surface ? raw.surface : 'unknown',
          instanceId: typeof raw.instanceId === 'string' && raw.instanceId ? raw.instanceId : 'default'
        },
        error: null
      };
    }, function (error) {
      return { ok: false, context: null, error: classifyHostError(error) };
    });
  }

  function safeLog(host, level, message, fields) {
    if (!host || typeof host.log !== 'function') return Promise.resolve(false);
    try {
      return Promise.resolve(host.log(level, message, fields)).then(function () { return true; }, function () { return false; });
    } catch (error) {
      return Promise.resolve(false);
    }
  }

  // 打开/复用驻留区（window / sidebar）：仅宿主提供 surface.open 时可用。
  var SURFACE_TYPES = ['window', 'sidebar', 'overlay'];

  function openSurface(host, request) {
    var req = request || {};
    if (SURFACE_TYPES.indexOf(req.type) === -1) {
      return Promise.resolve({ ok: false, view: null, error: makeError('invalid', 'INVALID_SURFACE_TYPE', '不支持的驻留区类型。', { reason: 'INVALID_SURFACE_TYPE' }) });
    }
    if (!host || !host.surface || typeof host.surface.open !== 'function') {
      return Promise.resolve({ ok: false, view: null, error: makeError('unsupported', 'SURFACE_UNAVAILABLE', '当前宿主未提供 surface.open（需要支持多驻留区的客户端）。', { reason: 'SURFACE_UNAVAILABLE' }) });
    }
    var payload = { type: req.type };
    if (typeof req.id === 'string' && req.id) payload.id = req.id;
    return Promise.resolve().then(function () { return host.surface.open(payload); }).then(function (raw) {
      if (!isObject(raw)) {
        return { ok: false, view: null, error: makeError('shape', 'SURFACE_VIEW_SHAPE', 'surface.open 返回了意外形状。', { reason: 'SURFACE_VIEW_SHAPE' }) };
      }
      return {
        ok: true,
        view: {
          label: stringOrNull(raw.label),
          kind: stringOrNull(raw.kind),
          surfaceId: stringOrNull(raw.surfaceId),
          instanceId: stringOrNull(raw.instanceId),
          title: stringOrNull(raw.title),
          visible: raw.visible === true
        },
        error: null
      };
    }, function (error) {
      var classified = classifyHostError(error);
      if (classified.code === 'NOT_IMPLEMENTED') {
        classified = makeError('unsupported', classified.code, '当前宿主未实现 surface.open；请升级客户端。', { reason: classified.reason });
      } else if (classified.code === 'PERMISSION_DENIED' && (classified.reason === 'SURFACE_NOT_DECLARED' || classified.reason === 'PLUGIN_DISABLED' || classified.reason === 'SURFACE_LIMIT_REACHED')) {
        classified = makeError('forbidden', classified.code, classified.message || '宿主拒绝打开驻留区。', { reason: classified.reason });
      } else if (classified.code === 'INVALID_ARGUMENT') {
        classified = makeError('invalid', classified.code, classified.message || '驻留区选择器不被接受。', { reason: classified.reason });
      }
      return { ok: false, view: null, error: classified };
    });
  }

  // ── 展示辅助 ────────────────────────────────────────────────────────────
  function formatDateTime(value) {
    if (typeof value !== 'string' || !value) return '—';
    var date = new Date(value);
    if (isNaN(date.getTime())) return '—';
    function pad(number) { return number < 10 ? '0' + number : String(number); }
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
  }

  function formatShortDateTime(value) {
    if (typeof value !== 'string' || !value) return '—';
    var date = new Date(value);
    if (isNaN(date.getTime())) return '—';
    function pad(number) { return number < 10 ? '0' + number : String(number); }
    return pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
  }

  function formatClock(value) {
    var date = value instanceof Date ? value : new Date(value);
    if (isNaN(date.getTime())) return '—';
    function pad(number) { return number < 10 ? '0' + number : String(number); }
    return pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
  }

  function formatSecurityStatus(value) {
    if (typeof value !== 'number' || !isFinite(value)) return null;
    return (value >= 0 ? '+' : '') + value.toFixed(2);
  }

  function tierLabel(tier) {
    return TIER_LABELS[tier] || (typeof tier === 'string' && tier ? tier : '未知马甲');
  }

  function tierTone(tier) {
    if (tier === 'orange' || tier === 'yellow') return 'warn';
    if (tier === 'blue') return 'info';
    if (tier === 'green') return 'ok';
    return 'neutral';
  }

  function roleLabel(role) {
    return ROLE_LABELS[role] || (typeof role === 'string' && role ? role : '未知');
  }

  function serverLabel(server) {
    return SERVER_LABELS[server] || (typeof server === 'string' && server ? server : '未知服务器');
  }

  function genderLabel(gender) {
    return GENDER_LABELS[gender] || (typeof gender === 'string' && gender ? gender : null);
  }

  function nameCategoryLabel(category) {
    return NAME_CATEGORY_LABELS[category] || (typeof category === 'string' && category ? category : '未知类别');
  }

  function surfaceLabel(surface) {
    return SURFACE_LABELS[surface] || (typeof surface === 'string' && surface ? surface : '未知驻留区');
  }

  function themeLabel(theme) {
    return THEME_LABELS[theme] || '跟随系统';
  }

  function errorKindLabel(kind) {
    return ERROR_KIND_LABELS[kind] || '错误';
  }

  function initialOf(name) {
    var text = String(name === null || name === undefined ? '' : name).trim();
    if (!text) return '?';
    var chars = Array.from(text);
    return chars[0].toUpperCase();
  }

  // 选择器 <option> 用的刷新档位：预设 + 若当前值合法但不在预设中则补一项。
  function refreshOptions(current) {
    var values = REFRESH_PRESETS.slice();
    if (isInt(current) && current >= REFRESH_MIN_ON_SECONDS && current <= REFRESH_MAX_SECONDS && values.indexOf(current) === -1) values.push(current);
    values.sort(function (a, b) { return a - b; });
    return values.map(function (value) {
      return { value: value, label: value === 0 ? '关闭自动刷新' : '每 ' + value + ' 秒' };
    });
  }

  return {
    // 常量
    PREF_KEY: PREF_KEY,
    FAVORITES_KEY: FAVORITES_KEY,
    LAST_REFRESH_KEY: LAST_REFRESH_KEY,
    REFRESH_MIN_ON_SECONDS: REFRESH_MIN_ON_SECONDS,
    REFRESH_MAX_SECONDS: REFRESH_MAX_SECONDS,
    REFRESH_PRESETS: REFRESH_PRESETS,
    THEMES: THEMES,
    MAX_FAVORITES: MAX_FAVORITES,
    ENRICH_MAX_IDS: ENRICH_MAX_IDS,
    UNIVERSE_NAMES_MAX_IDS: UNIVERSE_NAMES_MAX_IDS,
    NOTIFY_LIMITS: NOTIFY_LIMITS,
    PLATFORM_SCOPES: PLATFORM_SCOPES,
    PLATFORM_ENDPOINTS: PLATFORM_ENDPOINTS,
    PLATFORM_CALLS: PLATFORM_CALLS,
    REQUIRED_METHODS: REQUIRED_METHODS,
    OPTIONAL_METHODS: OPTIONAL_METHODS,

    // 基础/错误
    isObject: isObject,
    isPosInt: isPosInt,
    makeError: makeError,
    classifyHostError: classifyHostError,
    classifyPlatformResponse: classifyPlatformResponse,
    classifyStorageError: classifyStorageError,
    classifyNotifyError: classifyNotifyError,
    parseRetryAfter: parseRetryAfter,
    errorKindLabel: errorKindLabel,
    cloneValue: cloneValue,
    truncate: truncate,

    // 数据归一化
    normalizeMe: normalizeMe,
    normalizePermissions: normalizePermissions,
    normalizeReports: normalizeReports,
    normalizeEsiCharacter: normalizeEsiCharacter,
    normalizeEnrich: normalizeEnrich,
    normalizeUniverseNames: normalizeUniverseNames,
    normalizeAdminReports: normalizeAdminReports,

    // 平台调用
    buildEsiPath: buildEsiPath,
    requestPlatform: requestPlatform,
    loadEsiProfile: loadEsiProfile,
    loadEnrichProfiles: loadEnrichProfiles,
    loadUniverseNames: loadUniverseNames,
    loadAdminReports: loadAdminReports,
    loadDashboard: loadDashboard,
    pickSelectedCharacter: pickSelectedCharacter,
    buildEnrichIds: buildEnrichIds,
    parseIdList: parseIdList,
    normalizeEnrichIds: normalizeEnrichIds,
    computeScopeStates: computeScopeStates,
    rateFromErrors: rateFromErrors,

    // KV / 通知 / 宿主 / 驻留区
    defaultPrefs: defaultPrefs,
    sanitizePrefs: sanitizePrefs,
    validatePrefsDraft: validatePrefsDraft,
    loadPrefs: loadPrefs,
    savePrefs: savePrefs,
    sanitizeFavorites: sanitizeFavorites,
    loadFavorites: loadFavorites,
    saveFavorites: saveFavorites,
    loadLastRefresh: loadLastRefresh,
    saveLastRefresh: saveLastRefresh,
    normalizeKvChange: normalizeKvChange,
    subscribeKvChanges: subscribeKvChanges,
    validateNotification: validateNotification,
    buildTestNotification: buildTestNotification,
    buildSaveNotification: buildSaveNotification,
    describePrefs: describePrefs,
    sendNotification: sendNotification,
    skippedLabel: skippedLabel,
    detectHost: detectHost,
    loadHostContext: loadHostContext,
    safeLog: safeLog,
    openSurface: openSurface,

    // 展示辅助
    formatDateTime: formatDateTime,
    formatShortDateTime: formatShortDateTime,
    formatClock: formatClock,
    formatSecurityStatus: formatSecurityStatus,
    tierLabel: tierLabel,
    tierTone: tierTone,
    roleLabel: roleLabel,
    serverLabel: serverLabel,
    genderLabel: genderLabel,
    nameCategoryLabel: nameCategoryLabel,
    surfaceLabel: surfaceLabel,
    themeLabel: themeLabel,
    initialOf: initialOf,
    refreshOptions: refreshOptions
  };
});
