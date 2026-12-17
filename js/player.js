// 界面层：底部常驻播放器。
// 约束：模块内只有一个 <audio> 实例；音频地址一律取 tracks.json 的 track.src，不拼接、不使用外链。
// 推荐算法与理由句计算在 recommend.js（纯函数）；本文件只做界面状态与音频控制。

import { formatDuration } from './recommend.js';

const FADE_MS = 100;            // 切歌前的淡出时长
const LOAD_TIMEOUT_MS = 5000;   // canplaythrough 超时阈值
const BLOB_TIMEOUT_MS = 8000;   // 整首下载成 Blob 的超时阈值，超时回退直连
const SEEK_WATCHDOG_MS = 300;   // 赋值 currentTime 后等待 seeked 的判定窗口
const CTA_MS = 1500;            // 「点击开始播放」提示显示时长
const SEEK_STEPS = 1000;        // 进度条分辨率
const DEFAULT_VOLUME = 0.8;

// 界面图标不属于曲目数据，允许写在界面层。
const ICONS = {
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zm6.5 0H17v14h-3.5z"/></svg>',
  prev: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h2v14H6zm3.5 7 9 6.5v-13z"/></svg>',
  next: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 5h2v14h-2zM5.5 5.5 14.5 12l-9 6.5z"/></svg>',
  loop: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7h9V4.5L20 8l-4 3.5V9H8v4.5L4.5 11zm10 10H8v2.5L4 16l4-3.5V15h9v-4.5L19.5 13z"/></svg>'
};

// 模块级单例：即使 createPlayer 被调用多次，也复用同一控制器与同一个 <audio>。
let singleton = null;

// ---- 音频图单例 ----
// 同一个 <audio> 只能调用一次 createMediaElementSource，重复调用抛 InvalidStateError。
// 用 WeakMap 记录「已尝试过」的元素（成功存图、失败存 null），用 WeakSet 记录已绑定成功的元素；
// 创建前先查这两处，且先占位再创建，保证重入、重复调用、创建失败后重试都不会二次绑定。
const GRAPHS = new WeakMap();
const BOUND_ELEMENTS = new WeakSet();

function createAudioGraphOnce(audio, volume) {
  if (GRAPHS.has(audio) || BOUND_ELEMENTS.has(audio)) return GRAPHS.get(audio) || null;
  GRAPHS.set(audio, null); // 先占位，杜绝重入
  const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
  if (!AC) return null;
  try {
    const ctx = new AC();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.8;
    const gain = ctx.createGain();
    gain.gain.value = volume;
    // 全流程唯一一次 createMediaElementSource：MediaElementSource → AnalyserNode → GainNode → destination
    // （gain 保留给音量与 100ms 淡出，analyser 放在它之前，分析的是未经音量衰减的原始信号。）
    const source = ctx.createMediaElementSource(audio);
    source.connect(analyser);
    analyser.connect(gain);
    gain.connect(ctx.destination);
    BOUND_ELEMENTS.add(audio);
    const graph = { ctx, source, analyser, gain };
    GRAPHS.set(audio, graph);
    return graph;
  } catch (error) {
    GRAPHS.set(audio, null); // 失败也不重试，避免重复绑定
    return null;
  }
}

/**
 * 创建（或复用）底部常驻播放器。
 * @param {{mount?:HTMLElement, tracks?:Array<object>}} options mount 为挂载容器，tracks 为 data/tracks.json 的数据
 * @returns {object} 控制器：setQueue / playTrack / play / pause / toggle / next / prev / setLoop / getState
 */
export function createPlayer({ mount, tracks = [] } = {}) {
  if (singleton) {
    // 复用同一控制器与同一个 <audio>，只补齐全量曲目表，绝不新建第二个音频元素。
    if (Array.isArray(tracks) && tracks.length > 0) singleton.setAllTracks(tracks);
    return singleton;
  }

  const root = mount || document.body;
  const audio = document.createElement('audio');
  // 只预载元数据：避免 4G 首屏被整首 mp3 占满；点播放时浏览器会按需缓冲。
  audio.preload = 'metadata';
  audio.setAttribute('playsinline', '');
  audio.hidden = true;
  root.append(audio);

  // ---- 状态（都在闭包内，不暴露为全局变量）----
  let allTracks = [];
  let queue = [];
  let index = -1;
  let volume = DEFAULT_VOLUME;
  let loopEnabled = false;
  let isSeeking = false;
  let hasUserGesture = false;
  let switching = false;
  let canPlay = false;
  let loadFailed = false;
  let switchToken = 0;   // 切歌代次：只让最后一次切换真正落到 audio.src
  let playToken = 0;     // 播放代次：旧 play() 的 reject 不覆盖新状态
  let fadeTimer = null;
  let loadTimer = null;
  let ctaTimer = null;
  let fallbackFadeTimer = null;
  let hintTimer = null;
  let currentObjectUrl = null; // 当前 Blob URL，下一次切歌前先 revoke
  let loadedId = null;         // 已装载曲目 id：Blob URL 下无法从 audio.src 反推曲目
  let loadSeq = 0;             // 加载代次：连点切歌时迟到的 fetch 结果不覆盖新歌
  let seekWatchdog = null;     // seeked 兜底计时器与一次性监听
  let ctx = null;
  let gainNode = null;
  let graph = null;
  const graphListeners = new Set();
  const trackListeners = new Set();
  const stateListeners = new Set();

  // ---- DOM ----
  root.insertAdjacentHTML('beforeend', `
    <div class="player" role="region" aria-label="底部常驻播放器">
      <div class="player__top">
        <div class="player__meta">
          <span class="player__title" data-role="title">未选择曲目</span>
          <span class="player__artist" data-role="artist"></span>
        </div>
        <div class="player__hint" data-role="hint" role="status" aria-live="polite"></div>
        <button class="player__retry" data-action="retry" hidden>重试</button>
      </div>
      <div class="player__visual" data-role="visual" hidden>
        <canvas class="player__canvas" data-role="canvas" aria-hidden="true"></canvas>
      </div>
      <div class="player__progress">
        <span class="player__time" data-role="current">00:00</span>
        <input class="player__range player__seek" type="range" min="0" max="${SEEK_STEPS}" step="1" value="0" data-role="seek" aria-label="播放进度">
        <span class="player__time" data-role="total">00:00</span>
      </div>
      <div class="player__bottom">
        <div class="player__controls">
          <button class="player__button" data-action="prev" aria-label="上一首" title="上一首">${ICONS.prev}</button>
          <button class="player__button player__button--main" data-action="toggle" aria-label="播放" title="播放">${ICONS.play}</button>
          <button class="player__button" data-action="next" aria-label="下一首" title="下一首">${ICONS.next}</button>
          <button class="player__button" data-action="loop" aria-label="单曲循环" aria-pressed="false" title="单曲循环">${ICONS.loop}</button>
        </div>
        <div class="player__volume">
          <span class="player__volume-label">音量</span>
          <input class="player__range player__volume-range" type="range" min="0" max="100" step="1" value="${DEFAULT_VOLUME * 100}" data-role="volume" aria-label="音量">
        </div>
      </div>
    </div>
  `);
  const el = root.querySelector('.player');
  const q = (role) => el.querySelector(`[data-role="${role}"]`);
  const titleEl = q('title');
  const artistEl = q('artist');
  const hintEl = q('hint');
  const retryBtn = el.querySelector('[data-action="retry"]');
  const mainBtn = el.querySelector('[data-action="toggle"]');
  const loopBtn = el.querySelector('[data-action="loop"]');
  const seek = q('seek');
  const volumeRange = q('volume');
  const currentLabel = q('current');
  const totalLabel = q('total');

  // ---- 界面呈现 ----
  function renderToggle() {
    const playing = !audio.paused;
    mainBtn.setAttribute('aria-label', playing ? '暂停' : '播放');
    mainBtn.title = playing ? '暂停' : '播放';
    notifyPlayState(); // 卡片高亮与按钮图标跟这里走，保证全站只有一处状态源
    // CTA 提示期间只更新无障碍标签，不用图标覆盖「点击开始播放」文字。
    if (mainBtn.classList.contains('player__button--cta')) return;
    mainBtn.innerHTML = playing ? ICONS.pause : ICONS.play;
  }

  function renderMeta() {
    const track = queue[index];
    titleEl.textContent = track ? track.title : '未选择曲目';
    artistEl.textContent = track ? (track.artist || '') : '';
  }

  // 进度与时间戳只由 timeupdate（以及 discrete 事件）驱动，绝不使用 rAF 轮询。
  function durationNow() {
    return Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
  }

  function renderTime() {
    if (isSeeking) return; // 拖动中不覆盖用户的手指
    const d = durationNow();
    // 进度条与时间戳共用同一个量化后的显示时间，两者误差恒为 0；
    // 显示时间四舍五入到整秒，与真实 currentTime 最多差 0.5 秒，且不会被两套驱动拉开。
    const shown = Math.round(audio.currentTime);
    currentLabel.textContent = formatDuration(shown);
    totalLabel.textContent = formatDuration(d || queue[index]?.duration || 0);
    seek.value = d ? Math.round((shown / d) * SEEK_STEPS) : 0;
  }

  function seekValueToTime() {
    return (Number(seek.value) / SEEK_STEPS) * durationNow();
  }

  function showHint(text, ms = 4000) {
    clearTimeout(hintTimer);
    hintEl.textContent = text;
    if (ms > 0) hintTimer = setTimeout(() => { hintEl.textContent = ''; }, ms);
  }

  function clearHint() {
    clearTimeout(hintTimer);
    hintEl.textContent = '';
  }

  // 自动播放被拦的提示不能盖掉「环境限制」类提示：后者描述的是持久状态，优先级更高。
  function showGestureHint() {
    const t = hintEl.textContent;
    if (t === '直连模式：当前环境进度条不可拖动'
        || t === '当前环境不支持拖动进度条') return;
    showHint('暂时无法播放，请再点一次播放按钮');
  }

  // ---- 进度条可拖动性 ----
  // 切歌时恢复滑块交互；此前若因媒体不可跳转被禁用，新曲重新判定。
  function resetSeekAvailability() {
    seek.disabled = false;
    seek.removeAttribute('aria-disabled');
    seek.style.opacity = '';
    seek.style.cursor = '';
  }

  function clearSeekWatchdog() {
    if (!seekWatchdog) return;
    clearTimeout(seekWatchdog.timer);
    audio.removeEventListener('seeked', seekWatchdog.listener);
    seekWatchdog = null;
  }

  // change 里赋值 currentTime 之后挂一次 seeked 监听；
  // 300ms 内没等到「到达目标」的 seeked 说明媒体不可跳转：只禁用交互、降低不透明度，不隐藏滑块。
  // 注意：不可 seek 的媒体也会派发一次 seeked（同时把 currentTime 归零），所以必须校验落点。
  function armSeekWatchdog(target) {
    clearSeekWatchdog();
    const listener = () => {
      if (Math.abs(audio.currentTime - target) < 0.5) clearSeekWatchdog();
    };
    audio.addEventListener('seeked', listener, { once: true });
    const timer = setTimeout(() => {
      if (!seekWatchdog) return;
      clearSeekWatchdog();
      seek.disabled = true;
      seek.setAttribute('aria-disabled', 'true');
      seek.style.opacity = '0.5';
      seek.style.cursor = 'not-allowed';
      showHint('当前环境不支持拖动进度条');
    }, SEEK_WATCHDOG_MS);
    seekWatchdog = { timer, listener };
  }

  // ---- Blob 加载 ----
  // 整首取回内存再交给 <audio>，使不支持 HTTP Range 的托管环境也能自由 seek。
  // 8 秒未完成或请求失败都 reject，由调用方回退到直连。
  function loadBlobAudio(src) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), BLOB_TIMEOUT_MS);
    return fetch(src, { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.blob();
      })
      .then((blob) => URL.createObjectURL(blob))
      .finally(() => clearTimeout(timer));
  }

  function showLoadFailure() {
    clearTimeout(hintTimer);
    clearLoadTimer();
    loadFailed = true;
    hintEl.textContent = '音频加载失败，可点击重试';
    retryBtn.hidden = false;
  }

  function hideLoadFailure() {
    loadFailed = false;
    retryBtn.hidden = true;
    if (hintEl.textContent === '音频加载失败，可点击重试') hintEl.textContent = '';
  }

  function showCta() {
    clearTimeout(ctaTimer);
    mainBtn.classList.add('player__button--cta');
    mainBtn.textContent = '点击开始播放';
    ctaTimer = setTimeout(() => {
      mainBtn.classList.remove('player__button--cta');
      renderToggle();
    }, CTA_MS);
  }

  // ---- Web Audio：淡出与音量 ----
  // 惰性创建，首个用户手势才建立音频图；创建交给模块级单例，失败则降级到 audio.volume。
  function ensureAudioGraph() {
    graph = createAudioGraphOnce(audio, volume);
    ctx = graph ? graph.ctx : null;
    gainNode = graph ? graph.gain : null;
    if (graph && graphListeners.size > 0) {
      for (const listener of graphListeners) listener(graph);
      graphListeners.clear();
    }
    return graph;
  }

  function restoreGain() {
    clearInterval(fallbackFadeTimer);
    if (gainNode && ctx) {
      const g = gainNode.gain;
      const now = ctx.currentTime;
      g.cancelScheduledValues(now);
      g.setValueAtTime(volume, now);
    } else {
      audio.volume = volume;
    }
  }

  function fadeOut() {
    if (gainNode && ctx) {
      const g = gainNode.gain;
      const now = ctx.currentTime;
      g.cancelScheduledValues(now);
      g.setValueAtTime(g.value, now);
      g.linearRampToValueAtTime(0, now + FADE_MS / 1000); // 精确 100ms 淡出
    } else {
      clearInterval(fallbackFadeTimer);
      const start = audio.volume;
      let step = 0;
      fallbackFadeTimer = setInterval(() => {
        step += 1;
        audio.volume = Math.max(0, start * (1 - step / 5));
        if (step >= 5) clearInterval(fallbackFadeTimer);
      }, FADE_MS / 5);
    }
  }

  // ---- 加载超时兜底 ----
  function clearLoadTimer() {
    clearTimeout(loadTimer);
    loadTimer = null;
  }

  function startLoadTimer() {
    canPlay = false;
    clearLoadTimer();
    loadTimer = setTimeout(() => {
      if (!canPlay) showLoadFailure();
    }, LOAD_TIMEOUT_MS);
  }

  function markCanPlay() {
    canPlay = true;
    clearLoadTimer();
    hideLoadFailure();
  }

  // ---- 播放 ----
  // 必须捕获 play() 的 Promise reject；旧代次的失败被忽略，避免串扰。
  function attemptPlay() {
    // 未选曲时不启动 5 秒加载计时器，也不对空 src 调用 play() 产生无意义提示。
    if (!queue[index]) return;
    // 从用户手势开始计时：canplaythrough 5 秒未触发才判定加载失败。
    startLoadTimer();
    const token = ++playToken;
    let result;
    try {
      result = audio.play();
    } catch (error) {
      showGestureHint();
      return;
    }
    if (result && typeof result.catch === 'function') {
      result.catch(() => {
        if (token !== playToken) return;
        showGestureHint();
        renderToggle();
      });
    } else if (audio.paused) {
      showGestureHint();
    }
  }

  function onFirstGesture(event) {
    if (hasUserGesture) return;
    hasUserGesture = true;
    ensureAudioGraph();
    // CTA 只在「播放器自己身上」的首次点击出现；在地图或卡片上的首点只负责建图，
    // 这样从推荐卡片直接开播时频谱就能立刻有数据，不再需要额外点一下播放器。
    if (ctx && ctx.state === 'suspended') {
      const resumed = ctx.resume();
      if (resumed && typeof resumed.catch === 'function') resumed.catch(() => {});
      if (event && el.contains(event.target)) showCta();
    }
  }

  // 真正把某一首装进唯一的 <audio>；音频整首取回成 Blob 再装载，
  // 不依赖托管环境的 HTTP Range 支持；不自动播放，除非调用方明确由手势触发。
  function loadCurrent(autoplay) {
    const track = queue[index];
    if (!track) return;
    const seq = ++loadSeq;
    clearLoadTimer();
    clearSeekWatchdog();
    resetSeekAvailability();
    audio.pause();
    switching = false;
    restoreGain();
    hideLoadFailure();
    clearHint();
    // 换曲瞬间归零：进度与两个时间戳都不残留上一首的值。
    seek.value = 0;
    currentLabel.textContent = '00:00';
    totalLabel.textContent = '00:00';
    renderMeta();
    notifyTrackChange(track);
    renderToggle();

    // 下一次切歌前先释放上一首的 objectURL，避免 Blob URL 越积越多。
    if (currentObjectUrl) {
      URL.revokeObjectURL(currentObjectUrl);
      currentObjectUrl = null;
    }
    loadedId = null;
    showHint('音频加载中…', 0);

    loadBlobAudio(track.src)
      .then((objectUrl) => {
        if (seq !== loadSeq) { // 连点切歌：迟到的结果直接丢弃并释放
          URL.revokeObjectURL(objectUrl);
          return;
        }
        currentObjectUrl = objectUrl;
        audio.src = objectUrl;
        audio.load();
        loadedId = track.id;
        if (autoplay) attemptPlay(); // 计时由 attemptPlay 统一启动
      })
      .catch(() => {
        if (seq !== loadSeq) return;
        // 请求抛错或 8 秒超时：退回直连，并如实告知进度条不可拖动。
        audio.src = track.src; // 唯一音频来源仍是 tracks.json
        audio.load();
        loadedId = track.id;
        showHint('直连模式：当前环境进度条不可拖动', 0);
        if (autoplay) attemptPlay();
      });
  }

  // 切歌：先淡出 100ms，再用代次确认自己仍是最后一次请求。
  function requestSwitch(autoplay) {
    const token = ++switchToken;
    playToken += 1; // 让旧 play() 的 reject 失效
    switching = true;
    hideLoadFailure();
    fadeOut();
    clearTimeout(fadeTimer);
    fadeTimer = setTimeout(() => {
      if (token !== switchToken) return; // 已被更晚的点击取代，不切 src、不播
      loadCurrent(autoplay);
    }, FADE_MS);
  }

  function wrap(i) {
    return queue.length ? ((i % queue.length) + queue.length) % queue.length : -1;
  }

  function next() {
    if (!queue.length) return;
    index = wrap(index + 1);
    requestSwitch(true); // 由点击或曲目结束触发，属于用户手势链
  }

  function prev() {
    if (!queue.length) return;
    index = wrap(index - 1);
    requestSwitch(true);
  }

  function toggle() {
    if (!queue.length) return;
    if (audio.paused) attemptPlay();
    else audio.pause();
  }

  function playTrack(id) {
    let target = queue.findIndex((t) => t.id === id);
    if (target < 0) {
      const inAll = allTracks.findIndex((t) => t.id === id);
      if (inAll < 0) return false;
      // 首次点播才把曲目库变成播放队列；不经过 setQueue，避免它默认选中第 1 首造成标题闪动。
      queue = allTracks.slice();
      target = inAll;
    }
    // 同一首且已经装载：只恢复播放，不重复淡出/重载。
    // Blob 模式下 audio.src 是 blob: URL，不能再用 endsWith 反推曲目，改看内部装载记录。
    if (target === index && loadedId === queue[target].id) {
      if (audio.paused) attemptPlay();
      return true;
    }
    index = target;
    requestSwitch(true);
    return true;
  }

  function setQueue(list, options = {}) {
    const silent = Boolean(options && options.silent);
    const currentId = queue[index]?.id;
    queue = Array.isArray(list) ? list.slice() : [];
    const found = queue.findIndex((t) => t.id === currentId);
    index = queue.length ? (found >= 0 ? found : 0) : -1;
    // silent：界面层会紧接着调用 playTrack，标题留给切歌时的 renderMeta 写，
    // 避免先显示「队列第 1 首」再改成真正被点的那首（视觉上闪一下）。
    // 同理，silent 时也不广播播放状态：此时 index 只是占位，
    // 广播出去会让卡片高亮先跳到第 1 张，等 playTrack 落地才纠正过来。
    if (!silent) {
      renderMeta();
      notifyPlayState();
    }
  }

  function setAllTracks(list) {
    // allTracks 只是「可播放的曲目库」，不等于已选队列。
    // 未点选时 queue 保持为空、index 保持 -1，播放器显示「未选择曲目」且不发起任何音频请求。
    allTracks = Array.isArray(list) ? list.slice() : [];
  }

  function setLoop(value) {
    loopEnabled = Boolean(value);
    loopBtn.setAttribute('aria-pressed', String(loopEnabled));
    loopBtn.classList.toggle('is-active', loopEnabled);
  }

  // ---- 给可视化模块的只读接口 ----
  function getAudioGraph() { return graph; }
  function getCurrentTrack() { return queue[index] || null; }
  function onGraphReady(listener) {
    if (typeof listener !== 'function') return () => {};
    if (graph) listener(graph);
    else graphListeners.add(listener);
    return () => graphListeners.delete(listener);
  }
  function onTrackChange(listener) {
    if (typeof listener !== 'function') return () => {};
    trackListeners.add(listener);
    return () => trackListeners.delete(listener);
  }
  function notifyTrackChange(track) {
    for (const listener of trackListeners) listener(track);
  }

  // ---- 给界面层（推荐卡片）的只读状态广播 ----
  // 只报「哪一首、是否暂停」，由调用方决定怎么呈现；播放器不认识卡片。
  function playStateSnapshot() {
    return { id: queue[index]?.id ?? null, title: queue[index]?.title ?? null, paused: audio.paused };
  }
  function notifyPlayState() {
    if (stateListeners.size === 0) return;
    const snapshot = playStateSnapshot();
    for (const listener of stateListeners) listener(snapshot);
  }
  function onPlayState(listener) {
    if (typeof listener !== 'function') return () => {};
    stateListeners.add(listener);
    listener(playStateSnapshot()); // 订阅即回放一次当前状态，界面不必自己补一次
    return () => stateListeners.delete(listener);
  }

  // ---- 事件 ----
  // 首个手势在 document 捕获阶段处理：点推荐卡片、点地图也算手势，
  // 音频图因此能在真正开播的那一次点击里建好（否则频谱要等用户再点一下播放器才动）。
  document.addEventListener('pointerdown', onFirstGesture, true);
  document.addEventListener('click', onFirstGesture, true);

  el.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (!button || !el.contains(button)) return;
    switch (button.dataset.action) {
      case 'toggle': toggle(); break;
      case 'prev': prev(); break;
      case 'next': next(); break;
      case 'loop': setLoop(!loopEnabled); break;
      case 'retry':
        audio.load();
        attemptPlay();
        break;
      default: break;
    }
  });

  seek.addEventListener('input', () => {
    isSeeking = true;
    currentLabel.textContent = formatDuration(seekValueToTime());
  });
  seek.addEventListener('change', () => {
    const d = durationNow();
    const target = seekValueToTime();
    if (d) {
      audio.currentTime = target;
      armSeekWatchdog(target); // 追加：赋值后监听一次 seeked，确认跳转真的生效
    }
    isSeeking = false;
    // 先按拖动目标刷新，避免 seek 尚未完成时显示跳回 00:00；
    // 浏览器已同步 currentTime 就用真实值立即校准，否则由 seeked / timeupdate 校准。
    currentLabel.textContent = formatDuration(target);
    if (d && Math.abs(audio.currentTime - target) < 0.3) renderTime();
  });

  volumeRange.addEventListener('input', () => {
    volume = Number(volumeRange.value) / 100;
    if (!switching) restoreGain(); // 淡出期间只记下值，切歌后自动应用
  });

  // 进度/时间戳全部由 timeupdate 与离散媒体事件驱动。
  audio.addEventListener('timeupdate', renderTime);
  audio.addEventListener('loadedmetadata', renderTime);
  // loadedmetadata 后清掉加载中文案；只清这一条，不误删回退/兜底提示。
  audio.addEventListener('loadedmetadata', () => {
    if (hintEl.textContent === '音频加载中…') clearHint();
  });
  audio.addEventListener('durationchange', renderTime);
  audio.addEventListener('seeked', renderTime);
  audio.addEventListener('play', renderToggle);
  audio.addEventListener('pause', renderToggle);
  audio.addEventListener('playing', () => { markCanPlay(); renderToggle(); });
  audio.addEventListener('canplaythrough', markCanPlay);
  audio.addEventListener('error', showLoadFailure);
  // 跨标签页互斥：任意页面开始播放时，其他页面立即暂停，保证全站只有一首在播。
  const claimed = Math.random().toString(36).slice(2);
  let channel = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel('emotion-field-player');
      channel.onmessage = (event) => {
        if (event.data && event.data.type === 'claim' && event.data.from !== claimed) audio.pause();
      };
    } catch (error) {
      channel = null;
    }
  }
  audio.addEventListener('play', () => {
    if (channel) channel.postMessage({ type: 'claim', from: claimed });
  });
  audio.addEventListener('ended', () => {
    renderTime();
    if (loopEnabled) {
      audio.currentTime = 0;
      attemptPlay();
    } else {
      next();
    }
  });

  // ---- 初始化：只登记曲目库，不装载任何音频、不自动播放、不显示曲名 ----
  setAllTracks(tracks);
  audio.volume = DEFAULT_VOLUME;
  renderMeta();

  const controller = Object.freeze({
    setQueue,
    setAllTracks,
    playTrack,
    play: attemptPlay,
    pause: () => audio.pause(),
    toggle,
    next,
    prev,
    setLoop,
    getAudioGraph,
    getCurrentTrack,
    onGraphReady,
    onTrackChange,
    onPlayState,
    getState: () => ({
      id: queue[index]?.id ?? null,
      title: queue[index]?.title ?? null,
      paused: audio.paused,
      currentTime: audio.currentTime,
      duration: durationNow(),
      volume,
      loop: loopEnabled,
      queueLength: queue.length,
      loadFailed
    })
  });
  singleton = controller;
  return controller;
}
