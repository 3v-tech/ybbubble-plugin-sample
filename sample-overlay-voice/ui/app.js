/*
 * sample-overlay-voice · app.js
 * ---------------------------------------------------------------------------
 * DOM 渲染与宿主交互（textContent / createElement only；无 inline/eval/远程资源）。
 *
 * 生命周期：
 *   boot() → detectHost → 无宿主则静态预览（不伪造语音数据）；
 *   有宿主 → getContext（实例号）→ 并行：读 KV 偏好 / kv.onChange / 热键注册 / 事件订阅+首轮 getContext；
 *   之后完全由推送驱动（events.* 回调 handler(payload,{topic})；kv.onChange；hotkey.trigger）。
 *
 * 交互模式（重要）：
 *   overlay 默认 click-through：页面收不到鼠标/键盘，按钮只是「存在但点不到」——
 *   页面无法读取宿主当前 interaction 模式，因此不显示「当前可交互」硬状态；
 *   仅在收到 pointer 事件（或最近 3 秒内收到过）时提示「可交互 · 点击有效」。
 *   可到客户端「插件 → 已安装 → 语音 HUD → 窗口与浮层」切换穿透/可交互模式；
 *   切换紧凑/展开也可用全局热键 Ctrl+Alt+Shift+H（至少一个 surface 存活时有效）。
 *   无指针输入时仍持续显示语音状态并响应事件/KV 同步；不依赖鼠标。
 */
(function () {
  'use strict';

  // 侧栏 iframe 已由 entry.js 重定向到 control.html；跳转完成前不启动 HUD 逻辑。
  if (window.self !== window.top) {
    return;
  }

  var Core = window.SampleOverlayVoiceCore;
  if (!Core) {
    return;
  }

  // ── DOM 辅助 ────────────────────────────────────────────────────────────
  function byId(id) {
    return document.getElementById(id);
  }

  function setText(id, text) {
    var node = byId(id);
    if (node) {
      node.textContent = text === undefined || text === null ? '' : String(text);
    }
  }

  function setHidden(id, hidden) {
    var node = byId(id);
    if (node) {
      node.hidden = hidden === true;
    }
  }

  function setTone(id, tone) {
    var node = byId(id);
    if (node) {
      node.setAttribute('data-tone', tone || 'idle');
    }
  }

  function setTitle(id, title) {
    var node = byId(id);
    if (node) {
      node.title = title || '';
    }
  }

  // ── 应用状态 ────────────────────────────────────────────────────────────
  var mediaQuery = typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: light)')
    : null;

  var ui = {
    hostInfo: { available: false, incomplete: false, hasHost: false, host: null, missing: [], optionalMissing: [] },
    host: null,
    state: Core.createState(),
    prefs: Core.defaultPrefs(),
    instanceId: null,
    pluginContext: null,
    hotkey: { state: 'idle', binding: null, message: '' },
    hotkeyBusy: false,
    kvSync: { state: 'idle', error: null },
    kvSubscribed: false,
    pointerActive: false,
    pointerTimer: null,
    settingsOpen: false,
    draft: null,
    dirty: false,
    saving: false,
    toggling: false,
    remoteNote: null,
    settingsStatus: null,
    notifyStatus: null,
    prefsLoadAlert: null,
    extraAlert: null,
    busy: false,
    pushSeq: 0,
    lastMembersSig: '',
    hostEverReady: false
  };

  function prefersLight() {
    return !!(mediaQuery && mediaQuery.matches);
  }

  /** 应用主题与不透明度（不依赖宿主；浏览器预览也生效）。 */
  function applyPrefsVisuals() {
    var theme = Core.resolveTheme(ui.prefs.theme, prefersLight());
    document.documentElement.setAttribute('data-theme', theme);
    var hud = byId('hud');
    if (hud) {
      var percent = ui.prefs.opacityPercent;
      if (typeof percent !== 'number' || !isFinite(percent)) {
        percent = 90;
      }
      percent = Math.max(60, Math.min(100, percent));
      hud.style.setProperty('--hud-alpha', (percent / 100).toFixed(2));
    }
  }

  function setExtraAlert(tone, text) {
    ui.extraAlert = text ? { tone: tone || 'warn', text: text } : null;
  }

  // ── 渲染 ────────────────────────────────────────────────────────────────
  function membersFingerprint(members) {
    return members.map(function (member) {
      return [
        member.userId || '',
        member.displayName,
        member.isSelf ? '1' : '0',
        member.selfMute ? '1' : '0',
        member.selfDeaf ? '1' : '0',
        member.serverMute ? '1' : '0',
        member.serverDeaf ? '1' : '0'
      ].join('\u0001');
    }).join('\u0002');
  }

  function renderMembers(view) {
    var list = byId('member-list');
    var empty = byId('members-empty');
    var sig = membersFingerprint(view.members) + '|' + (view.showVoiceMeta ? '1' : '0');
    if (sig !== ui.lastMembersSig) {
      ui.lastMembersSig = sig;
      list.textContent = '';
      var fragment = document.createDocumentFragment();
      view.members.forEach(function (member) {
        var row = document.createElement('li');
        row.className = 'member';
        row.setAttribute('data-self', member.isSelf ? 'true' : 'false');
        if (member.userId) {
          row.setAttribute('data-user-id', member.userId);
          row.setAttribute('data-user', member.userId);
        }

        var avatar = document.createElement('span');
        avatar.className = 'avatar av-' + member.tone;
        avatar.setAttribute('aria-hidden', 'true');
        avatar.textContent = member.initial;
        row.appendChild(avatar);

        var name = document.createElement('span');
        name.className = 'member-name';
        name.textContent = member.displayName;
        name.title = member.displayName;
        row.appendChild(name);

        if (member.isSelf) {
          var selfTag = document.createElement('span');
          selfTag.className = 'self-tag';
          selfTag.textContent = '你';
          selfTag.title = '这是你自己';
          row.appendChild(selfTag);
        }

        if (member.flags && member.flags.length > 0) {
          var badges = document.createElement('span');
          badges.className = 'badges';
          member.flags.forEach(function (flag) {
            var badge = document.createElement('span');
            badge.className = 'badge';
            badge.setAttribute('data-kind', flag.key === 'selfDeaf' || flag.key === 'serverDeaf' ? 'deaf' : 'mute');
            badge.setAttribute('data-flag', flag.key);
            badge.textContent = flag.text;
            badge.title = flag.title;
            badges.appendChild(badge);
          });
          row.appendChild(badges);
        }
        fragment.appendChild(row);
      });
      list.appendChild(fragment);
    }

    var hasMembers = view.members.length > 0;
    list.hidden = !hasMembers;
    empty.hidden = hasMembers || !view.membersEmptyText;
    empty.textContent = hasMembers ? '' : (view.membersEmptyText || '');
    list.setAttribute('aria-label', view.memberTotal > 0 ? '频道成员（' + view.memberTotal + ' 人）' : '频道成员');
    setHidden('member-more', view.hiddenMemberCount <= 0);
    if (view.hiddenMemberCount > 0) {
      setText('member-more', '另有 ' + view.hiddenMemberCount + ' 人未显示（上限 ' + view.maxMembers + '）');
    } else {
      setText('member-more', '');
    }
  }

  function renderAlerts(view) {
    var box = byId('alerts');
    var all = [];
    (view.alerts || []).forEach(function (item) {
      all.push(item);
    });
    if (ui.prefsLoadAlert) {
      all.push(ui.prefsLoadAlert);
    }
    if (ui.extraAlert) {
      all.push(ui.extraAlert);
    }
    var seen = {};
    var items = [];
    all.forEach(function (item) {
      if (item && item.text && !seen[item.text]) {
        seen[item.text] = true;
        items.push(item);
      }
    });
    box.textContent = '';
    items.forEach(function (item) {
      var row = document.createElement('div');
      row.className = 'alert';
      row.setAttribute('data-tone', item.tone || 'info');
      var text = document.createElement('span');
      text.className = 'alert-text';
      text.textContent = item.text;
      text.title = item.text;
      row.appendChild(text);
      box.appendChild(row);
    });
    box.hidden = items.length === 0;
  }

  function currentSettingsStatus() {
    if (ui.saving) {
      return { tone: 'info', text: '正在保存…' };
    }
    if (ui.settingsStatus) {
      return ui.settingsStatus;
    }
    if (ui.remoteNote) {
      return { tone: 'info', text: ui.remoteNote };
    }
    if (ui.dirty) {
      return { tone: 'warn', text: '有未保存修改' };
    }
    return null;
  }

  function renderSettings(view) {
    var pane = byId('settings-pane');
    pane.hidden = !ui.settingsOpen;
    if (!ui.settingsOpen) {
      return;
    }
    var draft = ui.draft || Core.draftFromPrefs(ui.prefs);
    setText('opacity-value', draft.opacityPercent + '%');

    var status = currentSettingsStatus();
    var statusEl = byId('settings-status');
    if (status) {
      statusEl.hidden = false;
      statusEl.textContent = status.text;
      statusEl.setAttribute('data-tone', status.tone || 'info');
    } else {
      statusEl.hidden = true;
      statusEl.textContent = '';
    }

    var notifyEl = byId('notify-status');
    if (ui.notifyStatus) {
      notifyEl.hidden = false;
      notifyEl.textContent = ui.notifyStatus.text;
      notifyEl.setAttribute('data-tone', ui.notifyStatus.tone || 'info');
    } else {
      notifyEl.hidden = true;
      notifyEl.textContent = '';
    }

    var syncEl = byId('sync-note');
    if (ui.kvSync.state === 'unavailable') {
      syncEl.hidden = false;
      syncEl.setAttribute('data-tone', 'warn');
      syncEl.textContent = '当前宿主不支持 kv.onChange：其他 HUD 实例修改设置后，本实例需「重新读取」或重开生效。';
    } else if (ui.kvSync.state === 'error') {
      syncEl.hidden = false;
      syncEl.setAttribute('data-tone', 'warn');
      syncEl.textContent = '设置变更订阅失败：' + Core.describeError(ui.kvSync.error, 'kv.onChange 失败') + '；其他实例的修改需「重新读取」。';
    } else {
      syncEl.hidden = true;
      syncEl.textContent = '';
    }

    var saveBtn = byId('btn-save');
    saveBtn.disabled = ui.saving === true || !view.hostAvailable;
    saveBtn.textContent = ui.saving === true ? '保存中…' : '保存';

    var notifyAvailable = view.hostAvailable && Core.hasMethod(ui.host, 'notify.send');
    var testBtn = byId('btn-test-notify');
    testBtn.disabled = ui.saving === true || !notifyAvailable;
    testBtn.title = notifyAvailable ? '发送一条测试通知（可能被通知偏好跳过）' : '当前宿主未提供 notify.send';

    var reloadBtn = byId('btn-reload-prefs');
    reloadBtn.disabled = ui.saving === true || !view.hostAvailable;

    var backBtn = byId('btn-settings-back');
    backBtn.disabled = ui.saving === true;

    ['pref-compact', 'pref-max-members', 'pref-opacity', 'pref-theme', 'pref-notify-disconnect'].forEach(function (id) {
      var node = byId(id);
      if (node) {
        node.disabled = ui.saving === true;
      }
    });
  }

  function render() {
    var hud = byId('hud');
    if (!hud) {
      return;
    }
    applyPrefsVisuals();
    var view = Core.deriveView(ui.state, ui.prefs, ui.hostInfo);

    hud.setAttribute('data-view', ui.prefs.compact === true ? 'compact' : 'expanded');
    hud.setAttribute('data-status', view.status);
    hud.setAttribute('data-tone', view.statusTone);

    // 头部：状态点 / 状态胶囊 / 实例号 / 按钮
    setTone('status-dot', view.statusTone);
    setText('status-pill', view.statusText);
    setTone('status-pill', view.statusTone);
    setTitle('status-pill', view.updatedTitle + ' · ' + view.statusText);

    var badge = byId('instance-badge');
    if (ui.instanceId) {
      badge.hidden = false;
      badge.textContent = '#' + ui.instanceId;
      badge.title = 'HUD 实例 #' + ui.instanceId + '（getContext.instanceId）';
    } else {
      badge.hidden = true;
      badge.textContent = '';
    }

    var retryBtn = byId('btn-retry');
    retryBtn.disabled = ui.busy === true;
    retryBtn.title = view.hostAvailable
      ? '重试：重新读取语音状态并确保事件订阅'
      : '重新检测插件宿主';

    var gearBtn = byId('btn-gear');
    gearBtn.disabled = !view.hostAvailable || ui.busy === true;
    gearBtn.title = view.hostAvailable ? 'HUD 设置（KV 共享）' : '需要插件宿主才能打开设置';

    var toggleBtn = byId('btn-toggle');
    toggleBtn.textContent = ui.prefs.compact === true ? '展开' : '紧凑';
    toggleBtn.title = (ui.prefs.compact === true ? '展开视图' : '紧凑视图') + '（写入共享 KV；可用热键 ' + Core.HOTKEY_DEFAULT + '）';
    toggleBtn.disabled = ui.toggling === true || ui.busy === true;

    renderAlerts(view);

    // 状态块（未连接/加载/错误/无宿主）
    setHidden('state-block', !view.showStateBlock);
    var stateBlock = byId('state-block');
    stateBlock.setAttribute('data-tone', view.stateTone || 'info');
    setText('state-title', view.stateTitle);
    setText('state-detail', view.stateDetail);
    setTitle('state-detail', view.stateDetail);
    var stateRetry = byId('btn-state-retry');
    stateRetry.hidden = !view.canRetry;
    stateRetry.textContent = view.retryLabel;
    stateRetry.disabled = ui.busy === true;

    // 频道/人数/服务器
    setHidden('voice-meta', !view.showVoiceMeta);
    if (view.showVoiceMeta) {
      setText('channel-prefix', view.channelHashtag ? '#' : '');
      setText('channel-name', view.channelLabel || '—');
      setTitle('channel-name', view.channelLabel || '');
      setText('count-channel', view.channelMemberCount === null ? '—' : view.channelMemberCount + ' 人');
      setText('count-online', view.onlineMemberCount === null ? '—' : view.onlineMemberCount + ' 在线');
      setTitle('count-channel', view.channelMemberCount === null ? '频道成员数同步中' : '当前频道成员数（不含旁听）');
      setTitle('count-online', '服务器在线成员数（跨频道、含自己）');
      setHidden('server-row', !view.serverName);
      setText('server-name', view.serverName || '');
      setTitle('server-name', view.serverName || '');
    } else {
      // 断开/登出/未连接/无宿主：清空 DOM 中的旧频道与旧成员，不把语音数据留在隐藏节点里。
      setText('channel-prefix', '');
      setText('channel-name', '');
      setTitle('channel-name', '');
      setText('count-channel', '');
      setText('count-online', '');
      setText('server-name', '');
      setTitle('server-name', '');
      setHidden('server-row', true);
    }

    // 成员列表（仅已连接状态显示；空态/同步中不伪造成员）
    setHidden('members-wrap', !view.showVoiceMeta);
    if (view.showVoiceMeta) {
      renderMembers(view);
    } else {
      if (ui.lastMembersSig !== '') {
        ui.lastMembersSig = '';
        byId('member-list').textContent = '';
      }
      byId('member-list').hidden = true;
      setHidden('members-empty', true);
      setText('members-empty', '');
      setHidden('member-more', true);
      setText('member-more', '');
    }

    // 底部提示
    setHidden('hud-foot', false);
    var hint = Core.hotkeyHint(ui.hotkey);
    setText('hud-hint', hint.text);
    setTone('hud-hint', hint.tone);
    setTitle('hud-hint', '热键：' + Core.HOTKEY_DEFAULT + '（id=' + Core.HOTKEY_ID + '）· ' + (ui.hotkey.message || hint.text));
    var interaction = byId('interaction-hint');
    if (ui.hostInfo.incomplete) {
      interaction.textContent = '宿主接口不完整';
      interaction.setAttribute('data-tone', 'warn');
      interaction.title = '缺少：' + (ui.hostInfo.missing || []).join('、');
    } else if (!ui.hostInfo.available) {
      interaction.textContent = '浏览器静态预览';
      interaction.setAttribute('data-tone', 'dim');
      interaction.title = '未检测到插件宿主';
    } else if (ui.pointerActive) {
      interaction.textContent = '可交互 · 点击有效';
      interaction.setAttribute('data-tone', 'ok');
      interaction.title = '最近检测到指针输入：宿主当前应为可交互模式；无输入时默认点击穿透。';
    } else {
      interaction.textContent = '点击穿透中 · 可用热键切换紧凑/展开';
      interaction.setAttribute('data-tone', 'dim');
      interaction.title = 'HUD 默认点击穿透（鼠标不拦截、不抢键盘焦点）；可到客户端「插件 → 已安装 → 语音 HUD → 窗口与浮层」切换穿透/可交互。可用热键 Ctrl+Alt+Shift+H 切换紧凑/展开。';
    }

    renderSettings(view);
  }

  // ── 表单（设置面板） ────────────────────────────────────────────────────
  function syncFormFromDraft() {
    var draft = ui.draft || Core.draftFromPrefs(ui.prefs);
    byId('pref-compact').checked = draft.compact === true;
    byId('pref-max-members').value = String(draft.maxMembers);
    byId('pref-opacity').value = String(draft.opacityPercent);
    setText('opacity-value', draft.opacityPercent + '%');
    byId('pref-theme').value = draft.theme;
    byId('pref-notify-disconnect').checked = draft.notifyOnDisconnect === true;
  }

  function readDraftFromForm() {
    ui.draft = {
      compact: byId('pref-compact').checked === true,
      maxMembers: byId('pref-max-members').value,
      opacityPercent: Number(byId('pref-opacity').value),
      theme: byId('pref-theme').value,
      notifyOnDisconnect: byId('pref-notify-disconnect').checked === true
    };
    return ui.draft;
  }

  function openSettings() {
    if (!ui.hostInfo.available || ui.busy) {
      return;
    }
    ui.settingsOpen = true;
    ui.draft = Core.draftFromPrefs(ui.prefs);
    ui.dirty = false;
    ui.remoteNote = null;
    ui.settingsStatus = null;
    ui.notifyStatus = null;
    syncFormFromDraft();
    render();
  }

  function closeSettings() {
    if (ui.saving) {
      return;
    }
    ui.settingsOpen = false;
    ui.draft = null;
    ui.dirty = false;
    ui.remoteNote = null;
    ui.settingsStatus = null;
    ui.notifyStatus = null;
    render();
  }

  function onFormInput() {
    if (!ui.settingsOpen || ui.saving) {
      return;
    }
    readDraftFromForm();
    ui.dirty = Core.isDraftDirty(ui.draft, ui.prefs);
    ui.settingsStatus = null;
    ui.notifyStatus = null;
    setText('opacity-value', ui.draft.opacityPercent + '%');
    render();
  }

  async function saveSettings() {
    if (ui.saving || !ui.settingsOpen || !ui.hostInfo.available) {
      return;
    }
    var checked = Core.validatePrefsDraft(ui.draft);
    if (!checked.ok) {
      var keys = Object.keys(checked.errors);
      ui.settingsStatus = {
        tone: 'error',
        text: '保存失败：' + (keys.length > 0 ? checked.errors[keys[0]] : '表单校验未通过')
      };
      ui.remoteNote = null;
      render();
      return;
    }
    ui.saving = true;
    ui.settingsStatus = null;
    render();
    var result;
    try {
      result = await Core.savePrefs(ui.host, checked.prefs);
    } catch (error) {
      result = { ok: false, error: Core.normalizeError(error, 'KV_WRITE_FAILED') };
    }
    ui.saving = false;
    if (!result.ok) {
      ui.settingsStatus = { tone: 'error', text: '保存失败：' + Core.storageErrorText(result.error) };
      render();
      Core.safeLog(ui.host, 'warn', 'voice hud settings save failed', { code: result.error && result.error.code ? result.error.code : 'KV_WRITE_FAILED' });
      return;
    }
    ui.prefs = result.prefs;
    ui.draft = Core.draftFromPrefs(result.prefs);
    ui.dirty = false;
    ui.remoteNote = null;
    ui.prefsLoadAlert = null;
    ui.extraAlert = null;
    ui.settingsStatus = { tone: 'ok', text: '已保存到本地 KV · ' + Core.formatClock(Date.now()) };
    syncFormFromDraft();
    render();
    Core.safeLog(ui.host, 'info', 'voice hud settings saved', {
      compact: ui.prefs.compact,
      maxMembers: ui.prefs.maxMembers,
      opacityPercent: ui.prefs.opacityPercent,
      theme: ui.prefs.theme,
      notifyOnDisconnect: ui.prefs.notifyOnDisconnect
    });
  }

  async function reloadPrefs() {
    if (ui.saving || !ui.settingsOpen || !ui.hostInfo.available) {
      return;
    }
    ui.saving = true;
    ui.settingsStatus = { tone: 'info', text: '正在重新读取本地 KV…' };
    render();
    var result;
    try {
      result = await Core.loadPrefs(ui.host);
    } catch (error) {
      result = { ok: false, error: Core.normalizeError(error, 'KV_READ_FAILED') };
    }
    ui.saving = false;
    if (!result.ok) {
      ui.settingsStatus = { tone: 'error', text: '读取失败：' + Core.storageErrorText(result.error) };
      render();
      return;
    }
    ui.prefs = result.prefs;
    ui.draft = Core.draftFromPrefs(result.prefs);
    ui.dirty = false;
    ui.remoteNote = null;
    ui.prefsLoadAlert = result.repaired
      ? { tone: 'warn', text: '本地设置部分字段非法，已回退默认值：' + result.issues.join('；') }
      : null;
    ui.settingsStatus = {
      tone: result.repaired ? 'warn' : 'ok',
      text: (result.repaired ? '已读取本地 KV（部分字段非法，已回退默认值） · ' : '已重新读取本地 KV · ') + Core.formatClock(Date.now())
    };
    syncFormFromDraft();
    render();
  }

  async function sendTestNotification() {
    if (ui.saving || !ui.hostInfo.available) {
      return;
    }
    if (!Core.hasMethod(ui.host, 'notify.send')) {
      ui.notifyStatus = { tone: 'error', text: '发送失败：当前宿主未提供通知能力' };
      render();
      return;
    }
    ui.notifyStatus = { tone: 'info', text: '正在发送测试通知…' };
    render();
    var result;
    try {
      result = await Core.sendNotification(ui.host, Core.buildTestNotification());
    } catch (error) {
      result = { ok: false, status: 'error', error: Core.normalizeError(error, 'NOTIFY_FAILED') };
    }
    if (result.status === 'sent') {
      ui.notifyStatus = { tone: 'ok', text: '已发送测试通知（id: ' + result.id + '）' };
    } else if (result.status === 'skipped') {
      ui.notifyStatus = { tone: 'info', text: '已跳过 — ' + result.label + '（受通知偏好约束，属正常行为）' };
    } else {
      ui.notifyStatus = { tone: 'error', text: '发送失败：' + Core.describeError(result.error, '通知发送失败') };
    }
    render();
    Core.safeLog(ui.host, 'info', 'voice hud test notification', {
      status: result.status,
      reason: result.reason || null,
      code: result.error && result.error.code ? result.error.code : null
    });
  }

  // ── 紧凑/展开切换（按钮与热键共用；写入共享 KV） ───────────────────────
  async function toggleCompact(source) {
    if (ui.toggling || ui.busy) {
      return;
    }
    if (ui.settingsOpen) {
      // 设置面板打开时不响应热键/按钮切换，避免覆盖未保存表单；由表单里的「紧凑模式」控制。
      return;
    }
    if (!ui.hostInfo.available) {
      // 浏览器静态预览：仅本地预览两种布局，不写 KV、不伪造数据。
      ui.prefs = Core.sanitizePrefs(Object.assign({}, ui.prefs, { compact: !ui.prefs.compact })).prefs;
      ui.extraAlert = null;
      render();
      return;
    }
    var previous = ui.prefs;
    var next = Core.sanitizePrefs(Object.assign({}, previous, { compact: !previous.compact })).prefs;
    ui.toggling = true;
    ui.prefs = next;
    ui.extraAlert = null;
    render();
    var result;
    try {
      result = await Core.savePrefs(ui.host, next);
    } catch (error) {
      result = { ok: false, error: Core.normalizeError(error, 'KV_WRITE_FAILED') };
    }
    ui.toggling = false;
    if (!result.ok) {
      ui.prefs = previous;
      ui.extraAlert = { tone: 'error', text: '保存显示设置失败：' + Core.storageErrorText(result.error) };
      render();
      Core.safeLog(ui.host, 'warn', 'voice hud compact toggle failed', {
        via: source || 'button',
        code: result.error && result.error.code ? result.error.code : 'KV_WRITE_FAILED'
      });
      return;
    }
    ui.prefs = result.prefs;
    render();
    Core.safeLog(ui.host, 'info', 'voice hud compact toggled', { compact: ui.prefs.compact, via: source || 'button' });
  }

  // ── 推送处理 ────────────────────────────────────────────────────────────
  function handleDisconnectNotification(notification) {
    if (!ui.host || !Core.hasMethod(ui.host, 'notify.send')) {
      Core.safeLog(ui.host, 'info', 'voice hud disconnect notification skipped', { reason: 'no_notify_send' });
      return;
    }
    Core.sendNotification(ui.host, notification).then(function (result) {
      if (result.ok) {
        Core.safeLog(ui.host, 'info', 'voice hud disconnect notification', {
          status: result.status,
          reason: result.reason || null
        });
        return;
      }
      ui.extraAlert = { tone: 'warn', text: '断开提醒发送失败：' + Core.describeError(result.error, '通知发送失败') };
      render();
      Core.safeLog(ui.host, 'warn', 'voice hud disconnect notification failed', {
        code: result.error && result.error.code ? result.error.code : 'NOTIFY_FAILED'
      });
    });
  }

  /**
   * 本地事件推送：宿主调用 handler(payload, {topic})。
   * pushSeq 用于 getContext 快照竞态保护（读取期间有事件到达则重读快照）。
   */
  function onPush(payload, meta) {
    var topic = meta && typeof meta.topic === 'string'
      ? meta.topic
      : (payload && typeof payload.topic === 'string' ? payload.topic : '');
    if (!topic) {
      return;
    }
    ui.pushSeq += 1;
    var wasConnected = ui.state.voice.connected === true;
    var result = Core.applyEvent(ui.state, topic, payload, ui.prefs, Date.now());
    if (result.changed) {
      ui.state = result.state;
      // 新连接建立后，清除上一次「断开提醒发送失败」的临时告警（不影响 KV 保存类告警）。
      if (!wasConnected && ui.state.voice.connected === true && ui.extraAlert &&
        typeof ui.extraAlert.text === 'string' && ui.extraAlert.text.indexOf('断开提醒发送失败') === 0) {
        ui.extraAlert = null;
      }
      render();
    }
    if (result.notification) {
      handleDisconnectNotification(result.notification);
    }
  }

  /** kv.onChange 推送（其他 surface 写入；本 surface 自己写不回推）。 */
  function onKvPush(payload) {
    var result = Core.applyKvChange(ui.prefs, payload);
    if (!result.relevant) {
      return;
    }
    ui.prefs = result.prefs;
    ui.prefsLoadAlert = null;
    if (result.repaired) {
      ui.extraAlert = { tone: 'warn', text: '其他 HUD 实例写入的设置部分字段非法，已回退默认值' };
    }
    applyPrefsVisuals();
    if (ui.settingsOpen) {
      if (ui.dirty) {
        ui.remoteNote = result.deleted
          ? '其他实例已把设置重置为默认值；当前未保存修改已保留'
          : '其他实例已更新设置；当前未保存修改已保留';
      } else {
        ui.draft = Core.draftFromPrefs(ui.prefs);
        syncFormFromDraft();
        ui.settingsStatus = null;
        if (result.repaired) {
          ui.remoteNote = '其他实例写入的设置部分字段非法，已回退默认值 · ' + Core.formatClock(Date.now());
        } else if (result.deleted) {
          ui.remoteNote = '设置已被重置为默认值 · ' + Core.formatClock(Date.now());
        } else {
          ui.remoteNote = '已与其他实例同步 · ' + Core.formatClock(Date.now());
        }
      }
    }
    render();
    Core.safeLog(ui.host, 'info', 'voice hud prefs synced from other surface', {
      deleted: result.deleted === true,
      repaired: result.repaired === true
    });
  }

  function onHotkeyTrigger(payload) {
    if (!payload || typeof payload !== 'object') {
      return;
    }
    if (payload.hotkeyId !== Core.HOTKEY_ID) {
      return;
    }
    toggleCompact('hotkey');
  }

  // ── 宿主连接流程 ────────────────────────────────────────────────────────
  async function ensureHotkey() {
    if (!ui.hostInfo.available || !ui.host) {
      ui.hotkey = { state: 'unavailable', binding: null, message: '未检测到可用的插件宿主' };
      return;
    }
    if (!Core.hasMethod(ui.host, 'hotkey.register')) {
      ui.hotkey = { state: 'unavailable', binding: null, message: '当前宿主未提供热键能力，可用 HUD 按钮切换' };
      return;
    }
    if (ui.hotkey.state === 'registered' || ui.hotkeyBusy) {
      return;
    }
    ui.hotkeyBusy = true;
    ui.hotkey = { state: 'idle', binding: null, message: '正在注册热键…' };
    render();
    var result;
    try {
      result = await Core.registerToggleHotkey(ui.host, onHotkeyTrigger);
    } catch (error) {
      result = { ok: false, state: 'error', binding: null, message: '热键注册失败：' + Core.describeError(error, '热键注册失败') };
    }
    ui.hotkeyBusy = false;
    ui.hotkey = { state: result.state, binding: result.binding || null, message: result.message || '' };
    render();
    Core.safeLog(ui.host, result.ok ? 'info' : 'warn', 'voice hud hotkey registration', {
      state: result.state,
      ok: result.ok === true,
      code: result.code || null
    });
    if (!result.ok && result.message) {
      // 热键不可用/冲突/被禁用都属可降级：不阻塞 HUD，不弹错误横幅；底部提示与设置说明可见。
      Core.safeLog(ui.host, 'info', 'voice hud hotkey degraded to button', { state: result.state });
    }
  }

  /**
   * 读取一次 events.getContext 快照。若读取期间有事件推送到达（pushSeq 变化），认为快照可能
   * 早于最新事件，重读（最多 3 次），避免旧快照覆盖新事件；仍持续有事件时保留事件归约结果。
   */
  async function syncContext() {
    for (var attempt = 0; attempt < 3; attempt += 1) {
      var token = ui.pushSeq;
      var result;
      try {
        result = await Core.fetchContext(ui.host);
      } catch (error) {
        result = { ok: false, error: Core.normalizeError(error, 'CONTEXT_FETCH_FAILED') };
      }
      if (!result.ok) {
        ui.state = Core.applyContextError(ui.state, result.error);
        render();
        return false;
      }
      if (ui.pushSeq !== token) {
        continue;
      }
      var applied = Core.applySnapshot(ui.state, result.raw, Date.now());
      ui.state = applied.state;
      render();
      if (!applied.ok) {
        Core.safeLog(ui.host, 'warn', 'voice hud context shape unexpected', { reason: applied.reason || 'UNEXPECTED_SHAPE' });
      }
      return applied.ok;
    }
    render();
    return true;
  }

  /** 确保已订阅（未订阅则先订阅，避免首轮上下文与订阅之间漏事件），再同步一次上下文。 */
  async function connectEvents() {
    if (ui.state.sync.subscription !== 'subscribed') {
      ui.state = Core.patchSync(ui.state, { subscription: 'subscribing' });
      render();
      var sub;
      try {
        sub = await Core.subscribeEvents(ui.host, onPush);
      } catch (error) {
        sub = { ok: false, error: Core.normalizeError(error, 'SUBSCRIBE_FAILED') };
      }
      if (sub.ok) {
        ui.state = Core.applySubscriptionOk(ui.state, sub.topics);
        Core.safeLog(ui.host, 'info', 'voice hud events subscribed', { topics: sub.topics.length });
      } else {
        ui.state = Core.applySubscriptionError(ui.state, sub.error);
        Core.safeLog(ui.host, 'warn', 'voice hud events subscribe failed', { code: sub.error && sub.error.code ? sub.error.code : 'SUBSCRIBE_FAILED' });
      }
      render();
    }
    await syncContext();
  }

  async function bootHost() {
    if (ui.busy) {
      return;
    }
    ui.busy = true;
    ui.extraAlert = null;
    ui.host = ui.hostInfo.host;
    ui.state = Core.patchSync(ui.state, {
      context: ui.state.lastUpdatedAt === null ? 'loading' : 'ready',
      contextError: null
    });
    render();

    // 1) 桥身份上下文（仅用于实例号展示；失败不影响 HUD）
    var ctx = null;
    try {
      ctx = await Core.loadHostContext(ui.host);
    } catch (error) {
      ctx = null;
    }
    ui.pluginContext = ctx;
    ui.instanceId = ctx && ctx.instanceId ? ctx.instanceId : null;
    render();

    // 2) 读 KV 偏好；订阅 kv.onChange；注册热键；订阅事件 + 读语音上下文
    var prefsPromise = (async function () {
      var result;
      try {
        result = await Core.loadPrefs(ui.host);
      } catch (error) {
        result = { ok: false, error: Core.normalizeError(error, 'KV_READ_FAILED') };
      }
      if (result.ok) {
        ui.prefs = result.prefs;
        ui.prefsLoadAlert = result.repaired
          ? { tone: 'warn', text: '本地设置部分字段非法，已回退默认值：' + result.issues.join('；') }
          : null;
      } else {
        ui.prefs = Core.defaultPrefs();
        ui.prefsLoadAlert = { tone: 'warn', text: '读取本地设置失败，已使用默认显示：' + Core.storageErrorText(result.error) };
        Core.safeLog(ui.host, 'warn', 'voice hud prefs load failed', { code: result.error && result.error.code ? result.error.code : 'KV_READ_FAILED' });
      }
      applyPrefsVisuals();
      render();
    })();

    var kvPromise = (async function () {
      if (ui.kvSubscribed) {
        return;
      }
      var result;
      try {
        result = await Core.subscribeKvChanges(ui.host, onKvPush);
      } catch (error) {
        result = { ok: false, unavailable: false, error: Core.normalizeError(error, 'KV_SUBSCRIBE_FAILED') };
      }
      ui.kvSubscribed = true;
      if (result.ok) {
        ui.kvSync = { state: 'subscribed', error: null };
      } else if (result.unavailable) {
        ui.kvSync = { state: 'unavailable', error: result.error || null };
      } else {
        ui.kvSync = { state: 'error', error: result.error || null };
      }
      render();
    })();

    var hotkeyPromise = ensureHotkey();
    var eventsPromise = connectEvents();

    try {
      await Promise.all([prefsPromise, kvPromise, hotkeyPromise, eventsPromise]);
    } finally {
      ui.busy = false;
      render();
    }
  }

  /** 重试：宿主缺失时重新探测；已连接时重读上下文（必要时重订阅/重注册热键）。 */
  async function retry() {
    if (ui.busy) {
      return;
    }
    var info = Core.detectHost(window);
    var wasAvailable = ui.hostInfo.available;
    ui.hostInfo = info;
    if (!info.available) {
      // 宿主消失/接口不完整：清空面板数据（不把旧快照当实时状态展示）
      ui.host = null;
      ui.state = Core.createState();
      ui.instanceId = null;
      ui.pluginContext = null;
      ui.kvSubscribed = false;
      ui.kvSync = { state: 'idle', error: null };
      ui.hotkey = { state: info.incomplete ? 'error' : 'unavailable', binding: null, message: info.incomplete ? '宿主接口不完整' : '未检测到插件宿主' };
      ui.pointerActive = false;
      render();
      return;
    }
    if (!wasAvailable) {
      // 宿主刚出现（例如预览页后注入/接口补全）：完整启动
      ui.state = Core.createState();
      ui.kvSubscribed = false;
      ui.kvSync = { state: 'idle', error: null };
      ui.hotkey = { state: 'idle', binding: null, message: '' };
      ui.hostEverReady = true;
      await bootHost();
      return;
    }
    ui.busy = true;
    ui.extraAlert = null;
    ui.state = Core.patchSync(ui.state, {
      context: ui.state.lastUpdatedAt === null ? 'loading' : 'ready',
      contextError: null
    });
    render();
    try {
      await ensureHotkey();
      await connectEvents();
    } finally {
      ui.busy = false;
      render();
    }
  }

  // ── 指针/聚焦提示（仅提示，不改变宿主交互模式） ────────────────────────
  function markPointer() {
    if (!ui.hostInfo.available) {
      return;
    }
    if (!ui.pointerActive) {
      ui.pointerActive = true;
      render();
    }
    if (ui.pointerTimer) {
      clearTimeout(ui.pointerTimer);
    }
    ui.pointerTimer = setTimeout(function () {
      ui.pointerTimer = null;
      if (ui.pointerActive) {
        ui.pointerActive = false;
        render();
      }
    }, 3000);
  }

  function onWindowBlur() {
    if (ui.pointerTimer) {
      clearTimeout(ui.pointerTimer);
      ui.pointerTimer = null;
    }
    if (ui.pointerActive) {
      ui.pointerActive = false;
      render();
    }
  }

  // ── 事件绑定 / 启动 ─────────────────────────────────────────────────────
  function bindEvents() {
    byId('btn-retry').addEventListener('click', retry);
    byId('btn-state-retry').addEventListener('click', retry);
    byId('btn-toggle').addEventListener('click', function () { toggleCompact('button'); });
    byId('btn-gear').addEventListener('click', openSettings);
    byId('btn-settings-back').addEventListener('click', closeSettings);
    byId('btn-save').addEventListener('click', saveSettings);
    byId('btn-test-notify').addEventListener('click', sendTestNotification);
    byId('btn-reload-prefs').addEventListener('click', reloadPrefs);

    ['pref-compact', 'pref-max-members', 'pref-opacity', 'pref-theme', 'pref-notify-disconnect'].forEach(function (id) {
      var node = byId(id);
      node.addEventListener('input', onFormInput);
      node.addEventListener('change', onFormInput);
    });

    window.addEventListener('pointermove', markPointer, { passive: true });
    window.addEventListener('pointerdown', markPointer, { passive: true });
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && ui.settingsOpen && !ui.saving) {
        closeSettings();
      }
    });

    if (mediaQuery) {
      var onMediaChange = function () {
        if (ui.prefs.theme === 'auto') {
          applyPrefsVisuals();
        }
      };
      if (typeof mediaQuery.addEventListener === 'function') {
        mediaQuery.addEventListener('change', onMediaChange);
      } else if (typeof mediaQuery.addListener === 'function') {
        mediaQuery.addListener(onMediaChange);
      }
    }
  }

  function boot() {
    bindEvents();
    applyPrefsVisuals();
    var info = Core.detectHost(window);
    ui.hostInfo = info;
    if (!info.available) {
      ui.hotkey = {
        state: info.incomplete ? 'error' : 'unavailable',
        binding: null,
        message: info.incomplete ? '宿主接口不完整' : '未检测到插件宿主'
      };
      render();
      return;
    }
    ui.hostEverReady = true;
    bootHost();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
