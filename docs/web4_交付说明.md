# web4 交付说明（UI 重构 · 任务书 v1.0）

交付日期：2026-12-05　｜　范围：`app/web4/`（index.html / style.css / app.js），未改 `app/web3/`，未改后端。

## 1. 文件清单

| 文件 | 行数 | 说明 |
|---|---|---|
| `app/web4/index.html` | 113 | 顶栏 + 左/中/右三栏骨架 + 弹窗/toast 容器；无内联脚本、无外链 |
| `app/web4/style.css` | 456 | 全部样式（CSS 变量、滚动条、表格、下拉、弹窗、名称表/随机表） |
| `app/web4/app.js` | 1729 | 全部逻辑：接口封装、地图与命中判定、树、右栏 4 tab、弹窗、启动 |

- 纯原生 HTML + CSS + JS(ES2020+)，无框架 / 无构建 / 无 CDN；图标只用 `/pin/<id>.png` 与内联 SVG（favicon 也是内联 SVG data URI）。
- 依赖自检：无 `http(s)://` 外链（仅 favicon 里的 `xmlns` 命名空间字符串），无 `alert/confirm/eval/new Function`。
- **后端未改动**。`git status` 里 `M app/server_v3.py` 是我接手前就有的未提交改动（`main()` 里的 `--web` 参数解析，任务书 §12 的自测命令依赖它），不是本次改的。

## 2. 自行决定的 3 个设计取舍

1. **命中判定按任务书字面重写（`nearestCircle`）**：先取圆心最近的那个圈（每个圈有自己的命中半径：小圈 15px、大圈 r+6），只有当大圈不比它远超过 1.5px 时才让大圈优先。旧版是「点进大圈半径就选大圈」，紧挨着地点的空建筑位点不到；重写后「点小圈 → 候选条」才稳定通过（见验收清单·地图第 2 条）。
2. **plan 预览只给「会动结构」的操作**：`create_set / delete_set / delete_pattern / insert_pattern / change_combo / recompute_pools / random_pattern / spot_remove` 走「plan → 预览弹窗 → 确认 → apply」；`spot_add / spot_tile / spot_field / playarea / set_fields` 直接 apply（后端 apply 内部本来就会先跑 plan 校验，失败会返回 error 与 checks）。理由：改一个变体、换一个缩圈都要弹一次预演窗会非常吵，而任务书只要求「新建 set / 插入 / 删除 / 改组合」这类操作必须先预览。
3. **批量随机默认一次 `random_batch`，另给「逐张生成（显示真实进度）」复选框**：接口只有一次性的 `random_batch`，无法给真进度；勾选后前端循环 N 次 `apply random_pattern` 并更新进度条。两种方式都保证「完成后选中最后一张」（实测 selPid == maxPid）。

其它实现备注（不占 3 个名额）：名称表保存时**原样回传每个 tile 的 `variants` 与 `en`**（后端是整文件覆盖，否则自定义变体名会被抹掉）；缩圈/夜王下拉用自绘下拉（原生 `<select>` 没法在选项上挂 hover 做地图虚线预演）；危险操作全部用自绘确认框。

## 3. 验收清单（✅ = 自动化或截图已验证）

### 基础
- ✅ 开 bin 后左树 / 中地图 / 右栏状态正确 —— `cdp_test` 00/01 步：sets 100、selSet 0、selPid 0，右栏 4 tab + 徽标「地点95 / 缩圈2/2 / 夜王2/2 / Flag12」
- ✅ 点 set 行选中并展开 pid 胶囊、点胶囊出详情 —— 02/03 步（pid 3 → 47 个地点；切回 pid 0 → 95 个）
- ✅ 右栏统一面板 4 tab + 徽标数量对、未选 pid 隐藏 —— 01 步（tabs 4）/ 21 步（`tabsHidden:true`，文案「在种子列表里点一个种子」）
- ✅ 状态文字随选择变化、dirty 显示未保存 —— 截图 `v_1440x900.png` 顶栏「smoke.bin · set 0 · pid 0」；补测 06 步：改完 `dirty:true`，保存后 `stDirtyHidden:true`
- ✅ 保存成功 toast 备份路径、再次打开改动仍在 —— 补测 06 步：toast「已保存到 bin / 备份：…tmp_gap.bin.prev_20261205_165721」，重开 bin 后 set 名仍是「gap 自测 set」

### 地图
- ✅ 小圈按 type 上色、大圈跟随建筑位 —— 截图（蓝/绿/白三色）+ `buildCircles()` 认亲顺序（attachId → ±1000/±2000/±3000 → world<14 → px/py）
- ✅ 点小圈 → 候选条 → 地点出现 —— 05 步：attach 108，候选条 19 格，地点 95→96，候选条自动关闭
- ✅ 点大圈 → 高亮 + 右栏对应行滚动可见 —— 04 步：row 3 高亮
- ✅ 双击大圈 → 候选条 → 换建筑且圈位置同步 —— 06 步：tile 3810→3030
- ✅ 悬停 pointer + 高亮、移开恢复 —— 补测 01/02 步：悬停时 `cursor:pointer` + HOVER 命中；移开后 HOVER 清空、cursor 回到 `crosshair`
- ✅ 1缩/2缩 标记位置正确 + 下拉悬停虚线预览 —— 09 步：`PREVIEW={pa1,1003}` → 应用后 playArea1 1001→1003；截图里 1 橙 2 蓝
- ⬜ 切换上下层背景和圈都更新 —— **未验证**（见 §4）

### 编辑
- ✅ 新建 set 填夜王+地形 → 预览 → 确认 → 树尾出现、pid 接续 —— 补测 03 步：sets 100→101，新 set sid 1096，树尾行「1096 gap 自测 set (Custom) — w0 0/0 自建」
- ✅ 插入种子克隆指定源、新 pid 编号连续 —— 13 步：patterns 21→22，selPid 21
- ✅ 删种子 / 删 set 二次确认后生效 —— 25 步（删 pid：27→26）/ 26 步（删 set：100→99，撤销后回到 100）
- ✅ 改 weight / chaosW 保存后树更新 —— 12 步：w 77、cw 88
- ✅ 改地点变体回车生效、表显示新变体名 —— 07 步：variationId 1→3
- ✅ 撤销一步回到上一步、树和地图都刷新 —— 17 步（hist 15→14，patterns 28→27）+ 补测 03 步（新建 set 后撤销，sets 101→100）
- ✅ 批量随机 N 进度可见、完成后选中最后一张 —— 15 步（一次 random_batch，selPid 25 = maxPid 25）/ 16 步（逐张，selPid 27 = maxPid 27）

### 弹窗
- ✅ 名称表搜索过滤 / 改中文名 / 保存后再开仍在 —— 19 步（154 行，搜 3810 → 1 行）+ 补测 04 步（tile 3000 改成「自测改名」→ 保存 → 重开仍是「自测改名」）
- ✅ 随机表勾选权重保存后重开仍在 —— 20 步（两页签、展开变体）+ 补测 05 步（权重 10→25、取消一个点位 → 保存 → 重开仍是 25 / 46 个点位）
- ✅ Esc / 遮罩 / 关闭按钮可关 —— 19/20 步用 `#modalX` 关闭；Esc 与点遮罩关闭在启动段绑定

### 视觉
- ✅ 1440×900 三栏信息完整、无横向滚动条 —— `cdp_view`：doc 1440×900 = client 1440×900，三栏 300/780/360，地图 764×764 完整可见
- ✅ 1024×700 不崩、右栏可滚 —— doc 1024×700 = client 1024×700，三栏 300/364/360，地图 348×348，右栏内容区可滚
- ✅ 按钮 hover / disabled 可见 —— CSS `.btn:hover` / `:disabled` / `[data-busy]` 转圈；截图里禁用态的「撤销一步」「保存」是灰的
- ✅ 无外部网络请求 —— `cdp_view`：外部请求 `[]`（资源只有 style.css / app.js / `/api3/*` / `/pin/*.png`），控制台 errors `[]`

## 4. 未实现 / 未验证的验收项及原因

1. **切换上下层（图层条）** —— 代码已实现（`renderLayerBar` → `POST /api3/layer` → 换背景图 + 后端已按 layer 过滤 anchors/spots），但测试用的 `work/smoke/smoke.bin` 只有 surface 层，图层条根本不出现，无法验证。
2. **3000+ 种子压测** —— 手上没有对应规模的 bin。已做的性能措施：`ANCHOR_BY_ID` Map 索引（认亲从 O(spots×anchors) 降到 O(1) 查表）、树与种子列表用事件委托、`drawBase()` / `drawOverlay()` 分离（悬停只重画覆盖层，不重画底图）、种子列表与表格各自内部滚动。
3. **真实 NR bin 的完整回归** —— 只在 smoke 测试 bin 上跑过；`?names=1`、`?names=boss`、`?random=1` 调试参数保留可用。

## 5. 已知问题

1. **新建 set 的「自建」徽章靠前端兜底**：后端只在名字以 `[Custom]` 开头时给 `status='custom'`，但它自己新建时命名成「源名 (Custom)」；前端按后缀再判一次才显示徽章，后端数据本身仍不一致。
2. **新建 set 的「名称」输入框不生效**：后端 `_plan` 不转发 `name`，会带上但被忽略（后端自动命名）。表单下方已写明，避免误导。
3. **撤销后不恢复选中**：后端 `rollback` 会把选择清空（`selSet=null`），所以撤销「删 set」后右栏是空状态，需要再点一次 set。前端没有额外发 `select` 去补，属于后端行为。
4. **夜王名可能显示成 `boss 4929`**：测试 bin 的 `tree.nightBosses[].name` 为空，前端按 modifier 反查不到名字时回退显示 `boss <modifier>`（数据问题，不是前端 bug）。
5. **缩圈 / 夜王 tab 的徽标是「已填槽位/总槽位」（如 2/2）**，不是任务书示例的纯数量；地点 / Flag 是纯数量。
6. **批量随机失败时只 toast 后端 error**（后端会返回 `done/pids`），没有单独列出「已完成几张」。
7. **1024 宽下底部提示条会被截成一行省略号**（中栏只剩 364px，提示文案较长）。
8. **`#rTabs` 空间紧张**：360px 宽下 4 个 tab + 「删种子」+ ✕ 刚好放得下；徽标再长就会横向滚动（滚动条已隐藏）。

## 6. 自测方法

```powershell
# 项目根：NR地图种子编辑器\
python app\server_v3.py 8780 --web app\web4      # 本机没有 py，用 python
# 浏览器 http://127.0.0.1:8780/
```

自动化脚本（都在仓库外 `E:\ERtools\tools\Deepseek\项目\app\_shots\`，用 Edge headless + CDP，无依赖）：

| 脚本 | 覆盖 |
|---|---|
| `cdp_test.mjs` | 27 步端到端：重开 bin、点胶囊、点大圈/小圈、双击换建筑、变体、删地点、缩圈、夜王、Flag、改名/权重、插入、随机、批量（两种）、撤销、新建 set 预演、名称表、随机表、取消选中、夜王筛选、打开失败、删种子、删 set + 撤销 |
| `cdp_gap.mjs` | 6 步补测：悬停高亮与恢复、新建 set 确认创建、名称表保存后仍在、随机表保存后仍在、保存写回 bin + 备份 + 重开仍在 |
| `cdp_view.mjs` | 1440×900 / 1280×800 / 1024×700 三种窗口的布局、横向滚动、外部请求、控制台错误 |

- **跑之前必须先杀掉残留 Edge**：`Get-Process msedge | ForEach-Object { $_.Kill() }`。脚本用固定的 `--user-data-dir` 和调试端口，残留实例会让脚本连到旧页面（第一次跑就踩过这个坑，测到的其实是旧版 app.js）。
- 测试产生的副作用已清理：`work/edit` 里的测试会话目录、临时 bin 与备份、名称表测试改动（`src/data/tile_names.json` 已 `git checkout` 还原）；`work/smoke/smoke.bin` 未被改动（测试「保存」用的是 `_shots/tmp_gap.bin` 副本）。
