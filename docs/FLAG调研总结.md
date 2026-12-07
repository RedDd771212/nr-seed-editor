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

### 1.4 Flag 名称字典（本轮新发现，破案关键）

`C:\Program Files (x86)\Steam\steamapps\common\ELDEN RING NIGHTREIGN\Game\moremap\.smithbox\Assets\Aliases\EventFlags.json`
—— Smithbox 的 flag 别名资产，**5380 条** `{ID, Name, Tags}`，英文名。直接用 Python `json` 读即可，不需要解 dcx。

另外 `Game\event\eventflag\{legacymap,openmap}.eventflagalloclist.dcx` 是 flag 分配表（未解析）；
`Game\action\eventnameid.txt` 是动作/行为过渡名，跟事件 flag 无关。

有了这份字典，`LotResultMapPatternFlag.eventFlag` 的每一行都能直接读出语义（见 §2.5），不再靠猜。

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

### 2.5 Flag 目录（从 Smithbox 别名字典读出，已与结果表核对）

**（1）地图变体 flag 7600–7605 ↔ modifier 10–15 ↔ rareMap 0–5**（每种子一行，set 0）

| modifier | eventFlag | 名称 | rareMap |
|---|---|---|---|
| 10 | 7600 | Cataclysm Flag: Start（基础地形） | 0（240 个种子） |
| 11 | 7601 | Map Flag: Mountaintop | 1（50） |
| 12 | 7602 | Map Flag: The Crater | 2（50） |
| 13 | 7603 | Map Flag: Rotted Woods | 3（50） |
| 14 | 7604 | Map Flag: Great Hollow（大空洞） | 4（80） |
| 15 | 7605 | Map Flag: Shrouded City | 5（50） |

> 修正：原来写「rareMap 0/1/2/3/5=普通，4=大空洞」，实际 **rareMap 就是地形变体编号 0–5**，1/2/3/5 是四种「灾变」变体地形，4 是大空洞。

**（2）突发事件 flag 7700–7707（第一夜）/ 7720–7727（第二夜）**

结果行的 `modifierSet=30xx`、`modifier=800`（第一夜）/`801`（第二夜），`weight=100`，`eventFlag` 直接选事件：

| 事件 | 第一夜 | 第二夜 | 逻辑集 |
|---|---|---|---|
| 夜王连续出现 | 7700 | 7720 | 3000 |
| 陨石事件 | 7701 | 7721 | 3010 |
| **行走灵庙** | **7702** | **7722** | **3020** |
| 弱化监狱 | 7703 | 7723 | （实装未使用） |
| 敌群大量出现 | 7704 | 7724 | 3030 |
| 夜王干扰 | 7705 | 7725 | 3040/3050/3060/3070、5xx |
| 魔法塔 | 7706 | 7726 | 3090 |
| 疯狂地带 | 7707 | 7727 | 3080 |

分布：7702/7722 各 5/4 个种子（合计 9 个），7703/7723 在结果表和规则表里都不存在。

**（3）宝箱组 8000–8011**（12 组，`Buried Treasure Chest Group 00..11_Appearance Flag`），
对应开启 flag 9101–9111（`9101=宝箱 01` … `9111=宝箱 11`，没有 9100 对应组 00 之外的特殊）；
8007 已由用户游戏内确认。

**（4）事件辅助 / 夜王干扰 flag 8060–8100**

- 8060 夜王干扰允许，8061 已发生，8062 已结束
- 8065 魔法塔预约；8069–8074 疯狂地带子 flag
- 8075 Margit、8076 抽象怪、8077 夜之三头犬、8078 智慧虫、8079 Baphomet、8080/8081 预约
- 8085–8097 Margit 目标/抽选细化；8090–8094 抽象怪计时/抽选
- 其他：7500/7505 第 1/2 天开始，7510 第 3 天，7515 只在夜间出现，7535 第三夜三头犬，9013 突发事件计时器

**（5）手册里的大数 flag**

- `47xxxxxx` 段是地图实体 flag（日文名：起動イベントフラグ / 宝箱フラグ / 敵フラグ …），
  `ManualMapPattern` 里那 47 个「大 flag」就是它们，不是脏数据。
- `1xxxxxxx` 段（如 1044380230 = `Frenzy area_m604438`、1057300590）是地图区域/位置 flag。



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
| 3xxx | 突发事件集：3000→7700/7720、3010→7701/7721、3020→**7702/7722 灵庙**、3030→7704/7724、3040–3070→7705/7725、3080→7707/7727、3090→7706/7726 | modifier 800=第一夜 / 801=第二夜，见 §2.5 |
| 99999 | 7535 | 第三夜三头犬 |
| 500/505/510/520/530/540/550/560 | 0/801 + 各种事件 | rareMap 3/4，部分绑 attach |

### 已知关键结论

1. **7705 / 7725 是第一夜 / 第二夜「夜王干扰」（Night Boss Interference）**，不是「入侵」；同一 `modifierSet=3040`、modifier 800/801。原来的「入侵对」说法作废。
2. **8000–8011 是宝箱组（Buried Treasure Chest Group 00–11）**，每组对应开箱 flag 9101–9111；靠 `excludeModifier1/2`（11/12/13/15）互斥区分，weight 决定概率。
3. **8007** 是宝箱的一种具体刷法（用户确认）。
4. **Sortie requireModifier ↔ LotResult modifier（700–708）**：每个 seed 的 patternId 恰好一行 `modifierSet=190`、`modifier∈700–708`，该值决定出生点（spawnPointEntityId）。已验证「每 seed 唯一、模型一致」。
5. **520 个种子 = 440 普通（190 组）+ 80 大空洞（160 组）**，互斥无遗漏；编号 1000–1199 混着 120 普通 + 80 大空洞，不能按编号切。
6. 大空洞种子无 300/310/190/800 组，只有 160 出生点 +（0/160/3600/3700）+ 少量 5xx/1000。
7. **modifierSet 150 的 9002**：当基础修饰符抽到 11/12/13/15 时追加 9002（`LotBaseSmallBaseAndSpot._id 1550` 定义 `modifier2=9001`）。9002 不是 eventFlag。
8. **modifierSet 160（13000–13002）是大空洞出生点**（不是普通种子变体）。
9. **突发事件由 eventFlag 直接指定**：set 30xx + modifier 800/801，eventFlag 取 7700–7707（第一夜）或 7720–7727（第二夜），映射见 §2.5。**灵庙是 7702 / 7722**。

### 未确定（待用户游戏内线索/实验）

- **300 组 1101/1102**：每普通种子一行，权重 50/50，含义未知（可能地形/算法档位）。
- **310 组 1105/1106**（875/125）、**350 组 0/1104**：含义未知。
- ~~灵庙无单一 flag~~ → **已破**：见 §5，灵庙 = 7702（第一夜）/ 7722（第二夜）。
- **1101/1102/1105/1106 与事件脚本的对应**。
- Sortie 的 `requireModifier`（700–708/13000–13002）与 `LotResultMapPatternFlag.eventFlag` 并无同号——是同号到 **modifier**，不是 eventFlag。
- **2000 段「事件槽」tile 的用途**：与灵庙无关（见 §5），可能对应别的定点事件，仍未解。

---

## 4. 事件层脚本关键行（common.emevd.dcx.js）

| 行 | 内容 | 含义 |
|---|---|---|
| :L447–449 | `InitializeCommonEvent(21/22/23, 90015100, 8007, 9107/9104/9101)` | 宝箱 8007 相关 |
| :L491–493 | `if (EventFlag(7604)) { if (EventFlag(8007)) { InitializeCommonEvent(54/55, 90015100, 8007, 9117/9119) } }` | 7604 + 8007 组合 |
| :L520 | `InitializeCommonEvent(0, 90015003, 6999000, 7704, 7724, 8024, 0, 1, 2.5)` | 敌群大量出现（7704/7724）相关 |
| :L1001 | `EndIf(!EventFlag(7705) && !EventFlag(7725))` | 没有夜王干扰时跳过 |
| :L1048 | `if (EventFlag(7725) && EventFlag(8077) && EventFlag(7604))` | 第二夜干扰 + 三头犬 + 大空洞：特殊宝箱 |

### 4.1 突发事件事件体（common.emevd `$Event(11xx)`，本轮新读）

| Event | 门条件 | 设置的运行时 flag | 含义 |
|---|---|---|---|
| 1121 | `!7701 && !7721` → EndIf | 8040/8041 | 陨石事件 |
| **1122** | `!7702 && !7722` → EndIf | **8045/8046** | **灵庙（行走灵庙）** |
| 1124 | `!7704 && !7724` → EndIf | 8055 | 敌群大量出现 |
| 1125 | `!7705 && !7725` → EndIf | 8060 | 夜王干扰允许 |

- `common_func` 里 `$Event(90035020/21/22)` 直接按 `EventFlag(7702) || EventFlag(7722)` 决定是否
  `DisableAsset(...)/DisableCharacter(...)` → **灵庙的实体/角色就是靠这两个 flag 开关的**。
- 8047 是「灵庙已处理/已访问」类运行时 flag（1122 里 `EndIf(EventFlag(8047))`）。

### 4.2 结论：改 eventFlag 就是改事件（脚本层已证实）

- 7 个突发事件（7700–7707 / 7720–7727）在 `common.emevd` + `common_func.emevd` 里都有对应的 `$Event` 门判断；
  只有 7703/7723（弱化监狱）和 7706/7726（魔法塔）在事件脚本里没有直接 `EventFlag` 判断（魔法塔另有 8065 预约系统）。
- 因此把某行三元组从 `(7705, 800, 3040)` 改成 `(7702, 800, 3020)`，**理论上进游戏就会出灵庙**，
  无需改任何地图/点位。剩下的只有真机验证。

---

## 5. 灵庙调查记录（已破案，2026-12-07 晚）

**结论：灵庙就是 eventFlag 7702（第一夜）/ 7722（第二夜），规则集 modifierSet=3020、modifier=800/801、weight=100。**

依据（Smithbox flag 字典）：7702 = `Day 1 Sudden Event_Walking Mausoleum`，7722 = `Day 2 Sudden Event_Walking Mausoleum`。

- 带 7702/7722 的种子共 9 个：128、134、147、152、259、267、273、1093、1109。
  - 其中 147、1093、1109 正是此前认为「灵庙未解」的种子，全部有 7702 行 → 与网站观测一致。
- 规则表 `LotBaseMapPatternFlag._id 3020/3021`（modifier 800→7702，801→7722；另有 33020/33021 重复组）。
- **2000 段「事件槽」tile 与灵庙无关**：上述 9 个种子的 2xxx 槽位分散在 2030/2050/2060/2080/2090/2140/2150，
  而 2xxx 槽也出现在大量非灵庙种子上（如 11、21、29、1140），二者不相关。此前「灵庙由事件槽决定」的猜想作废。
- 仍保留：2000 段是「不在 `SmallBaseMapVariationParam` 里的特殊点位」这一事实，用途未解（可能与其他定点事件有关）。

原始记录（保留为过程证据）：

- 1093 种子的 attach 2106 → tile **2050**（不在 `SmallBaseMapVariationParam`，所以工具候选里看不到）。
- 网站 https://nightreign-seed-finder.com/event-hunting#event-mausoleum 给出灵庙种子：147、1109。
- 全库 29 个种子有「不在 variation 表的点位」，全部在 2000 段（14 种 tile）。

---

## 6. 验证 flag 改动的方法（建议）

1. 复制一个种子 → 修改某行 eventFlag/modifier。
2. 用编辑器「保存」写回 bin（现有 writeback 流程）。
3. 进游戏，用对应种子开一局，确认事件变化。
4. 对照 `common.emevd` 日志（如果开了 debug）或游戏内现象（灵庙/陨石/宝箱等）。

---

## 7. 下一步（2026-12-07 晚更新）

**已解决**：

- ~~灵庙无单一 flag~~ → **7702 / 7722**（§5）。
- ~~eventFlag 语义不明~~ → 77xx=突发事件、76xx=地形变体、800x=宝箱、8060–81xx=夜王干扰，见 §2.5。
- ~~47M 是脏数据~~ → 地图实体 flag（§2.5(5)）。

**剩余问题（按优先级）**：

1. **1101/1102、1105/1106、1104、9000/9001/9002 的语义**：每种子一行的修饰符，含义未知。
   线索：规则表里它们都是 `require/exclude` 条件的核心，可能编码「算法档位 / 地形细分 / 宝箱偏向」。
2. **4000 组 12002/12003（大空洞双入口）与 8008/8007 的关系**。
3. ~~common.emevd 里 7702 谁消费~~ → **已确认**：`$Event(1122)`（common.emevd:970）门判断 `7702/7722`，
   设置 8045/8046；`common_func` 的 `$Event(90035020/21/22)` 按 7702/7722 开关灵庙实体，见 §4.1。
4. **2000 段 14 个 tile**：与灵庙无关后，用途待定（可能对应网站列表里的其他定点事件）。
5. **真机验证**：改 3020 行 eventFlag（例如把 7705 改成 7702）→ 保存 bin → 进游戏确认灵庙出现。这是从「线索」到「可编辑」的关键一步。

线索基本齐了，可进入「真机验证 + 决定功能档位」阶段；功能三档见 §8。

## 8. 备选：功能设计三档（等真机验证后拍板）

- **A 档**：种子详情加「Flag」页签，逐行展示/编辑 `LotResultMapPatternFlag`，保存写回，带撤销。
- **B 档**：语义化事件开关（第一夜/第二夜突发事件、灵庙、宝箱组等），底层自动增删成对行。
- **C 档**：种子 flag 实验器（复制种子 → 改 flag → 导出测试 bin）。

待真机验证通过 + 用户拍板：目标事件（灵庙？宝箱？夜王干扰？）、先做 A 还是 B。
