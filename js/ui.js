// 界面层：取数 → 情绪地图 → 推荐结果 → 播放器 / 可视化挂载。
// 算法只用 recommend.js 的纯函数；播放器与可视化的挂载方式保持不变；不引入任何外部依赖。

import { recommend } from './recommend.js';
import { createPlayer } from './player.js';
import { createVisualizer } from './visualizer.js';
import { createMoodMap } from './map.js';

const DATA_URL = './data/tracks.json';
const PICK_COUNT = 5;
const GUIDE_TEXT = '在地图上点一个位置，看看你这个心情该听什么';

const mapRoot = document.getElementById('map-root');
const panelRoot = document.getElementById('panel-root');
const playerRoot = document.getElementById('player-root');

let player = null;
let tracks = [];
// 当前这一版推荐的 5 首：既是面板里渲染的卡片，也是播放器要用的队列。
let currentResults = [];
// 播放器最近一次上报的播放状态（id + paused），用来给卡片打「正在播放」标记。
let lastPlayState = { id: null, paused: true };

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function panelHeader() {
  const header = el('header', 'panel__head');
  header.append(
    el('h2', 'panel__title', '为你推荐'),
    el('p', 'panel__sub', tracks.length
      ? `基于你选的位置，从 ${tracks.length} 首里挑 ${PICK_COUNT} 首`
      : '曲目数据尚未加载完成')
  );
  return header;
}

// 未点选时的引导态。
function renderGuide() {
  panelRoot.replaceChildren(panelHeader());
  const guide = el('div', 'panel-state');
  guide.append(el('p', 'panel-state__text', GUIDE_TEXT));
  panelRoot.append(guide);
}

// recommend 返回空数组（或抛错）时的错误态，不白屏。
function renderError(message) {
  panelRoot.replaceChildren(panelHeader());
  const box = el('div', 'panel-state panel-state--error');
  box.setAttribute('role', 'alert');
  box.append(
    el('p', 'panel-state__title', '暂时没有可推荐的曲目'),
    el('p', 'panel-state__text', `${message} 请检查 data/tracks.json 是否加载成功，或换一个位置再试。`)
  );
  panelRoot.append(box);
}

function metric(label, value, className) {
  const wrap = el('span', `rec-card__metric ${className}`);
  wrap.append(el('span', 'rec-card__metric-label', label), el('b', 'rec-card__metric-value', value));
  return wrap;
}

const PLAY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>';
const PAUSE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.6v14H7zM13.4 5H17v14h-3.6z"/></svg>';

// 把「哪一首在播、是否暂停」同步到所有卡片：卡片描边 + 按钮图标/文案/无障碍标签。
// 只在播放器事件里调用，不在点击里各自改状态，避免两处写法不一致。
function syncPlayingState(state) {
  if (state && typeof state === 'object') lastPlayState = state;
  if (!panelRoot) return;
  for (const card of panelRoot.querySelectorAll('.rec-card')) {
    const active = lastPlayState.id !== null && card.dataset.playId === lastPlayState.id;
    const playing = active && !lastPlayState.paused;
    card.classList.toggle('is-playing', active);
    const button = card.querySelector('.rec-card__play');
    if (!button) continue;
    const title = card.dataset.playTitle || '';
    const label = playing ? `暂停 ${title}` : (active ? `继续播放 ${title}` : `播放 ${title}`);
    button.innerHTML = playing ? PAUSE_ICON : PLAY_ICON;
    button.append(el('span', 'rec-card__play-text', playing ? '暂停' : '播放'));
    button.setAttribute('aria-pressed', String(playing));
    button.setAttribute('aria-label', label);
  }
}

function makeCard(item, index) {
  const card = el('article', 'rec-card');
  card.dataset.playId = item.id;
  card.dataset.playTitle = item.title;
  card.dataset.match = String(item.match);
  card.dataset.distance = String(item.distance);

  const head = el('div', 'rec-card__head');
  head.append(
    el('span', 'rec-card__index', String(index + 1).padStart(2, '0')),
    el('span', 'rec-card__track', `${item.title} · ${item.artist}`)
  );

  // 桌面（>=768px）：曲名下方一条 4px 匹配度进度条 + 数字 + 距离。
  const match = el('div', 'rec-card__match');
  const bar = el('div', 'rec-card__bar');
  const fill = el('span', 'rec-card__bar-fill');
  fill.style.width = `${Math.min(100, Math.max(0, Number(item.match) || 0))}%`;
  bar.append(fill);
  match.append(
    bar,
    el('b', 'rec-card__match-num', `${item.match}%`),
    el('span', 'rec-card__distance', `距离 ${Number(item.distance).toFixed(3)}`)
  );

  // <768px：沿用原来的两枚文字指标（由 CSS 控制显隐，手机视觉不变）。
  const metrics = el('div', 'rec-card__metrics');
  metrics.append(
    metric('匹配度 ', `${item.match}%`, 'rec-card__metric--match'),
    metric('距离 ', Number(item.distance).toFixed(3), 'rec-card__metric--distance')
  );

  const reason = el('p', 'rec-card__reason', item.reason);
  const tags = el('div', 'rec-card__tags');
  for (const tag of (Array.isArray(item.tags) ? item.tags : [])) {
    tags.append(el('span', 'rec-tag', tag));
  }

  const play = el('button', 'rec-card__play');
  play.type = 'button';
  play.setAttribute('aria-label', `播放 ${item.title}`);
  play.innerHTML = PLAY_ICON;
  play.append(el('span', 'rec-card__play-text', '播放'));

  card.append(head, match, metrics, reason, tags, play);
  return card;
}

function showRecommendations(point) {
  let results;
  try {
    results = recommend(point, tracks, PICK_COUNT);
  } catch (error) {
    renderError(`推荐计算失败：${error.message}。`);
    return;
  }
  if (!Array.isArray(results) || results.length === 0) {
    renderError('推荐结果为空。');
    return;
  }

  panelRoot.replaceChildren(panelHeader());
  const meta = el('p', 'panel__picked', `你的位置  v ${point.v.toFixed(2)}  ·  e ${point.e.toFixed(2)}`);
  panelRoot.append(meta);
  const list = el('div', 'panel__cards');
  results.forEach((item, index) => list.append(makeCard(item, index)));
  panelRoot.append(list);
  // 记下这一版推荐：点卡片时它就是播放队列，切歌/自动续播都在它内部循环。
  currentResults = results;
  syncPlayingState(); // 重新渲染后把「正在播放」标记贴回对应卡片
}

// 事件委托：桌面点理由句展开/收起全文（不触发播放）；其余区域沿用点卡片播放。
panelRoot?.addEventListener('click', (event) => {
  const card = event.target.closest?.('[data-play-id]');
  if (!card || !panelRoot.contains(card)) return;

  const desktop = typeof window.matchMedia === 'function'
    && window.matchMedia('(min-width: 768px)').matches;
  if (event.target.closest?.('.rec-card__reason') && desktop) {
    card.classList.toggle('is-expanded');
    return;
  }
  if (!player) return;

  const id = card.dataset.playId;
  // 点的是正在播放的那一首：原地暂停/续播，不重新下载、不回到 0 秒。
  if (player.getState().id === id) {
    player.toggle();
    return;
  }
  // 队列 = 当前这 5 首推荐（silent：先不刷标题，避免切歌前闪一下第 1 首的曲名）。
  if (currentResults.length > 0) player.setQueue(currentResults, { silent: true });
  player.playTrack(id);
});

function buildLayout(tracksData) {
  tracks = tracksData;
  renderGuide();

  const map = createMoodMap({
    mount: mapRoot,
    tracks,
    onPick: (point) => showRecommendations(point)
  });
  if (!map) {
    mapRoot.textContent = '情绪地图初始化失败';
    mapRoot.classList.add('is-error');
  }
}

async function load() {
  try {
    const response = await fetch(DATA_URL);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const data = await response.json();
    if (!Array.isArray(data) || data.length === 0) {
      throw new Error('曲目数据为空');
    }

    // 播放器与可视化的挂载方式保持原样（底部常驻，不自动播放）。
    player = createPlayer({ mount: playerRoot, tracks: data });
    player.onPlayState(syncPlayingState); // 播放/暂停/切歌 → 卡片高亮与按钮图标
    createVisualizer({ mount: playerRoot, player });

    // 关于页等没有这两个容器的页面只保留播放器，不报错。
    if (mapRoot && panelRoot) buildLayout(data);
  } catch (error) {
    const message = `数据加载失败：${error.message}`;
    if (mapRoot) {
      mapRoot.textContent = message;
      mapRoot.classList.add('is-error');
    }
    if (panelRoot) renderError(message);
  }
}

load();
