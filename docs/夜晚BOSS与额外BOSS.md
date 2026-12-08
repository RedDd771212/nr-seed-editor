# 夜晚 BOSS / 额外 BOSS（LotResultPlayAreaParam）

2026-12-08 实测（moremap 的 `regulation.bin`，真库 520 颗种子）。

## 表结构

`LotResultPlayAreaParam` 每颗种子一行，`_id == patternId`，种子号范围是 **0–319 + 1000–1199**（320–519 不存在，SOT 另多一个 1200）。

| 字段 | 类型 | 含义 |
|---|---|---|
| `playArea1` / `playArea2` | s32 | 第一夜 / 第二夜缩圈 |
| `bossId1` / `bossId2` | s16 | 第一夜 / 第二夜主 BOSS |
| `bossModifier1` / `bossModifier2` | s32 | 对应的 BOSS 修正（见下） |
| `extraBossId1` / `extraBossId2` | s16 | 第一夜 / 第二夜**额外** BOSS；`-1` = 没有 |
| `extraBossModifier1` / `extraBossModifier2` | s32 | 额外 BOSS 的修正；没有时是 `0` |

## 已验证的规律

1. **第一夜/第二夜 BOSS 池不相交**：第一夜 14 个 id（4770/4780/4790/4800/4810/4890/4910/4917/4924/4927/4928/4929/4930/4990），第二夜 13 个（4820/4830/4840/4850/4860/4880/4918/4919/4920/4921/4923/4925/4926）；DLC 种子（1000–1199）用 5200–5212。0 颗种子两夜同一个 BOSS。
2. **`bossModifier` 与 `bossId` 一一对应**：4919→445、4923→446、4820→431…（400–449；DLC 是 11000–11007）。改 BOSS 必须同时改 modifier。
3. **`extraBoss` 只在「夜晚BOSS连战」种子上出现**：17 个 `gate=120` 的种子 **17/17** 都有一个 extraBoss（要么第一夜、要么第二夜），其余 503 颗种子全是 `-1/0`。
   例：种子 46 = 夜1 `4800/429` + 夜2 `4919/445` + 夜2 额外 `4923/446`。
4. 所以「连战」= 某一夜多打一只 BOSS，由 `extraBossId1/2 + extraBossModifier1/2` 决定；「第二个 BOSS」指的是这个额外 BOSS，不是第二夜的主 BOSS。

## 编辑器里的规则（2026-12-08）

右栏「夜王」页签从 2 栏扩成 4 栏：**夜1 / 夜1 额外 / 夜2 / 夜2 额外**。

- 主 BOSS 必填；额外 BOSS 留空 = 写 `-1 / 0`（这一夜只打一只）。
- 下拉会自动带出 modifier；也可以手填 bossId + modifier 再「应用」。
- 只写 `LotResultPlayAreaParam`，会走预演 → 应用 → 可撤销。
- 名称表 `src/data/night_boss_names.json` 目前为空，下拉暂时显示 `id · mod`。
