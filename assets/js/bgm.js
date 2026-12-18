/* ==========================================================================
 * 全站背景音乐：Corculum - EP5 小巷告白 BGM（assets/audio/corculum-ep5.mp3）
 *  - 单曲循环 + 主动续播：除了 audio.loop，还在临近结尾时主动回到开头，
 *    并在 ended / 异常暂停 / 播放进度卡住时自动恢复，不会放一半就停
 *  - 先把整首 mp3（约 8.3MB）完整取到内存（Blob），播放和循环不再依赖网络流；
 *    取不到时自动回退为直接播放原地址
 *  - 跨页面续播（sessionStorage 记住播放位置、暂停状态）
 *  - 浏览器禁止“无交互自动播放声音”时：自动播放被拦截后，等用户的
 *    第一次点击 / 触摸 / 按键再开始播放
 *  - 右下角提供一个小开关，可暂停 / 继续
 * 页面里只需在 </body> 前引入：<script src="../assets/js/bgm.js"></script>
 * ========================================================================== */
(function () {
  'use strict';

  if (window.__siteBgmLoaded) return;
  window.__siteBgmLoaded = true;

  var script = document.currentScript;
  var audioUrl;
  try {
    audioUrl = new URL('../audio/corculum-ep5.mp3?v=3', script.src).href;
  } catch (err) {
    audioUrl = '../assets/audio/corculum-ep5.mp3?v=3';
  }

  var ENABLED_KEY = 'site-bgm-enabled-v1';
  // 换了新歌：进度 key 升到 v2，避免沿用旧曲目的播放进度（从新歌开头播起）
  var POSITION_KEY = 'site-bgm-position-v2';
  var VOLUME = 0.55;
  var LOOP_EARLY_SECONDS = 0.35; // 提前这么多秒回到开头（timeupdate 约每 250ms 一次，宁可早一点也不能漏掉结尾）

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
  var audio = new Audio();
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

  /* ---- 状态 ---- */
  var srcReady = false;      // 音频地址是否已经设置（Blob 或原地址）
  var srcMode = '';          // 'blob' | 'direct'
  var hasPlayed = false;     // 是否成功播放过；只有播放过才启用“异常暂停自动恢复”
  var playPending = false;   // audio.play() 的 Promise 还没返回
  var resumeTimer = 0;
  var blobUrl = '';
  var lastObservedTime = -1;
  var stalledTicks = 0;

  function isPlaying() {
    return !audio.paused && !audio.ended;
  }

  function updateUI() {
    var playing = isPlaying();
    toggle.classList.toggle('is-playing', playing);
    toggle.setAttribute('aria-pressed', playing ? 'true' : 'false');
    if (!srcReady && wantOn) {
      iconEl.textContent = '\u266A';
      labelEl.textContent = '正在载入音乐…';
      toggle.title = '背景音乐正在载入，马上开始';
      toggle.setAttribute('aria-label', '背景音乐载入中');
      return;
    }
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
    if (audio.currentTime > 0) writeStorage(window.sessionStorage, POSITION_KEY, String(audio.currentTime));
  }

  var restoreTime = parseFloat(readStorage(window.sessionStorage, POSITION_KEY));
  var seekRestored = false;
  function restoreSeek() {
    if (seekRestored || !isFinite(restoreTime) || restoreTime <= 0) return;
    var duration = audio.duration;
    if (!isFinite(duration) || duration <= 0) return; // 元数据还没就绪，等下一个 loadedmetadata
    seekRestored = true;
    try {
      audio.currentTime = restoreTime < duration - 0.05 ? restoreTime : 0.01;
    } catch (err) { seekRestored = false; }
  }
  audio.addEventListener('loadedmetadata', restoreSeek);
  if (audio.readyState >= 1) restoreSeek();

  function setSource(src, mode) {
    if (srcReady) return false;
    srcReady = true;
    srcMode = mode;
    audio.loop = true; // 每次换源都确认原生循环仍是开启的
    audio.src = src;
    try { audio.load(); } catch (err) { /* 不支持 load 的环境忽略 */ }
    updateUI();
    return true;
  }

  /* ---- 把整首歌先拉到内存：一次完整请求，之后循环不再依赖网络流 ---- */
  function useDirectSource() {
    if (srcReady) return;
    setSource(audioUrl, 'direct');
  }

  function loadBlob(attempt) {
    if (srcReady) return;
    if (typeof window.fetch !== 'function' || typeof window.Blob !== 'function' ||
        !window.URL || typeof window.URL.createObjectURL !== 'function') {
      useDirectSource();
      return;
    }
    window.fetch(audioUrl, { cache: 'force-cache' }).then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.blob();
    }).then(function (blob) {
      if (srcReady) return; // 用户已经提前手动开启，走了直连兜底
      if (!blob || blob.size < 1024) throw new Error('audio blob empty');
      var objectUrl = window.URL.createObjectURL(blob);
      if (setSource(objectUrl, 'blob')) {
        blobUrl = objectUrl;
        if (wantOn) attemptPlay();
      } else {
        window.URL.revokeObjectURL(objectUrl);
      }
    }).catch(function () {
      if (srcReady) return;
      if (attempt < 2) {
        window.setTimeout(function () { loadBlob(attempt + 1); }, 700 * (attempt + 1));
      } else {
        // 取不到整首（离线 / file:// 等）：回退成原来的直接播放，不阻断音乐
        useDirectSource();
        if (wantOn) attemptPlay();
      }
    });
  }

  /* ---- 循环：临近结尾主动回到开头，原生 loop 之外再加一道保险 ---- */
  function wrapBeforeEnd() {
    if (!wantOn || audio.paused || audio.ended) return false;
    var duration = audio.duration;
    if (!isFinite(duration) || duration <= 1) return false;
    if (audio.currentTime < duration - LOOP_EARLY_SECONDS) return false;
    try {
      audio.currentTime = 0;
    } catch (err) {
      return false;
    }
    // 个别浏览器在手动回绕时会暂挂播放管线：如果被暂停就立刻续上
    if (audio.paused) attemptPlay();
    return true;
  }

  function restartFromBeginning() {
    if (!wantOn) return;
    try { audio.currentTime = 0; } catch (err) { /* 忽略 */ }
    attemptPlay();
  }

  /* ---- 异常暂停后自动恢复（用户主动点暂停时 wantOn=false，不会触发） ---- */
  function scheduleResume(delay) {
    if (!wantOn || !hasPlayed) return;
    window.clearTimeout(resumeTimer);
    resumeTimer = window.setTimeout(function () {
      if (!wantOn || !hasPlayed) return;
      if (audio.ended) restartFromBeginning();
      else if (audio.paused) attemptPlay();
    }, typeof delay === 'number' ? delay : 250);
  }

  function recoverIfNeeded() {
    if (!wantOn || !hasPlayed) return;
    if (audio.ended) restartFromBeginning();
    else if (audio.paused) attemptPlay();
  }

  var lastSavedAt = 0;
  audio.addEventListener('timeupdate', function () {
    var now = Date.now();
    if (now - lastSavedAt > 700) {
      lastSavedAt = now;
      savePosition();
    }
    wrapBeforeEnd();
  });
  window.addEventListener('pagehide', savePosition);
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) savePosition();
    else recoverIfNeeded();
  });
  window.addEventListener('focus', recoverIfNeeded);
  window.addEventListener('pageshow', recoverIfNeeded);

  /* ---- 自动播放 + 首次交互补播 ---- */
  var GESTURE_EVENTS = ['pointerdown', 'touchstart', 'keydown', 'click'];

  function attemptPlay() {
    if (!wantOn || playPending) { updateUI(); return; }
    if (!srcReady) { updateUI(); return; }
    if (!audio.paused && !audio.ended) { updateUI(); return; }
    audio.loop = true;
    if (audio.ended) {
      try { audio.currentTime = 0; } catch (err) { /* 忽略 */ }
    }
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
      }, function () {
        // 通常是被自动播放策略拦截（NotAllowedError）：保持“点击开启音乐”的提示，
        // 等用户的第一次手势或右下角开关再试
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
    if (!wantOn) return;
    if (audio.paused || audio.ended) {
      // 用户第一次交互时整首音乐还没下载完：不要干等，先用原地址直接播（之后不再切换源）
      if (!srcReady) useDirectSource();
      attemptPlay();
    }
  }

  // 监听器一直保留：如果之后被系统/浏览器意外暂停，用户的下一次点击也能立即续播
  GESTURE_EVENTS.forEach(function (name) {
    window.addEventListener(name, onFirstGesture, { capture: true, passive: true });
  });

  toggle.addEventListener('click', function (event) {
    event.preventDefault();
    event.stopPropagation();
    if (!audio.paused && !audio.ended) {
      // 正在播放 → 暂停，并记住暂停状态（这是唯一会停止音乐的地方）
      wantOn = false;
      window.clearTimeout(resumeTimer);
      writeStorage(window.localStorage, ENABLED_KEY, 'off');
      savePosition();
      audio.pause();
      updateUI();
      return;
    }
    // 已暂停 / 被自动播放策略拦截 / 播到结尾 → 开启并播放
    wantOn = true;
    writeStorage(window.localStorage, ENABLED_KEY, 'on');
    if (!srcReady) useDirectSource();
    attemptPlay();
    updateUI();
  });

  audio.addEventListener('play', updateUI);
  audio.addEventListener('playing', function () {
    hasPlayed = true;
    stalledTicks = 0;
    lastObservedTime = audio.currentTime;
    updateUI();
  });
  audio.addEventListener('pause', function () {
    updateUI();
    // 不是用户点暂停（那时 wantOn 已经是 false），说明是浏览器/系统把它停了：自动恢复
    if (wantOn && hasPlayed && !audio.ended) scheduleResume(200);
  });
  audio.addEventListener('ended', function () {
    updateUI();
    if (wantOn && hasPlayed) restartFromBeginning();
  });
  audio.addEventListener('error', updateUI);

  /* ---- 播放看门狗：每秒检查一次，暂停了/到结尾了/进度卡住就主动续上 ---- */
  window.setInterval(function () {
    if (!wantOn || !hasPlayed) {
      lastObservedTime = -1;
      stalledTicks = 0;
      return;
    }
    if (audio.ended) {
      restartFromBeginning();
      return;
    }
    if (audio.paused) {
      attemptPlay();
      return;
    }
    var pos = audio.currentTime;
    if (lastObservedTime >= 0 && Math.abs(pos - lastObservedTime) < 0.01) {
      stalledTicks += 1;
      if (stalledTicks >= 2) {
        // 进度卡住但 paused=false：再次触发播放管线（被系统挂起时这一步会唤醒它）
        try {
          var p = audio.play();
          if (p && typeof p.catch === 'function') p.catch(function () {});
        } catch (err) { /* 忽略 */ }
      }
    } else {
      stalledTicks = 0;
    }
    lastObservedTime = pos;
  }, 1000);

  updateUI();
  // 先把整首音乐取到内存；完成后自动尝试播放（若被浏览器拦截则等第一次手势）
  loadBlob(0);

  // 方便页面调试与自动化验证
  window.SiteBgm = {
    audio: audio,
    toggle: toggle,
    isEnabled: function () { return wantOn; },
    isPlaying: isPlaying,
    getSourceMode: function () { return srcMode; },
    getBlobUrl: function () { return blobUrl; }
  };
})();
