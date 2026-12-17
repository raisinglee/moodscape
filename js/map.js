// 界面层：二维情绪地图（纯 SVG，无第三方依赖）。
// 只负责绘制与点选交互；不实现推荐算法、不创建播放器、不修改其它模块的导出接口。
// 曲目数据只有一个来源：data/tracks.json（调用方可用 options.tracks 传入已加载好的数组，避免重复请求）。

const SVG_NS = 'http://www.w3.org/2000/svg';
const DATA_URL = './data/tracks.json';

const HEIGHT_RATIO = 3 / 4;      // <1024px 沿用宽 : 高 = 4 : 3（手机 / 平板不变）
const PAD = { top: 18, right: 18, bottom: 34, left: 40 };
const TRACK_DOT_R = 3;           // 窄屏曲目圆点直径 6px
const TRACK_DOT_R_DESKTOP = 4.5; // >=768px 桌面曲目圆点直径 9px
const USER_DOT_R = 4.5;          // 用户点直径 9px
const QUADRANT_OPACITY = 0.07;   // 窄屏底色；>=768px 由 CSS 提到 .12
const KEY_STEP = 0.02;
const KEY_STEP_FINE = 0.005;
const DRAG_THRESHOLD = 0.002;    // 判定「拖动」而非「单击」的坐标阈值

function matchesMedia(query) {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia(query).matches;
}

// 四角标注与底色：v<0.5 在左，e<0.5 在下（SVG 的 y 轴已翻转）。
const QUADRANTS = Object.freeze([
  { name: '欢快', v0: 0.5, v1: 1, e0: 0.5, e1: 1, color: '#f5a623' },
  { name: '激烈', v0: 0, v1: 0.5, e0: 0.5, e1: 1, color: '#e2564d' },
  { name: '忧郁', v0: 0, v1: 0.5, e0: 0, e1: 0.5, color: '#4a6fa5' },
  { name: '温柔', v0: 0.5, v1: 1, e0: 0, e1: 0.5, color: '#55a88b' }
]);

const NEUTRAL_GRADIENT = ['#8891aa', '#c3c8d6'];

let instanceSeq = 0;
let activeMap = null; // 供模块级 setUserPoint(v, e) 委托到最近创建的地图实例

function clamp01(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
}

function fmt(value) {
  return clamp01(value).toFixed(2);
}

function svgEl(tag, attrs = {}, text) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  if (text !== undefined) node.textContent = text;
  return node;
}

function gradientOf(track) {
  const value = track && track.coverGradient;
  return Array.isArray(value) && value.length >= 2 ? [value[0], value[1]] : NEUTRAL_GRADIENT;
}

function quadrantKey(v, e) {
  const side = v >= 0.5 ? 'right' : 'left';
  const level = e >= 0.5 ? 'top' : 'bottom';
  return `${side}-${level}`;
}

/**
 * 创建二维情绪地图。
 * @param {{mount:HTMLElement, onPick?:Function, tracks?:Array<object>}} options
 *   mount 为容器；onPick 收到 {v,e}；tracks 省略时本模块自行读取 data/tracks.json。
 * @returns {{setUserPoint:Function, setTracks:Function, getState:Function, focus:Function}|null}
 */
export function createMoodMap({ mount, onPick, tracks } = {}) {
  if (!mount) return null;

  const prefix = `mood-map-${++instanceSeq}`;
  const state = {
    W: 640,
    H: 480,
    tracks: [],
    dots: [],
    point: null,      // 用户点 {v,e}
    cross: null,      // 十字准线 {v,e}
    dragging: false,
    moved: false,
    start: null,
    pointerFlow: false
  };

  // ---- 静态 DOM ----
  const wrapper = document.createElement('div');
  wrapper.className = 'mood-map';
  const svg = svgEl('svg', {
    class: 'mood-map__svg',
    viewBox: '0 0 640 480',
    role: 'application',
    tabindex: '0',
    'aria-label': '二维情绪地图：横向为愉悦度 valence，纵向为能量 energy。点击选择心情，方向键微调，按住 Shift 精调。'
  });
  const tooltip = document.createElement('div');
  tooltip.className = 'mood-map__tooltip';
  tooltip.hidden = true;
  // >=768px 不再创建地图底部读数条：坐标只留十字准线旁的浮动读数，
  // 「你的位置」由面板顶部的 .panel__picked 呈现；<768px 保留原读数条不变。
  const readout = matchesMedia('(min-width: 768px)') ? null : document.createElement('div');
  if (readout) {
    readout.className = 'mood-map__readout';
    readout.setAttribute('role', 'status');
    readout.setAttribute('aria-live', 'polite');
  }
  const hint = document.createElement('p');
  hint.className = 'mood-map__hint';
  hint.textContent = '点击地图选择心情 · 用户点可拖动 · 方向键每次 0.02，Shift 每次 0.005';
  wrapper.append(svg, tooltip, ...(readout ? [readout] : []), hint);
  mount.append(wrapper);

  const defs = svgEl('defs');
  const quadrantLayer = svgEl('g', { class: 'mood-map__quadrants', 'pointer-events': 'none' });
  const gridLayer = svgEl('g', { class: 'mood-map__grid', 'pointer-events': 'none' });
  const crossLayer = svgEl('g', { class: 'mood-map__crosshair', 'pointer-events': 'none' });
  const dotLayer = svgEl('g', { class: 'mood-map__dots' });
  const userLayer = svgEl('g', { class: 'mood-map__user' });
  const labelLayer = svgEl('g', { class: 'mood-map__labels', 'pointer-events': 'none' });
  svg.append(defs, quadrantLayer, gridLayer, crossLayer, dotLayer, userLayer, labelLayer);

  const positioners = []; // relayout 时重算的元素坐标

  // ---- 四象限底色 ----
  for (const q of QUADRANTS) {
    const rect = svgEl('rect', {
      fill: q.color,
      'fill-opacity': QUADRANT_OPACITY,
      'data-quadrant': quadrantKey(q.v0, q.e0)
    });
    quadrantLayer.append(rect);
    positioners.push(() => {
      const g = plot();
      rect.setAttribute('x', g.left + q.v0 * g.width);
      rect.setAttribute('y', g.top + (1 - q.e1) * g.height);
      rect.setAttribute('width', (q.v1 - q.v0) * g.width);
      rect.setAttribute('height', (q.e1 - q.e0) * g.height);
    });
  }

  // ---- 网格、边框、刻度 ----
  const border = svgEl('rect', { fill: 'none', stroke: '#d5d5de', 'stroke-width': 1 });
  const midV = svgEl('line', { stroke: '#d5d5de', 'stroke-width': 1, 'stroke-dasharray': '3 5' });
  const midH = svgEl('line', { stroke: '#d5d5de', 'stroke-width': 1, 'stroke-dasharray': '3 5' });
  gridLayer.append(border, midV, midH);
  positioners.push(() => {
    const g = plot();
    border.setAttribute('x', g.left);
    border.setAttribute('y', g.top);
    border.setAttribute('width', g.width);
    border.setAttribute('height', g.height);
    midV.setAttribute('x1', g.left + 0.5 * g.width);
    midV.setAttribute('x2', g.left + 0.5 * g.width);
    midV.setAttribute('y1', g.top);
    midV.setAttribute('y2', g.top + g.height);
    midH.setAttribute('x1', g.left);
    midH.setAttribute('x2', g.left + g.width);
    midH.setAttribute('y1', g.top + 0.5 * g.height);
    midH.setAttribute('y2', g.top + 0.5 * g.height);
  });

  // 横轴 valence 0→1，纵轴 energy 0→1（下→上）
  for (const [v, anchor] of [[0, 'start'], [0.5, 'middle'], [1, 'end']]) {
    const t = svgEl('text', { class: 'mood-map__tick', 'text-anchor': anchor }, v.toFixed(1));
    labelLayer.append(t);
    positioners.push(() => {
      const g = plot();
      t.setAttribute('x', g.left + v * g.width);
      t.setAttribute('y', state.H - 10);
    });
  }
  for (const [e, label] of [[1, '1.0'], [0.5, '0.5'], [0, '0.0']]) {
    const t = svgEl('text', { class: 'mood-map__tick', 'text-anchor': 'end' }, label);
    labelLayer.append(t);
    positioners.push(() => {
      const g = plot();
      t.setAttribute('x', g.left - 8);
      t.setAttribute('y', g.top + (1 - e) * g.height + 4);
    });
  }
  const axisV = svgEl('text', { class: 'mood-map__axis', 'text-anchor': 'end' }, 'valence 愉悦度 →');
  const axisE = svgEl('text', { class: 'mood-map__axis', 'text-anchor': 'start' }, '↑ energy 能量');
  labelLayer.append(axisV, axisE);
  positioners.push(() => {
    const g = plot();
    // 两个轴标题统一放在绘图区上方的留白带（y=13），避开左轴刻度与四角标注。
    axisV.setAttribute('x', g.left + g.width);
    axisV.setAttribute('y', 13);
    axisE.setAttribute('x', g.left + 60);
    axisE.setAttribute('y', 13);
  });

  // 四角 12px 小字：右上欢快 / 左上激烈 / 左下忧郁 / 右下温柔
  const CORNERS = [
    { name: '欢快', right: true, top: true },
    { name: '激烈', right: false, top: true },
    { name: '忧郁', right: false, top: false },
    { name: '温柔', right: true, top: false }
  ];
  for (const c of CORNERS) {
    const t = svgEl('text', {
      class: 'mood-map__corner',
      'font-size': 12,
      'text-anchor': c.right ? 'end' : 'start'
    }, c.name);
    labelLayer.append(t);
    positioners.push(() => {
      const g = plot();
      t.setAttribute('x', c.right ? g.left + g.width - 8 : g.left + 8);
      t.setAttribute('y', c.top ? g.top + 20 : g.top + g.height - 10);
    });
  }

  // ---- 十字准线 + 坐标读数 ----
  const crossV = svgEl('line', { class: 'mood-map__cross-line' });
  const crossH = svgEl('line', { class: 'mood-map__cross-line' });
  const crossText = svgEl('text', { class: 'mood-map__cross-text', 'text-anchor': 'start' }, '');
  crossLayer.append(crossV, crossH, crossText);
  crossLayer.style.display = 'none';

  // ---- 用户点：9px 暖色圆点 + 呼吸光晕 + 透明抓取区 ----
  const userHalo = svgEl('circle', { class: 'mood-map__halo', r: 12, fill: '#f0782c' });
  const userDot = svgEl('circle', {
    class: 'mood-map__user-dot', r: USER_DOT_R, fill: '#e2621f', stroke: '#fff', 'stroke-width': 1.5,
    'data-diameter': 9
  });
  const userHit = svgEl('circle', {
    class: 'mood-map__user-hit', r: 14, fill: '#fff', 'fill-opacity': 0, 'pointer-events': 'all'
  });
  userLayer.append(userHalo, userDot, userHit);
  userLayer.style.display = 'none';

  // ---- 几何 ----
  function plot() {
    return {
      left: PAD.left,
      top: PAD.top,
      width: Math.max(1, state.W - PAD.left - PAD.right),
      height: Math.max(1, state.H - PAD.top - PAD.bottom)
    };
  }

  function toXY(v, e) {
    const g = plot();
    return { x: g.left + clamp01(v) * g.width, y: g.top + (1 - clamp01(e)) * g.height };
  }

  function eventToPoint(event) {
    const rect = svg.getBoundingClientRect();
    const sx = rect.width ? state.W / rect.width : 1;
    const sy = rect.height ? state.H / rect.height : 1;
    const px = (event.clientX - rect.left) * sx;
    const py = (event.clientY - rect.top) * sy;
    const g = plot();
    return { v: clamp01((px - g.left) / g.width), e: clamp01(1 - (py - g.top) / g.height) };
  }

  // ---- 绘制状态 ----
  function placeUser() {
    if (!state.point) { userLayer.style.display = 'none'; return; }
    const { x, y } = toXY(state.point.v, state.point.e);
    for (const node of [userHalo, userDot, userHit]) {
      node.setAttribute('cx', x);
      node.setAttribute('cy', y);
    }
    userLayer.style.display = '';
  }

  function placeDots() {
    for (const item of state.dots) {
      const { x, y } = toXY(item.v, item.e);
      item.el.setAttribute('cx', x);
      item.el.setAttribute('cy', y);
    }
  }

  function showCross(v, e) {
    const g = plot();
    const { x, y } = toXY(v, e);
    crossV.setAttribute('x1', x);
    crossV.setAttribute('x2', x);
    crossV.setAttribute('y1', g.top);
    crossV.setAttribute('y2', g.top + g.height);
    crossH.setAttribute('x1', g.left);
    crossH.setAttribute('x2', g.left + g.width);
    crossH.setAttribute('y1', y);
    crossH.setAttribute('y2', y);
    crossText.setAttribute('x', Math.min(x + 8, g.left + g.width - 76));
    crossText.setAttribute('y', Math.max(g.top + 14, y - 8));
    crossText.textContent = `v ${fmt(v)} · e ${fmt(e)}`;
    crossLayer.style.display = '';
    state.cross = { v, e };
  }

  function hideCross() {
    crossLayer.style.display = 'none';
    state.cross = null;
  }

  function renderReadout(useCross) {
    if (!readout) return; // 桌面已移除读数条，十字准线旁的浮动坐标是唯一读数
    const p = useCross ? state.cross : state.point;
    if (p) {
      readout.textContent = `${useCross ? '光标坐标' : '你的位置'}  v ${fmt(p.v)}  ·  e ${fmt(p.e)}`;
    } else {
      readout.textContent = '移动鼠标查看坐标 · 在地图上点一个位置选择心情';
    }
  }

  function hideTooltip() {
    tooltip.hidden = true;
  }

  function showTooltip(event, track) {
    tooltip.textContent = `${track.title} · ${track.artist}`;
    tooltip.hidden = false;
    const box = wrapper.getBoundingClientRect();
    const left = Math.max(4, Math.min(event.clientX - box.left + 12, wrapper.clientWidth - tooltip.offsetWidth - 4));
    const top = Math.max(4, event.clientY - box.top - tooltip.offsetHeight - 8);
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  }

  function measure() {
    const box = svg.getBoundingClientRect();
    const W = Math.max(240, Math.round(box.width)
      || Math.round(mount.getBoundingClientRect().width) || 640);
    // >=1024px：左栏 sticky 有确定高度，viewBox 按容器实际宽高铺满，取消固定 4:3。
    // <1024px：沿用 4:3，保证手机 / 平板既有比例不变。
    const H = matchesMedia('(min-width: 1024px)')
      ? Math.max(240, Math.round(box.height)
        || Math.round(mount.getBoundingClientRect().height) || 480)
      : Math.round(W * HEIGHT_RATIO);
    return { W, H };
  }

  function relayout() {
    const { W, H } = measure();
    state.W = W;
    state.H = H;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    for (const position of positioners) position();
    placeDots();
    placeUser();
    if (state.cross) showCross(state.cross.v, state.cross.e);
  }

  // ---- 数据 ----
  function setTracks(list) {
    state.tracks = Array.isArray(list) ? list : [];
    state.dots = [];
    dotLayer.replaceChildren();
    defs.replaceChildren();
    state.tracks.forEach((track, index) => {
      const v = clamp01(track.valence);
      const e = clamp01(track.energy);
      const colors = gradientOf(track);
      const id = `${prefix}-grad-${index}`;
      const gradient = svgEl('linearGradient', { id, x1: '0%', y1: '0%', x2: '100%', y2: '100%' });
      gradient.append(
        svgEl('stop', { offset: '0%', 'stop-color': colors[0] }),
        svgEl('stop', { offset: '100%', 'stop-color': colors[1] })
      );
      defs.append(gradient);
      const dotR = matchesMedia('(min-width: 768px)') ? TRACK_DOT_R_DESKTOP : TRACK_DOT_R;
      const dot = svgEl('circle', {
        class: 'mood-map__dot',
        r: dotR,
        fill: `url(#${id})`,
        stroke: '#fff',
        'stroke-width': 0.8,
        'data-diameter': dotR * 2,
        'data-track-index': index,
        'data-id': track.id || '',
        'data-v': v,
        'data-e': e,
        'data-quadrant': quadrantKey(v, e),
        'aria-label': `${track.title} · ${track.artist}`
      });
      dotLayer.append(dot);
      state.dots.push({ el: dot, track, v, e });
    });
    relayout();
  }

  // ---- 交互 ----
  function setUserPoint(v, e) {
    state.point = { v: clamp01(v), e: clamp01(e) };
    placeUser();
    return { ...state.point };
  }

  function emitPick() {
    if (!state.point || typeof onPick !== 'function') return;
    onPick({ v: state.point.v, e: state.point.e });
  }

  svg.addEventListener('pointerdown', (event) => {
    if (event.button !== undefined && event.button !== 0) return;
    state.pointerFlow = true;
    const onUser = Boolean(event.target.closest?.('.mood-map__user-hit'));
    const p = eventToPoint(event);
    if (!onUser) setUserPoint(p.v, p.e);
    else if (!state.point) setUserPoint(p.v, p.e);
    state.start = { ...state.point };
    state.dragging = true;
    state.moved = false;
    showCross(state.point.v, state.point.e);
    renderReadout(true);
    svg.focus({ preventScroll: true });
    try { svg.setPointerCapture(event.pointerId); } catch (error) { /* 合成事件可能没有 pointerId */ }
  });

  svg.addEventListener('pointermove', (event) => {
    if (!state.dragging) {
      const p = eventToPoint(event);
      showCross(p.v, p.e);
      renderReadout(true);
      const hit = event.target.closest?.('[data-track-index]');
      if (hit) showTooltip(event, state.dots[Number(hit.dataset.trackIndex)].track);
      else hideTooltip();
      return;
    }
    const p = eventToPoint(event);
    if (Math.abs(p.v - state.start.v) > DRAG_THRESHOLD || Math.abs(p.e - state.start.e) > DRAG_THRESHOLD) {
      state.moved = true;
    }
    setUserPoint(p.v, p.e);
    showCross(p.v, p.e);       // 拖动时十字准线跟随用户点
    renderReadout(true);       // 拖动时读数实时更新
    hideTooltip();
  });

  svg.addEventListener('pointerup', (event) => {
    if (!state.dragging) return;
    state.dragging = false;
    try { svg.releasePointerCapture(event.pointerId); } catch (error) { /* 同上 */ }
    renderReadout(false);
    emitPick(); // 单击一次；拖过已有用户点后松手也是一次（即「再次调用 onPick」）
    setTimeout(() => { state.pointerFlow = false; }, 0);
  });

  svg.addEventListener('pointercancel', () => {
    state.dragging = false;
    state.pointerFlow = false;
  });

  svg.addEventListener('pointerleave', () => {
    if (state.dragging) return;
    hideCross();
    hideTooltip();
    renderReadout(false);
  });

  // 兜底：只派发 click（不派发 pointerdown/up）的合成事件也能放置用户点，且不会与真实点击重复触发。
  svg.addEventListener('click', (event) => {
    if (state.pointerFlow) return;
    const p = eventToPoint(event);
    setUserPoint(p.v, p.e);
    hideCross();
    renderReadout(false);
    emitPick();
  });

  svg.addEventListener('keydown', (event) => {
    const step = event.shiftKey ? KEY_STEP_FINE : KEY_STEP;
    const base = state.point || { v: 0.5, e: 0.5 };
    let { v, e } = base;
    switch (event.key) {
      case 'ArrowLeft': v -= step; break;
      case 'ArrowRight': v += step; break;
      case 'ArrowUp': e += step; break;   // e 增大 = 向上
      case 'ArrowDown': e -= step; break;
      default: return;
    }
    event.preventDefault();
    setUserPoint(v, e);
    hideCross();
    renderReadout(false);
    emitPick();
  });

  // ---- 自适应：>=1024px 跟随容器宽高；<1024px 只跟随宽度并保持 4:3 ----
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(() => {
      const { W, H } = measure();
      if (W !== state.W || H !== state.H) relayout();
    });
    observer.observe(svg);
    observer.observe(mount);
  } else {
    window.addEventListener('resize', relayout);
  }

  if (Array.isArray(tracks)) {
    setTracks(tracks);
  } else {
    // 独立使用 createMoodMap({mount,onPick}) 时，仍只从 data/tracks.json 读取，不外链。
    fetch(DATA_URL)
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then(setTracks)
      .catch((error) => {
        const message = `曲目加载失败：${error.message}`;
        if (readout) readout.textContent = message;
        else hint.textContent = message;
        wrapper.classList.add('is-error');
      });
  }
  relayout();
  renderReadout(false);

  const api = Object.freeze({
    setUserPoint,
    setTracks,
    focus: () => svg.focus({ preventScroll: true }),
    getState: () => ({
      width: state.W,
      height: state.H,
      ratio: `${state.W}:${state.H}`,
      trackCount: state.dots.length,
      quadrants: QUADRANTS.map((q) => ({
        name: q.name,
        count: state.dots.filter((d) => quadrantKey(d.v, d.e) === quadrantKey(q.v0, q.e0)).length
      })),
      point: state.point ? { ...state.point } : null,
      crosshairVisible: crossLayer.style.display !== 'none',
      gradientCount: defs.childElementCount
    })
  });
  activeMap = api;
  return api;
}

/**
 * 模块级入口：外部可直接 import { setUserPoint } 设置当前地图的用户点。
 * 只更新位置与读数，不触发 onPick（点选/拖动松手/方向键才触发）。
 * @param {number} v 愉悦度 0~1
 * @param {number} e 能量 0~1
 * @returns {{v:number,e:number}|null}
 */
export function setUserPoint(v, e) {
  return activeMap ? activeMap.setUserPoint(v, e) : null;
}
