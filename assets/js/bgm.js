/* ==========================================================================
 * 全站背景音乐：Corculum - DUNK（assets/audio/corculum-dunk.mp3）
 *  - 单曲循环（audio.loop = true），跨页面续播（sessionStorage 记住播放位置）
 *  - 浏览器禁止“无交互自动播放声音”时：先尝试自动播放，被拦截后等用户的
 *    第一次点击 / 触摸 / 按键再开始播放
 *  - 右下角提供一个小开关，可暂停 / 继续；暂停状态跨页面记住
 * 页面里只需在 </body> 前引入：<script src="../assets/js/bgm.js"></script>
 * ========================================================================== */
(function () {
  'use strict';

  if (window.__siteBgmLoaded) return;
  window.__siteBgmLoaded = true;

  var script = document.currentScript;
  var audioUrl;
  try {
    audioUrl = new URL('../audio/corculum-dunk.mp3', script.src).href;
  } catch (err) {
    audioUrl = '../assets/audio/corculum-dunk.mp3';
  }

  var ENABLED_KEY = 'site-bgm-enabled-v1';
  var POSITION_KEY = 'site-bgm-position-v1';
  var VOLUME = 0.55;

  function readStorage(storage, key) {
    try { return storage.getItem(key); } catch (err) { return null; }
  }
  function writeStorage(storage, key, value) {
    try { storage.setItem(key, value); } catch (err) { /* 隐私模式忽略 */ }
  }

  // 默认开启；只有用户明确暂停过才记住为 off
  var wantOn = readStorage(window.localStorage, ENABLED_KEY) !== 'off';

  /* ---- 注入小开关样式：不依赖各页面原有 CSS ---- */
  var style = document.createElement('style');
  style.id = 'site-bgm-style';
  style.textContent = [
    '.site-bgm-toggle{position:fixed;right:16px;bottom:16px;z-index:80;display:inline-flex;align-items:center;gap:7px;',
      'height:40px;padding:0 14px;margin:0;border:1px solid rgba(255,255,255,.78);border-radius:999px;',
      'background:rgba(255,250,240,.74);color:#5a4a3a;font:600 14px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",',
      '"PingFang SC","Microsoft YaHei",sans-serif;letter-spacing:.02em;white-space:nowrap;',
      'box-shadow:0 6px 18px rgba(70,50,30,.18);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);',
      'cursor:pointer;opacity:.74;transition:opacity .2s ease,transform .2s ease,background .2s ease;',
      '-webkit-tap-highlight-color:transparent}',
    '.site-bgm-toggle:hover,.site-bgm-toggle:focus-visible{opacity:1;background:rgba(255,252,244,.96);transform:translateY(-1px)}',
    '.site-bgm-toggle:focus-visible{outline:2px solid #b5654a;outline-offset:2px}',
    '.site-bgm-toggle .site-bgm-icon{font-size:18px;line-height:1;display:inline-block}',
    '.site-bgm-toggle.is-playing .site-bgm-icon{animation:siteBgmBeat 2.6s ease-in-out infinite}',
    '.site-bgm-toggle:not(.is-playing) .site-bgm-icon{opacity:.5}',
    '@keyframes siteBgmBeat{0%,100%{transform:scale(1)}50%{transform:scale(1.16)}}',
    '@media (prefers-reduced-motion: reduce){.site-bgm-toggle .site-bgm-icon{animation:none!important}}',
    '@media (max-width:560px){.site-bgm-toggle{right:10px;bottom:10px;height:36px;padding:0 11px;font-size:12.5px;gap:5px}',
      '.site-bgm-toggle .site-bgm-icon{font-size:16px}}'
  ].join('');
  document.head.appendChild(style);

  /* ---- 音频元素 ---- */
  var audio = new Audio(audioUrl);
  audio.id = 'site-bgm-audio';
  audio.loop = true;
  audio.preload = 'auto';
  audio.volume = VOLUME;
  audio.setAttribute('playsinline', '');
  audio.setAttribute('aria-hidden', 'true');
  audio.style.display = 'none';
  document.body.appendChild(audio);

  /* ---- 小开关 ---- */
  var toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'site-bgm-toggle';
  toggle.innerHTML = '<span class="site-bgm-icon" aria-hidden="true">&#9835;</span>' +
    '<span class="site-bgm-label">背景音乐</span>';
  document.body.appendChild(toggle);
  var iconEl = toggle.querySelector('.site-bgm-icon');
  var labelEl = toggle.querySelector('.site-bgm-label');

  function isPlaying() {
    return !audio.paused && !audio.ended;
  }

  function updateUI() {
    var playing = isPlaying();
    toggle.classList.toggle('is-playing', playing);
    toggle.setAttribute('aria-pressed', playing ? 'true' : 'false');
    if (playing) {
      iconEl.textContent = '\u266B';
      labelEl.textContent = '背景音乐';
      toggle.title = '点击暂停背景音乐';
      toggle.setAttribute('aria-label', '暂停背景音乐');
    } else if (wantOn) {
      iconEl.textContent = '\u266A';
      labelEl.textContent = '点击开启音乐';
      toggle.title = '点击播放背景音乐（自动循环）';
      toggle.setAttribute('aria-label', '播放背景音乐');
    } else {
      iconEl.textContent = '\u266A';
      labelEl.textContent = '音乐已暂停';
      toggle.title = '点击继续播放背景音乐';
      toggle.setAttribute('aria-label', '继续播放背景音乐');
    }
  }

  /* ---- 跨页面续播 ---- */
  function savePosition() {
    if (!audio) return;
    if (audio.currentTime > 0) writeStorage(window.sessionStorage, POSITION_KEY, String(audio.currentTime));
  }

  var restoreTime = parseFloat(readStorage(window.sessionStorage, POSITION_KEY));
  var seekRestored = false;
  function restoreSeek() {
    if (seekRestored || !isFinite(restoreTime) || restoreTime <= 0) return;
    seekRestored = true;
    try {
      var duration = audio.duration;
      if (isFinite(duration) && duration > 0) {
        audio.currentTime = restoreTime < duration - 0.05 ? restoreTime : 0.01;
      }
    } catch (err) { /* 元数据未就绪时忽略，下次 loadedmetadata 再试 */ }
  }
  audio.addEventListener('loadedmetadata', restoreSeek);
  if (audio.readyState >= 1) restoreSeek();

  var lastSavedAt = 0;
  audio.addEventListener('timeupdate', function () {
    var now = Date.now();
    if (now - lastSavedAt > 700) {
      lastSavedAt = now;
      savePosition();
    }
  });
  window.addEventListener('pagehide', savePosition);
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) savePosition();
  });

  /* ---- 自动播放 + 首次交互补播 ---- */
  var playPending = false;
  var GESTURE_EVENTS = ['pointerdown', 'touchstart', 'keydown', 'click'];

  function disarmGestures() {
    GESTURE_EVENTS.forEach(function (name) {
      window.removeEventListener(name, onFirstGesture, true);
    });
  }

  function attemptPlay() {
    if (!wantOn || playPending || !audio.paused) { updateUI(); return; }
    playPending = true;
    var result;
    try {
      result = audio.play();
    } catch (err) {
      playPending = false;
      updateUI();
      return;
    }
    if (result && typeof result.then === 'function') {
      result.then(function () {
        playPending = false;
        updateUI();
        if (isPlaying()) disarmGestures();
      }, function () {
        // 通常是 NotAllowedError（自动播放被拦截）：保持开关的“点击开启音乐”提示，
        // 等用户的第一次手势再尝试
        playPending = false;
        updateUI();
      });
    } else {
      playPending = false;
      updateUI();
    }
  }

  function onFirstGesture(event) {
    // 直接点开关时交给开关自己的 click 处理，避免“先被手势自动开启、又被开关关掉”
    if (event.target && typeof event.target.closest === 'function' &&
        event.target.closest('.site-bgm-toggle')) {
      return;
    }
    if (!wantOn || !audio.paused) return;
    attemptPlay();
  }

  GESTURE_EVENTS.forEach(function (name) {
    window.addEventListener(name, onFirstGesture, { capture: true, passive: true });
  });

  toggle.addEventListener('click', function (event) {
    event.preventDefault();
    event.stopPropagation();
    if (!audio.paused) {
      // 正在播放 → 暂停，并记住暂停状态
      wantOn = false;
      writeStorage(window.localStorage, ENABLED_KEY, 'off');
      savePosition();
      audio.pause();
      updateUI();
      return;
    }
    // 已暂停 / 被自动播放策略拦截 → 开启并播放
    wantOn = true;
    writeStorage(window.localStorage, ENABLED_KEY, 'on');
    attemptPlay();
    updateUI();
  });

  audio.addEventListener('play', updateUI);
  audio.addEventListener('playing', function () { updateUI(); disarmGestures(); });
  audio.addEventListener('pause', updateUI);
  audio.addEventListener('ended', updateUI);
  audio.addEventListener('error', updateUI);

  updateUI();
  if (wantOn) attemptPlay();

  // 方便页面调试与自动化验证
  window.SiteBgm = {
    audio: audio,
    toggle: toggle,
    isEnabled: function () { return wantOn; },
    isPlaying: isPlaying
  };
})();
