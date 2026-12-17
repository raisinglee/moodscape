// 界面层：播放器的音频可视化。
// 只读 player 暴露的 AnalyserNode 与当前曲目；颜色来自 tracks.json 的 coverGradient 字段。
// 音频图（含 MediaElementSource）由 player.js 的模块级单例创建，本文件不碰音频节点创建。

const NEUTRAL = ['#8891aa', '#c3c8d6']; // 数据缺字段时的通用中性色，不是曲目信息
const VISUALIZERS = new WeakSet(); // 每个可视化区域只启动一个 rAF 循环

/**
 * 创建可视化并启动绘制。
 * @param {{mount:HTMLElement, player:object}} options
 * @returns {{start:Function, stop:Function, getState:Function}|null} 不支持时返回 null 且隐藏区域
 */
export function createVisualizer({ mount, player } = {}) {
  const box = mount && mount.querySelector('[data-role="visual"]');
  const canvas = mount && mount.querySelector('[data-role="canvas"]');
  if (!box || !canvas || !player) return null;

  // 兼容：不支持 AudioContext 的浏览器隐藏整个可视化区域，不创建任何音频节点。
  const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
  const ctx = canvas.getContext && canvas.getContext('2d');
  if (!AC || !ctx) {
    box.hidden = true;
    return null;
  }
  if (VISUALIZERS.has(box)) return null;
  VISUALIZERS.add(box);
  box.hidden = false;

  const off = document.createElement('canvas');
  const offCtx = off.getContext('2d');
  let analyser = null;
  let freqData = null;
  let colors = NEUTRAL;
  let gradient = null;
  let W = 0;
  let H = 0;
  let dpr = 1;
  let rafId = null;
  let barCountNow = 48; // 当前条数，由 resize() 在 W 变化后重算；getState() 读它

  // 条数随画布宽度自适应：约每 16px 一根，钳制在 24–72 根。
  function barCount() { return Math.max(24, Math.min(72, Math.round(W / 16))); }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    W = Math.max(1, Math.round(rect.width));
    H = Math.max(1, Math.round(rect.height));
    barCountNow = barCount(); // W 变化后立刻重算条数，后续绘制用的就是当前值
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    off.width = canvas.width;
    off.height = canvas.height;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    offCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    gradient = null;
  }

  function applyTrack(track) {
    const value = track && track.coverGradient;
    colors = Array.isArray(value) && value.length >= 2 ? [value[0], value[1]] : NEUTRAL;
    gradient = null;
  }

  function barGradient() {
    if (!gradient) {
      gradient = offCtx.createLinearGradient(0, 0, W, 0);
      gradient.addColorStop(0, colors[0]);
      gradient.addColorStop(1, colors[1]);
    }
    return gradient;
  }

  // 对数频段映射：60 Hz – 8 kHz。线性摊到 Nyquist 会让右半段落在 8–24 kHz 的空能量区，
  // 所以按对数取频点，再对越靠右的条做递增增益补偿。sampleRate 来自 analyser.context。
  // 先算出每根的「驱动值」peak × 补偿增益，再统一做帧内对比拉伸：高潮段全频段能量普涨时，
  // 驱动值会一起挤在 200–255，线性映射后整排齐平；z-score 拉伸把彼此的差异放大，
  // 响度门控让安静段整体回落、静默段不放大噪声。
  function barsFrom(data, sampleRate) {
    const bins = data.length;
    const binHz = (sampleRate / 2) / bins;
    const F_MIN = 60, F_MAX = 8000;
    const count = barCount();
    const out = new Array(count).fill(0);
    const drive = new Array(count).fill(0);
    let prev = 0;
    for (let i = 0; i < count; i += 1) {
      const f = F_MIN * Math.pow(F_MAX / F_MIN, i / Math.max(1, count - 1));
      let bin = Math.min(bins - 1, Math.round(f / binHz));
      if (bin <= prev) bin = prev + 1;
      let peak = 0;
      for (let j = prev; j <= Math.min(bin, bins - 1); j += 1) peak = Math.max(peak, data[j]);
      prev = Math.min(bin, bins - 1);
      // 高频补偿：越靠右增益越大，保证右端也能看见跳动
      const gain = 1 + 1.2 * (i / Math.max(1, count - 1));
      drive[i] = peak * gain;
    }

    let mean = 0;
    let hi = 0;
    for (const x of drive) {
      mean += x;
      if (x > hi) hi = x;
    }
    mean /= count;
    let variance = 0;
    for (const x of drive) variance += (x - mean) ** 2;
    const sd = Math.sqrt(variance / count);
    const amp = Math.min(1, mean / 170) * Math.min(1, hi / 60);
    const den = Math.max(18, 2.2 * sd);
    for (let i = 0; i < count; i += 1) {
      const rel = Math.min(1, Math.max(0, 0.5 + (drive[i] - mean) / (2 * den)));
      out[i] = Math.min(255, 255 * amp * (0.32 + 0.68 * rel));
    }
    return out;
  }

  function draw() {
    ctx.clearRect(0, 0, W, H);
    offCtx.clearRect(0, 0, W, H);
    let values;
    if (analyser && freqData) {
      analyser.getByteFrequencyData(freqData);
      values = barsFrom(freqData, analyser.context.sampleRate);
    } else {
      values = new Array(barCount()).fill(0);
    }
    const count = values.length; // 绘制循环严格使用当前条数
    const baseline = Math.round(H * 0.66);
    const step = W / count;
    const barW = Math.max(1, step * 0.62);
    const fill = barGradient();

    // 主图形画在离屏 canvas 上，便于原样翻转出倒影。
    offCtx.fillStyle = fill;
    for (let i = 0; i < count; i += 1) {
      const h = Math.max(1, (values[i] / 255) * (baseline - 4));
      offCtx.fillRect(i * step + (step - barW) / 2, baseline - h, barW, h);
    }
    ctx.drawImage(off, 0, 0, off.width, off.height, 0, 0, W, H);

    // 底部模糊倒影：上下翻转 + 轻微模糊 + 低透明度，再叠一层渐隐。
    ctx.save();
    ctx.globalAlpha = 0.22;
    if ('filter' in ctx) ctx.filter = 'blur(3px)';
    ctx.translate(0, baseline * 2);
    ctx.scale(1, -1);
    ctx.drawImage(off, 0, 0, off.width, off.height, 0, 0, W, H);
    ctx.restore();

    const fade = ctx.createLinearGradient(0, baseline, 0, H);
    fade.addColorStop(0, 'rgba(255,255,255,0)');
    fade.addColorStop(1, 'rgba(255,255,255,1)');
    ctx.fillStyle = fade;
    ctx.fillRect(0, baseline, W, H - baseline);
  }

  // requestAnimationFrame 驱动；document.hidden 为 true 时取消 rAF，恢复时重启。
  function frame() {
    rafId = null;
    if (document.hidden) return;
    draw();
    rafId = requestAnimationFrame(frame);
  }
  function start() {
    if (rafId === null && !document.hidden) rafId = requestAnimationFrame(frame);
  }
  function stop() {
    if (rafId !== null) cancelAnimationFrame(rafId);
    rafId = null;
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else start();
  });
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(resize).observe(canvas);
  else window.addEventListener('resize', resize);

  analyser = player.getAudioGraph() ? player.getAudioGraph().analyser : null;
  if (analyser) freqData = new Uint8Array(analyser.frequencyBinCount);
  player.onGraphReady((graph) => {
    analyser = graph.analyser;
    freqData = new Uint8Array(analyser.frequencyBinCount);
  });
  applyTrack(player.getCurrentTrack());
  player.onTrackChange(applyTrack);

  resize();
  start();
  return {
    start,
    stop,
    getState: () => ({ bars: barCountNow, colors: colors.slice(), hidden: box.hidden, drawing: rafId !== null })
  };
}
