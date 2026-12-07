# FLAG 机制调研总结

> 日期：2026-12-07
> 数据来源：真实 `regulation.bin`（游戏目录 `...\ELDEN RING NIGHTREIGN\Game\moremap\regulation.bin`）
> 工具：`param-atlas` 技能（表结构/字段偏移）、`work/_flag_probe*.py`（实测分布）
> 事件层：`...\Game\SOT\event\common.emevd.dcx.js`

---

## 1. 涉及的三张核心表

| 表 | 作用 | 行数 | rowSize |
|---|---|---|---|
| `LotResultMapPatternFlag` | 每个种子**实际生效**的 flag 行 | 5738 | 28 |
| `LotBaseMapPatternFlag` | flag **规则表**（什么条件 → 出什么事件） | 254 | 36 |
| `SortieStartingPoint` | 开局出生点 | 23 | 32 |

### 1.1 LotResultMapPatternFlag（结果表）

| 偏移 | 字段 | 类型 | 说明 |
|---|---|---|---|
| +0x00 | unknown_0 | s32 | 未用 |
| +0x04 | patternId | s32 | **种子编号**（0–1199，实际 520 个） |
| +0x08 | modifierSet | s32 | 分组（见 §3） |
| +0x0C | modifier | s32 | 组内具体修饰符 |
| +0x10 | eventFlag | u32 | 事件 flag（事件脚本判断的 flag） |
| +0x14 | patternSetId | s16 | 种子集编号（≈地形/版本） |
| +0x16 | targetBoss | s16 | 夜王 |
| +0x18 | rareMap | s32 | 地形类型：0/1/2/3/5=普通，4=大空洞 |

### 1.2 LotBaseMapPatternFlag（规则表）

| 偏移 | 字段 |
|---|---|
| +0x00 | unknown_0 |
| +0x04 | modifierSet |
| +0x08 | requireModifier1 |
| +0x0C | requireModifier2 |
| +0x10 | excludeModifier1 |
| +0x14 | excludeModifier2 |
| +0x18 | modifier |
| +0x1C | eventFlag (u32) |
| +0x20 | weight |

规则语义：`当「基础修饰符满足 requireModifier1/2 且不满足 excludeModifier1/2」时，按 weight 抽一个 (modifier, eventFlag)`。

### 1.3 SortieStartingPoint（出生点）

| 偏移 | 字段 |
|---|---|
| +0x04 | areaNo |
| +0x05 | gridXNo |
| +0x06 | gridZNo |
| +0x0C | requireModifier |
| +0x10 | excludeModifier1 |
| +0x14 | excludeModifier2 |
| +0x18 | spawnGridAreaNo |
| +0x19 | spawnGridXNo |
| +0x1A | spawnGridZNo |
| +0x1C | spawnPointEntityId |

---

## 2. 三层联动关系（已确认）

```
LotBaseMapPatternFlag（规则）──决定──► LotResultMapPatternFlag（该种子的结果行）
                                              │
                                              ├─ eventFlag ──► common.emevd（事件脚本判断 EventFlag(xxx)）
                                              └─ modifier  ──► 其它表/系统消费
```

- **LotResult 是「该种子实际拥有的 flag 行」**，一个种子约 9–14 行。
- **LotBase 是「规则」**：同一 modifierSet 下，按 require/exclude 条件与 weight 分配 modifier/eventFlag。
- 事件脚本直接 `EventFlag(7705)` 这类判断 → **改 eventFlag 理论上能改变事件触发**（待真机验证）。

---

## 3. modifierSet 体系（40 组，已整理）

| modifierSet | 内容 | 备注 |
|---|---|---|
| 0 | 基础修饰符：modifier 10–15 → eventFlag 7600–7605；600–604 → 8077–8079；10000/10001 → 8080/8081 | 每种子常见 |
| 150 | 9002（modifier 9002，无 flag） | require 11/12/13/15 |
| 160 | 大空洞出生点：13000–13002 | rareMap 4 专用 |
| 190 | 普通出生点：700–708 | 每普通种子一行 |
| 300 | **1101 / 1102**（权重 50/50） | 每普通种子一行，语义待定 |
| 310 | **1105 / 1106**（权重 875/125） | 语义待定 |
| 320 | 9000/9001（require 1101 + 基础修饰符） | 依赖 300 |
| 350 | 0 / 1104（权重 80/20） | 语义待定 |
| 360 | 1300–1304（require 基础修饰符/1104，exclude 1104） | 宝箱相关 |
| 3600 | 23600 宝箱 + 1150–1154 | require 180 + 基础修饰符 |
| 3700 | 0 / 1100（exclude 602/424） | 通用 |
| 4000 | 12002 / 12003 | **大空洞双入口** |
| 800 | 宝箱 8000–8011 | 靠 exclude 11/12/13/15 区分 |
| 3xxx | 入侵：3030→7704/7724、3040/3050/3060/3070→7705/7725 等 | 需要 attach 点 |
| 99999 | 7535 | 特殊 |
| 500/505/510/520/530/540/550/560 | 0/801 + 各种事件 | rareMap 3/4，部分绑 attach |

### 已知关键结论

1. **7705 / 7725 是第一夜 / 第二夜入侵对**（同一 modifierSet，modifier 800/801）。
2. **8000–8011 是宝箱刷法组**，靠 `excludeModifier1/2`（11/12/13/15）互斥区分，weight 决定概率。
3. **8007** 是宝箱的一种具体刷法（用户确认）。
4. **Sortie requireModifier ↔ LotResult modifier（700–708）**：每个 seed 的 patternId 恰好一行 `modifierSet=190`、`modifier∈700–708`，该值决定出生点（spawnPointEntityId）。已验证「每 seed 唯一、模型一致」。
5. **520 个种子 = 440 普通（190 组）+ 80 大空洞（160 组）**，互斥无遗漏；编号 1000–1199 混着 120 普通 + 80 大空洞，不能按编号切。
6. 大空洞种子无 300/310/190/800 组，只有 160 出生点 +（0/160/3600/3700）+ 少量 5xx/1000。
7. **modifierSet 150 的 9002**：当基础修饰符抽到 11/12/13/15 时追加 9002（`LotBaseSmallBaseAndSpot._id 1550` 定义 `modifier2=9001`）。9002 不是 eventFlag。
8. **modifierSet 160（13000–13002）是大空洞出生点**（不是普通种子变体）。

### 未确定（待用户游戏内线索/实验）

- **300 组 1101/1102**：每普通种子一行，权重 50/50，含义未知（可能地形/算法档位）。
- **310 组 1105/1106**（875/125）、**350 组 0/1104**：含义未知。
- **灵庙（Walking Mausoleum）无单一 flag**：147 → tile 2140、1109 → tile 2080、1093/1114 → tile 2050，三个种子 flag 组合不同；疑似由 **2000 段事件槽的 tile 选择**决定，而非 flag 行。
- **1101/1102/1105/1106 与事件脚本的对应**。
- Sortie 的 `requireModifier`（700–708/13000–13002）与 `LotResultMapPatternFlag.eventFlag` 并无同号——是同号到 **modifier**，不是 eventFlag。

---

## 4. 事件层脚本关键行（common.emevd.dcx.js）

| 行 | 内容 | 含义 |
|---|---|---|
| :L447–449 | `InitializeCommonEvent(21/22/23, 90015100, 8007, 9107/9104/9101)` | 宝箱 8007 相关 |
| :L491–493 | `if (EventFlag(7604)) { if (EventFlag(8007)) { InitializeCommonEvent(54/55, 90015100, 8007, 9117/9119) } }` | 7604 + 8007 组合 |
| :L520 | `InitializeCommonEvent(0, 90015003, 6999000, 7704, 7724, 8024, 0, 1, 2.5)` | 入侵相关 |
| :L1001 | `EndIf(!EventFlag(7705) && !EventFlag(7725))` | 没有入侵时跳过 |
| :L1048 | `if (EventFlag(7725) && EventFlag(8077) && EventFlag(7604))` | 第二夜入侵 + 特殊宝箱 |

---

## 5. 灵庙调查记录（未完成）

- 1093 种子的 attach 2106 → tile **2050**（不在 `SmallBaseMapVariationParam`，所以工具候选里看不到）。
- 2050 全库只有 2 行（patternId 1093 / 1114），attach 2106。
- 网站 https://nightreign-seed-finder.com/event-hunting#event-mausoleum 给出灵庙种子：147、1109（以及组合 Maris+Crater、Balancers+Crater/Mountaintop）。
- 4 个灵庙种子的特殊点位：147→(116, 2140)，1109→(2109, 2080)，1093/1114→(2106, 2050)。
- 全库 29 个种子有「不在 variation 表的点位」，全部在 2000 段（14 种 tile），说明 2000 段是「事件槽」。
- 结论方向：灵庙可能由「事件槽 tile 选择」决定，flag 行只是伴随属性。

---

## 6. 验证 flag 改动的方法（建议）

1. 复制一个种子 → 修改某行 eventFlag/modifier。
2. 用编辑器「保存」写回 bin（现有 writeback 流程）。
3. 进游戏，用对应种子开一局，确认事件变化。
4. 对照 `common.emevd` 日志（如果开了 debug）或游戏内现象（入侵/宝箱/特殊建筑）。

---

## 7. 下一步（功能设计，待定档）

- **A 档**：种子详情加「Flag」页签，逐行展示/编辑 `LotResultMapPatternFlag`，保存写回，带撤销。
- **B 档**：语义化事件开关（第一夜/第二夜入侵、宝箱 A–H 等），底层自动增删成对行。
- **C 档**：种子 flag 实验器（复制种子 → 改 flag → 导出测试 bin）。

待用户决定：目标事件（灵庙？宝箱？入侵？）、先做 A 还是 B。
