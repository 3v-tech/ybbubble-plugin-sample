/*
 * YBBubble 官方样例「系统能力演示」— 纯逻辑层（无 DOM 依赖，也支持 CommonJS 加载）。
 *
 * 本文件只做三件事：
 *   1. 纯函数：通知草稿/外链 URL 校验、文件预览（base64 → 文本前几行 / 二进制摘要）、
 *      运行期 WAV 合成、偏好与共享播放状态归一化；
 *   2. 宿主调用编排：全部经 window.ybbubbleHost 的公开方法（notify.send / hotkey.* /
 *      openExternal / dialog.openFiles / fs.* / audio.* / surface.open / kv.* / log），
 *      把返回值与错误统一成 { ok, kind, title, detail, code, reason, hint, data }；
 *   3. 错误映射：把能力错误、存储错误、surface 错误翻译成
 *      面向用户的中文说明，并保留 code / reason / details 关键信息。
 *
 * 约定：本文件不读取真实路径、不写回用户选择的文件、不发起任何网络请求、不展示 base64
 * 全文、不记录通知正文/文件内容/URL 查询串/token。真实客户端中宿主是安全边界；这里只做
 * 便捷的客户端预校验与展示层映射（错误以宿主返回为准）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.YBCapCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // ── 约定常量 ────────────────────────────────────────────────────────────
  var PLUGIN_ID = 'official.sample-capabilities';
  var PLUGIN_VERSION = '1.0.0';
  var NOTIFY_TITLE_MAX = 100;
  var NOTIFY_BODY_MAX = 500;
  var EXTERNAL_URL_MAX = 2048;
  var PICK_MAX_FILES = 4;
  var PICK_MAX_FILE_BYTES = 16 * 1024 * 1024;
  var FS_TRANSFER_MAX_BYTES = 64 * 1024 * 1024;
  var AUDIO_TAIL_MS = 220;

  var PREFS_KV_KEY = 'prefs.v1';
  var AUDIO_KV_KEY = 'runtime.audio';

  // manifest.hotkeys 的镜像（单一事实来源仍是 manifest.json；check_static.py 会比对两者）。
  var HOTKEYS = [
    {
      id: 'notify-demo',
      default: 'Ctrl+Shift+F10',
      purpose: '发送一条演示通知（受用户通知偏好约束，可能被跳过）'
    },
    {
      id: 'toggle-play',
      default: 'Ctrl+Shift+F9',
      purpose: '播放 / 停止内置演示音频'
    }
  ];

  // 内置音频（ui/assets/*.wav，由 tools/gen_audio.py 确定性生成；进入 zip）。
  var AUDIO_ASSETS = {
    chime: {
      key: 'chime',
      path: 'assets/chime.wav',
      label: '上行双音',
      description: '660 Hz → 880 Hz，约 0.64 秒',
      durationMs: 640
    },
    beep: {
      key: 'beep',
      path: 'assets/beep.wav',
      label: '短促提示音',
      description: '880 Hz，约 0.28 秒',
      durationMs: 280
    }
  };
  var AUDIO_ASSET_LIST = [AUDIO_ASSETS.chime, AUDIO_ASSETS.beep];

  // plugin-data 音频演示：运行时合成一段 880 Hz / 0.32 s / 16 kHz 单声道 16-bit WAV 写入 data/。
  var AUDIO_DATA_PATH = 'audio/demo-tone.wav';
  var AUDIO_DATA_TONE = {
    frequency: 880,
    seconds: 0.32,
    sampleRate: 16000,
    amplitude: 0.36,
    durationMs: 320
  };

  var EXAMPLE_URLS = [
    { url: 'https://www.eveonline.com', label: 'EVE Online 官网' },
    { url: 'https://esi.evetech.net/ui/', label: 'ESI API 文档' }
  ];

  var DEFAULT_PREFS = { theme: 'auto', sound: 'chime' };
  var THEME_VALUES = ['auto', 'light', 'dark'];
  var SOUND_VALUES = ['chime', 'beep'];

  var PICK_ACCEPT_GROUPS = {
    any: [],
    text: ['txt', 'md', 'json', 'csv', 'log'],
    image: ['png', 'jpg', 'jpeg', 'gif', 'webp'],
    audio: ['wav', 'mp3', 'ogg']
  };

  // ── 小工具 ──────────────────────────────────────────────────────────────────
  function isFn(value) {
    return typeof value === 'function';
  }

  function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  /** 按 Unicode 码点计数（与宿主通知长度口径一致；不用 UTF-16 `.length`）。 */
  function codePointLength(text) {
    var value = typeof text === 'string' ? text : String(text === undefined || text === null ? '' : text);
    var count = 0;
    for (var index = 0; index < value.length; index += 1) {
      var code = value.charCodeAt(index);
      if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
        var next = value.charCodeAt(index + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          index += 1;
        }
      }
      count += 1;
    }
    return count;
  }

  /** 截断到最多 max 个码点；返回 { text, truncated, length }。 */
  function truncateText(value, max) {
    var text = typeof value === 'string' ? value : String(value === undefined || value === null ? '' : value);
    var length = codePointLength(text);
    if (length <= max) {
      return { text: text, truncated: false, length: length };
    }
    var out = '';
    var count = 0;
    for (var index = 0; index < text.length && count < max; index += 1) {
      var code = text.charCodeAt(index);
      if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
        var next = text.charCodeAt(index + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          out += text.charAt(index) + text.charAt(index + 1);
          index += 1;
          count += 1;
          continue;
        }
      }
      out += text.charAt(index);
      count += 1;
    }
    return { text: out + '…', truncated: true, length: length };
  }

  function formatBytes(bytes) {
    var value = typeof bytes === 'number' && isFinite(bytes) && bytes >= 0 ? bytes : 0;
    if (value < 1024) {
      return Math.round(value) + ' B';
    }
    if (value < 1024 * 1024) {
      return (value / 1024).toFixed(1) + ' KiB';
    }
    return (value / (1024 * 1024)).toFixed(2) + ' MiB';
  }

  function pad2(value) {
    return value < 10 ? '0' + value : String(value);
  }

  function formatClock(value) {
    var date = value instanceof Date ? value : new Date(typeof value === 'number' ? value : Date.now());
    return pad2(date.getHours()) + ':' + pad2(date.getMinutes()) + ':' + pad2(date.getSeconds());
  }

  function normalizeError(error) {
    var normalized;
    if (error && typeof error === 'object' && typeof error.code === 'string') {
      normalized = {
        code: error.code,
        message: typeof error.message === 'string' ? error.message : '',
        details: null,
        reason: null,
        retryAfter: null
      };
      if (typeof error.details === 'string' && error.details.length > 0) {
        try {
          normalized.details = JSON.parse(error.details);
        } catch (ignore) {
          normalized.details = error.details;
        }
      } else if (error.details !== undefined && error.details !== null) {
        normalized.details = error.details;
      }
      if (typeof error.retryAfter === 'number') {
        normalized.retryAfter = error.retryAfter;
      }
    } else if (typeof error === 'string') {
      normalized = { code: 'BRIDGE_ERROR', message: error, details: null, reason: null, retryAfter: null };
    } else {
      normalized = {
        code: 'BRIDGE_ERROR',
        message: '插件桥调用失败（未知错误）',
        details: null,
        reason: null,
        retryAfter: null
      };
    }
    if (isObject(normalized.details) && typeof normalized.details.reason === 'string') {
      normalized.reason = normalized.details.reason;
    }
    if (normalized.reason === null && typeof normalized.code === 'string') {
      // 少数错误没有 details.reason，仅 code（如 HOTKEY_CONFLICT）。
      normalized.reason = null;
    }
    return normalized;
  }

  // ── 宿主探测 ────────────────────────────────────────────────────────────────
  /**
   * 检查 window.ybbubbleHost 及其方法。真实宿主由客户端初始化脚本注入；
   * 浏览器直接打开 ui/index.html 时不存在该对象 → 静态预览态。
   */
  function detectHost(win) {
    var target = win || (typeof window !== 'undefined' ? window : {});
    var host = target && target.ybbubbleHost;
    if (!host || (typeof host !== 'object' && !isFn(host))) {
      return {
        status: 'missing',
        host: null,
        missing: ['window.ybbubbleHost'],
        capabilities: {
          'notify.send': false,
          'hotkey.global': false,
          'external.open': false,
          'file.pickRead': false,
          'audio.play': false,
          fs: false,
          kv: false,
          surface: false,
          log: false,
          getContext: false
        }
      };
    }
    var capabilities = {
      'notify.send': !!(host.notify && isFn(host.notify.send)),
      'hotkey.global': !!(host.hotkey && isFn(host.hotkey.register) && isFn(host.hotkey.list) && isFn(host.hotkey.unregister)),
      'external.open': isFn(host.openExternal),
      'file.pickRead': !!(host.dialog && isFn(host.dialog.openFiles)),
      'audio.play': !!(host.audio && isFn(host.audio.play) && isFn(host.audio.stop)),
      fs: !!(host.fs && isFn(host.fs.readFile) && isFn(host.fs.writeFile) && isFn(host.fs.list) && isFn(host.fs.delete) && isFn(host.fs.mkdir)),
      kv: !!(host.kv && isFn(host.kv.get) && isFn(host.kv.set) && isFn(host.kv.onChange)),
      surface: !!(host.surface && isFn(host.surface.open)),
      log: isFn(host.log),
      getContext: isFn(host.getContext)
    };
    var missing = [];
    Object.keys(capabilities).forEach(function (key) {
      if (!capabilities[key]) {
        missing.push(key);
      }
    });
    return {
      status: missing.length === 0 ? 'ready' : 'incomplete',
      host: host,
      missing: missing,
      capabilities: capabilities
    };
  }

  /** host.log 包装：任何异常/拒绝都不影响调用方；fields 仅放脱敏摘要。 */
  function safeLog(host, level, message, fields) {
    try {
      if (!host || !isFn(host.log)) {
        return Promise.resolve(false);
      }
      var pending = host.log(level, message, fields);
      if (pending && isFn(pending.then)) {
        return pending.then(
          function () {
            return true;
          },
          function () {
            return false;
          }
        );
      }
      return Promise.resolve(true);
    } catch (ignore) {
      return Promise.resolve(false);
    }
  }

  // ── 错误映射（按能力） ──────────────────────────────────────────────────────
  var FALLBACK_TITLES = {
    notify: '通知发送失败',
    hotkey: '热键操作失败',
    external: '打开外链失败',
    dialog: '选择文件失败',
    fs: '专属目录操作失败',
    audio: '音频操作失败',
    surface: 'Surface 操作失败'
  };

  function skipReasonText(reason) {
    switch (reason) {
      case 'MASTER_DISABLED':
        return '用户已关闭通知总开关';
      case 'DND':
        return '勿扰模式已开启';
      case 'PLUGIN_DISABLED':
        return '本插件的通知已被单独关闭';
      default:
        return '被用户通知偏好跳过' + (reason ? '（' + reason + '）' : '');
    }
  }

  function mapNotifyError(norm) {
    var reason = norm.reason || '';
    if (reason === 'TITLE_TOO_LONG') {
      return {
        title: '通知标题过长（TITLE_TOO_LONG）',
        hint: '标题最多 100 个 Unicode 字符；请缩短后重试。'
      };
    }
    if (reason === 'BODY_TOO_LONG') {
      return {
        title: '通知正文过长（BODY_TOO_LONG）',
        hint: '正文最多 500 个 Unicode 字符；请缩短后重试。'
      };
    }
    if (reason === 'MISSING_TITLE' || reason === 'INVALID_TITLE' || reason === 'MISSING_BODY' || reason === 'INVALID_BODY' || reason === 'INVALID_PARAMS') {
      return {
        title: '通知参数无效（' + (reason || 'INVALID_ARGUMENT') + '）',
        hint: 'title/body 必须是字符串；请检查输入后重试。'
      };
    }
    if (reason === 'NOTIFICATION_BACKEND_FAILED') {
      return {
        title: '系统通知发送失败（后端不可用）',
        hint: '可能是系统通知服务不可用或未授权；可检查系统通知设置后重试（真实 Toast 行为以桌面端为准）。'
      };
    }
    return null;
  }

  function describeHotkeyConflict(conflict, fallbackChord) {
    var info = isObject(conflict) ? conflict : {};
    var chord = info.chord || fallbackChord || '未知组合';
    var source = info.source || 'unknown';
    if (source === 'plugin') {
      return (
        'chord=' + chord + ' · source=plugin · 已被插件 ' +
        (info.ownerPluginId || '?') + ' 的热键 ' + (info.ownerHotkeyId || '?') + ' 占用'
      );
    }
    if (source === 'system') {
      return 'chord=' + chord + ' · source=system · 已被系统或其它应用占用';
    }
    if (source === 'reserved') {
      return 'chord=' + chord + ' · source=reserved · 系统保留键' + (info.reservedReason ? '（' + info.reservedReason + '）' : '');
    }
    return 'chord=' + chord + ' · source=' + source + '（宿主未提供更细的冲突来源）';
  }

  var HOTKEY_CONFLICT_HINT = '宿主统一仲裁：该组合可能已被其它插件、系统或保留键占用。可在宿主设置页改绑/禁用本插件热键，或关闭占用该组合的程序后重试注册。';

  function mapHotkeyError(norm) {
    var reason = norm.reason || '';
    if (norm.code === 'HOTKEY_CONFLICT' || reason === 'HOTKEY_CONFLICT') {
      var conflictInfo = isObject(norm.details) ? norm.details : {};
      return {
        title: '热键冲突（HOTKEY_CONFLICT）',
        detail: describeHotkeyConflict(conflictInfo, conflictInfo.chord || ''),
        hint: HOTKEY_CONFLICT_HINT
      };
    }
    if (reason === 'HOTKEY_BACKEND_UNAVAILABLE') {
      return {
        title: '全局热键后端不可用（HOTKEY_BACKEND_UNAVAILABLE）',
        hint: '全局热键仅桌面客户端支持；请确认客户端已初始化热键能力后重试。'
      };
    }
    if (reason === 'HOTKEY_BACKEND_FAILED') {
      return {
        title: '全局热键注册/释放失败（HOTKEY_BACKEND_FAILED）',
        hint: '系统暂时无法注册该热键，请稍后重试。'
      };
    }
    if (reason === 'HOTKEY_ALREADY_REGISTERED') {
      return {
        title: '该热键 id 已注册且组合不同（HOTKEY_ALREADY_REGISTERED）',
        hint: '不会静默抢占：用户改绑由宿主设置页管理；可点击「刷新状态」查看当前生效组合。'
      };
    }
    if (reason === 'INVALID_HOTKEY_CHORD' || reason === 'INVALID_DEFAULT' || reason === 'HOTKEY_CHORD_REQUIRED' || reason === 'MISSING_HOTKEY_ID' || reason === 'INVALID_HOTKEY_ID' || reason === 'INVALID_PURPOSE') {
      return {
        title: '热键声明/参数无效（' + (reason || 'INVALID_ARGUMENT') + '）',
        hint: '请检查 manifest.hotkeys 的 id/default/purpose 与宿主 chord 语法（需至少一个修饰键 + 一个主键）。'
      };
    }
    if (norm.code === 'INVALID_ARGUMENT') {
      return { title: '热键参数无效（INVALID_ARGUMENT）', hint: '请检查热键声明后重试。' };
    }
    return null;
  }

  var EXTERNAL_REASON_TEXT = {
    EMPTY_URL: '链接不能为空',
    URL_TOO_LONG: '链接过长（最多 2048 字符）',
    INVALID_CHARACTER: '链接不能包含空白、控制字符或反斜杠',
    NON_HTTPS_SCHEME: '仅支持 https:// 外链（禁止 http/file/javascript/data/自定义协议）',
    MISSING_AUTHORITY: '链接缺少主机名（https:// 之后不能为空）',
    USERINFO_NOT_ALLOWED: '链接不允许包含用户信息（user@host / user:pass@host）',
    INVALID_HOST: '链接主机名非法（仅 DNS 域名或方括号 IPv6）',
    INVALID_PORT: '链接端口非法（须为 1–65535）'
  };

  function mapExternalError(norm) {
    var reason = norm.reason || '';
    if (reason === 'OPEN_EXTERNAL_FAILED') {
      return {
        title: '调用系统浏览器失败（OPEN_EXTERNAL_FAILED）',
        hint: '系统未找到可用的默认浏览器，或打开被系统拒绝；可复制链接后手动在浏览器打开。'
      };
    }
    if (EXTERNAL_REASON_TEXT[reason]) {
      return {
        title: '链接无效（' + reason + '）',
        detail: EXTERNAL_REASON_TEXT[reason],
        hint: '仅支持 https:// 外链；非法链接不会交给系统浏览器。'
      };
    }
    return null;
  }

  function mapDialogError(norm) {
    var reason = norm.reason || '';
    var info = isObject(norm.details) ? norm.details : {};
    if (norm.code === 'TOO_MANY_FILES' || reason === 'TOO_MANY_FILES') {
      var selected = typeof info.selected === 'number' ? info.selected : '?';
      var max = typeof info.max === 'number' ? info.max : PICK_MAX_FILES;
      return {
        title: '选择文件过多（TOO_MANY_FILES）',
        detail: 'selected=' + selected + ' · max=' + max + ' · multiple=' + (info.multiple === true ? 'true' : info.multiple === false ? 'false' : '?'),
        hint: '一次最多选择 4 个文件（关闭「多选」时只能选 1 个）；请减少选择后重试。'
      };
    }
    if (norm.code === 'FILE_TOO_LARGE' || reason === 'FILE_TOO_LARGE') {
      var name = info.name ? '「' + info.name + '」' : '所选文件';
      var sizeBytes = typeof info.sizeBytes === 'number' ? info.sizeBytes : null;
      var maxBytes = typeof info.maxBytes === 'number' ? info.maxBytes : PICK_MAX_FILE_BYTES;
      return {
        title: '文件过大（FILE_TOO_LARGE）',
        detail: 'index=' + (typeof info.index === 'number' ? info.index : '?') + ' · name=' + (info.name || '?') +
          (sizeBytes !== null ? ' · size=' + formatBytes(sizeBytes) + '（' + sizeBytes + ' 字节）' : '') +
          ' · max=' + formatBytes(maxBytes),
        hint: '单文件上限默认 16 MiB；请选择更小的文件（' + name + ' 未被读取）。'
      };
    }
    if (norm.code === 'NOT_FOUND' || reason === 'FILE_UNAVAILABLE') {
      return {
        title: '所选文件不可用（FILE_UNAVAILABLE）',
        hint: '文件可能在读取前被移动或删除；请重新选择。'
      };
    }
    if (reason === 'NOT_A_FILE') {
      return { title: '所选项目不是普通文件（NOT_A_FILE）', hint: '请选择文件而不是目录或特殊项目。' };
    }
    if (reason === 'FILE_READ_FAILED') {
      return { title: '读取所选文件失败（FILE_READ_FAILED）', hint: '文件可能被占用或无权限；请检查后重试。' };
    }
    if (reason === 'FILE_DIALOG_TASK_FAILED') {
      return { title: '打开系统文件对话框失败（FILE_DIALOG_TASK_FAILED）', hint: '请稍后重试；若持续失败可查看宿主日志。' };
    }
    if (reason === 'INVALID_MULTIPLE' || reason === 'INVALID_ACCEPT' || reason === 'ACCEPT_TOO_MANY' || reason === 'INVALID_PARAMS') {
      return { title: '文件选择参数无效（' + (reason || 'INVALID_ARGUMENT') + '）', hint: '请检查 multiple 与 accept 设置后重试。' };
    }
    return null;
  }

  var FS_REASON_TEXT = {
    EMPTY_PATH: '路径不能为空',
    ABSOLUTE_PATH: '不允许绝对路径（前导 /）',
    BACKSLASH: '不允许反斜杠（请使用 /）',
    DRIVE_PREFIX: '不允许盘符路径（如 C:/ 或 C:）',
    COLON: '不允许冒号 / 备用数据流（ADS）',
    NUL_BYTE: '路径包含 NUL 字节',
    CONTROL_CHARACTER: '路径包含控制字符',
    DOT_COMPONENT: '路径不允许 . 组件',
    PARENT_TRAVERSAL: '路径不允许 .. 组件（会越出专属数据目录）',
    EMPTY_COMPONENT: '路径包含空组件（如 a//b 或首尾 /）',
    TRAILING_DOT_OR_SPACE: '路径组件不能以点或空格结尾',
    INVALID_CHARACTER: '路径包含 < > " | ? * 等非法字符',
    RESERVED_NAME: '路径使用了 Windows 保留设备名（CON/NUL/COM1 等）',
    COMPONENT_TOO_LONG: '单个路径组件超过 255 个 UTF-16 码元',
    PATH_TOO_LONG: '路径过长（默认上限 1024 字节）',
    TOO_MANY_COMPONENTS: '路径层级过多（默认上限 64 层）',
    ROOT_PROTECTED: '不允许删除插件数据根目录',
    SYMLINK: '数据目录中存在符号链接 / junction，已拒绝',
    OUTSIDE_ROOT: '路径解析后越出专属数据目录，已拒绝'
  };

  var FS_PATH_HINT = '专属目录只接受相对 POSIX 路径：不能是绝对路径、不能含 .. / 盘符 / 反斜杠 / 冒号 / 控制字符 / 保留名，也不能借 symlink 逃出 data 根。请修改路径后重试（本 demo 不提供越界路径预设）。';

  function mapFsError(norm) {
    var reason = norm.reason || '';
    if (norm.code === 'PATH_OUT_OF_SCOPE') {
      return {
        title: '路径越界或非法（PATH_OUT_OF_SCOPE）',
        detail: 'reason=' + (reason || 'PATH_OUT_OF_SCOPE') + (FS_REASON_TEXT[reason] ? ' · ' + FS_REASON_TEXT[reason] : ''),
        hint: FS_PATH_HINT
      };
    }
    if (norm.code === 'FILE_TOO_LARGE' || reason === 'FILE_TOO_LARGE') {
      return {
        title: '文件超过单次读写上限（FILE_TOO_LARGE）',
        hint: '单次读/写上限默认 64 MiB（传输上限，不是配额）。'
      };
    }
    if (norm.code === 'NOT_FOUND') {
      return {
        title: '文件或目录不存在（NOT_FOUND）',
        hint: '请确认路径与目录列表；可先「写入文件」或「列出目录」。'
      };
    }
    if (norm.code === 'INVALID_ARGUMENT') {
      if (reason === 'IS_DIRECTORY') {
        return { title: '目标是目录，不能按文件读写（IS_DIRECTORY）', hint: '请改用目录操作（创建/列出）或换一个文件路径（如 notes/demo.txt）。' };
      }
      if (reason === 'NOT_A_DIRECTORY') {
        return { title: '目标不是目录（NOT_A_DIRECTORY）', hint: '请检查目录路径（例如 notes）。' };
      }
      if (reason === 'INVALID_UTF8') {
        return { title: '文件不是合法 UTF-8 文本（INVALID_UTF8）', hint: '本 demo 读取仅展示 UTF-8 文本；二进制文件（如生成的 WAV）请用音频卡片播放，不要按文本读取。' };
      }
      if (reason === 'INVALID_ENCODING') {
        return { title: 'encoding 非法（INVALID_ENCODING）', hint: '本 demo 仅使用 utf8 与 base64。' };
      }
      return { title: '参数无效（' + (reason || 'INVALID_ARGUMENT') + '）', hint: '请检查路径与内容后重试。' };
    }
    if (norm.code === 'STORAGE_ERROR') {
      return {
        title: '存储操作失败（STORAGE_ERROR）',
        hint: '磁盘空间、权限或 I/O 异常；请稍后重试或查看宿主日志。'
      };
    }
    return null;
  }

  function mapAudioError(norm) {
    var reason = norm.reason || '';
    if (reason === 'AUDIO_DEVICE_UNAVAILABLE') {
      return {
        title: '没有可用的音频输出设备（AUDIO_DEVICE_UNAVAILABLE）',
        hint: '请检查系统输出设备后重试；真实听感与设备行为以桌面端为准。'
      };
    }
    if (reason === 'AUDIO_DECODE_FAILED') {
      return { title: '音频解码失败（AUDIO_DECODE_FAILED）', hint: '文件可能损坏或不是有效的 WAV/MP3/OGG；请重新生成或更换文件。' };
    }
    if (reason === 'AUDIO_BACKEND_FAILED') {
      return { title: '音频后端启动失败（AUDIO_BACKEND_FAILED）', hint: '请稍后重试；若持续失败可查看宿主日志。' };
    }
    if (reason === 'AUDIO_FILE_NOT_FOUND') {
      return {
        title: '音频文件不存在（AUDIO_FILE_NOT_FOUND）',
        hint: 'plugin-data 需先用「写入 WAV 到专属目录并播放」生成 audio/demo-tone.wav；plugin-asset 需是包内 ui/ 下的文件。'
      };
    }
    if (reason === 'PLUGIN_ASSET_ROOT_UNAVAILABLE') {
      return { title: '宿主无法解析插件资源目录（PLUGIN_ASSET_ROOT_UNAVAILABLE）', hint: '通常表示插件未安装/当前版本资源缺失；请重新打开插件或重新安装。' };
    }
    if (reason === 'AUDIO_ROOT_UNAVAILABLE') {
      return { title: '插件专属数据目录不可用（AUDIO_ROOT_UNAVAILABLE）', hint: '请确认插件数据目录可访问后重试。' };
    }
    if (reason === 'UNSUPPORTED_AUDIO_FORMAT') {
      return { title: '不支持的音频格式（UNSUPPORTED_AUDIO_FORMAT）', hint: '仅支持本地 WAV / MP3 / OGG 文件。' };
    }
    if (reason === 'AUDIO_FORMAT_MISMATCH') {
      return { title: '文件内容与扩展名不符（AUDIO_FORMAT_MISMATCH）', hint: '宿主会嗅探文件头（WAV=RIFF…WAVE、OGG=OggS、MP3=ID3/帧同步）；请确认文件真实格式。' };
    }
    if (norm.code === 'PATH_OUT_OF_SCOPE' || (reason && reason.indexOf('AUDIO_PATH') === 0) || (reason && reason.indexOf('AUDIO_SYMLINK') === 0)) {
      return {
        title: '音频路径越界或非法（PATH_OUT_OF_SCOPE）',
        detail: 'reason=' + (reason || 'AUDIO_PATH') + ' · 仅允许 data/ 或插件包 ui/ 内的相对 POSIX 路径，禁止 .. / 绝对路径 / 反斜杠 / symlink 逃逸',
        hint: '请使用内置资源路径（assets/chime.wav 等）或专属目录路径（audio/demo-tone.wav）。'
      };
    }
    if (reason === 'AUDIO_NOT_A_FILE' || reason === 'INVALID_AUDIO_PATH' || reason === 'INVALID_AUDIO_SOURCE' || reason === 'UNSUPPORTED_AUDIO_OPTION' || reason === 'INVALID_AUDIO_ID' || reason === 'INVALID_PARAMS') {
      return { title: '音频参数无效（' + (reason || 'INVALID_ARGUMENT') + '）', hint: '本卡片只传 source（plugin-asset/plugin-data）与相对 path；不支持 url/volume/device 选项。' };
    }
    return null;
  }

  var SURFACE_REASON_TEXT = {
    MULTI_OPEN_DISABLED: '该 Surface 未声明 multiOpen=true，不能创建第二个实例',
    SURFACE_NOT_DECLARED: '本插件 manifest 未声明该 Surface',
    SURFACE_LIMIT_REACHED: 'Surface 数量已达上限（单插件 16 / 全局 48）',
    PLUGIN_DISABLED: '插件已被禁用',
    PLUGIN_VERSION_CHANGED: '插件版本已变化，请重新打开插件',
    PLUGIN_NOT_INSTALLED: '插件未安装',
    PLUGIN_PACKAGE_MISSING: '插件包文件缺失，请重新安装',
    INVALID_SURFACE_TYPE: 'Surface 类型非法（仅 sidebar/window/overlay）',
    INVALID_SURFACE_ID: 'Surface id 非法',
    INVALID_INSTANCE_ID: 'Surface 实例 ID 非法'
  };

  function mapSurfaceError(norm) {
    var reason = norm.reason || '';
    if (SURFACE_REASON_TEXT[reason]) {
      return {
        title: '无法打开窗口 / 面板（' + reason + '）',
        detail: SURFACE_REASON_TEXT[reason],
        hint: '本样例声明了 sidebar「能力演示」与 window「系统能力演示」（multiOpen=true）；请确认插件已启用并稍后重试。'
      };
    }
    if (reason === 'SURFACE_SELECTOR_AMBIGUOUS') {
      return { title: 'Surface 选择器不唯一（SURFACE_SELECTOR_AMBIGUOUS）', hint: '请指定 type / id / instanceId。' };
    }
    return null;
  }

  var ERROR_MAPPERS = {
    notify: mapNotifyError,
    hotkey: mapHotkeyError,
    external: mapExternalError,
    dialog: mapDialogError,
    fs: mapFsError,
    audio: mapAudioError,
    surface: mapSurfaceError
  };

  /** 统一错误出口：保留 code/reason/details，映射为用户可读 title/detail/hint。 */
  function errorOutcome(capability, raw) {
    var norm = normalizeError(raw);
    var mapped = null;
    if (norm.code === 'CAPABILITY_NOT_DECLARED') {
      mapped = {
        title: 'manifest 未声明该能力（CAPABILITY_NOT_DECLARED）',
        hint: '当前插件包未声明所需能力，宿主已拒绝调用；请检查 manifest.capabilities。'
      };
    } else if (norm.code === 'NOT_IMPLEMENTED') {
      mapped = {
        title: '当前宿主尚未接入该能力（NOT_IMPLEMENTED）',
        hint: '请更新 YBBubble 客户端；旧版宿主可能尚未接入该能力（本样例如实展示，不伪造成功）。'
      };
    } else if (norm.code === 'PERMISSION_DENIED' && norm.reason === 'PLUGINS_DISABLED') {
      mapped = {
        title: '插件功能未启用（PLUGINS_DISABLED）',
        hint: '请在客户端中启用插件功能后重试。'
      };
    } else {
      mapped = ERROR_MAPPERS[capability] ? ERROR_MAPPERS[capability](norm) : null;
    }
    if (!mapped) {
      mapped = {
        title: FALLBACK_TITLES[capability] || '操作失败',
        hint: '请查看错误码与宿主日志；可稍后重试。'
      };
    }
    var parts = [];
    if (norm.code) {
      parts.push(norm.code);
    }
    if (norm.reason && norm.reason !== norm.code) {
      parts.push(norm.reason);
    }
    if (mapped.detail) {
      parts.push(mapped.detail);
    } else if (norm.message) {
      parts.push(truncateText(norm.message, 180).text);
    }
    return {
      ok: false,
      kind: 'error',
      title: mapped.title,
      detail: parts.join(' · '),
      code: norm.code || 'BRIDGE_ERROR',
      reason: norm.reason || null,
      hint: mapped.hint || null,
      data: { error: norm }
    };
  }

  function unsupportedOutcome(capability, title) {
    return {
      ok: false,
      kind: 'error',
      title: title || '当前宿主未提供该能力',
      detail: '检测到 window.ybbubbleHost，但缺少对应方法',
      code: 'NOT_IMPLEMENTED',
      reason: 'HOST_METHOD_MISSING',
      hint: '请更新 YBBubble 客户端，或在完整桌面宿主中打开本插件。',
      data: { capability: capability }
    };
  }

  function validationOutcome(title, detail, extra) {
    var outcome = {
      ok: false,
      kind: 'error',
      title: title,
      detail: detail || null,
      code: 'INVALID_ARGUMENT',
      reason: null,
      hint: null,
      data: {}
    };
    if (extra) {
      Object.keys(extra).forEach(function (key) {
        outcome[key] = extra[key];
      });
    }
    return outcome;
  }

  // ── 通知 notify.send ────────────────────────────────────────────────────────
  /**
   * 草稿校验：与宿主一致按 Unicode 码点计数（≤100 / ≤500）。宿主只校验长度与类型；
   * 本演示表单额外要求标题/正文非空（纯空白视为未填写），避免发出空通知。
   */
  function validateNotifyDraft(draft) {
    var value = isObject(draft) ? draft : {};
    var title = typeof value.title === 'string' ? value.title : '';
    var body = typeof value.body === 'string' ? value.body : '';
    var counts = { title: codePointLength(title), body: codePointLength(body) };
    var errors = [];
    if (title.trim().length === 0) {
      errors.push({ field: 'title', code: 'TITLE_REQUIRED', message: '请填写通知标题', actual: counts.title, max: NOTIFY_TITLE_MAX });
    } else if (counts.title > NOTIFY_TITLE_MAX) {
      errors.push({
        field: 'title',
        code: 'TITLE_TOO_LONG',
        message: '标题超出 ' + (counts.title - NOTIFY_TITLE_MAX) + ' 个字符（' + counts.title + '/' + NOTIFY_TITLE_MAX + '）',
        actual: counts.title,
        max: NOTIFY_TITLE_MAX
      });
    }
    if (body.trim().length === 0) {
      errors.push({ field: 'body', code: 'BODY_REQUIRED', message: '请填写通知正文', actual: counts.body, max: NOTIFY_BODY_MAX });
    } else if (counts.body > NOTIFY_BODY_MAX) {
      errors.push({
        field: 'body',
        code: 'BODY_TOO_LONG',
        message: '正文超出 ' + (counts.body - NOTIFY_BODY_MAX) + ' 个字符（' + counts.body + '/' + NOTIFY_BODY_MAX + '）',
        actual: counts.body,
        max: NOTIFY_BODY_MAX
      });
    }
    return { ok: errors.length === 0, errors: errors, counts: counts };
  }

  async function sendNotify(host, draft) {
    var value = isObject(draft) ? draft : {};
    var title = typeof value.title === 'string' ? value.title : '';
    var body = typeof value.body === 'string' ? value.body : '';
    var validation = validateNotifyDraft({ title: title, body: body });
    if (!validation.ok) {
      return validationOutcome(
        '通知未发送：请先修正表单',
        validation.errors.map(function (item) { return item.message; }).join('；'),
        {
          errors: validation.errors,
          reason: validation.errors[0].code,
          hint: '标题 ≤100 字符、正文 ≤500 字符（按 Unicode 码点计数，emoji 记 1 个）；本演示表单要求二者非空。'
        }
      );
    }
    if (!host || !host.notify || !isFn(host.notify.send)) {
      return unsupportedOutcome('notify.send', '当前宿主未提供通知能力（notify.send）');
    }
    try {
      var result = await host.notify.send({ title: title, body: body });
      if (result && result.skipped === true) {
        var skipReason = typeof result.reason === 'string' ? result.reason : 'UNKNOWN';
        return {
          ok: true,
          kind: 'warn',
          title: '通知被用户偏好跳过（未发送）',
          detail: 'skipped=true · reason=' + skipReason + ' · ' + skipReasonText(skipReason),
          code: null,
          reason: skipReason,
          hint: '这不是错误：宿主按用户通知偏好未发送。可到「设置 → 通知」调整总开关、勿扰模式或本插件通知开关后重试。',
          data: { skipped: true, reason: skipReason }
        };
      }
      var id = result && result.id !== undefined && result.id !== null ? String(result.id) : null;
      return {
        ok: true,
        kind: 'ok',
        title: '通知已发送',
        detail: id ? '通知 id：' + id + ' · skipped=false' : 'skipped=false（宿主未返回通知 id）',
        code: null,
        reason: null,
        hint: null,
        data: { skipped: false, id: id }
      };
    } catch (error) {
      return errorOutcome('notify', error);
    }
  }

  // ── 打开外链 openExternal ───────────────────────────────────────────────────
  // 与主机 external.rs 的 validate_external_url 逐条对齐（客户端预校验，最终以宿主为准）。
  var WS_RE = /[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/;
  var CTRL_RE = /[\u0000-\u001F\u007F-\u009F]/;

  function urlFail(reason) {
    return { ok: false, reason: reason, message: EXTERNAL_REASON_TEXT[reason] || '链接无效' };
  }

  function validatePort(port) {
    if (!port || port.length > 5 || !/^[0-9]+$/.test(port)) {
      return false;
    }
    var value = parseInt(port, 10);
    return value >= 1 && value <= 65535;
  }

  function validateHost(hostname) {
    if (!hostname || hostname.length > 253) {
      return false;
    }
    var trimmed = hostname.charAt(hostname.length - 1) === '.' ? hostname.slice(0, -1) : hostname;
    if (!trimmed || trimmed.indexOf('..') !== -1) {
      return false;
    }
    var labels = trimmed.split('.');
    for (var index = 0; index < labels.length; index += 1) {
      var label = labels[index];
      if (!label || label.length > 63 || label.charAt(0) === '-' || label.charAt(label.length - 1) === '-' || !/^[A-Za-z0-9-]+$/.test(label)) {
        return false;
      }
    }
    return true;
  }

  function validateAuthority(authority) {
    if (authority.charAt(0) === '[') {
      var close = authority.indexOf(']');
      if (close === -1) {
        return 'INVALID_HOST';
      }
      var address = authority.slice(1, close);
      if (!address || !/^[0-9A-Fa-f:.]+$/.test(address)) {
        return 'INVALID_HOST';
      }
      var tail = authority.slice(close + 1);
      if (tail) {
        if (tail.charAt(0) !== ':') {
          return 'INVALID_HOST';
        }
        return validatePort(tail.slice(1)) ? null : 'INVALID_PORT';
      }
      return null;
    }
    var host = authority;
    var port = null;
    var colon = authority.lastIndexOf(':');
    if (colon !== -1) {
      host = authority.slice(0, colon);
      port = authority.slice(colon + 1);
    }
    if (!validateHost(host)) {
      return 'INVALID_HOST';
    }
    if (port !== null && !validatePort(port)) {
      return 'INVALID_PORT';
    }
    return null;
  }

  /**
   * 校验外链（镜像宿主规则）：仅 https；≤2048 码点；无空白/控制字符/反斜杠；有主机名；
   * 禁止 userinfo；host 仅 DNS 或方括号 IPv6；端口 1–65535；path/query/fragment 不重写。
   */
  function validateExternalUrl(raw) {
    var value = typeof raw === 'string' ? raw : '';
    if (value.length === 0) {
      return urlFail('EMPTY_URL');
    }
    var length = codePointLength(value);
    if (length > EXTERNAL_URL_MAX) {
      return { ok: false, reason: 'URL_TOO_LONG', message: '链接过长：' + length + ' 字符，最多 ' + EXTERNAL_URL_MAX + ' 字符' };
    }
    for (var index = 0; index < value.length; index += 1) {
      var ch = value.charAt(index);
      if (ch === '\\' || WS_RE.test(ch) || CTRL_RE.test(ch)) {
        return urlFail('INVALID_CHARACTER');
      }
    }
    if (value.slice(0, 8).toLowerCase() !== 'https://') {
      return urlFail('NON_HTTPS_SCHEME');
    }
    var rest = value.slice(8);
    var end = rest.length;
    for (var position = 0; position < rest.length; position += 1) {
      var current = rest.charAt(position);
      if (current === '/' || current === '?' || current === '#') {
        end = position;
        break;
      }
    }
    var authority = rest.slice(0, end);
    if (!authority) {
      return urlFail('MISSING_AUTHORITY');
    }
    if (authority.indexOf('@') !== -1) {
      return urlFail('USERINFO_NOT_ALLOWED');
    }
    var authorityError = validateAuthority(authority);
    if (authorityError) {
      return urlFail(authorityError);
    }
    return { ok: true, reason: null, message: '', url: value };
  }

  /** 日志/结果摘要用：去掉 query 与 fragment（可能含一次性 token），并截断。 */
  function safeUrlForLog(raw) {
    var value = typeof raw === 'string' ? raw : '';
    var cut = value.search(/[?#]/);
    var base = cut === -1 ? value : value.slice(0, cut);
    return truncateText(base, 96).text;
  }

  async function openExternalUrl(host, raw) {
    var input = typeof raw === 'string' ? raw : '';
    // 仅去除首尾空白（便于粘贴）；中间空白/控制字符仍按宿主规则拒绝。
    var url = input.trim();
    var validation = validateExternalUrl(url);
    if (!validation.ok) {
      return {
        ok: false,
        kind: 'error',
        title: '链接无效：' + validation.message,
        detail: 'INVALID_URL · ' + validation.reason + ' · 未调用宿主 openExternal',
        code: 'INVALID_URL',
        reason: validation.reason,
        hint: '仅支持 https:// 外链；本 demo 在调用宿主前先做与宿主一致的校验，最终以宿主校验为准。',
        data: { url: url }
      };
    }
    if (!host || !isFn(host.openExternal)) {
      return unsupportedOutcome('external.open', '当前宿主未提供打开外链能力（openExternal）');
    }
    try {
      await host.openExternal(url);
      return {
        ok: true,
        kind: 'ok',
        title: '已交给系统浏览器打开',
        detail: 'host.openExternal 已接受：' + safeUrlForLog(url) + '（无二次确认；查询串/片段不写入日志）',
        code: null,
        reason: null,
        hint: null,
        data: { url: url }
      };
    } catch (error) {
      return errorOutcome('external', error);
    }
  }

  // ── 文件选择（只读） dialog.openFiles ───────────────────────────────────────
  var MIME_BY_EXT = {
    txt: 'text/plain', md: 'text/markdown', json: 'application/json', csv: 'text/csv', log: 'text/plain',
    xml: 'application/xml', yaml: 'text/yaml', yml: 'text/yaml', js: 'text/javascript', ts: 'text/plain',
    css: 'text/css', html: 'text/html', htm: 'text/html', ini: 'text/plain', toml: 'text/plain',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
    wav: 'audio/wav', mp3: 'audio/mpeg', ogg: 'audio/ogg', pdf: 'application/pdf', zip: 'application/zip', bin: 'application/octet-stream'
  };
  var TEXT_EXTS = { txt: true, md: true, json: true, csv: true, log: true, xml: true, yaml: true, yml: true, js: true, ts: true, css: true, html: true, htm: true, ini: true, toml: true };
  var BINARY_EXTS = { png: true, jpg: true, jpeg: true, gif: true, webp: true, bmp: true, wav: true, mp3: true, ogg: true, pdf: true, zip: true, exe: true, dll: true };
  var TEXT_MIMES = { 'application/json': true, 'application/xml': true, 'application/javascript': true, 'application/x-yaml': true };
  var BINARY_MIME_PREFIXES = ['image/', 'audio/', 'video/'];
  var BINARY_MIMES = { 'application/pdf': true, 'application/zip': true, 'application/octet-stream': true, 'application/x-msdownload': true };

  var PREVIEW_TEXT_BYTES = 4096;
  var PREVIEW_MAX_LINES = 8;
  var PREVIEW_MAX_LINE_CHARS = 160;
  var PREVIEW_MAX_CHARS = 2000;
  var BINARY_HEAD_BYTES = 32;

  function extensionOf(name) {
    var value = typeof name === 'string' ? name : '';
    var dot = value.lastIndexOf('.');
    if (dot === -1 || dot === value.length - 1) {
      return '';
    }
    return value.slice(dot + 1).toLowerCase();
  }

  /** 从 base64 前缀解码最多 maxBytes 字节；非法 base64 返回 null。 */
  function base64PrefixBytes(base64, maxBytes) {
    var clean = typeof base64 === 'string' ? base64.replace(/\s+/g, '') : '';
    if (!clean) {
      return new Uint8Array(0);
    }
    var keep = Math.min(clean.length, Math.ceil(maxBytes / 3) * 4);
    keep -= keep % 4;
    if (keep <= 0) {
      return new Uint8Array(0);
    }
    try {
      var binary = atob(clean.slice(0, keep));
      var bytes = new Uint8Array(binary.length);
      for (var index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
      }
      return bytes.length > maxBytes ? bytes.subarray(0, maxBytes) : bytes;
    } catch (ignore) {
      return null;
    }
  }

  /** base64 解码后的字节数（不整段解码，用于只读预览/展示长度）。 */
  function base64ByteLength(base64) {
    var clean = typeof base64 === 'string' ? base64.replace(/\s+/g, '') : '';
    if (!clean) {
      return 0;
    }
    var padding = 0;
    if (clean.charAt(clean.length - 1) === '=') {
      padding += 1;
    }
    if (clean.charAt(clean.length - 2) === '=') {
      padding += 1;
    }
    return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
  }

  function decodeUtf8(bytes) {
    try {
      return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    } catch (ignore) {
      var out = '';
      for (var index = 0; index < bytes.length; index += 1) {
        out += String.fromCharCode(bytes[index]);
      }
      return out;
    }
  }

  function toHex(bytes, limit) {
    var count = Math.min(bytes.length, limit === undefined ? bytes.length : limit);
    var parts = [];
    for (var index = 0; index < count; index += 1) {
      var value = bytes[index].toString(16).toUpperCase();
      parts.push(value.length === 1 ? '0' + value : value);
    }
    return parts.join(' ');
  }

  function startsWithBytes(bytes, pattern) {
    if (bytes.length < pattern.length) {
      return false;
    }
    for (var index = 0; index < pattern.length; index += 1) {
      if (bytes[index] !== pattern[index]) {
        return false;
      }
    }
    return true;
  }

  function detectMagic(bytes) {
    if (startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
      return 'PNG 图片';
    }
    if (startsWithBytes(bytes, [0xff, 0xd8, 0xff])) {
      return 'JPEG 图片';
    }
    if (startsWithBytes(bytes, [0x47, 0x49, 0x46, 0x38])) {
      return 'GIF 图片';
    }
    if (startsWithBytes(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
      return 'PDF 文档';
    }
    if (startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04]) || startsWithBytes(bytes, [0x50, 0x4b, 0x05, 0x06])) {
      return 'ZIP 归档';
    }
    if (startsWithBytes(bytes, [0x52, 0x49, 0x46, 0x46]) && bytes.length >= 12 && startsWithBytes(bytes.subarray(8), [0x57, 0x41, 0x56, 0x45])) {
      return 'WAV 音频';
    }
    if (startsWithBytes(bytes, [0x4f, 0x67, 0x67, 0x53])) {
      return 'OGG 音频';
    }
    if (startsWithBytes(bytes, [0x49, 0x44, 0x33]) || (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) {
      return 'MP3 音频';
    }
    return '';
  }

  function summarizeText(rawText, maxLines, maxChars, maxLineChars) {
    var text = typeof rawText === 'string' ? rawText : '';
    var lineLimit = typeof maxLineChars === 'number' && maxLineChars > 0 ? maxLineChars : 400;
    var capped = text.length > 200000 ? text.slice(0, 200000) : text;
    var lines = capped.split(/\r\n|\r|\n/);
    var shown = [];
    var used = 0;
    var truncated = text.length > capped.length;
    var totalLines = truncated ? null : lines.length;
    for (var index = 0; index < lines.length; index += 1) {
      if (shown.length >= maxLines) {
        truncated = true;
        break;
      }
      var line = lines[index];
      if (line.length > lineLimit) {
        line = line.slice(0, lineLimit) + '…';
        truncated = true;
      }
      if (used + line.length > maxChars) {
        line = line.slice(0, Math.max(0, maxChars - used));
        shown.push(line);
        truncated = true;
        break;
      }
      shown.push(line);
      used += line.length + 1;
    }
    if (totalLines !== null && shown.length < lines.length) {
      truncated = true;
    }
    return {
      text: shown.join('\n'),
      lines: shown.length,
      totalLines: totalLines,
      truncated: truncated
    };
  }

  /**
   * 把 host.dialog.openFiles 返回的一个文件转成只读预览：
   *   - 文本：仅解码前 4 KiB，展示前 8 行（每行 ≤160 字符）；
   *   - 二进制：文件头魔数 + 前 32 字节 hex；
   *   - 永不整段解码/展示 base64，也不落盘。
   */
  function buildFilePreview(file) {
    var source = isObject(file) ? file : {};
    var name = typeof source.name === 'string' && source.name ? source.name : '未命名文件';
    var dataBase64 = typeof source.dataBase64 === 'string' ? source.dataBase64 : '';
    var mimeGiven = typeof source.mime === 'string' ? source.mime : '';
    var size = typeof source.size === 'number' && isFinite(source.size) && source.size >= 0 ? Math.floor(source.size) : base64ByteLength(dataBase64);
    var ext = extensionOf(name);
    var mime = mimeGiven || MIME_BY_EXT[ext] || '';
    var probe = base64PrefixBytes(dataBase64, PREVIEW_TEXT_BYTES);
    var base64Length = dataBase64.length;
    if (probe === null) {
      return {
        name: name,
        size: size,
        sizeText: formatBytes(size),
        mime: mime,
        mimeText: mime || '未知（宿主未返回 mime）',
        base64Length: base64Length,
        kind: 'unavailable',
        previewText: '',
        lines: [],
        truncated: true,
        summary: '无法解码 base64 预览（宿主返回的 dataBase64 不是合法 Base64，或已损坏）',
        hexHead: '',
        magic: ''
      };
    }
    var isText = false;
    var isBinary = false;
    if (TEXT_EXTS[ext]) {
      isText = true;
    } else if (mimeGiven && /^text\//i.test(mimeGiven)) {
      isText = true;
    } else if (TEXT_MIMES[mimeGiven.toLowerCase()]) {
      isText = true;
    } else if (BINARY_EXTS[ext]) {
      isBinary = true;
    } else if (mimeGiven && (BINARY_MIME_PREFIXES.some(function (prefix) { return mimeGiven.toLowerCase().indexOf(prefix) === 0; }) || BINARY_MIMES[mimeGiven.toLowerCase()])) {
      isBinary = true;
    }
    if (!isText && !isBinary) {
      // 扩展名/ MIME 都未知：按字节启发式判断（无 NUL、替换符比例低 → 按文本预览）。
      var probeText = decodeUtf8(probe);
      var replacements = (probeText.match(/\uFFFD/g) || []).length;
      var hasNul = probe.indexOf(0) !== -1;
      isText = probe.length > 0 && !hasNul && replacements <= Math.max(1, Math.floor(probeText.length * 0.02));
    }
    if (isText) {
      var decoded = decodeUtf8(probe);
      if (size > probe.length) {
        decoded = decoded.replace(/\uFFFD+$/, '');
      }
      var summary = summarizeText(decoded, PREVIEW_MAX_LINES, PREVIEW_MAX_CHARS, PREVIEW_MAX_LINE_CHARS);
      var textTruncated = size > probe.length || summary.truncated;
      return {
        name: name,
        size: size,
        sizeText: formatBytes(size),
        mime: mime,
        mimeText: mime || '未知（宿主未返回 mime）',
        base64Length: base64Length,
        kind: 'text',
        previewText: summary.text,
        lines: summary.lines,
        truncated: textTruncated,
        summary: '',
        hexHead: '',
        magic: ''
      };
    }
    var hexHead = toHex(probe.subarray(0, BINARY_HEAD_BYTES));
    var magic = detectMagic(probe);
    return {
      name: name,
      size: size,
      sizeText: formatBytes(size),
      mime: mime,
      mimeText: mime || '未知（宿主未返回 mime）',
      base64Length: base64Length,
      kind: 'binary',
      previewText: '',
      lines: [],
      truncated: size > probe.length,
      summary: (magic || '未知二进制') + ' · 前 ' + Math.min(BINARY_HEAD_BYTES, probe.length) + ' 字节（hex）：' + (hexHead || '（空文件）'),
      hexHead: hexHead,
      magic: magic
    };
  }

  function pickAcceptFor(kind) {
    var group = PICK_ACCEPT_GROUPS[kind];
    return group ? group.slice() : [];
  }

  async function pickReadFiles(host, options) {
    var value = isObject(options) ? options : {};
    var multiple = value.multiple === true;
    var accept = Array.isArray(value.accept) ? value.accept.slice() : [];
    if (!host || !host.dialog || !isFn(host.dialog.openFiles)) {
      return unsupportedOutcome('file.pickRead', '当前宿主未提供只读文件选择能力（dialog.openFiles）');
    }
    var params = { multiple: multiple };
    if (accept.length > 0) {
      params.accept = accept;
    }
    try {
      var result = await host.dialog.openFiles(params);
      if (!Array.isArray(result)) {
        return {
          ok: false,
          kind: 'error',
          title: '宿主返回的文件列表格式异常',
          detail: 'dialog.openFiles 应返回数组，实际为 ' + (result === null ? 'null' : typeof result),
          code: 'BRIDGE_ERROR',
          reason: 'UNEXPECTED_RESULT',
          hint: '请更新客户端或查看宿主日志。',
          data: {}
        };
      }
      if (result.length === 0) {
        return {
          ok: true,
          kind: 'info',
          title: '已取消选择（未选择任何文件）',
          detail: 'host.dialog.openFiles 返回 [] · 未读取任何文件',
          code: null,
          reason: null,
          hint: null,
          data: { files: [] }
        };
      }
      var previews = [];
      for (var index = 0; index < result.length; index += 1) {
        var item = result[index];
        if (!isObject(item) || typeof item.name !== 'string' || typeof item.dataBase64 !== 'string') {
          return {
            ok: false,
            kind: 'error',
            title: '宿主返回的文件条目格式异常',
            detail: '第 ' + (index + 1) + ' 项缺少 name 或 dataBase64 字符串',
            code: 'BRIDGE_ERROR',
            reason: 'UNEXPECTED_RESULT',
            hint: '请更新客户端或查看宿主日志。',
            data: {}
          };
        }
        previews.push(buildFilePreview(item));
      }
      var totalBytes = 0;
      previews.forEach(function (preview) {
        totalBytes += preview.size;
      });
      return {
        ok: true,
        kind: 'ok',
        title: '已读取 ' + previews.length + ' 个文件（只读预览）',
        detail: '共 ' + formatBytes(totalBytes) + ' · 仅内存预览前几行/前 ' + BINARY_HEAD_BYTES + ' 字节；不写回、不落盘、不暴露真实路径',
        code: null,
        reason: null,
        hint: null,
        data: { files: previews, totalBytes: totalBytes }
      };
    } catch (error) {
      return errorOutcome('dialog', error);
    }
  }

  // ── 运行期 WAV 合成（写入 plugin-data 演示） ─────────────────────────────────
  function bytesToBase64(bytes) {
    var chunks = [];
    var step = 0x8000;
    for (var index = 0; index < bytes.length; index += step) {
      chunks.push(String.fromCharCode.apply(null, bytes.subarray(index, Math.min(bytes.length, index + step))));
    }
    return btoa(chunks.join(''));
  }

  function writeAscii(view, offset, text) {
    for (var index = 0; index < text.length; index += 1) {
      view.setUint8(offset + index, text.charCodeAt(index));
    }
  }

  /**
   * 运行时合成一段 16-bit PCM 单声道 WAV（与 ui/assets/*.wav 同格式）。
   * 返回 { base64, bytes, sampleRate, durationMs }；用于写入 data/audio/demo-tone.wav 后
   * 以 source="plugin-data" 播放，演示专属目录与音频两种来源。
   */
  function buildWavBase64(options) {
    var value = isObject(options) ? options : {};
    var seconds = typeof value.seconds === 'number' && value.seconds > 0 ? value.seconds : AUDIO_DATA_TONE.seconds;
    var sampleRate = typeof value.sampleRate === 'number' && value.sampleRate > 0 ? Math.floor(value.sampleRate) : AUDIO_DATA_TONE.sampleRate;
    var frequency = typeof value.frequency === 'number' && value.frequency > 0 ? value.frequency : AUDIO_DATA_TONE.frequency;
    var amplitude = typeof value.amplitude === 'number' ? value.amplitude : AUDIO_DATA_TONE.amplitude;
    var totalSamples = Math.round(seconds * sampleRate);
    var dataSize = totalSamples * 2;
    var buffer = new ArrayBuffer(44 + dataSize);
    var view = new DataView(buffer);
    writeAscii(view, 0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeAscii(view, 8, 'WAVE');
    writeAscii(view, 12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeAscii(view, 36, 'data');
    view.setUint32(40, dataSize, true);
    var fade = Math.max(1, Math.round(0.012 * sampleRate));
    for (var index = 0; index < totalSamples; index += 1) {
      var envelope = index < fade ? index / fade : index >= totalSamples - fade ? (totalSamples - 1 - index) / fade : 1;
      var sample = Math.sin((2 * Math.PI * frequency * index) / sampleRate) * envelope * amplitude;
      var clamped = Math.max(-1, Math.min(1, sample));
      view.setInt16(44 + index * 2, Math.round(clamped * 32767), true);
    }
    var bytes = new Uint8Array(buffer);
    return {
      base64: bytesToBase64(bytes),
      bytes: bytes.length,
      sampleRate: sampleRate,
      durationMs: Math.round(seconds * 1000)
    };
  }

  // ── 插件专属目录 fs.* ───────────────────────────────────────────────────────
  function isBlankPath(path) {
    return typeof path !== 'string' || path.length === 0;
  }

  async function fsWriteText(host, path, content) {
    if (isBlankPath(path)) {
      return validationOutcome('写入未执行：请输入文件路径', '路径不能为空（例如 notes/demo.txt）', {
        reason: 'EMPTY_PATH',
        hint: '专属目录内使用相对 POSIX 路径；写文件时父目录会自动创建（宿主原子写）。'
      });
    }
    if (!host || !host.fs || !isFn(host.fs.writeFile)) {
      return unsupportedOutcome('fs.writeFile', '当前宿主未提供专属目录读写能力（host.fs）');
    }
    try {
      var result = await host.fs.writeFile(path, typeof content === 'string' ? content : '', { encoding: 'utf8' });
      var bytes = result && typeof result.bytesWritten === 'number' ? result.bytesWritten : null;
      var atomic = result && result.atomic === true;
      return {
        ok: true,
        kind: 'ok',
        title: '已写入文件',
        detail: '路径：' + path + ' · ' + (bytes === null ? '写入完成' : 'bytesWritten=' + bytes + ' 字节') + ' · atomic=' + (atomic ? 'true' : 'false（宿主未返回 atomic）'),
        code: null,
        reason: null,
        hint: null,
        data: { path: path, bytesWritten: bytes, atomic: atomic }
      };
    } catch (error) {
      return errorOutcome('fs', error);
    }
  }

  async function fsReadText(host, path) {
    if (isBlankPath(path)) {
      return validationOutcome('读取未执行：请输入文件路径', '路径不能为空（例如 notes/demo.txt）', {
        reason: 'EMPTY_PATH',
        hint: '可先「写入文件」或「列出目录」确认路径。'
      });
    }
    if (!host || !host.fs || !isFn(host.fs.readFile)) {
      return unsupportedOutcome('fs.readFile', '当前宿主未提供专属目录读写能力（host.fs）');
    }
    try {
      var result = await host.fs.readFile(path, { encoding: 'utf8' });
      var data = result && typeof result.data === 'string' ? result.data : '';
      var size = result && typeof result.size === 'number' ? result.size : codePointLength(data);
      var summary = summarizeText(data, 40, 3000);
      return {
        ok: true,
        kind: 'ok',
        title: '已读取文件',
        detail: '路径：' + path + ' · size=' + size + ' 字节 · encoding=' + (result && result.encoding ? result.encoding : 'utf8') + ' · ' + (summary.truncated ? '预览前 ' + summary.lines + ' 行（已截断显示）' : '完整内容，共 ' + summary.lines + ' 行'),
        code: null,
        reason: null,
        hint: null,
        data: {
          path: path,
          size: size,
          text: summary.text,
          lines: summary.lines,
          truncated: summary.truncated
        }
      };
    } catch (error) {
      return errorOutcome('fs', error);
    }
  }

  function normalizeFsEntries(entries) {
    if (!Array.isArray(entries)) {
      return null;
    }
    var out = [];
    for (var index = 0; index < entries.length; index += 1) {
      var item = entries[index];
      if (!isObject(item) || typeof item.name !== 'string') {
        return null;
      }
      out.push({
        name: item.name,
        type: item.type === 'dir' ? 'dir' : 'file',
        size: typeof item.size === 'number' && isFinite(item.size) && item.size >= 0 ? item.size : 0
      });
    }
    out.sort(function (a, b) {
      if (a.type !== b.type) {
        return a.type === 'dir' ? -1 : 1;
      }
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });
    return out;
  }

  async function fsList(host, dir) {
    var path = typeof dir === 'string' ? dir : '';
    if (!host || !host.fs || !isFn(host.fs.list)) {
      return unsupportedOutcome('fs.list', '当前宿主未提供专属目录读写能力（host.fs）');
    }
    try {
      var result = path === '' ? await host.fs.list() : await host.fs.list(path);
      var entries = normalizeFsEntries(result);
      if (entries === null) {
        return {
          ok: false,
          kind: 'error',
          title: '目录列表格式异常',
          detail: 'fs.list 应返回 [{name,type,size}] 数组',
          code: 'BRIDGE_ERROR',
          reason: 'UNEXPECTED_RESULT',
          hint: '请更新客户端或查看宿主日志。',
          data: {}
        };
      }
      var dirs = entries.filter(function (item) { return item.type === 'dir'; }).length;
      var files = entries.length - dirs;
      var totalBytes = entries.reduce(function (sum, item) { return sum + (item.type === 'file' ? item.size : 0); }, 0);
      return {
        ok: true,
        kind: 'ok',
        title: entries.length === 0 ? '目录为空' : '已列出目录（' + entries.length + ' 项）',
        detail: '目录：' + (path || '（数据根目录）') + ' · ' + dirs + ' 个目录 / ' + files + ' 个文件' + (files > 0 ? ' · 文件合计 ' + formatBytes(totalBytes) : ''),
        code: null,
        reason: null,
        hint: null,
        data: { entries: entries, path: path, dirs: dirs, files: files }
      };
    } catch (error) {
      return errorOutcome('fs', error);
    }
  }

  async function fsMkdir(host, dir) {
    if (isBlankPath(dir)) {
      return validationOutcome('创建目录未执行：请输入目录路径', '目录路径不能为空（例如 notes）', {
        reason: 'EMPTY_PATH',
        hint: '专属目录内使用相对 POSIX 路径；mkdir 会递归创建缺失的父目录。'
      });
    }
    if (!host || !host.fs || !isFn(host.fs.mkdir)) {
      return unsupportedOutcome('fs.mkdir', '当前宿主未提供专属目录读写能力（host.fs）');
    }
    try {
      await host.fs.mkdir(dir);
      return {
        ok: true,
        kind: 'ok',
        title: '目录已就绪',
        detail: 'mkdir 成功：' + dir + '（已存在则幂等；缺失的父目录自动创建）',
        code: null,
        reason: null,
        hint: null,
        data: { path: dir }
      };
    } catch (error) {
      return errorOutcome('fs', error);
    }
  }

  async function fsDelete(host, path) {
    if (isBlankPath(path)) {
      return validationOutcome('删除未执行：请输入要删除的路径', '路径不能为空；数据根目录受保护，不能删除（ROOT_PROTECTED）', {
        reason: 'EMPTY_PATH',
        hint: '如需清空全部数据，请使用宿主插件页的清理数据入口。'
      });
    }
    if (!host || !host.fs || !isFn(host.fs.delete)) {
      return unsupportedOutcome('fs.delete', '当前宿主未提供专属目录读写能力（host.fs）');
    }
    try {
      var result = await host.fs.delete(path);
      var deleted = !!(result && result.deleted === true);
      if (deleted) {
        return {
          ok: true,
          kind: 'ok',
          title: '已删除',
          detail: 'deleted=true · 目标：' + path + '（文件或目录；目录递归删除）',
          code: null,
          reason: null,
          hint: null,
          data: { deleted: true, path: path }
        };
      }
      return {
        ok: true,
        kind: 'info',
        title: '路径不存在，未删除任何内容',
        detail: 'deleted=false · 目标：' + path,
        code: null,
        reason: null,
        hint: null,
        data: { deleted: false, path: path }
      };
    } catch (error) {
      return errorOutcome('fs', error);
    }
  }

  /** 合成 WAV 并以 base64 写入 data/audio/demo-tone.wav（plugin-data 音频演示）。 */
  async function writeDemoWav(host) {
    if (!host || !host.fs || !isFn(host.fs.writeFile)) {
      return unsupportedOutcome('fs.writeFile', '当前宿主未提供专属目录读写能力（host.fs）');
    }
    var built = buildWavBase64(AUDIO_DATA_TONE);
    try {
      var result = await host.fs.writeFile(AUDIO_DATA_PATH, built.base64, { encoding: 'base64' });
      var bytes = result && typeof result.bytesWritten === 'number' ? result.bytesWritten : built.bytes;
      return {
        ok: true,
        kind: 'ok',
        title: '已生成 WAV 并写入专属目录',
        detail: '路径：' + AUDIO_DATA_PATH + ' · bytesWritten=' + bytes + ' 字节 · 16-bit PCM / 单声道 / ' + built.sampleRate + ' Hz / 约 ' + built.durationMs + ' ms · base64 长度 ' + built.base64.length + '（不展示全文）',
        code: null,
        reason: null,
        hint: null,
        data: { path: AUDIO_DATA_PATH, bytes: bytes, base64Length: built.base64.length, durationMs: built.durationMs, sampleRate: built.sampleRate }
      };
    } catch (error) {
      return errorOutcome('fs', error);
    }
  }

  // ── 音频 audio.play / audio.stop ────────────────────────────────────────────
  function audioSourceLabel(source) {
    return source === 'plugin-data' ? '专属目录 plugin-data' : '内置资源 plugin-asset';
  }

  async function playAudio(host, options) {
    var value = isObject(options) ? options : {};
    var source = value.source === 'plugin-data' ? 'plugin-data' : 'plugin-asset';
    var path = typeof value.path === 'string' ? value.path : '';
    var assetKey = typeof value.assetKey === 'string' ? value.assetKey : null;
    var label = typeof value.label === 'string' ? value.label : '';
    var durationMs = typeof value.durationMs === 'number' && value.durationMs > 0 ? value.durationMs : 0;
    if (!host || !host.audio || !isFn(host.audio.play)) {
      return unsupportedOutcome('audio.play', '当前宿主未提供本地音频播放能力（audio.play）');
    }
    if (!path) {
      return validationOutcome('播放未执行：音频路径为空', 'audio.play 需要 source 与相对 path', {
        reason: 'INVALID_AUDIO_PATH',
        hint: '内置音频使用 assets/chime.wav 或 assets/beep.wav；专属目录演示使用 audio/demo-tone.wav。'
      });
    }
    try {
      var result = await host.audio.play({ source: source, path: path });
      var id = result && result.id !== undefined && result.id !== null ? String(result.id) : null;
      var startedAt = Date.now();
      return {
        ok: true,
        kind: 'ok',
        title: '已开始播放',
        detail: '来源：' + audioSourceLabel(source) + ' · 路径：' + path + ' · 音频 id：' + (id || '未返回') + (durationMs > 0 ? ' · 约 ' + durationMs + ' ms' : '') + ' · 每插件单实例（新 play 替换旧）',
        code: null,
        reason: null,
        hint: null,
        data: { id: id, source: source, path: path, assetKey: assetKey, label: label, durationMs: durationMs, startedAt: startedAt }
      };
    } catch (error) {
      return errorOutcome('audio', error);
    }
  }

  async function stopAudio(host, id) {
    if (!host || !host.audio || !isFn(host.audio.stop)) {
      return unsupportedOutcome('audio.stop', '当前宿主未提供本地音频播放能力（audio.stop）');
    }
    try {
      var result = id === undefined || id === null ? await host.audio.stop() : await host.audio.stop(id);
      var stopped = !!(result && result.stopped === true);
      if (stopped) {
        return {
          ok: true,
          kind: 'ok',
          title: '已停止播放',
          detail: 'stopped=true' + (result && result.id ? ' · id=' + result.id : '') + ' · 每插件单实例已释放',
          code: null,
          reason: null,
          hint: null,
          data: { stopped: true, id: result && result.id ? result.id : id || null }
        };
      }
      return {
        ok: true,
        kind: 'info',
        title: '当前没有正在播放的音频',
        detail: 'stopped=false · 可能已自然结束，或尚未开始播放（宿主无「播放结束」事件）',
        code: null,
        reason: null,
        hint: null,
        data: { stopped: false, id: null }
      };
    } catch (error) {
      return errorOutcome('audio', error);
    }
  }

  // ── 热键 hotkey.register / unregister / list ────────────────────────────────
  /**
   * 注册单个 manifest 声明热键；handler 在本地登记（不随 RPC 传输），
   * 宿主触发时把 `{channel:"hotkey.trigger", payload}` 推送进来，由本地 handler(payload) 处理。
   */
  async function registerHotkey(host, decl, handler) {
    if (!host || !host.hotkey || !isFn(host.hotkey.register)) {
      return unsupportedOutcome('hotkey.global', '当前宿主未提供全局热键能力（hotkey.register）');
    }
    var request = { id: decl.id, default: decl.default, purpose: decl.purpose };
    if (isFn(handler)) {
      request.handler = handler;
    }
    try {
      var view = await host.hotkey.register(request);
      var info = isObject(view) ? view : {};
      var state = typeof info.state === 'string' ? info.state : info.binding ? 'registered' : 'unknown';
      if (state === 'disabled') {
        return {
          ok: true,
          kind: 'warn',
          title: '热键已被用户禁用（未生效）',
          detail: 'id=' + decl.id + ' · state=disabled · binding=null · enabled=false',
          code: null,
          reason: 'USER_DISABLED',
          hint: '宿主设置中该热键被禁用：不会注册到系统也不会触发。可在宿主设置页重新启用或改绑。',
          data: { view: info, id: decl.id, state: state }
        };
      }
      if (state === 'conflict') {
        var conflict = isObject(info.conflict) ? info.conflict : {};
        return {
          ok: false,
          kind: 'error',
          title: '热键冲突（HOTKEY_CONFLICT）',
          detail: 'id=' + decl.id + ' · state=conflict · ' + describeHotkeyConflict(conflict, decl.default),
          code: 'HOTKEY_CONFLICT',
          reason: 'HOTKEY_CONFLICT',
          hint: HOTKEY_CONFLICT_HINT,
          data: { view: info, id: decl.id, state: state, conflict: conflict }
        };
      }
      return {
        ok: true,
        kind: 'ok',
        title: '热键已注册',
        detail: 'id=' + decl.id + ' · state=' + state + ' · binding=' + (info.binding || '—') +
          (info.override ? ' · 用户改绑 override=' + info.override : '') +
          (info.default ? ' · default=' + info.default : ''),
        code: null,
        reason: null,
        hint: null,
        data: { view: info, id: decl.id, state: state }
      };
    } catch (error) {
      return errorOutcome('hotkey', error);
    }
  }

  /**
   * 依次注册 manifest 声明的全部热键（单实例侧栏在加载时调用；窗口不调用，避免多开重复响应）。
   * 返回 { results, okCount, warnCount, errorCount, allOk }。
   */
  async function registerAllHotkeys(host, handlerFor) {
    var results = [];
    for (var index = 0; index < HOTKEYS.length; index += 1) {
      var decl = HOTKEYS[index];
      var handler = isFn(handlerFor) ? handlerFor(decl) : undefined;
      var outcome = await registerHotkey(host, decl, handler);
      outcome.hotkeyId = decl.id;
      results.push(outcome);
    }
    var okCount = 0;
    var warnCount = 0;
    var errorCount = 0;
    results.forEach(function (item) {
      if (item.kind === 'ok') {
        okCount += 1;
      } else if (item.kind === 'warn') {
        warnCount += 1;
      } else {
        errorCount += 1;
      }
    });
    return { results: results, okCount: okCount, warnCount: warnCount, errorCount: errorCount, allOk: errorCount === 0 && warnCount === 0 };
  }

  async function listHotkeys(host) {
    if (!host || !host.hotkey || !isFn(host.hotkey.list)) {
      return unsupportedOutcome('hotkey.global', '当前宿主未提供全局热键能力（hotkey.list）');
    }
    try {
      var views = await host.hotkey.list();
      if (!Array.isArray(views)) {
        return {
          ok: false,
          kind: 'error',
          title: '热键列表格式异常',
          detail: 'hotkey.list 应返回数组',
          code: 'BRIDGE_ERROR',
          reason: 'UNEXPECTED_RESULT',
          hint: '请更新客户端或查看宿主日志。',
          data: {}
        };
      }
      return {
        ok: true,
        kind: 'ok',
        title: '热键列表已刷新',
        detail: '共 ' + views.length + ' 条（仅本插件）',
        code: null,
        reason: null,
        hint: null,
        data: { views: views }
      };
    } catch (error) {
      return errorOutcome('hotkey', error);
    }
  }

  /** 把 hotkey.list 的条目与 manifest 声明合并成 UI 行（缺失 → unregistered）。 */
  function mergeHotkeyViews(views) {
    var byId = {};
    (Array.isArray(views) ? views : []).forEach(function (view) {
      if (isObject(view) && typeof view.id === 'string') {
        byId[view.id] = view;
      }
    });
    return HOTKEYS.map(function (decl) {
      var view = byId[decl.id] || null;
      var state = view && typeof view.state === 'string' ? view.state : 'unregistered';
      return {
        id: decl.id,
        purpose: decl.purpose || '',
        defaultChord: decl.default || '（无默认键）',
        present: !!view,
        state: state,
        binding: view && typeof view.binding === 'string' ? view.binding : null,
        override: view && typeof view.override === 'string' ? view.override : null,
        enabled: view ? view.enabled !== false : false,
        conflict: view && isObject(view.conflict) ? view.conflict : null,
        view: view
      };
    });
  }

  // ── Surface 打开（窗口 / 侧栏） ─────────────────────────────────────────────
  async function openSurface(host, options) {
    var value = isObject(options) ? options : {};
    if (!host || !host.surface || !isFn(host.surface.open)) {
      return unsupportedOutcome('surface.open', '当前宿主未提供驻留区控制能力（surface.open）');
    }
    try {
      var view = await host.surface.open(value);
      var info = isObject(view) ? view : {};
      var kind = typeof info.kind === 'string' ? info.kind : value.type || 'surface';
      var kindLabel = kind === 'window' ? '独立窗口' : kind === 'sidebar' ? '侧栏面板' : kind === 'overlay' ? 'Overlay' : kind;
      return {
        ok: true,
        kind: 'ok',
        title: '已打开' + kindLabel,
        detail: 'kind=' + kind + ' · surfaceId=' + (info.surfaceId || value.id || 'main') + ' · instanceId=' + (info.instanceId || '?') + (info.label ? ' · label=' + info.label : ''),
        code: null,
        reason: null,
        hint: null,
        data: { view: info, kind: kind, instanceId: info.instanceId || null }
      };
    } catch (error) {
      return errorOutcome('surface', error);
    }
  }

  // ── 偏好 & 跨窗口音频状态（KV） ──────────────────────────────────────────────
  function sanitizePrefs(raw) {
    var value = isObject(raw) ? raw : {};
    return {
      theme: THEME_VALUES.indexOf(value.theme) !== -1 ? value.theme : DEFAULT_PREFS.theme,
      sound: SOUND_VALUES.indexOf(value.sound) !== -1 ? value.sound : DEFAULT_PREFS.sound
    };
  }

  function resolveTheme(pref, prefersLight) {
    if (pref === 'light' || pref === 'dark') {
      return pref;
    }
    return prefersLight ? 'light' : 'dark';
  }

  /**
   * 归一化共享音频状态（KV runtime.audio）。当前宿主没有「播放结束」事件，因此：
   *   - playing=true 且未超过 durationMs + 220ms → playing（剩余时间 remainingMs）；
   *   - playing=true 但已超时 → finished（按内置时长估算已结束）；
   *   - 其它（含 playing=false）→ idle。
   */
  function sanitizeAudioShared(raw, now) {
    var value = isObject(raw) ? raw : null;
    if (!value) {
      return null;
    }
    var at = typeof now === 'number' ? now : Date.now();
    var startedAt = typeof value.startedAt === 'number' && isFinite(value.startedAt) ? value.startedAt : 0;
    var durationMs = typeof value.durationMs === 'number' && isFinite(value.durationMs) ? value.durationMs : 0;
    var assetKey = typeof value.assetKey === 'string' ? value.assetKey : '';
    var label = typeof value.label === 'string' ? value.label : '';
    var path = typeof value.path === 'string' ? value.path : '';
    var source = value.source === 'plugin-data' ? 'plugin-data' : 'plugin-asset';
    var by = typeof value.by === 'string' ? value.by : '';
    var id = typeof value.id === 'string' ? value.id : null;
    if (value.playing !== true) {
      return { status: 'idle', id: null, assetKey: assetKey, label: label, path: path, source: source, durationMs: durationMs, startedAt: startedAt, by: by, remainingMs: 0 };
    }
    if (startedAt <= 0 || durationMs <= 0 || durationMs > 60000) {
      return null;
    }
    var finishAt = startedAt + durationMs + AUDIO_TAIL_MS;
    if (at < finishAt) {
      return { status: 'playing', id: id, assetKey: assetKey, label: label, path: path, source: source, durationMs: durationMs, startedAt: startedAt, by: by, remainingMs: finishAt - at };
    }
    return { status: 'finished', id: id, assetKey: assetKey, label: label, path: path, source: source, durationMs: durationMs, startedAt: startedAt, by: by, remainingMs: 0 };
  }

  function idleAudioState() {
    return { status: 'idle', id: null, assetKey: '', label: '', path: '', source: 'plugin-asset', durationMs: 0, startedAt: 0, by: '', remainingMs: 0 };
  }

  function audioSharedFromPlay(outcome, by) {
    var data = isObject(outcome && outcome.data) ? outcome.data : {};
    return {
      playing: true,
      id: data.id || null,
      assetKey: data.assetKey || '',
      label: data.label || '',
      path: data.path || '',
      source: data.source === 'plugin-data' ? 'plugin-data' : 'plugin-asset',
      durationMs: data.durationMs || 0,
      startedAt: data.startedAt || Date.now(),
      by: by || ''
    };
  }

  function audioSharedStopped(by) {
    return { playing: false, by: by || '', stoppedAt: Date.now() };
  }

  return {
    // 常量
    PLUGIN_ID: PLUGIN_ID,
    PLUGIN_VERSION: PLUGIN_VERSION,
    NOTIFY_TITLE_MAX: NOTIFY_TITLE_MAX,
    NOTIFY_BODY_MAX: NOTIFY_BODY_MAX,
    EXTERNAL_URL_MAX: EXTERNAL_URL_MAX,
    PICK_MAX_FILES: PICK_MAX_FILES,
    PICK_MAX_FILE_BYTES: PICK_MAX_FILE_BYTES,
    FS_TRANSFER_MAX_BYTES: FS_TRANSFER_MAX_BYTES,
    AUDIO_TAIL_MS: AUDIO_TAIL_MS,
    PREFS_KV_KEY: PREFS_KV_KEY,
    AUDIO_KV_KEY: AUDIO_KV_KEY,
    HOTKEYS: HOTKEYS,
    AUDIO_ASSETS: AUDIO_ASSETS,
    AUDIO_ASSET_LIST: AUDIO_ASSET_LIST,
    AUDIO_DATA_PATH: AUDIO_DATA_PATH,
    AUDIO_DATA_TONE: AUDIO_DATA_TONE,
    EXAMPLE_URLS: EXAMPLE_URLS,
    DEFAULT_PREFS: DEFAULT_PREFS,
    PICK_ACCEPT_GROUPS: PICK_ACCEPT_GROUPS,
    // 工具
    codePointLength: codePointLength,
    truncateText: truncateText,
    formatBytes: formatBytes,
    formatClock: formatClock,
    normalizeError: normalizeError,
    detectHost: detectHost,
    safeLog: safeLog,
    errorOutcome: errorOutcome,
    // 通知
    validateNotifyDraft: validateNotifyDraft,
    skipReasonText: skipReasonText,
    sendNotify: sendNotify,
    // 外链
    validateExternalUrl: validateExternalUrl,
    safeUrlForLog: safeUrlForLog,
    openExternalUrl: openExternalUrl,
    // 文件选择
    buildFilePreview: buildFilePreview,
    pickAcceptFor: pickAcceptFor,
    pickReadFiles: pickReadFiles,
    base64PrefixBytes: base64PrefixBytes,
    base64ByteLength: base64ByteLength,
    detectMagic: detectMagic,
    // 专属目录
    fsWriteText: fsWriteText,
    fsReadText: fsReadText,
    fsList: fsList,
    fsMkdir: fsMkdir,
    fsDelete: fsDelete,
    writeDemoWav: writeDemoWav,
    // WAV / 音频
    buildWavBase64: buildWavBase64,
    playAudio: playAudio,
    stopAudio: stopAudio,
    audioSourceLabel: audioSourceLabel,
    // 热键 / Surface
    registerHotkey: registerHotkey,
    registerAllHotkeys: registerAllHotkeys,
    listHotkeys: listHotkeys,
    mergeHotkeyViews: mergeHotkeyViews,
    describeHotkeyConflict: describeHotkeyConflict,
    openSurface: openSurface,
    // 偏好 / 共享播放状态
    sanitizePrefs: sanitizePrefs,
    resolveTheme: resolveTheme,
    sanitizeAudioShared: sanitizeAudioShared,
    idleAudioState: idleAudioState,
    audioSharedFromPlay: audioSharedFromPlay,
    audioSharedStopped: audioSharedStopped
  };
});
