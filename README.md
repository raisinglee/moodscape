# 情绪声场

## 在线演示

**https://emotion-field.app.workbuddy.host/?sharecode=PFDTMQQ7MN&shareId=0dc78a592eb742318bf371c1f063fe3c**

> 在线版由 AI 编程智能体 WorkBuddy 部署，带 24 首演示音频，手机 4G 可直接打开。
> 本仓库只放代码、不放音频，所以本地克隆后需要自备音频（见文末“音频版权说明”）。

## 项目简介

在二维情绪地图上点一个位置，看看这个心情该听什么。

横轴是「愉悦度 valence」(0→1)，纵轴是「能量 energy」(0→1，下低上高)。点击或拖动地图上的用户点后，页面用**加权欧氏距离**算出每首曲目与你坐标的距离，先取距离最近的 12 首作候选池，再用 **MMR 多样性重排**（λ=0.7）挑出 5 首，为每首生成一句带数字的理由，点卡片即可当场播放。

纯静态前端：原生 HTML / CSS / ES Modules / SVG / Web Audio API / Canvas，**无框架、无构建步骤、无第三方库、无 CDN、无后端**。曲目元数据只来自 `data/tracks.json`，音频只来自 `audio/*.mp3`，所有资源路径都是相对路径，放到任意目录或子路径下都能运行；断网也可用。

> **音频版权说明**：本仓库不包含 `audio/` 下的 24 首 mp3（均为商业歌曲，仅用于课程演示）。本地运行请自备音频：按 `data/tracks.json` 里每首的 `src` 字段命名（`t01.mp3` … `t24.mp3`）放入 `audio/` 目录即可，页面会自动读取。没有音频时，页面其余功能（情绪地图、推荐算法、匹配度与理由句、自检页）仍然可用，只是点卡片不会出声。

## ⚠️ 不要直接双击 index.html，必须用本地服务器打开，否则白屏。

`file://` 协议下浏览器会以 CORS 策略拦截 ES Module（`type="module"`）和 `fetch()` 请求，脚本加载不了、曲目数据读不到，页面只会剩下空白容器。必须用下面任一方式通过 `http://` 打开。

## 目录结构

```
情绪声场_源码包/
├── index.html                 首页：情绪地图 + 推荐面板 + 底部播放器容器
├── selftest.html              自检页：10 条断言（数据完整性 + 推荐逻辑），可双击直接运行
├── README.md                  本说明
├── 启动.bat                   Windows 一键启动本地服务器
├── css/
│   └── style.css              全部样式（≥1024 / 768–1023 / ≤767 三档响应式）
├── js/
│   ├── ui.js                  入口模块：取数、布局、推荐渲染、事件委托
│   ├── map.js                 SVG 情绪地图：点选、拖动、键盘微调、十字准线
│   ├── recommend.js           纯函数：加权距离、候选池、MMR、理由句、自检
│   ├── recommend.classic.js   经典脚本镜像（供自检页双击模式使用）
│   ├── player.js              播放器：切歌、Blob 加载、进度、音量、单曲循环
│   └── visualizer.js          Web Audio + Canvas 律动条（对数频段、条数自适应）
├── data/
│   └── tracks.json            24 首曲目元数据（唯一数据源）
└── audio/
    ├── t01.mp3 … t24.mp3      24 首本地音频
```

`index.html` 只引入 `./js/ui.js`，其余模块由它 `import`。算法模块 `recommend.js` 是不碰 DOM 的纯函数。

## 自检页 selftest.html

**双击就能跑，不需要服务器**：页面里内嵌了一份 `data/tracks.json` 的快照，所以 `file://` 模式下读不到 JSON 也不影响；算法用的是 `js/recommend.classic.js`（由 `recommend.js` 机械生成的经典脚本镜像，避开 `file://` 对 ES Module 的拦截）。

页面上是 **10 条断言**：9 条查数据（首数、13 个字段、id 唯一、坐标落在 [0,1]、时长、标签、渐变、src 对应、四象限分布），1 条查推荐逻辑（5 个坐标点 × 返回 5 首 / id 不重复 / match 与距离自洽 / 理由句数字与禁词 / 结果落在最近 12 首候选池）。下面另附 8 条回归用例明细和两个算法文件的一致性比对，都不计入那 10 条。

经本地服务器打开（`启动.bat` 或 `python -m http.server`）时，它会改读真实的 `data/tracks.json`，并额外比对 `recommend.js` 与镜像是否一致。

## 三种打开方式

### 方式一：双击「启动.bat」（Windows，推荐）

脚本会先切到自己所在目录，确认 `index.html` 存在，再依次尝试 `python` / `py` 启动 `http.server 8000`，2 秒后自动打开 `http://localhost:8000/index.html`。按 `Ctrl+C` 或关闭黑窗口即可停止服务。支持中文和带空格的路径，例如 `D:\课程作业\情绪声场\`。

> 兼容性说明：`启动.bat` 的命令骨架是纯 ASCII，中文提示以 UTF-8 文本 Base64 编码保存、由 PowerShell 解码输出。因此无论系统控制台代码页是 936 还是 65001，脚本都能正确执行且中文提示不乱码；缺少 `index.html` 或没装 Python 时会给出中文提示并暂停等待，不会一闪而过。

### 方式二：命令行启动 Python 静态服务器

在源码包根目录打开终端：

```bash
python -m http.server 8000
# Windows 也可以用：py -m http.server 8000
# macOS / Linux 用：python3 -m http.server 8000
```

然后浏览器访问 `http://localhost:8000/index.html`。想换端口把 `8000` 换成别的数字即可。

### 方式三：任意静态服务器 / 静态托管

VS Code 的 Live Server、`npx serve`、Nginx，或直接把整个目录上传到静态网站托管（GitHub Pages、对象存储静态网站等）都可以。因为**所有路径都是相对路径**，放在子目录里也能正常工作，例如 `https://example.com/课程作业/情绪声场/index.html`。

> 如果托管服务器不返回 `Accept-Ranges`（不少平台如此），浏览器会判定音频不可跳转。播放器会自动把 mp3 下载成 Blob URL 再播放，进度条因此仍可拖动；详见「已知限制」。

## 浏览器要求

- 需要支持：ES Modules、`fetch`、SVG、Canvas 2D、Web Audio API（`AnalyserNode`）、`URL.createObjectURL`、`ResizeObserver`、`matchMedia`。
- 推荐 Chrome / Edge 90+、Firefox 88+、Safari 15+（桌面与移动端均可）。
- 浏览器自动播放策略：音频**必须由用户手势触发**（点推荐卡片或播放器按钮），页面不会、也不会尝试自动播放。
- 改过代码后建议硬刷新 `Ctrl+F5`，Chrome 会缓存 ES Module。

## 已知限制

1. **首页必须经 HTTP 打开**：`file://` 双击 `index.html` 会白屏，原因见开头。只有自检页 `selftest.html` 例外——它内嵌了数据快照、也不引用 ES Module，所以双击就能跑。
2. **音频版权**：24 首 mp3 仅用于课程演示，请勿公开分发或商用；`data/tracks.json` 里每首都有 `license` 说明与 `sourceUrl`（Apple Music 官方页面）。
3. **整首下载**：无 Range 支持的服务器上，切歌时会先 `fetch` 整首 mp3（约 6–7 MB，1–2 秒）再转成 Blob URL，加载期间播放器显示「音频加载中…」。若请求失败或超过 8 秒，会回退直连并提示「直连模式：当前环境进度条不可拖动」，此时进度条会被禁用（半透明 + `not-allowed`，不会隐藏）。
4. **律动条需要先有一次真实点击**：Web Audio 音频图在页面首次用户手势（点地图、点推荐卡片、点播放器都算）时创建，所以从卡片直接开播时频谱就能动。只有在完全没有任何点击的情况下打开页面，频谱才是静默的全 1px。
5. **元数据偏差**：官方页面没有 BPM，24 首的 `bpm` 均为 `null`；其中 11 首标注时长与实际音频相差超过 10 秒（含现场版），播放器以文件真实时长为准。
6. **推荐结果**：MMR 用的是软惩罚（λ=0.7），数据中仍有 4 组曲对距离 <0.05，可能同时出现在结果里；同一坐标连点两次结果顺序完全一致。
7. **响应式**：≥1024px 两栏（左栏 sticky），768–1023px 单列堆叠，≤767px 手机单列。桌面端会隐藏地图内部的坐标读数条，只保留面板顶部的位置信息。
