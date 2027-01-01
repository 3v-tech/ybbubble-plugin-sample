/*
 * sample-overlay-voice · entry.js
 * ---------------------------------------------------------------------------
 * manifest.entry（ui/index.html）同时作为原生 overlay 窗口与侧栏 iframe 的启动页。
 * 侧栏 iframe 加载本脚本时跳转到独立的控制面板 control.html；
 * 原生 overlay 窗口顶层打开（window.self === window.top）时留在本页渲染 HUD。
 */
(function () {
  'use strict';

  if (window.self !== window.top) {
    window.location.replace('./control.html');
  }
})();
