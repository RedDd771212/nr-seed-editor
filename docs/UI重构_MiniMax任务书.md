# NR 地图种子编辑器 · 前端重写任务书

> 目标读者：MiniMax（负责重写前端 UI 的 AI Agent）
> 版本：v1.0 · 2026-12-05
> 配套：后端 `app/server_v3.py` 冻结不改；本任务只重写前端三件套。

---

## 0. 一句话任务

把一个能用的、朴素的三栏网页界面，重写成**精致、现代、像正经桌面软件**的暗色界面。功能完全等价，接口完全沿用，交付 `index.html` / `style.css` / `app.js` 三个文件。

**这不是"美化皮肤"**：允许重新设计信息层级、控件样式、空状态、弹窗，但每一条交互能力必须保留（见第 9 节验收标准）。

---

## 1. 产品背景

《黑夜君临》（Nightreign）的地图种子编辑器。用户在本地编辑游戏 `regulation.bin` 里的地图种子 param：

- 左侧是一棵「种子组（set）→ 种子（pattern/pid）」的树；
- 中间是手绘地形底图，上面有建筑位小圈和种子地点大圈，可以点圈加地点；
- 右侧是选中 set / 种子的参数详情，可以改权重、缩圈、夜晚 BOSS、事件行（只读）。

用户是硬核玩家 / mod 作者，不是设计师。他们关心的是**信息密度、操作效率、不出错**。界面必须能在一屏里同时看到树、地图、详情，不要做成需要来回翻页的"卡片式 App"。

---

## 2. 硬约束（全部必须遵守，违反即返工）

1. **技术栈**：纯原生 `HTML + CSS + JavaScript (ES2020+)`。
   - **禁止** React / Vue / Svelte / Angular / jQuery / Tailwind / Bootstrap / 任何 UI 库。
   - **禁止** npm、webpack、vite、TypeScript、Sass、任何构建步骤。
   - **禁止** 引用任何 CDN / 外部网络资源（程序离线运行，断网必须可用）。
   - 图标只能用项目本地 `assets/icon/` 下的 png（通过 `/pin/<id>.png` 访问），或内联 SVG。
2. **交付目录**：`app/web4/`（新建），三个文件：`index.html`、`style.css`、`app.js`。
   - 不要动 `app/web3/`（现有可用版本，作为对照），也不要动后端。
3. **接口冻结**：只能调用第 4 节列出的接口，路径、方法、请求体、返回字段**一个都不许改**。你可以在前端包一层 `api()`，但底层请求必须原样。
4. **布局**：三栏固定结构（左树 / 中地图 / 右详情），顶栏一条。最小可用尺寸 1024×700，默认设计尺寸 1440×900。**不要改成上下堆叠或 Tab 切换**。
5. **地图必须实时可用**：点建筑位 → 底部弹建筑候选条 → 点候选加地点；点地点 → 高亮；双击地点 → 换建筑；1 缩/2 缩位置标记；悬停预演。这些一个都不能少。
6. **中文界面**，字体 `"Microsoft YaHei", "Segoe UI", sans-serif`。
7. **性能**：打开一个约 3000 个种子的 bin，树渲染和地图重绘不能卡死（现有实现是直接 DOM + Canvas，够用；不要引入会明显变慢的方案）。
8. **不得静默失败**：所有请求失败必须给用户可见提示（现有是右下角 toast）。

---

## 3. 交付物

```
app/web4/
  index.html   单页结构
  style.css    全部样式
  app.js       全部逻辑
```

自测通过后，直接覆盖到 `app/web3/` 由后端加载也可以——但**先交 web4**，由项目负责人验收后再切换。不要在交付时删除或修改后端任何文件。

---

## 4. 后端接口契约（冻结）

所有接口返回 JSON（除 `/api3/map.png` 和 `/pin/*.png` 是图片）。基地址就是窗口当前地址（同源），直接 `fetch('/api3/...')`。

### 4.1 GET

| 路径 | 参数 | 返回 |
|---|---|---|
| `/api3/tree` | 无 | 全量状态树，见第 5 节。**这是最重要的接口** |
| `/api3/map.png` | 无 | PNG 图片：当前选中种子（或空）的地形背景 + 地点图标。**不包含圆圈**，圆圈由前端画 |
| `/api3/attach` | `?id=<attachId>` | `{ok, candidate:{tiles:[tile...], names:{tile:名称}, tileInfo:[{tile, icon, attrIcon, attrName, realName, define, ...}]}}` |
| `/api3/names` | 无 | `{ok, tiles:{tile:{en,cn,variants}}, bosses:{bossId:{en,cn}}, variants:{tile:[{v,name}]}}` |
| `/api3/random` | 无 | `{ok, pool:{calibrated:[attachId], uncalibrated:[attachId], playarea:[id], night:[bossId], night1:[...], night2:[...], tiles:[{id,name,variants:[{v,name}]}]}, sel:{attach:[], playarea:[], night:[], tiles:{}, variants:{}, lock_jail:bool}}` |
| `/api3/randomlog` | 无 | `{ok, path, count}` 或 `{ok:false,error}` |
| `/api3/cell` | `?gx=<int>&gz=<int>` | `{ok, ...cell_candidates}`（开发者用，可不在 UI 暴露） |
| `/api3/raw` | `?attach=<int>&tile=<int>` | `{ok, fields:[...]}`（开发者用，可不在 UI 暴露） |
| `/pin/<iconId>.png` | — | 地图 pin 图标 |

### 4.2 POST（`Content-Type: application/json`）

| 路径 | 请求体 | 返回 |
|---|---|---|
| `/api3/open` | `{path:"regulation.bin 或文件夹"}` | 成功返回 tree；文件夹含多个 bin 时返回 `{ok:false, needChoose:true, bins:[...]}` |
| `/api3/select` | `{set?:int|null, pid?:int|null}` | 返回 tree（选择变了，rev 也会变） |
| `/api3/random` | `{attach:[], playarea:[], night:[], tiles:{tile:weight}, variants:{tile:{v:weight}}, lock_jail:bool}` | `{ok, count}` |
| `/api3/names` | `{tiles:{tile:{en,cn}}, bosses?:{id:{en,cn}}}` | `{ok, count, bossCount}` |
| `/api3/layer` | `{layer:"surface"\|"under"}` | 返回 tree |
| `/api3/plan` | `{op:"<操作名>", args:{...}}` | `{ok, plan, errors, warnings}`（预演，不落盘） |
| `/api3/apply` | `{op:"<操作名>", args:{...}}` | `{ok, error, checks, changes, warnings, plan, tree?(随机批量时带)}` |
| `/api3/save` | `{target?:string}` | `{ok, error, checks, backup, target}` |
| `/api3/rollback` | `{n:int}` | `{ok, error, tree}` |

### 4.3 操作 op 与 args（`/api3/plan` 和 `/api3/apply` 共用）

| op | args | 说明 |
|---|---|---|
| `create_set` | `{boss:int, rare:int, fields?:{}, copy_pools?:bool}` | 新建种子组，追加到表尾 |
| `insert_pattern` | `{set:int, source?:pid, night?:[a,b], keep_pools?:bool}` | 在 set 里克隆一个种子 |
| `delete_pattern` | `{pid:int}` | 删种子 |
| `random_pattern` | `{set:int}` | 按随机表随机生成一个种子 |
| `random_batch` | `{set:int, count:int(1~50)}` | 一次生成 N 个（走 apply，返回 `tree`） |
| `delete_set` | `{sid:int}` | 删整个 set |
| `set_fields` | `{sid:int, fields:{...}}` | 改 set 级字段（weight / chaosMatchWeight 等） |
| `change_combo` | `{sid:int, boss:int, rare:int, recopy?:bool}` | 改 set 的夜王/地图组合 |
| `recompute_pools` | `{sid:int}` | 按现有种子重算池子字段 |
| `spot_add` | `{pid:int, attachId:int, tile:int, variationId?:int}` | 给种子加一个地点 |
| `spot_remove` | `{pid:int, row:int}` | 删地点行 |
| `spot_field` | `{pid:int, row:int, field:string, value:any}` | 改地点某字段 |
| `spot_tile` | `{pid:int, row:int, tile:int, variationId?:int}` | 换地点的建筑 |
| `playarea` | `{pid:int, fields:{playArea1?, playArea2?, ...}}` | 改 1缩/2缩 |

**约定**：`apply` 成功后前端应刷新整个 tree（或随机批量时用返回的 tree），不要自己猜状态。

---

## 5. `/api3/tree` 数据结构

```js
{
  ok: true,
  bin: "E:\\Games\\...\\regulation.bin",
  maps:   [{ id: "limveld", name: "宁姆韦德" }, ...],           // 地形档案
  bosses: [{ id: 1, name: "夜之王" }, ...],                     // 只有 id<=9 的主夜王
  rares:  [{ id: 0, name: "无" }, ...],                         // 特殊地形
  sets: [{
    sid: 102,
    name: "[Custom] 新夜王",
    boss: 1,                // 夜王 id，可能 null
    rare: 0,                // 特殊地形 id，可能 null
    rareName: "无",
    bossName: "夜之王",
    count: 12,              // 实际种子数
    declared: 12,           // param 声明的数量
    weight: 100,
    chaosW: 50,             // chaosMatchWeight
    range: [102000, 102999],// 这个 set 的 pid 区间
    status: "custom" | "official",   // name 以 "[Custom]" 开头 = custom
    patterns: [{ pid: 102000, spots: 6, night: [47, 0] }],
  }],
  selSet: 102,
  selPid: 102000,
  dirty: false,             // 有未保存改动
  rev: 17,                  // 每次状态变化 +1，可用于强制刷新
  history: [{ n: 1, ts: "2026-12-05 14:00:00", ... }],
  work: "E:\\...\\work\\edit\\...",   // 会话工作副本目录
  lastSave: { ts, target, backup } | null,
  map: { ox: 10504.44, oz: 10491.71, tile: 256, center: 128 },
  terrain: "limveld",
  layer: "surface" | "under",
  layers: ["surface"] | ["surface", "under"],   // 当前地形支持哪些层
  groups: { "42009": "城", ... },               // attachId → 分类（可能为空对象）
  nightBosses: [{ id: 4700, modifier: 0, name: "..." }],  // 夜晚 BOSS 候选（36 个）
  anchors: [{
    attachId: 42009,
    world: [x, z],          // 世界坐标
    type: "blue" | "green" | "white",   // 小圈颜色
    layer: "surface" | "under",         // 可能没有
  }],
  playareas: [{ id: 1234, name: "1缩 名称", grid: [gx, gz], pos: [px, pz] }],
  pidInfo: {                // 只有选中 pid 时才存在
    pid: 102000,
    set: 102,
    spots: [{ row: 12345, attachId: 42009, tile: 1001, variationId: 0, mapIndex: 0 }],
    spotView: [{
      attachId, tile, tileName, icon, attrIcon, attrName, variantName,
      realName, name, attachName,
      world: [x, z] | null,
      px, py,               // 画布坐标（服务器按底图算好的兜底）
      row, mapIndex, variationId,
    }],
    playarea: {
      playArea1: 1234, playArea2: 5678,          // 1缩 / 2缩 的 playArea id
      bossId1: 4700, bossModifier1: 0,           // 1夜 BOSS
      bossId2: 4710, bossModifier2: 0,           // 2夜 BOSS
      ...                                        // 还有该 param 行的其它字段
    } | null,
    flags: [{ row, eventFlag, modifier, modifierSet, name }],
    night: [47, 0],
    combo: [1, 0] | null,
  }
}
```

**注意**：
- `anchors` 的 `world` 是**世界坐标**，画布坐标要自己换算：`x = world[0] - map.ox`，`y = map.oz - world[1]`。
- `spotView` 里的 `px/py` 是服务器算好的兜底坐标；如果 `world` 存在，**优先用 world 换算**（现有逻辑：先找同等/孪生 attachId 的 anchor，用 anchor 的坐标；否则用 world；再否则用 px/py）。
- `pidInfo.spotView` 和 `pidInfo.spots` 一一对应（同一个下标），`row` 用来做删除/改字段。
- `history` 最新的在末尾；撤销按钮调 `rollback {n: history.length - 1}`（详细见 6.4）。

---

## 6. 界面结构与交互规格

### 6.1 全局布局

```
┌──────────────────────────────────────────────────────────────┐
│ 顶栏：logo · bin 路径 · [打开] · [保存] · [名称表] · 状态文字    │
├──────────────┬──────────────────────────────┬────────────────┤
│ 左栏 300px    │ 中栏（自适应）                │ 右栏 360px      │
│ 夜王筛选      │ 图层切换条（有下层时才显示）   │ 详情面板        │
│ ＋新建 set    │ 地图 Canvas                  │                │
│ set 树        │ 底部：提示条 / 建筑候选条      │                │
│ ↶ 撤销        │                              │                │
└──────────────┴──────────────────────────────┴────────────────┘
右下角：toast 提示
```

- 左栏固定 300px，右栏固定 360px，中栏 flex:1。
- 三栏各自滚动，整页不滚动（`html,body{height:100%;overflow:hidden}`）。
- 弹窗（名称表 / 随机表）覆盖全屏，半透明黑遮罩 + 居中面板。

### 6.2 顶栏

- 左侧 logo 文字（可改成图标 +「NR 种子」）。
- bin 路径输入框 + 「打开」按钮：点击发 `POST /api3/open {path}`。
  - 返回 `needChoose` 时，弹出一个选择列表（bins 数组），选中后再次 open 具体文件。
  - 成功后刷新 tree，并 toast「已打开」。
- 「保存」按钮：`POST /api3/save {}`。成功后 toast「已保存」，显示 backup 路径；失败展示 error 和 checks。
- 「名称表」按钮：打开名称表弹窗。
- 状态文字：显示当前 `bin` 文件名、当前选中 `set · pid`、`dirty` 时显示「● 未保存」。
- 保存按钮在无 bin 或 `!dirty` 时置灰/可点但提示（现有是无 bin 禁用；dirty=false 时仍可点，幂等）。

### 6.3 左栏 · Set 面板

**顶部**：
- 下拉「全部夜王 / 某夜王」：按 `set.boss` 过滤树。选项来自 `bosses`。
- 「＋ 新建 set」按钮：打开新建表单（见 6.3.1）。

**树**：
- 每个 set 一行：`sid`（右对齐灰字）· 名称/夜王+地形 · 种子数 `count/declared` · 自定义徽章 · 权重提示。
- 选中 set 行高亮（边框 + 背景）。
- set 行下方展开该 set 的 pattern 胶囊列表：每个胶囊 `pid`，点击选中该 pid；当前选中 pid 高亮。
- 空白/未打开 bin 时显示空状态「先打开 bin」。

**底部**：
- 「↶ 撤销一步」：`POST /api3/rollback {n: history[history.length-1].n}`（`n` 是历史记录里的序号，后端按它回退到该步之前）。撤销后刷新 tree。
- 旁边显示 `已操作 N 步`（`history.length`）或 `还没改过`。

#### 6.3.1 新建 set 表单

字段：
- 夜王（下拉，`bosses`）
- 地图类型 / 特殊地形（下拉，`rares`）
- 名称（可选，默认自动生成 `[Custom] ...`）
- 是否照抄官方池子（checkbox，`copy_pools`）

提交：`POST /api3/plan {op:'create_set', args}` → 展示预览摘要（plan 字符串 / warnings / errors）→ 用户点「确认」再 `apply`。**不要跳过 plan 直接 apply**（有些操作有破坏性，plan 是安全检查）。

### 6.4 中栏 · 地图

**结构**：
- 顶部图层条：仅当 `layers` 含 `under` 时显示「上层 L0 / 下层 B1」切换，`POST /api3/layer`。
- 地图区：正方形，随容器缩放（`min(宽,高) - 边距`）。用两个叠放的 Canvas：
  - 底层 `map`：画 `/api3/map.png`（背景 + 地点图标）
  - 上层 `hl`：画圆圈、缩圈标记、悬停高亮（`pointer-events:none`）
- Canvas 逻辑尺寸 1536×1536（等于底图像素）。
- 底部提示条：操作引导文字。
- 底部建筑候选条（原 `#picker`）：点建筑位后出现，横向排列 56×56 的图标格，点一下 `spot_add`。

**交互**（必须逐条实现）：
1. **缩放/适配**：地图始终适配容器（不要求用户手动缩放），窗口 resize 时重算。
2. **点空建筑位（小圈）**：选中该 anchor（高亮），调 `GET /api3/attach?id=<attachId>`，底部弹出候选条（图标 + 名称，无名称显示 tile 号）。点击候选 → `apply spot_add`。
3. **点地点（大圈）**：高亮该 spot，右侧地点表对应行滚动到可见并高亮；不弹候选条。
4. **双击地点**：弹出建筑候选条，用于换这个地点的建筑（`spot_tile`）。
5. **悬停**：鼠标移到圈上变 pointer，圈高亮；移开恢复。
6. **命中判定**：按圆心最近；同一个圆心时优先大圈（地点），容差 1.5px。
7. **1缩/2缩标记**：在 `pidInfo.playarea` 的 `playArea1` / `playArea2` 对应 playareas 坐标画直径 34px 的圆，内部写「1」「2」；1 橙色、2 蓝色。下拉悬停某个候选时，用虚线预览该候选位置。
8. **换缩圈**：右栏「缩圈」tab 里的两个下拉，选中即 `apply playarea`。
9. **图层**：切换后地图背景换成 `bgUnder`，只显示对应层的 anchors/spots（后端已按 layer 过滤，前端只管重画）。

**地图坐标换算**（写死，别自己发明）：
```js
const OX = T.map.ox, OZ = T.map.oz;
const px = world[0] - OX;
const py = OZ - world[1];
// 缩圈点世界坐标：
const wx = grid[0]*256 + 128 + pos[0];
const wz = grid[1]*256 + 128 + pos[1];
```

**大圈认亲顺序**（现有逻辑，必须保留）：对每个 spot，依次尝试 `attachId`、`-1000`、`-2000`、`-3000`、`+1000`、`+2000` 去 anchors 里找；找不到再用 world 坐标距离 <14 匹配；都没有才用 `px/py`。找到 anchor 后，大圈坐标 = anchor 的坐标，颜色 = anchor 的颜色。

**圆圈尺寸**：小圈 r=7（锚点），大圈 r=38（地点）。同位置有地点时只显示一个圈（大圈优先）。

### 6.5 右栏 · 详情面板（统一板块 + 顶部 Tab）

右栏是**一个统一面板**，不要再拆成多张独立卡片。内容自上而下：

1. **Set 概览条**（紧凑，1~2 行）：set 名（可编辑）、`sid`、pid 区间、夜王/地形组合下拉（`change_combo`）。下面一行放参数：`count/declared`、`weight`、`chaosMatchWeight` 两个数字输入 + 「保存这两个值」（`set_fields`）。
2. **种子列表**：每行 = `pid`、地点数、夜王名。点击选中。固定高度滚动区（约右栏 30%），选中行高亮。
3. **详情 Tab 条**：**只有选中 pid 后才出现**，顶部一排 4 个 tab：
   `[地点] [缩圈] [夜王] [Flag]`
   - tab 上带数量徽标（如 `地点 6`、`Flag 3`）。
   - 切换 tab 只切内容区，不重新请求数据。
   - 默认选「地点」。

**各 Tab 内容：**

- **地点**：紧凑表格，列 = 图标、tile（可点开选择）、属性名、变体（数字输入，回车 `spot_field variationId`）、世界坐标；行点击高亮并联动地图；每行「删除」按钮。表头 `position:sticky`。
- **缩圈**：`1缩` / `2缩` 两个下拉（选项来自 `tree.playareas`），悬停地图虚线预览，选中即 `apply playarea {fields:{playArea1}}` 或 `{playArea2}`；下方一行显示当前缩圈点的地图坐标。
- **夜王**：`1夜` / `2夜` 两个槽。每槽 = 下拉（`nightBosses`，选中自动带出 `modifier`）+ 手输 bossId 输入框 + modifier 输入框 + 「应用」按钮。应用 = `apply playarea {pid, fields:{bossId1,bossModifier1}}` 或 `{bossId2,bossModifier2}`。
- **Flag**：只读表格，列 = `eventFlag`、`modifier`、`modifierSet`、`name`。不可编辑。空表显示「这个种子没有 flag 行」。

**未选中 pid 时**：Tab 条隐藏，内容区显示「在种子列表里点一个种子」。

**操作按钮**（放在概览条右侧或种子列表底部，别铺满）：`插入种子`（克隆源 pid + 夜王）、`随机生成一个`、`批量随机 N 个`、`删整个 set`、`重算池子`。

> 注意：右栏是**信息密度最高**的地方，不要做成大卡片。用紧凑表格 + 小标签，字号 12~13px。

### 6.6 名称表弹窗

- 两个 Tab：建筑 / 夜晚 BOSS。
- 建筑表：列 = tile、英文名、中文名（可编辑）、属性变体（只读展示）。
- BOSS 表：列 = bossId、modifier、名字。
- 顶部搜索框（按 id / 名称过滤）。
- 「保存」：`POST /api3/names {tiles, bosses}`，成功 toast「已保存，共 N 条」。
- 弹窗可关闭（Esc / 遮罩点击 / 关闭按钮）。

### 6.7 随机表弹窗

- 两个页签：表1 点位/建筑、表2 夜王/缩圈。
- 表1：点位列表（勾选参与随机，分「已校准/未校准」）、建筑权重表（0 = 不参与）。
- 表2：夜晚 BOSS 勾选、缩圈勾选、监牢去重 checkbox。
- 「保存」：`POST /api3/random`，成功刷新。
- 底部「导出随机日志」链接：`GET /api3/randomlog`，成功后 toast 路径。
- 入口：左栏或右栏一个「随机表」按钮（现有 v3 里是隐式的，新版请给显式入口）。

### 6.8 状态与提示

- **toast**：右下角，2.5 秒消失；错误红色、成功绿色、普通灰色。同时最多 3 条，旧的先走。
- **加载中**：打开 bin / 保存 / 大量随机时，按钮禁用 + 转圈或文字「处理中…」。
- **未保存指示**：`dirty` 时顶栏显示圆点 + 状态文字变色。
- **危险操作二次确认**：删 set / 删种子 / 保存覆盖，弹确认框（原生 `confirm` 可以，但更建议自绘确认弹窗）。

---

## 7. 视觉规范

**气质**：暗色、冷峻、有金属感，参考 FromSoftware 游戏 UI 和现代编辑器（VS Code / JetBrains 暗色）。

**颜色**（可微调，但必须保持对比度）：
```css
--bg:       #121418;   /* 页面底 */
--panel:    #1a1d23;   /* 面板 */
--panel-2:  #20242b;   /* 输入/按钮底 */
--line:     #2c323b;   /* 分割线 */
--text:     #dce2ea;
--muted:    #8a94a3;
--accent:   #d8b45a;   /* 主强调：暗金（FS 味） */
--accent-2: #4da3ff;   /* 次强调：冷蓝 */
--ok:       #3fbf7f;
--warn:     #e0a33c;
--err:      #e2555b;
```
> 现有版本 accent 是蓝色，新版建议主色用**暗金**，蓝色只用于次级状态，这样更像游戏工具而不是普通网页。

**排版**：
- 基准字号 13px，行高 1.5。
- 标题 15/16px 600 字重。
- 表格行高 28~30px，单元格左右 padding 6~8px。
- 数字用等宽字体 `Consolas, "Cascadia Mono", monospace`。

**控件**：
- 按钮：高 30px，圆角 6px，hover 边框变 accent，active 轻微下沉。
- 输入框：高 30px，深色底，focus 时边框 accent + 1px 外发光。
- 下拉：原生 `<select>` 允许，但要统一高度、深色配色；或自绘。
- 滚动条：宽 8px，thumb `#333a44`，hover 变亮。
- 圆角统一 6px（卡片/弹窗 10px）。

**留白**：面板 padding 10~12px；区块间距 12px；不要塞满。

**图标**：优先复用 `/pin/<id>.png`；界面按钮图标用内联 SVG（16px，stroke 1.5）。

**动效**：只做轻量过渡（背景/边框 120ms），不要弹跳、不要大面积动画。

---

## 8. 空状态与异常

- 未打开 bin：地图区显示「打开 regulation.bin 开始」，左栏空状态，右栏提示。
- 打开失败：toast 错误 + 顶栏路径输入框标红。
- 地图图片加载失败：显示占位棋盘格 + 文字「地图素材缺失，运行检查环境.bat」。
- 保存失败：右栏或弹窗展示 `checks` 逐项结果（通过/失败），不要只 toast 一句。

---

## 9. 验收标准（逐条自测，交付时附勾选清单）

**基础**
- [ ] 打开 bin 后，左栏出现 set 树，中栏出现地图，右栏空状态。
- [ ] 点 set 行选中并展开 pid 胶囊；点 pid 胶囊选中，右栏出现详情。
- [ ] 右栏是**统一面板**：选中 pid 后顶部出现「地点 / 缩圈 / 夜王 / Flag」4 个 tab，切换内容正确、徽标数量对；未选 pid 时 tab 隐藏。
- [ ] 顶栏状态文字随选择变化；`dirty` 时显示未保存。
- [ ] 保存成功后 toast 显示备份路径；再次打开 bin，改动仍在。

**地图**
- [ ] 小圈按 type 上色（蓝/绿/白），大圈颜色跟随所在建筑位。
- [ ] 点小圈 → 底部候选条 → 点候选 → 地点出现（大圈 + 右栏地点表新增行）。
- [ ] 点大圈 → 高亮 + 右栏对应行滚动可见并高亮。
- [ ] 双击大圈 → 候选条 → 选一个 → 地点建筑变化，地图圈位置同步。
- [ ] 悬停圈变 pointer 并高亮，移开恢复。
- [ ] 1缩/2缩标记位置正确，下拉悬停出现虚线预览。
- [ ] 切换上/下层后地图背景和圈都更新。

**编辑**
- [ ] 新建 set：填夜王 + 地形 → 预览 → 确认 → 树尾出现新 set，pid 接续。
- [ ] 插入种子：克隆指定源 → 新 pid 出现，编号连续。
- [ ] 删种子 / 删 set：二次确认后生效，树刷新。
- [ ] 改 weight / chaosW：保存后树里的值更新。
- [ ] 改地点变体：回车后生效，地点表显示新变体名。
- [ ] 撤销一步：回到上一步状态，树和地图都刷新。
- [ ] 批量随机 N：进度可见，完成后选中最后一张。

**弹窗**
- [ ] 名称表：搜索过滤、修改中文名、保存后再开仍在。
- [ ] 随机表：勾选/权重保存后重开仍在。
- [ ] Esc / 遮罩关闭弹窗。

**视觉**
- [ ] 1440×900 下三栏信息完整，无横向滚动条。
- [ ] 1024×700 下不崩布局，右栏可滚动。
- [ ] 所有按钮 hover / disabled 状态可见。
- [ ] 无外部网络请求（DevTools Network 里只有本地地址）。

---

## 10. 禁止事项（会直接打回）

1. 引入任何框架、构建工具、CDN。
2. 修改后端文件或接口契约。
3. 把三栏**整体**改成 Tab / 抽屉 / 移动端布局（右栏**内部**的「地点/缩圈/夜王/Flag」切换是允许且必须的）。
4. 删掉任何一个验收项里的交互（尤其地图点击、双击、撤销、plan 预览）。
5. 用 `alert()` 做主要交互（确认框可以用，但建议自绘）。
6. 硬编码本机绝对路径。
7. 在 JS 里用 `eval` / `innerHTML` 拼接用户输入（名称表等）——必须转义。

---

## 11. 建议实现顺序

1. 骨架：三栏布局 + 顶栏 + 空状态（先能看）。
2. `api()` 封装 + `open` + `tree` 渲染左栏树。
3. 地图：加载 `/api3/map.png` + 画 anchors 小圈 + fit/resize。
4. 选中 pid → 画大圈 + 右栏地点表。
5. 地图交互：点小圈弹候选、点大圈高亮、双击换建筑。
6. 右栏 set 参数 + 各种 apply 操作 + 撤销。
7. 名称表弹窗、随机表弹窗。
8. 视觉打磨 + 验收清单逐条过。

---

## 12. 自测方法

在项目根目录（`NR地图种子编辑器\`）启动后端，并用 `--web` 指向你的新目录：

```bat
py -3 app\server_v3.py 8780 --web app\web4
```

然后浏览器打开 `http://127.0.0.1:8780/`，用 DevTools 调试。

1. 先打开 `app/web3/` 旧版对照功能（`python app\server_v3.py 8779`）。
2. 新版在 `app/web4/`，用上面的 `--web` 命令启动测试。
3. 每个验收项截图或录屏，附在交付说明里。
4. 重点压测：打开一个 3000+ 种子的 bin，滚动树、快速点圈、连续撤销，确认不卡。
5. 如果你没有真实的 `regulation.bin` 测试，至少保证：在接口返回空树 / 错误时，界面不崩、有提示。

---

## 附：需要你（MiniMax）交付时一并说明的

- 文件清单与行数
- 你自行决定的 3 个设计取舍（例如为什么用自绘下拉）
- 未实现的验收项（如果有，必须写清楚原因）
- 已知问题
