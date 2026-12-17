// 由 js/recommend.js 机械生成：仅去掉每行的 export 关键字并包一层 IIFE。
// 用途：selftest.html 在 file:// 双击模式下无法加载 ES Module，用本文件作为同一份算法的经典脚本镜像。
// 请勿手工修改；改动算法请改 js/recommend.js 后重新生成。selftest.html 在 http 模式下会校验两者一致。
(function () {
// 算法层：纯函数模块。不操作 DOM、不读取全局变量、不发起网络请求、不硬编码任何曲目信息。
// 所有计算只依赖传入参数；相同输入永远得到相同输出。
// 以下常量是模块内的不可变绑定（非全局变量），不依赖任何外部状态。

const LAMBDA = 0.7;            // MMR 相关性权重 λ
const DIVERSITY = 1 - LAMBDA;  // MMR 多样性惩罚权重 1-λ = 0.3
const POOL_SIZE = 12;          // 候选池上限
const V_WEIGHT = 0.5;          // 加权欧氏距离中 valence 的权重
const E_WEIGHT = 0.5;          // 加权欧氏距离中 energy 的权重
const NEAR_THRESHOLD = 0.03;   // 「坐标几乎重合」的阈值
const LOW_MATCH = 60;          // 低于此匹配度改用「相对最接近」措辞

// 理由句禁用词：国籍/语言、发行年代、获奖、乐器编制、评价性形容词、想象性描述。
// 仅用于自检比对，不参与理由句生成；tags 中出现的词属于允许来源（见自检说明）。
const FORBIDDEN_WORDS = Object.freeze([
  '中国', '美国', '日本', '韩国', '英国', '法国', '德国', '华语', '欧美', '日系',
  '国语', '粤语', '英语', '日语', '韩语', '中文', '普通话', '年代', '发行', '专辑',
  '上世纪', '世纪', '年份', '发布', '上市', '首张', '获奖', '得奖', '提名',
  '格莱美', '金曲奖', '冠军', '榜单', '钢琴', '吉他', '鼓', '小提琴', '弦乐',
  '合成器', '贝斯', '编曲', '乐器', '治愈', '宝藏', '封神', '绝美', '惊艳',
  '神作', '经典', '动听', '好听', '温暖', '温柔', '浪漫', '高级', '必听', '安利',
  '最佳', '最适合', '完美', '强烈推荐', '让你想起', '想起', '仿佛', '好像', '像是',
  '令人', '脑海', '画面', '回忆', '宛如'
]);

// 自检用的四个角点。
const CORNER_POINTS = Object.freeze([
  Object.freeze({ v: 0, e: 0 }),
  Object.freeze({ v: 0, e: 1 }),
  Object.freeze({ v: 1, e: 0 }),
  Object.freeze({ v: 1, e: 1 })
]);

// 把 userPoint({v,e}) 或 track({valence,energy}) 统一成 {v,e}。
function toPoint(source) {
  return {
    v: Number(source?.v ?? source?.valence),
    e: Number(source?.e ?? source?.energy)
  };
}

function isValidPoint(point) {
  return Number.isFinite(point.v) && Number.isFinite(point.e);
}

// 象限名由传入坐标划分；恰好 0.5 归入「高」的一侧。理由句里传的是用户坐标。
function quadrantName(v, e) {
  if (v >= 0.5 && e >= 0.5) return '兴奋象限';
  if (v < 0.5 && e >= 0.5) return '焦躁象限';
  if (v >= 0.5 && e < 0.5) return '安宁象限';
  return '低落象限';
}

// 理由句里所有数字统一保留两位小数，不使用「约」「左右」。
function twoDecimals(value) {
  return Number(value).toFixed(2);
}

function cjkLength(text) {
  return (text.match(/[\u4e00-\u9fff]/g) || []).length;
}

/**
 * 加权欧氏距离：sqrt(0.5*(Δv)^2 + 0.5*(Δe)^2)。
 * 两参数都接受 {v,e} 或 {valence,energy}，因此用户点与曲目、曲目与曲目都可比较。
 * 边界①：用户点与某曲完全重合时 d=0；公式是平方和开根，没有任何除法，
 * 不会出现除零，match=100、(1-d)=1 且首轮 MMR 得分 0.7 为理论最大，无需特判。
 * 合法坐标都在 [0,1] 时 d 自然落在 [0,1]；末尾的夹取只用于兜住异常数据。
 * @param {{v?:number,e?:number,valence?:number,energy?:number}} a
 * @param {{v?:number,e?:number,valence?:number,energy?:number}} b
 * @returns {number} 0 到 1 的距离
 */
function weightedDistance(a, b) {
  const p = toPoint(a);
  const q = toPoint(b);
  if (!isValidPoint(p) || !isValidPoint(q)) return 1; // 无效坐标按最远距离处理，保证不抛错
  const dv = p.v - q.v;
  const de = p.e - q.e;
  return Math.min(1, Math.sqrt(V_WEIGHT * dv * dv + E_WEIGHT * de * de));
}

/**
 * 理由句生成：单独导出，按片段组装而非在一个模板字符串里拼接。
 * 信息只取自 ①用户坐标 ②track 的 title/tags/valence/energy ③distance 与 match。
 * 象限名来自用户坐标；所有数字两位小数；tags 非空才追加标签句。
 * d < 0.03 追加「坐标几乎重合。」；match < 60 追加「这是相对最接近的一首。」，
 * 绝不写成「最适合你」。
 * @param {{v:number,e:number}} userPoint
 * @param {object} track
 * @param {number} distance
 * @param {number} match
 * @returns {string} 中文理由句
 */
function buildReasonSentence(userPoint, track, distance, match) {
  const u = toPoint(userPoint);
  const t = toPoint(track);
  const parts = [];

  parts.push(`你现在在【${quadrantName(u.v, u.e)}】（愉悦 ${twoDecimals(u.v)}／能量 ${twoDecimals(u.e)}）。`);
  parts.push(`这首《${track.title}》能量 ${twoDecimals(t.e)}、愉悦 ${twoDecimals(t.v)}，与你的位置相距 ${twoDecimals(distance)}，匹配度 ${twoDecimals(match)}%。`);

  const tags = Array.isArray(track.tags) ? track.tags : [];
  if (tags.length > 0) {
    parts.push(`它的标签是「${tags.join('、')}」。`);
  }
  if (distance < NEAR_THRESHOLD) {
    parts.push('坐标几乎重合。');
  }
  if (match < LOW_MATCH) {
    parts.push('这是相对最接近的一首。');
  }

  return parts.join('');
}

/**
 * 生成单首曲目的数字理由。
 * @param {{v:number,e:number}} userPoint 用户点
 * @param {object} track 原始曲目对象
 * @returns {{distance:number, match:number, reason:string}} 距离、匹配度、中文理由句
 */
function explainMatch(userPoint, track) {
  const distance = weightedDistance(userPoint, track);
  const match = Math.round((1 - distance) * 100);
  const reason = buildReasonSentence(userPoint, track, distance, match);
  return { distance, match, reason };
}

/**
 * 推荐入口：候选池 + MMR 多样性重排，按选出顺序返回 k 首。
 * @param {{v:number,e:number}} userPoint 用户点
 * @param {Array<object>} tracks 曲目数组（来自 data/tracks.json）
 * @param {number} k 需要的曲目数
 * @returns {Array<object>} 每首为原始 track 字段的浅拷贝 + {distance, match, reason}
 */
function recommend(userPoint, tracks, k) {
  const u = toPoint(userPoint);
  // 边界②：tracks 为空或加载失败（undefined/null/非数组）以及用户点无效时，直接返回空数组，不抛错。
  if (!isValidPoint(u) || !Array.isArray(tracks) || tracks.length === 0) return [];

  // 边界③：k 向下取整并夹到 [0, 候选池长度]；k 大于 tracks 长度时最多返回 tracks.length 首，
  // 后续循环也用候选池长度兜底，绝不会输出不存在的条目。
  const poolSize = Math.min(POOL_SIZE, tracks.length);
  const requested = Number.isFinite(k) ? Math.floor(k) : 0;
  const target = Math.min(Math.max(requested, 0), poolSize);

  // 候选池：按 d 升序取前 12（不足 12 首则全取）；平局按原始数组顺序稳定决定。
  const scored = tracks.map((track, index) => ({ track, index, d: weightedDistance(u, track) }));
  scored.sort((a, b) => a.d - b.d || a.index - b.index);
  const pool = scored.slice(0, poolSize);

  const selected = [];
  const output = [];
  const picked = new Set();

  for (let round = 0; round < target; round += 1) {
    let best = -1;
    let bestScore = -Infinity;
    for (let i = 0; i < pool.length; i += 1) {
      if (picked.has(i)) continue;
      // max(1 - d(t, s))，s 遍历已选曲目；首轮 selected 为空，空集 max 定义为 0，
      // 所以第一轮必定选出 d 最小的那首（含上面边界①的 d=0 情形）。
      let maxSimilarity = 0;
      for (const s of selected) {
        maxSimilarity = Math.max(maxSimilarity, 1 - weightedDistance(pool[i].track, s.track));
      }
      const score = LAMBDA * (1 - pool[i].d) - DIVERSITY * maxSimilarity;
      if (score > bestScore) { // 严格大于：得分平局时保留候选池中靠前的一首，结果可复现
        bestScore = score;
        best = i;
      }
    }
    if (best < 0) break;
    picked.add(best);
    selected.push(pool[best]);
    output.push({ ...pool[best].track, ...explainMatch(userPoint, pool[best].track) });
  }

  return output;
}

/**
 * 自检：遍历 tracks × userPoints，检查理由句是否命中禁止词。
 * 违例条数按「句子条数」计（一句命中多个词只记一条），并附带长度与数字统计。
 * tags 属于允许来源②，因此把标签文本从受检文本中剔除；标签内命中的词另计为 tagWordHits。
 * @param {Array<object>} tracks 曲目数组
 * @param {Array<{v:number,e:number}>} userPoints 默认为四个角点
 * @returns {{total:number, violationCount:number, violations:Array, tagWordHits:number, overCjkLimit:number, overCharLimit:number, numberDeficit:number, maxCjkChars:number, maxTotalChars:number}}
 */
function auditReasonSentences(tracks, userPoints = CORNER_POINTS) {
  const list = Array.isArray(tracks) ? tracks : [];
  const points = Array.isArray(userPoints) ? userPoints : [];
  const violations = [];
  let total = 0;
  let overCjkLimit = 0;
  let overCharLimit = 0;
  let numberDeficit = 0;
  let tagWordHits = 0;
  let maxCjkChars = 0;
  let maxTotalChars = 0;

  for (const point of points) {
    for (const track of list) {
      total += 1;
      const { reason } = explainMatch(point, track);
      const tagsText = (Array.isArray(track.tags) ? track.tags : []).join('、');
      const checkedText = tagsText ? reason.replace(tagsText, '') : reason;
      const words = FORBIDDEN_WORDS.filter((word) => checkedText.includes(word));
      if (tagsText && FORBIDDEN_WORDS.some((word) => tagsText.includes(word))) tagWordHits += 1;
      if (words.length > 0) {
        violations.push({ title: track.title, userPoint: { ...point }, words, reason });
      }
      const cjk = cjkLength(reason);
      if (cjk > 60) overCjkLimit += 1;
      if (reason.length > 60) overCharLimit += 1;
      if ((reason.match(/\d+\.\d{2}/g) || []).length < 3) numberDeficit += 1;
      maxCjkChars = Math.max(maxCjkChars, cjk);
      maxTotalChars = Math.max(maxTotalChars, reason.length);
    }
  }

  return {
    total,
    violationCount: violations.length,
    violations,
    tagWordHits,
    overCjkLimit,
    overCharLimit,
    numberDeficit,
    maxCjkChars,
    maxTotalChars
  };
}

/**
 * 秒数格式化为 mm:ss（供界面层显示时间用的通用纯函数）。
 * 四舍五入到最近整秒，负值与非法值按 0 处理，小时以上按分钟累加显示。
 * @param {number} seconds
 * @returns {string}
 */
function formatDuration(seconds) {
  const value = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0;
  const minutes = Math.floor(value / 60);
  const rest = value % 60;
  return `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
}

/**
 * 调试摘要（骨架阶段沿用）。
 * @param {Array<{title:string}>} tracks
 * @returns {{count:number, titles:string[]}}
 */
function getDebugSummary(tracks) {
  return {
    count: tracks.length,
    titles: tracks.map((track) => track.title)
  };
}

globalThis.__EMOTION_RECOMMEND__ = {
  FORBIDDEN_WORDS,
  CORNER_POINTS,
  weightedDistance,
  buildReasonSentence,
  explainMatch,
  recommend,
  auditReasonSentences,
  formatDuration,
  getDebugSummary,
};
})();
