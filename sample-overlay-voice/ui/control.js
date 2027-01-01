/*
 * sample-overlay-voice · control.js
 * ---------------------------------------------------------------------------
 * 侧栏控制面板（surfaces.sidebar id="control"）：
 * 通过宿主桥 surface.open / surface.focus / surface.close 控制本插件 overlay「hud」。
 *
 * 说明：
 * - 参数键名为 type（不是 kind）；focus/close 的选择器至少含 type/id/instanceId 之一；
 * - surface.close 对原生 overlay 是隐藏（visible=false + window.hide），不是销毁；
 * - overlay 声明 multiOpen=true，这里固定 instanceId="1" 复用首个实例，避免重复 open 堆叠；
 * - 不访问 localStorage / sessionStorage / IndexedDB（侧栏为 opaque origin 沙箱）。
 */
(function () {
  'use strict';

  var host = window.ybbubbleHost || null;
  var buttons = [];
  var busy = false;

  function byId(id) {
    return document.getElementById(id);
  }

  function setText(id, text) {
    var node = byId(id);
    if (node) {
      node.textContent = text === undefined || text === null ? '' : String(text);
    }
  }

  function setTone(id, tone) {
    var node = byId(id);
    if (node) {
      node.setAttribute('data-tone', tone || 'info');
    }
  }

  function setBadge(text, tone) {
    setText('bridge-badge', text);
    setTone('bridge-badge', tone);
  }

  function setBusy(next) {
    busy = next === true;
    buttons.forEach(function (btn) {
      if (btn) {
        btn.disabled = busy;
      }
    });
  }

  function hasSurfaceMethod(name) {
    return !!(
      host &&
      host.surface &&
      typeof host.surface[name] === 'function'
    );
  }

  function parseDetails(details) {
    if (!details) {
      return null;
    }
    if (typeof details === 'string') {
      try {
        var parsed = JSON.parse(details);
        return parsed && typeof parsed === 'object' ? parsed : null;
      } catch (_) {
        return null;
      }
    }
    return typeof details === 'object' ? details : null;
  }

  function formatErrorText(error) {
    if (!error || typeof error !== 'object') {
      return '操作失败';
    }
    var message = typeof error.message === 'string' && error.message ? error.message : '操作失败';
    var code = typeof error.code === 'string' && error.code ? error.code : '';
    if (code && message.indexOf(code) === -1) {
      return message + '（' + code + '）';
    }
    return message;
  }

  function extraHintForError(error) {
    var code = error && typeof error.code === 'string' ? error.code : '';
    var details = parseDetails(error && error.details);
    var reason = details && typeof details.reason === 'string' ? details.reason : '';
    if (code === 'SESSION_CHANGED') {
      return '会话已结束或切换：请停止当前操作并重新打开本侧栏面板。';
    }
    if (code === 'NOT_FOUND' || reason === 'SURFACE_NOT_FOUND') {
      return '浮层实例尚未创建（或已销毁）：请先点击「打开 / 显示语音浮层」。';
    }
    if (code === 'PERMISSION_DENIED' && reason === 'PLUGIN_DISABLED') {
      return '插件已停用或全局「启用插件功能」开关已关闭，请先在客户端设置中启用。';
    }
    if (code === 'INVALID_ARGUMENT') {
      return '桥参数不合法：请确认 type="overlay"、id="hud"，选择器不要留空。';
    }
    return reason ? 'reason: ' + reason : '';
  }

  function surfaceSelector() {
    return { type: 'overlay', id: 'hud', instanceId: '1' };
  }

  function showBridgeContext() {
    if (!host || typeof host.getContext !== 'function') {
      setBadge('无宿主', 'error');
      setText('context-info', '未检测到 window.ybbubbleHost');
      setText('context-detail', '请在 YBBubble 客户端侧栏中打开本页面（浏览器直接预览不会连接宿主）。');
      return Promise.resolve(null);
    }
    return Promise.resolve()
      .then(function () {
        return host.getContext();
      })
      .then(function (ctx) {
        var surface = ctx && typeof ctx.surface === 'string' ? ctx.surface : 'unknown';
        var surfaceId = ctx && ctx.surfaceId !== undefined && ctx.surfaceId !== null ? ctx.surfaceId : 'null';
        var instanceId = ctx && ctx.instanceId ? ctx.instanceId : 'default';
        var version = ctx && ctx.version ? ctx.version : '';
        setBadge('桥已连接', 'ok');
        setText('context-info', 'surface=' + surface + ' · surfaceId=' + surfaceId + ' · instanceId=' + instanceId);
        setText('context-detail', '插件版本 ' + version + '；控制目标 overlay「hud」（instanceId="1"）。');
        return ctx;
      })
      .catch(function (error) {
        setBadge('上下文读取失败', 'error');
        setText('context-info', formatErrorText(error));
        setText('context-detail', extraHintForError(error));
        return null;
      });
  }

  function runAction(label, methodName, invokeFn, successText) {
    if (busy) {
      return;
    }
    if (!host || !hasSurfaceMethod(methodName)) {
      setText('action-message', '当前宿主未提供 host.surface.' + methodName + '。');
      setText('action-detail', '请确认在支持多 surface 桥接口的 YBBubble 客户端内运行，并在侧栏打开本控制面板。');
      setTone('action-status', 'warn');
      return;
    }
    setBusy(true);
    setTone('action-status', 'info');
    setText('action-message', '正在调用 surface.' + methodName + '（' + label + '）…');
    setText('action-detail', '');
    Promise.resolve()
      .then(invokeFn)
      .then(
        function (view) {
          setTone('action-status', 'ok');
          setText('action-message', successText);
          var info = [];
          if (view && typeof view === 'object') {
            if (view.instanceId) {
              info.push('instanceId=' + view.instanceId);
            }
            if (typeof view.visible === 'boolean') {
              info.push('visible=' + view.visible);
            }
          }
          setText('action-detail', info.length ? '返回视图：' + info.join(' · ') : '桥调用已完成。');
        },
        function (error) {
          setTone('action-status', 'error');
          setText('action-message', formatErrorText(error));
          setText('action-detail', extraHintForError(error));
        }
      )
      .then(function () {
        setBusy(false);
      });
  }

  function bindButton(id, handler) {
    var btn = byId(id);
    if (btn) {
      buttons.push(btn);
      btn.addEventListener('click', function () {
        handler();
      });
    }
  }

  bindButton('btn-open', function () {
    runAction(
      '打开/显示',
      'open',
      function () {
        return host.surface.open(surfaceSelector());
      },
      '已打开 / 显示语音浮层。默认鼠标穿透，点击会穿过浮层。'
    );
  });

  bindButton('btn-focus', function () {
    runAction(
      '聚焦',
      'focus',
      function () {
        return host.surface.focus(surfaceSelector());
      },
      '已聚焦浮层（overlay 不抢键盘焦点，效果为显示并置前）。'
    );
  });

  bindButton('btn-hide', function () {
    runAction(
      '隐藏',
      'close',
      function () {
        return host.surface.close(surfaceSelector());
      },
      '已隐藏浮层（surface.close 仅隐藏不销毁，可再次打开显示）。'
    );
  });

  bindButton('btn-refresh-context', function () {
    if (busy) {
      return;
    }
    showBridgeContext().then(function () {
      setTone('action-status', 'info');
      setText('action-message', '已重新读取当前桥上下文。');
      setText('action-detail', '');
    });
  });

  showBridgeContext();
})();
