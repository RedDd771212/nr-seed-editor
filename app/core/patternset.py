# -*- coding: utf-8 -*-
"""MapPatternSet / Pattern 的可写模型（Step 1：只读解析 + 规划 dry-run + 校验）。

**本模块没有任何写盘动作**：只从 ParamDir 读，产出 Plan / Issue。
真正的写入在 Step 2 的 pswriter 里做。

核心规则（2026-11-15 实测，两份 bin 101/101 验证）：

    patternId = ⌊setId / 1000⌋ * 1000 + 组内前缀和
    组内顺序 = set id 升序；组与组互不影响

    set 的身份（夜王 targetBoss / 地图类型 rareMap）不在 set 行里，
    而在它每条 LotResultMapPatternFlag 行上。

    set 级池子（eventModifier*、night*BossModifier* 的 _Count 字段）：按 2026-11-15 的决定
    **当「个数」用**（派生值，不手填）：
      - 事件池取值：按 pid 取「modifierSet==0 且 eventFlag 不是地图类型(7600..7605)」那一行的 modifier
      - 夜间池：按 pid 取 playarea 的 bossModifier1 / bossModifier2
      - 加/删 pattern 后由模型自动重算；官方数据自己也有 28 处对不上（DLC 组写成 1/1），
        所以我们自己的 set 永远自洽，官方 set 只做 info 提示。
"""
from __future__ import annotations

import json
import re
from collections import Counter
from dataclasses import dataclass, field

T_SET = 'MapPatternSet'
T_FLAG = 'LotResultMapPatternFlag'
T_AREA = 'LotResultPlayAreaParam'
T_SPOT = 'LotResultSmallBaseAndSpot'
T_BASE = 'LotBaseMapPatternFlag'
T_ATTACH = 'SmallBaseAndSpotAttachPoint'
T_VAR = 'SmallBaseMapVariationParam'
T_BOSS = 'NightBossMenuParam'

GROUP_SIZE = 1000
MAPTYPE_FLAGS = {7600, 7601, 7602, 7603, 7604, 7605}   # 地图类型行（7600 + rareMap）
MAPTYPE_FLAG_BASE = 7600
MAPTYPE_MOD_BASE = 10                                  # 地图类型行的 modifier = 10 + rareMap
RAREMAP_NAMES = {0: '普通', 1: '山顶', 2: '火山', 3: '腐败森林', 4: 'Great Hollow', 5: '隐城'}


def maptype_flag(rare: int) -> int:
    """rareMap → 地图类型旗标（实测：0..5 → 7600..7605）。"""
    return MAPTYPE_FLAG_BASE + int(rare)


def maptype_mod(rare: int) -> int:
    """rareMap → 地图类型行的 modifier（实测：0..5 → 10..15）。"""
    return MAPTYPE_MOD_BASE + int(rare)


# 池子里被忽略的"脏数据"白名单（docs/eventFlag规律.md 里的结论）
FLAG_WHITELIST = {7535, 1046400230, 1038400230}

# ---------------------------------------------------------------- flag 语义注释
# 只收「已经用数据/脚本完全确定」的；拿不准的一律标 unknown，
# 避免 UI 上写出听起来很确定、其实是猜的名字（docs/FLAG调研总结.md §2.5）。
TERRAIN_FLAGS = {7600: '默认地形', 7601: '山顶', 7602: '火山',
                 7603: '腐败森林', 7604: '大空洞', 7605: '隐城'}

# modifierSet=0 行里的 modifier = 「事件 gate 抽签位」
GATE_NAMES = {
    120: '夜王连续出现', 140: '疯狂地带', 180: '敌群大量出现', 200: '陨石',
    210: '行走灵庙', 230: '魔法塔',
    600: '夜之三头犬干扰（8077）',
    601: '干扰者·智慧虫（8078）', 602: '干扰者·Baphomet（8079）',
    603: '干扰者·抽象怪（8076）', 604: '干扰者·Margit（8075）',
    10000: 'Margit 预约（8080）', 10001: '抽象怪预约（8081）',
}

# 突发事件 flag：7700 段 = 第一夜，7720 段 = 第二夜
EVENT_FLAGS = {
    7700: '夜王连续出现（夜1）', 7701: '陨石（夜1）', 7702: '行走灵庙（夜1）',
    7703: '弱化监狱（未实装）', 7704: '敌群大量出现（夜1）',
    7705: '夜王干扰（夜1）', 7706: '魔法塔（未实装）', 7707: '疯狂地带（夜1）',
    7720: '夜王连续出现（夜2）', 7721: '陨石（夜2）', 7722: '行走灵庙（夜2）',
    7723: '弱化监狱（未实装）', 7724: '敌群大量出现（夜2）',
    7725: '夜王干扰（夜2）', 7726: '魔法塔（未实装）', 7727: '疯狂地带（夜2）',
}

# gate 行自带的 eventFlag：四种干扰者 gate 会带 8075–8079、冰龙/安定者带 8080/8081，
# 其余事件 gate 的 eventFlag 是 0（不能一概按 ef==0 判断 gate 行）。
GATE_FLAGS = {600: 8077, 601: 8078, 602: 8079, 603: 8076, 604: 8075,
              10000: 8080, 10001: 8081}

NIGHT_MODIFIERS = {800: '第一夜', 801: '第二夜'}

# ---------------------------------------------------------------- 事件预设
# 位置要求（docs/事件位置清单.md §7）：
#   slot     = 需要玩家在地图上点一个点，把那个点换成 20xx 槽
#   none     = 不配点位，只写 gate + 事件行
#   official = 照抄官方种子的专属点位段（§8）
EVENT_PRESETS = {
    'mausoleum': {'name': '行走灵庙', 'gate': 210, 'ms': 3020, 'flags': (7702, 7722), 'spot': 'slot'},
    'meteor': {'name': '陨石坠落', 'gate': 200, 'ms': 3010, 'flags': (7701, 7721), 'spot': 'slot'},
    'bossrush': {'name': '夜晚BOSS连战', 'gate': 120, 'ms': 3000, 'flags': (7700, 7720), 'spot': 'none'},
    'horde': {'name': '敌群大量出现', 'gate': 180, 'ms': 3030, 'flags': (7704, 7724), 'spot': 'official'},
    'frenzy': {'name': '癫火塔', 'gate': 140, 'ms': 3080, 'flags': (7707, 7727), 'spot': 'none'},
    'cerberus': {'name': '三头野兽入侵', 'gate': 600, 'ms': 3120, 'flags': (7705, 7725), 'spot': 'official', 'gateFlag': 8077},
    'margit': {'name': '恶兆王入侵', 'gate': 604, 'ms': 3040, 'flags': (7705, 7725), 'spot': 'official',
               'set3100': True, 'gateFlag': 8075},
    'bug': {'name': '慧心虫入侵', 'gate': 601, 'ms': 3060, 'flags': (7705, 7725), 'spot': 'official',
            'set3100': True, 'gateFlag': 8078},
    'goat': {'name': '山羊入侵', 'gate': 602, 'ms': 3070, 'flags': (7705, 7725), 'spot': 'official',
             'set3100': True, 'gateFlag': 8079},
    'omen': {'name': '征兆入侵', 'gate': 603, 'ms': 3050, 'flags': (7705, 7725), 'spot': 'official',
             'set3100': True, 'gateFlag': 8076},
    'icedragon': {'name': '冰龙入侵', 'gate': 10000, 'ms': 3110, 'flags': (7705, 7725), 'spot': 'official', 'gateFlag': 8080},
    'settler': {'name': '安定者入侵', 'gate': 10001, 'ms': 3130, 'flags': (7705, 7725), 'spot': 'none', 'gateFlag': 8081},
}

# 所有事件行的 modifierSet（30xx/31xx）；套新事件时要把别的清掉，否则一个种子会挂两个事件
EVENT_MS = {3000, 3010, 3020, 3030, 3040, 3050, 3060, 3070, 3080, 3090, 3110, 3120, 3130}

# 官方种子里出现过「槽」的 14 个位置：tile → attachId（只有这些位置带槽才成立）
SLOT_TILES = {2000: 2101, 2010: 100, 2030: 103, 2040: 104, 2050: 2106, 2060: 107, 2080: 109,
              2090: 111, 2100: 110, 2110: 112, 2120: 113, 2130: 114, 2140: 116, 2150: 117}


def event_preset_meta() -> dict:
    """给前端的事件预设元数据（不含需要现算的官方点位）。"""
    return {k: {'name': v['name'], 'gate': v['gate'], 'ms': v['ms'],
                'spot': v['spot'], 'set3100': bool(v.get('set3100'))}
            for k, v in EVENT_PRESETS.items()}


def flag_note(event_flag: int, modifier: int, modifier_set: int) -> tuple[str, str]:
    """返回 (注释, 置信度)。置信度：ok=已确定 / doubt=存疑 / unknown=未确认。"""
    ef, mod, ms = int(event_flag or 0), int(modifier or 0), int(modifier_set or 0)
    if ms == 0 and ef in TERRAIN_FLAGS:
        return f'地形：{TERRAIN_FLAGS[ef]}', 'ok'
    if ms == 0 and ef == 0 and mod in GATE_NAMES:
        return f'事件 gate：{GATE_NAMES[mod]}', 'ok'
    if ef in EVENT_FLAGS:
        lv = 'doubt' if '未实装' in EVENT_FLAGS[ef] else 'ok'
        return f'突发事件：{EVENT_FLAGS[ef]}', lv
    if 8000 <= ef <= 8011:
        return f'宝箱组 {ef - 8000:02d}', 'ok'
    if 700 <= ef <= 708:
        return '出生点（普通图）', 'ok'
    if 9002 == ef:
        return '特殊地形（山顶/火山/腐败森林/隐城）必带', 'ok'
    if 7535 == ef:
        return '第三夜·三头犬', 'ok'
    if 15001 <= ef <= 15005 or 15100 <= ef <= 15105:
        return '大空洞专属', 'doubt'
    if 12002 <= ef <= 12003:
        return '入口/通道 flag', 'doubt'
    if mod == 220:
        return '四种干扰者集合（set3100）', 'ok'
    if mod in NIGHT_MODIFIERS and ef == 0 and ms == 0:
        return NIGHT_MODIFIERS[mod], 'unknown'
    # 以下按「组」给注释：语义已经用 520 个种子统计确认，具体编号含义仍在查
    if ms == 150:
        return (f'特殊地形必带行（set150，{mod}）'), 'doubt'
    if ms == 190:
        return '出生点编号（set190）', 'doubt'
    if ms == 360 and ef == 0:
        return '宝箱变体编号（set360）', 'doubt'
    if ms == 3700 and ef == 0:
        return '通用 flag 抽签位（set3700，0/1100 二选一）', 'doubt'
    if ms in (300, 310, 350):
        return '未确认（300/310/350 组）', 'unknown'
    if ms == 320:
        return '2601 激活：产出 9000/9001', 'doubt'
    if ef == 9000 or ef == 9001:
        return '区域/地形附加 flag', 'doubt'
    if 47000000 <= ef < 48000000:
        return '地图实体 flag（区域/机关）', 'unknown'
    if 1000000000 <= ef:
        return '地图区域 flag', 'unknown'
    return '', 'unknown'


def _i(v, default=0) -> int:
    try:
        return int(v)
    except (TypeError, ValueError):
        return default


# ---------------------------------------------------------------- 数据对象

@dataclass
class Pattern:
    """一个种子（patternId）及其三张表的行。"""
    pid: int
    flags: list[dict] = field(default_factory=list)
    playarea: dict | None = None
    spots: list[dict] = field(default_factory=list)

    # ---- 身份 ----
    @property
    def boss_id(self) -> int | None:
        for r in self.flags:
            if r.get('targetBoss') is not None:
                return _i(r['targetBoss'])
        return None

    @property
    def rare_map(self) -> int | None:
        for r in self.flags:
            if r.get('rareMap') is not None:
                return _i(r['rareMap'])
        return None

    @property
    def combo(self) -> tuple[int, int] | None:
        if self.flags and self.boss_id is not None and self.rare_map is not None:
            return (self.boss_id, self.rare_map)
        return None

    @property
    def event_modifier(self) -> int | None:
        """这个 pid 在地图类型行之外的那条 modifierSet=0 行里填的 modifier。"""
        cand = [r for r in self.flags
                if _i(r.get('modifierSet')) == 0 and _i(r.get('eventFlag')) not in MAPTYPE_FLAGS]
        return _i(cand[-1].get('modifier')) if cand else None

    @property
    def boss_modifier(self) -> tuple[int | None, int | None]:
        pa = self.playarea or {}
        return (_i(pa.get('bossModifier1')) if pa else None,
                _i(pa.get('bossModifier2')) if pa else None)

    @property
    def spot_count(self) -> int:
        return len(self.spots)


@dataclass
class PatternSet:
    """一个 MapPatternSet 行 + 它名下的 pattern。"""
    sid: int
    name: str
    row: dict = field(default_factory=dict)
    patterns: list[Pattern] = field(default_factory=list)

    @property
    def group(self) -> int:
        return self.sid // GROUP_SIZE

    @property
    def count(self) -> int:
        return len(self.patterns)

    @property
    def declared_count(self) -> int:
        return _i(self.row.get('patternCount'))

    @property
    def combo(self) -> tuple[int, int] | None:
        for p in self.patterns:
            c = p.combo
            if c:
                return c
        return None

    @property
    def boss_id(self) -> int | None:
        c = self.combo
        return c[0] if c else None

    @property
    def rare_map(self) -> int | None:
        c = self.combo
        return c[1] if c else None


# ---------------------------------------------------------------- 规划对象

@dataclass
class Plan:
    """一次结构/字段改动的预演结果。dry-run 只产出它，不落盘。"""
    op: str
    title: str
    ok: bool = True
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)

    set_edits: list[dict] = field(default_factory=list)      # {sid, field, old, new}
    count_edits: list[dict] = field(default_factory=list)    # {sid, old, new}
    new_sets: list[dict] = field(default_factory=list)       # {sid, name, combo, copy_from}
    removed_sets: list[int] = field(default_factory=list)
    new_pids: list[dict] = field(default_factory=list)       # {pid, set, source_pid, flags, spots}
    removed_pids: list[int] = field(default_factory=list)
    moves: list[dict] = field(default_factory=list)          # {set, old_pid, new_pid}

    flag_row_edits: list[dict] = field(default_factory=list)  # {pid, row_id, field, old, new}
    flag_adds: list[dict] = field(default_factory=list)       # {pid, source_row, eventFlag, modifier, modifierSet}
    flag_removes: list[int] = field(default_factory=list)     # flag 行 id
    area_edits: list[dict] = field(default_factory=list)
    spot_edits: list[dict] = field(default_factory=list)

    # 地点行级操作（Step 3：载入 pattern 改地点）
    spot_adds: list[dict] = field(default_factory=list)       # {pid, source_row, attachId, tile, variationId, mapIndex}
    spot_removes: list[int] = field(default_factory=list)     # 行 id
    spot_field_edits: list[dict] = field(default_factory=list)  # {row_id, field, old, new}
    area_field_edits: list[dict] = field(default_factory=list)  # {pid, field, old, new}

    # 影响面统计（给报表用）
    added_rows: dict[str, int] = field(default_factory=dict)
    touched_rows: dict[str, int] = field(default_factory=dict)

    def fail(self, msg: str) -> 'Plan':
        self.ok = False
        self.errors.append(msg)
        return self

    def summary(self) -> list[str]:
        out = [f'[{self.op}] {self.title}  → {"可以执行" if self.ok else "不能执行"}']
        for e in self.errors:
            out.append(f'   ✗ {e}')
        for w in self.warnings:
            out.append(f'   ! {w}')
        for n in self.notes:
            out.append(f'   · {n}')
        for c in self.count_edits:
            out.append(f"   patternCount: set {c['sid']}  {c['old']} → {c['new']}")
        for s in self.new_sets:
            out.append(f"   新建 set {s['sid']}（{s['name']}）照着 {s['copy_from']} 抄")
        if self.new_pids:
            for p in self.new_pids:
                out.append(f"   新增 pid {p['pid']}（set {p['set']}，抄自 pid {p['source_pid']}："
                           f"{p['flags']} 条 flag + 1 条 playarea + {p['spots']} 个地点）")
        if self.removed_pids:
            out.append(f"   删除 pid {sorted(self.removed_pids)}")
        if self.removed_sets:
            out.append(f"   删除 set {sorted(self.removed_sets)}")
        if self.moves:
            head = ', '.join(f"{m['old_pid']}→{m['new_pid']}" for m in self.moves[:8])
            more = ' …' if len(self.moves) > 8 else ''
            out.append(f"   pid 平移 {len(self.moves)} 个：{head}{more}")
        if self.set_edits:
            head = ', '.join(f"{e['field']}: {e['old']}→{e['new']}" for e in self.set_edits[:8])
            more = ' …' if len(self.set_edits) > 8 else ''
            out.append(f"   set 行改 {len(self.set_edits)} 个字段：{head}{more}")
        if self.flag_row_edits:
            out.append(f"   flag 行改 {len(self.flag_row_edits)} 个字段")
        for k, v in self.added_rows.items():
            out.append(f'   新增行 {k}: {v}')
        if self.spot_adds:
            out.append(f"   加地点：{len(self.spot_adds)} 个")
        if self.spot_removes:
            out.append(f"   删地点：{len(self.spot_removes)} 个")
        if self.spot_field_edits:
            out.append(f"   改地点字段：{len(self.spot_field_edits)} 处")
        if self.area_field_edits:
            out.append(f"   改缩圈/夜王字段：{len(self.area_field_edits)} 处")
        for k, v in self.touched_rows.items():
            out.append(f'   改 patternId 行 {k}: {v}')
        return out


@dataclass
class Issue:
    level: str          # error / warn / ok
    msg: str
    table: str = ''
    sid: int | None = None
    pid: int | None = None


# ---------------------------------------------------------------- 模型

class PatternModel:
    """一个 param 目录里的 set / pattern 全量模型（只读）。"""

    def __init__(self, params):
        self.p = params
        self.sets: dict[int, PatternSet] = {}
        self.patterns: dict[int, Pattern] = {}
        self.groups: dict[int, dict] = {}   # 成组点：代表 attachId → 组规则（由 server 注入）
        # 空 set 的身份（创建时选了夜王/地图类型，但没有 flag 行可存）→ sid: (boss, rare)
        # 由 server 从 work\custom_sets.json 注入并维护
        self.set_combos: dict[int, tuple[int, int]] = {}
        # 当前地图校准过的 attach 池（随机种子用，由 server 注入）
        self.attach_pool: list[int] = []
        # 当前地图校准留下的点（随机时的地点集合，由 server 注入）
        self.calib_points: list[int] = []
        # 随机表勾选的参与项（attach / playarea / night / tiles），空 = 全选
        self.random_sel: dict = {}
        # 新建筑（名称表里手工登记的 tile）：attachId → set(tile)，
        # 只含「这个点位有资格刷出的新建筑」。由 server 按「预设 attach 点 + 联通性传播」算好注入。
        self.new_tiles: dict[int, set] = {}
        self.base_combos = self._load_base_combos()
        self.boss_names = self._load_boss_names()
        self._load()
        # 随机种子要用：tile → 变体 / 官方用法。直接读表（PatternModel 里原来没有）
        try:
            self.variation = self.p.rows('SmallBaseMapVariationParam')
        except Exception:  # noqa: BLE001
            self.variation = {}

    # ---- 载入 ----
    def _load(self):
        set_rows = self.p.rows(T_SET)
        flag_rows = self.p.rows(T_FLAG)
        area_rows = self.p.rows(T_AREA)
        spot_rows = self.p.rows(T_SPOT)

        for sid, row in set_rows.items():
            self.sets[sid] = PatternSet(sid=sid, name=(row.get('_name') or '').strip(), row=dict(row))

        by_pid: dict[int, Pattern] = {}
        for r in flag_rows.values():
            pid = _i(r.get('patternId'))
            pt = by_pid.get(pid)
            if pt is None:
                pt = by_pid[pid] = Pattern(pid=pid)
            pt.flags.append(dict(r))
        for r in area_rows.values():
            pid = _i(r.get('patternId'))
            pt = by_pid.get(pid)
            if pt is None:
                pt = by_pid[pid] = Pattern(pid=pid)
            pt.playarea = dict(r)
        for r in spot_rows.values():
            pid = _i(r.get('patternId'))
            pt = by_pid.get(pid)
            if pt is None:
                pt = by_pid[pid] = Pattern(pid=pid)
            pt.spots.append(dict(r))

        for pid, pt in by_pid.items():
            pt.flags.sort(key=lambda r: _i(r.get('_id')))
            pt.spots.sort(key=lambda r: _i(r.get('_id')))
            self.patterns[pid] = pt
            sid = None
            if pt.flags:
                sid = _i(pt.flags[0].get('patternSetId'), -1)
            if sid is not None and sid in self.sets:
                self.sets[sid].patterns.append(pt)

        for st in self.sets.values():
            st.patterns.sort(key=lambda p: p.pid)

    def _load_base_combos(self) -> set[tuple[int, int, int]]:
        out = set()
        if not self.p.has(T_BASE):
            return out
        for r in self.p.rows(T_BASE).values():
            out.add((_i(r.get('eventFlag')), _i(r.get('modifier')), _i(r.get('modifierSet'))))
        return out

    def _load_boss_names(self) -> dict[int, str]:
        out = {}
        if self.p.has(T_BOSS):
            for rid, r in self.p.rows(T_BOSS).items():
                nm = (r.get('_name') or '').strip()
                if nm:
                    out[rid] = nm
        # 兜底：游戏原始 bin 的 NightBossMenuParam 名字常是空的 → 用随包的 boss_names.json
        try:
            from pathlib import Path
            f = Path(__file__).resolve().parents[2] / 'src' / 'data' / 'boss_names.json'
            for k, v in json.loads(f.read_text(encoding='utf-8')).items():
                if str(k).isdigit():
                    out.setdefault(int(k), v)
        except Exception:  # noqa: BLE001
            pass
        return out

    # ---- 分组与编号 ----
    def groups(self) -> dict[int, list[PatternSet]]:
        out: dict[int, list[PatternSet]] = {}
        for st in self.sets.values():
            out.setdefault(st.group, []).append(st)
        for v in out.values():
            v.sort(key=lambda s: s.sid)
        return out

    def group_of(self, sid: int) -> int:
        return sid // GROUP_SIZE

    def expected_pid(self, sid: int, index: int) -> int:
        """这个 set 的第 index 个 pattern 按规则应该拿到的 pid。"""
        grp = self.group_of(sid)
        base = grp * GROUP_SIZE
        off = 0
        for st in sorted(self.sets.values(), key=lambda s: s.sid):
            if self.group_of(st.sid) != grp:
                continue
            if st.sid == sid:
                return base + off + index
            off += st.count
        return base + off + index

    def pid_range(self, sid: int) -> tuple[int, int] | None:
        st = self.sets.get(sid)
        if not st or not st.patterns:
            return None
        return (self.expected_pid(sid, 0), self.expected_pid(sid, st.count - 1))

    def assignment_errors(self) -> list[dict]:
        """实测 pid 与「分组前缀和」规则是否一致。"""
        bad = []
        for st in self.sets.values():
            for i, p in enumerate(st.patterns):
                want = self.expected_pid(st.sid, i)
                if p.pid != want:
                    bad.append({'set': st.sid, 'expected': want, 'actual': p.pid, 'index': i})
        return bad

    # ---- 查询辅助 ----
    def set(self, sid: int) -> PatternSet | None:
        return self.sets.get(sid)

    def pattern(self, pid: int) -> Pattern | None:
        return self.patterns.get(pid)

    def boss_name(self, bid) -> str:
        if bid is None:
            return '—'
        return self.boss_names.get(bid) or f'Boss {bid}'

    def combo_text(self, combo) -> str:
        if not combo:
            return '—'
        return f'{self.boss_name(combo[0])} · {RAREMAP_NAMES.get(combo[1], combo[1])}'

    def find_official_set(self, boss: int, rare: int) -> int | None:
        """找官方里 (夜王, 地图类型) 对得上的 set；优先非自建、非 DLC 块。"""
        cands = []
        for st in self.sets.values():
            if st.combo != (boss, rare):
                continue
            cands.append(st)
        if not cands:
            return None
        cands.sort(key=lambda s: (s.name.startswith('[Custom]'), s.group, s.sid))
        return cands[0].sid

    # ---- 池子 ----
    def pool_of(self, sid: int) -> dict:
        st = self.sets.get(sid)
        if not st:
            return {}
        ev = Counter(p.event_modifier for p in st.patterns if p.event_modifier is not None)
        b1 = Counter(p.boss_modifier[0] for p in st.patterns if p.boss_modifier[0] is not None)
        b2 = Counter(p.boss_modifier[1] for p in st.patterns if p.boss_modifier[1] is not None)
        return {'event': dict(ev), 'night1': dict(b1), 'night2': dict(b2)}

    def declared_pool(self, sid: int) -> dict:
        st = self.sets.get(sid)
        if not st:
            return {}
        row = st.row
        ev = {}
        for i in range(1, 9):
            c = _i(row.get(f'eventModifier{i}_Count'))
            if c:
                ev[_i(row.get(f'eventModifier{i}'))] = c
        n1 = {}
        for i in range(1, 17):
            c = _i(row.get(f'night1BossModifier{i}_Count'))
            if c:
                n1[_i(row.get(f'night1BossModifier{i}'))] = c
        n2 = {}
        for i in range(1, 17):
            c = _i(row.get(f'night2BossModifier{i}_Count'))
            if c:
                n2[_i(row.get(f'night2BossModifier{i}'))] = c
        return {'event': ev, 'night1': n1, 'night2': n2}

    def pool_mismatch(self, sid: int) -> bool:
        return self.pool_of(sid) != self.declared_pool(sid)

    # ---- 校验 ----
    def validate(self) -> list[Issue]:
        out: list[Issue] = []
        attach = self.p.rows(T_ATTACH) if self.p.has(T_ATTACH) else {}
        var = self.p.rows(T_VAR) if self.p.has(T_VAR) else {}

        # 1) patternCount == 实际
        for st in self.sets.values():
            if st.declared_count != st.count:
                out.append(Issue('error', f'set {st.sid} 声明 patternCount={st.declared_count}，'
                                         f'实际 {st.count} 个 pattern', T_SET, st.sid))

        # 2) 组内 pid 连续 + 不重复
        seen = set()
        for grp, sets in self.groups().items():
            pids = []
            for st in sets:
                pids += [p.pid for p in st.patterns]
            if len(set(pids)) != len(pids):
                dup = [x for x, n in Counter(pids).items() if n > 1]
                out.append(Issue('error', f'{grp} 组有重复 pid：{sorted(dup)[:10]}', T_FLAG))
            if pids:
                want = set(range(pids[0], pids[0] + len(pids)))
                miss = sorted(want - set(pids))
                extra = sorted(set(pids) - want)
                if miss:
                    out.append(Issue('error', f'{grp} 组 pid 断档：{miss[:10]}', T_FLAG))
                if extra:
                    out.append(Issue('error', f'{grp} 组 pid 越界：{extra[:10]}', T_FLAG))

        # 3) 每个 pid 至少 1 条 flag、恰好 1 条 playarea
        for p in self.patterns.values():
            if not p.flags:
                out.append(Issue('error', f'pid {p.pid} 没有 flag 行', T_FLAG, None, p.pid))
            if p.playarea is None:
                out.append(Issue('error', f'pid {p.pid} 没有 playarea 行', T_AREA, None, p.pid))

        # 4) 同一 set 内 targetBoss / rareMap 一致
        for st in self.sets.values():
            combos = {p.combo for p in st.patterns if p.combo}
            if len(combos) > 1:
                out.append(Issue('error', f'set {st.sid} 内 pattern 的组合不一致：{sorted(map(str, combos))}',
                                 T_FLAG, st.sid))

        # 5) flag 三元组必须在 base 表里（只 warn 一次，官方自己也有 10 来条跨族借用）
        if self.base_combos:
            for p in self.patterns.values():
                for r in p.flags:
                    key = (_i(r.get('eventFlag')), _i(r.get('modifier')), _i(r.get('modifierSet')))
                    if key[0] == 0 and key[1] == 0:
                        continue
                    if key in self.base_combos or key[0] in FLAG_WHITELIST:
                        continue
                    out.append(Issue('info', f'pid {p.pid} 三元组 {key} 不在 LotBaseMapPatternFlag 里',
                                     T_FLAG, None, p.pid))

        # 6) spots 引用存在
        #   2xxx 是官方"空壳 tile"（只有 define、没有变体行），官方大量在用 → 不报
        for p in self.patterns.values():
            for r in p.spots:
                aid = _i(r.get('attachId'))
                if attach and aid and aid not in attach:
                    out.append(Issue('error', f'pid {p.pid} 的 attachId {aid} 不存在', T_SPOT, None, p.pid))

        # 7) mapIndex：官方并不按文件顺序编号（会先 1 后 0），所以只查「同一 pid 同一 tile 内重复」
        for p in self.patterns.values():
            seen: dict[int, set] = {}
            for r in p.spots:
                t = _i(r.get('smallBaseMapId'))
                idx = _i(r.get('mapIndex'))
                s = seen.setdefault(t, set())
                if idx in s:
                    out.append(Issue('error', f'pid {p.pid} tile {t} 的 mapIndex {idx} 重复', T_SPOT, None, p.pid))
                    break
                s.add(idx)

        # 8) variationId：只在这个 tile 真有变体档位时才查
        #    （4xxx 里有一批 tile 有行但全 0，官方照样填 variationId；2xxx 干脆没有行）
        for p in self.patterns.values():
            for r in p.spots:
                vid = _i(r.get('variationId'))
                if not vid:
                    continue
                tile = _i(r.get('smallBaseMapId'))
                row = var.get(tile) or {}
                if not any(row.get(f'variationValue_{i}') for i in range(1, 11)):
                    continue
                if not row.get(f'variationValue_{vid + 1}'):
                    out.append(Issue('warn', f'pid {p.pid} tile {tile} 的 variationId={vid} 没有这一档',
                                     T_SPOT, None, p.pid))

        # 9) 池子字段 vs 实际 pattern：**官方自己就有 28 处对不上**，所以只作提示
        for st in self.sets.values():
            if st.patterns and self.pool_mismatch(st.sid):
                out.append(Issue('info', f'set {st.sid} 的池子字段与实际 pattern 对不上'
                                         f'（官方也有这种情况；可一键重算）', T_SET, st.sid))

        if not out:
            out.append(Issue('ok', '全部检查通过'))
        return out

    # ---------------------------------------------------------------- 规划

    def _shift_map(self, grp: int, from_pid: int, delta: int, skip: set[int] | None = None) -> list[dict]:
        """同组里 pid >= from_pid 的 pattern 平移 delta。"""
        skip = skip or set()
        out = []
        for p in sorted(self.patterns.values(), key=lambda x: x.pid):
            if p.pid in skip:
                continue
            if self._group_of_pid(p.pid) != grp:
                continue
            if p.pid >= from_pid:
                out.append({'old_pid': p.pid, 'new_pid': p.pid + delta})
        return out

    def _group_of_pid(self, pid: int) -> int:
        # pid 的组 = 它所属 set 的组（用 flag 行的 patternSetId 反查）
        p = self.patterns.get(pid)
        if p and p.flags:
            return _i(p.flags[0].get('patternSetId')) // GROUP_SIZE
        return pid // GROUP_SIZE

    def _row_counts_for_moves(self, moves: list[dict]) -> dict[str, int]:
        old = {m['old_pid'] for m in moves}
        c = {T_FLAG: 0, T_AREA: 0, T_SPOT: 0}
        for pid in old:
            p = self.patterns.get(pid)
            if not p:
                continue
            c[T_FLAG] += len(p.flags)
            c[T_AREA] += 1 if p.playarea else 0
            c[T_SPOT] += len(p.spots)
        return c

    def plan_create_set(self, boss: int, rare: int, name: str | None = None,
                        fields: dict | None = None, copy_pools: bool = False) -> Plan:
        sid = max(self.sets) + 1 if self.sets else 0
        src = self.find_official_set(boss, rare)
        plan = Plan(op='create_set', title=f'新建 set：{self.combo_text((boss, rare))}')
        if src is None:
            return plan.fail(f'官方没有 (夜王 {boss}, 地图类型 {rare}) 这个组合的 set，没法照抄')
        src_set = self.sets.get(src)
        row = {k: v for k, v in src_set.row.items() if not k.startswith('_')}
        row['patternCount'] = 0
        # 池子（modifier 字段）：默认清 0（空 set 就是 0 个）；
        # 需要「照抄官方」池子时传 copy_pools=True —— 整段池子连同计数一起抄过来
        if not copy_pools:
            for i in range(1, 9):
                row[f'eventModifier{i}'] = 0
                row[f'eventModifier{i}_Count'] = 0
            for grp in ('night1BossModifier', 'night2BossModifier'):
                for i in range(1, 17):
                    row[f'{grp}{i}'] = 0
                    row[f'{grp}{i}_Count'] = 0
        if fields:
            row.update(fields)
        nm = name or f'{src_set.name} (Custom)'
        plan.new_sets.append({'sid': sid, 'name': nm, 'combo': (boss, rare),
                              'copy_from': src, 'row': row})
        plan.notes.append(f'set id = {sid}（表尾），落 {sid // GROUP_SIZE} 组')
        first_pid = self.expected_pid(sid, 0)
        plan.notes.append(f'它第一个 pattern 的 pid 会是 {first_pid}')
        pool_txt = '池子照抄官方' if copy_pools else '池子清 0（空 set）'
        plan.notes.append(f'其余字段照抄 set {src}（{src_set.name}），patternCount=0，{pool_txt}')
        return plan

    def plan_insert_pattern(self, sid: int, source_pid: int | None = None,
                            at: int | None = None, combo: tuple[int, int] | None = None,
                            night: tuple[int, int] | None = None,
                            recompute_pools: bool = True) -> Plan:
        st = self.sets.get(sid)
        plan = Plan(op='insert_pattern', title=f'在 set {sid} 插入一个 pattern')
        if not st:
            return plan.fail(f'set {sid} 不存在')
        src_pid = source_pid if source_pid is not None else (st.patterns[0].pid if st.patterns else None)
        if src_pid is None:
            return plan.fail('这个 set 里没有可照抄的 pattern，请指定源 pid')
        src = self.patterns.get(src_pid)
        if not src:
            return plan.fail(f'源 pid {src_pid} 不存在')
        if src.playarea is None:
            return plan.fail(f'源 pid {src_pid} 没有 playarea 行')

        idx = st.count if at is None else max(0, min(at, st.count))
        grp = st.group
        base = grp * GROUP_SIZE
        off = 0
        for s2 in sorted(self.sets.values(), key=lambda s: s.sid):
            if s2.group != grp:
                continue
            if s2.sid == sid:
                break
            off += s2.count
        new_pid = base + off + idx

        # 组合：默认沿用这个 set 的身份；空 set 用「创建时记下来的身份」；最后才退源 pid
        target_combo = (combo or st.combo or self.set_combos.get(sid) or src.combo)
        if target_combo is None:
            return plan.fail('这个 set 没有身份（空 set），请指定 combo=(夜王, 地图类型)')
        if src.combo and src.combo != target_combo:
            plan.warnings.append(f'源 pid {src_pid} 的组合是 {self.combo_text(src.combo)}，'
                                 f'插入后会改写成 {self.combo_text(target_combo)}')

        # 归一化参照：新 set 用官方同组合 set 的第一个 pattern；已有 pattern 的 set 用它自己的第一个
        ref = None
        if st.patterns:
            ref = st.patterns[0]
        else:
            off_sid = self.find_official_set(*target_combo)
            if off_sid is not None and self.sets[off_sid].patterns:
                ref = self.sets[off_sid].patterns[0]

        ev_v = src.event_modifier
        n1_v, n2_v = (ref.boss_modifier if ref else src.boss_modifier)
        if night is not None:           # 验证用：强制指定夜晚 BOSS 修饰（做识别标记）
            n1_v, n2_v = night
            plan.notes.append(f'夜晚 BOSS 被强制指定为 {n1_v} / {n2_v}（验证标记）')

        moves = self._shift_map(grp, new_pid, +1)
        plan.moves = moves
        plan.new_pids.append({
            'pid': new_pid, 'set': sid, 'source_pid': src_pid,
            'combo': target_combo,
            'maptype_flag': maptype_flag(target_combo[1]),
            'maptype_mod': maptype_mod(target_combo[1]),
            'night': (n1_v, n2_v),
            'ref_pid': ref.pid if ref else None,
            'flags': len(src.flags), 'spots': src.spot_count,
        })
        plan.count_edits.append({'sid': sid, 'old': st.declared_count, 'new': st.declared_count + 1})
        plan.added_rows = {T_FLAG: len(src.flags), T_AREA: 1, T_SPOT: len(src.spots)}
        plan.touched_rows = self._row_counts_for_moves(moves)

        # 池子（个数）跟着 +1（验证/照抄场景可以关掉）
        if recompute_pools:
            pools = self.pool_of(sid)
            ev, n1, n2 = dict(pools['event']), dict(pools['night1']), dict(pools['night2'])
            if ev_v is not None:
                ev[ev_v] = ev.get(ev_v, 0) + 1
            if n1_v is not None:
                n1[n1_v] = n1.get(n1_v, 0) + 1
            if n2_v is not None:
                n2[n2_v] = n2.get(n2_v, 0) + 1
            plan.set_edits.extend(self._pool_field_edits(sid, ev, n1, n2))
        else:
            plan.notes.append('池子字段保持原样（照抄），不随本次插入重算')

        plan.notes.append(f'插在第 {idx + 1} 个（set 内顺序），新 pid = {new_pid}')
        plan.notes.append(f'同组平移 {len(moves)} 个 pid（{grp} 组），其它组不受影响')
        plan.notes.append(f'克隆内容：{len(src.flags)} 条 flag + 1 条 playarea + {src.spot_count} 个地点；'
                          f'flag 的 targetBoss/rareMap/地图类型旗标会改成 {self.combo_text(target_combo)}'
                          + (f'，夜间 BOSS 参照 pid {ref.pid}' if ref else ''))
        return plan

    def _attach_tiles(self) -> dict:
        """attachId → 官方种子里在这个位置用过的 tile 集合（随机种子用，带缓存）。

        注意合并「孪生号」：attach 101 和 2101 是同一个世界位置（坐标完全一样），
        DLC 的锻造村 / 毒池（tile 5000/5001/5010/5011…）只挂在 21xx 那边，
        不合并的话基础点位随机永远选不到锻造村/毒池。
        """
        if getattr(self, '_at_cache', None) is None:
            out: dict[int, set] = {}
            for pt in self.patterns.values():
                for r in pt.spots:
                    a, t = _i(r.get('attachId')), _i(r.get('smallBaseMapId'))
                    if not (a and t):
                        continue
                    out.setdefault(a, set()).add(t)
                    # 只合并 ±2000 的 DLC 孪生（101 ↔ 2101，坐标完全相同）。
                    # 不要用 ±1000/±3000 —— 那会把 1103 并进 2103（不同位置）。
                    for off in (-2000, 2000):
                        if a + off > 0:
                            out.setdefault(a + off, set()).add(t)
            self._at_cache = out
        return self._at_cache

    def _variants_of(self, tile: int) -> list:
        v = self.variation.get(tile) or {}
        return [slot - 1 for slot in range(1, 11) if v.get(f'variationValue_{slot}')]

    def _night_sets(self):
        """官方出现过的第一晚 / 第二晚 BOSS 集合（两晚不混），以及 bossId→modifier。"""
        n1, n2, mods = set(), set(), {}
        for pt in self.patterns.values():
            r = pt.playarea
            if not r:
                continue
            b1, m1 = _i(r.get('bossId1')), _i(r.get('bossModifier1'))
            b2, m2 = _i(r.get('bossId2')), _i(r.get('bossModifier2'))
            if b1 > 0:
                n1.add(b1)
                if m1 is not None:
                    mods.setdefault(b1, m1)
            if b2 > 0:
                n2.add(b2)
                if m2 is not None:
                    mods.setdefault(b2, m2)
        return sorted(n1), sorted(n2), mods

    def _area_candidates(self, rare: int | None = None):
        """缩圈候选。传 rare 时只取这张地图类型用过的（不会给 limveld 选出大空洞的缩圈）。"""
        a1, a2 = set(), set()
        for pt in self.patterns.values():
            r = pt.playarea
            if not r:
                continue
            if rare is not None and pt.rare_map != rare:
                continue
            x, y = _i(r.get('playArea1')), _i(r.get('playArea2'))
            if x > 0:
                a1.add(x)
            if y > 0:
                a2.add(y)
        return sorted(a1), sorted(a2)

    def plan_random_pattern(self, sid: int, opts: dict | None = None) -> Plan:
        """在 set 末尾加一个「随机种子」：克隆同地图类型的官方种子，再按勾选项随机内容。

        opts: {attach: 地点(建筑+变体)随机, playarea: 缩圈随机, night: 夜晚BOSS随机}
        - 组点（大空洞那 4 组）沿用模板，不参与随机（组必须成套，随机容易破坏）
        - 夜晚 BOSS 分两晚随机：第一晚只从「官方第一晚 BOSS」里抽，第二晚同理，绝不混
        """
        import random as _r
        opts = opts or {}
        do_attach = bool(opts.get('attach', True))
        do_area = bool(opts.get('playarea', False))
        do_night = bool(opts.get('night', False))

        st = self.sets.get(sid)
        plan = Plan(op='random_pattern', title=f'在 set {sid} 加一个随机种子')
        if not st:
            return plan.fail(f'set {sid} 不存在')
        combo = st.combo or self.set_combos.get(sid)
        if not combo:
            return plan.fail('这个 set 还没有身份（夜王 + 地图类型），先在「新建 set」时选好')
        rare = int(combo[1])

        cands = [pt for s2 in self.sets.values() if not s2.name.startswith('[Custom]')
                 for pt in s2.patterns if pt.rare_map == rare]
        if not cands:
            return plan.fail(f'官方没有地图类型 {rare} 的种子可以当模板')
        src = _r.choice(cands)
        plan.notes.append(f'模板种子：pid {src.pid}（{self.combo_text(src.combo)}，随机挑的）')

        # 新 pid：落在 set 末尾
        idx = st.count
        grp = st.group
        base = grp * GROUP_SIZE
        off = sum(s2.count for s2 in sorted(self.sets.values(), key=lambda x: x.sid)
                  if s2.group == grp and s2.sid < sid)
        new_pid = base + off + idx
        plan.moves = self._shift_map(grp, new_pid, +1)

        # ---- 地点：只改「模板里有且勾选了」的点位，建筑按全局权重随机 ----
        # 没勾的点位保持模板原样；模板没有的点位不额外加（数量跟模板走）。
        spot_over: dict = {}
        if do_attach:
            group_members = {int(a) for g in (self.groups or {}).values()
                             for a in (g.get('members') or [])}
            sel_attach = set(int(x) for x in (self.random_sel.get('attach') or []))
            tile_w = {int(k): int(v) for k, v in (self.random_sel.get('tiles') or {}).items()
                      if int(v) > 0}
            if not tile_w:
                # 没配置权重 → 默认「所有候选建筑权重 10」（官方候选 + 新建筑）
                at = self._attach_tiles()
                tids = set()
                for a in (self.calib_points or []):
                    tids |= set(at.get(int(a)) or set())
                for ts in (self.new_tiles or {}).values():
                    tids |= set(ts)
                tile_w = {int(t): 10 for t in tids}
            # 名称表登记的新建筑：默认权重 10（用户可以在随机表里改）
            for ts in (self.new_tiles or {}).values():
                for t in ts:
                    tile_w.setdefault(int(t), 10)
            var_w = self.random_sel.get('variants') or {}
            tiles_of = self._attach_tiles()
            # 监牢点位（候选全是 4650/4660/4670/4680）同一种子里不能刷同一个「建筑+变体」，
            # 否则游戏里监牢打不开。默认开，可在随机表里关掉。
            lock_jail = self.random_sel.get('lock_jail', True)
            JAIL_TILES = {4650, 4660, 4670, 4680}
            used_jail = set()
            if not tile_w:
                plan.warnings.append('建筑权重表是空的，地点不会随机')
            else:
                changed = 0
                kept = 0
                skipped = 0
                dedup = 0
                for i, r in enumerate(src.spots):
                    aid = _i(r.get('attachId'))
                    if aid in group_members:      # 组点保持模板（必须成套）
                        continue
                    if sel_attach and aid not in sel_attach:
                        kept += 1
                        continue                  # 没勾 → 保持模板原样
                    # 候选 = 该点位自己官方用过的（已含 ±2000 孪生）+ 这个点位有资格的新建筑，
                    # 再按全局权重过滤。绝不能从「全部建筑」里抽 —— 否则野外 BOSS 点会长出建筑。
                    own = set(int(t) for t in (tiles_of.get(aid) or ()))
                    extra = set(int(t) for t in (self.new_tiles.get(aid) or ()))
                    cand = [t for t in (own | extra) if tile_w.get(t, 0) > 0]
                    if not cand:
                        kept += 1                 # 这个点位没有可用建筑 → 保持模板
                        skipped += 1
                        continue
                    is_jail = lock_jail and own and own <= JAIL_TILES
                    if is_jail:
                        # 枚举可用的 (建筑, 变体)，排掉本种子已经用过的组合
                        combos = []
                        for t in cand:
                            vmap = {int(k): int(v) for k, v in (var_w.get(t) or {}).items()
                                    if int(v) > 0}
                            if not vmap:
                                # 没配置变体权重 → 默认该 tile 真实存在的变体，权重 10
                                vmap = {v: 10 for v in self._variants_of(t)} or {0: 1}
                            for v, vw in vmap.items():
                                if (t, v) not in used_jail:
                                    combos.append((t, v, tile_w[t] * vw))
                        if not combos:
                            kept += 1
                            skipped += 1
                            continue
                        pick = _r.choices(range(len(combos)), weights=[c[2] for c in combos], k=1)[0]
                        tile, var = combos[pick][0], combos[pick][1]
                        used_jail.add((tile, var))
                        dedup += 1
                    else:
                        tile = _r.choices(cand, weights=[tile_w[t] for t in cand], k=1)[0]
                        vmap = {int(k): int(v) for k, v in (var_w.get(tile) or {}).items()
                                if int(v) > 0}
                        if not vmap:
                            vmap = {v: 10 for v in self._variants_of(tile)} or {0: 1}
                        vids = list(vmap)
                        vs = [vmap[v] for v in vids]
                        var = _r.choices(vids, weights=vs, k=1)[0]
                    spot_over[i] = {'attachId': aid, 'tile': tile, 'variationId': var}
                    changed += 1
                plan.notes.append(
                    f'地点：模板 {len(src.spots)} 个 → 随机了 {changed} 个，'
                    f'保持原样 {kept} 个'
                    + (f'（{skipped} 个没有可用建筑）' if skipped else '')
                    + (f'，监牢去重 {dedup} 个' if dedup else ''))

        # ---- 缩圈随机（只在该地图类型的候选里选）----
        area_over = {}
        if do_area:
            a1, a2 = self._area_candidates(rare)
            sel = self.random_sel.get('playarea') or []
            if sel:
                h1 = [x for x in a1 if x in sel]
                h2 = [x for x in a2 if x in sel]
                if h1:
                    a1 = h1
                if h2:
                    a2 = h2
            if a1:
                area_over['playArea1'] = _r.choice(a1)
            if a2:
                area_over['playArea2'] = _r.choice(a2)
            plan.notes.append(f'缩圈随机（该地图候选 {len(a1)}/{len(a2)} 个）：{area_over}')

        # ---- 夜晚 BOSS 随机（两晚分开）----
        night = (None, None)
        if do_night:
            n1, n2, mods = self._night_sets()
            sel = self.random_sel.get('night') or []
            if sel:
                n1 = [x for x in n1 if x in sel] or n1
                n2 = [x for x in n2 if x in sel] or n2
            m1 = mods.get(_r.choice(n1)) if n1 else None
            m2 = mods.get(_r.choice(n2)) if n2 else None
            night = (m1, m2)
            plan.notes.append(f'夜晚 BOSS 随机：第一晚 modifier {m1} / 第二晚 modifier {m2}'
                              f'（第一晚候选 {len(n1)} 个、第二晚 {len(n2)} 个）')
            if not n1 or not n2:
                plan.warnings.append('没有找到足够的夜晚 BOSS 候选')

        plan.new_pids.append({
            'pid': new_pid, 'set': sid, 'source_pid': src.pid, 'combo': tuple(combo),
            'maptype_flag': maptype_flag(rare), 'maptype_mod': maptype_mod(rare),
            'night': night,
            'ref_pid': src.pid,
            'flags': len(src.flags),
            'spots': src.spot_count,
            'spot_overrides': spot_over,
            'playarea_overrides': area_over,
        })
        plan.count_edits.append({'sid': sid, 'old': st.declared_count,
                                 'new': st.declared_count + 1})
        plan.added_rows = {T_FLAG: len(src.flags), T_AREA: 1, T_SPOT: len(src.spots)}
        plan.touched_rows = self._row_counts_for_moves(plan.moves)
        plan.notes.append(f'新 pid = {new_pid}（set {sid} 末尾）')
        plan.notes.append(f'同组平移 {len(plan.moves)} 个 pid')
        return plan

    def plan_delete_pattern(self, pid: int) -> Plan:
        p = self.patterns.get(pid)
        plan = Plan(op='delete_pattern', title=f'删除 pid {pid}')
        if not p:
            return plan.fail(f'pid {pid} 不存在')
        sid = _i(p.flags[0].get('patternSetId'), -1) if p.flags else -1
        st = self.sets.get(sid)
        if not st:
            return plan.fail(f'pid {pid} 找不到所属 set')
        if st.count <= 1:
            plan.warnings.append('这是这个 set 里唯一的 pattern，删完它就是一个空 set（合法，官方也有）')
        grp = st.group
        moves = self._shift_map(grp, pid + 1, -1, skip={pid})
        plan.moves = moves
        plan.removed_pids.append(pid)
        plan.count_edits.append({'sid': sid, 'old': st.declared_count, 'new': st.declared_count - 1})
        plan.added_rows = {}
        plan.touched_rows = self._row_counts_for_moves(moves)

        # 池子（个数）跟着 -1
        pools = self.pool_of(sid)
        ev, n1, n2 = dict(pools['event']), dict(pools['night1']), dict(pools['night2'])
        ev_v = p.event_modifier
        n1_v, n2_v = p.boss_modifier
        for d, v in ((ev, ev_v), (n1, n1_v), (n2, n2_v)):
            if v is not None:
                d[v] = max(0, d.get(v, 0) - 1)
        plan.set_edits.extend(self._pool_field_edits(sid, ev, n1, n2))

        plan.notes.append(f'删除 {len(p.flags)} 条 flag + 1 条 playarea + {len(p.spots)} 个地点')
        plan.notes.append(f'同组平移 {len(moves)} 个 pid（{grp} 组）')
        return plan

    def plan_delete_set(self, sid: int) -> Plan:
        st = self.sets.get(sid)
        plan = Plan(op='delete_set', title=f'删除 set {sid}')
        if not st:
            return plan.fail(f'set {sid} 不存在')
        grp = st.group
        start = self.expected_pid(sid, 0) if st.patterns else None
        pids = [p.pid for p in st.patterns]
        plan.removed_sets.append(sid)
        plan.removed_pids.extend(pids)
        if start is not None:
            plan.moves = self._shift_map(grp, start + len(pids), -len(pids), skip=set(pids))
        plan.touched_rows = self._row_counts_for_moves(plan.moves)
        plan.added_rows = {}
        plan.notes.append(f'连带删除 {len(pids)} 个 pattern')
        return plan

    def plan_set_fields(self, sid: int, fields: dict) -> Plan:
        st = self.sets.get(sid)
        plan = Plan(op='set_fields', title=f'改 set {sid} 的字段')
        if not st:
            return plan.fail(f'set {sid} 不存在')
        for k, v in fields.items():
            old = st.row.get(k)
            if k == 'patternCount':
                plan.fail('patternCount 是派生值，不能直接改')
                continue
            if old == v:
                continue
            plan.set_edits.append({'sid': sid, 'field': k, 'old': old, 'new': v})
        if plan.ok and not plan.set_edits:
            plan.notes.append('没有实际变化')
        return plan

    def plan_change_combo(self, sid: int, boss: int, rare: int, recopy_pools: bool = False) -> Plan:
        st = self.sets.get(sid)
        plan = Plan(op='change_combo', title=f'改 set {sid} 的组合 → {self.combo_text((boss, rare))}')
        if not st:
            return plan.fail(f'set {sid} 不存在')
        src = self.find_official_set(boss, rare)
        if src is None:
            plan.warnings.append('官方没有这个组合的 set 可抄，池子不会改')
        changed = 0
        for p in st.patterns:
            for r in p.flags:
                if _i(r.get('targetBoss')) != boss:
                    plan.flag_row_edits.append({'pid': p.pid, 'row_id': _i(r.get('_id')),
                                                'field': 'targetBoss',
                                                'old': _i(r.get('targetBoss')), 'new': boss})
                    changed += 1
                if _i(r.get('rareMap')) != rare:
                    plan.flag_row_edits.append({'pid': p.pid, 'row_id': _i(r.get('_id')),
                                                'field': 'rareMap',
                                                'old': _i(r.get('rareMap')), 'new': rare})
                    changed += 1
                # 地图类型行（modifierSet=0 且 eventFlag=76xx）要一起换：旗标 7600+rare、modifier 10+rare
                if (_i(r.get('modifierSet')) == 0 and _i(r.get('eventFlag')) in MAPTYPE_FLAGS):
                    if _i(r.get('eventFlag')) != maptype_flag(rare):
                        plan.flag_row_edits.append({'pid': p.pid, 'row_id': _i(r.get('_id')),
                                                    'field': 'eventFlag',
                                                    'old': _i(r.get('eventFlag')),
                                                    'new': maptype_flag(rare)})
                        changed += 1
                    if _i(r.get('modifier')) != maptype_mod(rare):
                        plan.flag_row_edits.append({'pid': p.pid, 'row_id': _i(r.get('_id')),
                                                    'field': 'modifier',
                                                    'old': _i(r.get('modifier')),
                                                    'new': maptype_mod(rare)})
                        changed += 1
        if not st.patterns:
            plan.notes.append('空 set：没有 flag 行要改，只改工具侧记录 + 名字')
        # 名字里的 [夜王] 前缀跟着换（否则会留下「名字是 Harmonia、组合是 Straghess」的错配）
        # 不依赖旧 combo —— 已经错配过的 set 也能靠这步修回来
        new_short = (self.boss_name(boss) or '').split('/')[-1].strip()
        nm = st.name or ''
        mt = re.match(r'^\[([^\]]+)\]', nm)
        if new_short and mt and mt.group(1) != new_short:
            new_nm = f'[{new_short}]' + nm[mt.end():]
            plan.set_edits.append({'sid': sid, 'field': '_name', 'old': nm, 'new': new_nm})
            plan.notes.append(f'名字跟着换：{nm} → {new_nm}')
        if recopy_pools and src is not None:
            src_set = self.sets[src]
            for i in range(1, 9):
                plan.set_edits.append({'sid': sid, 'field': f'eventModifier{i}',
                                       'old': st.row.get(f'eventModifier{i}'),
                                       'new': src_set.row.get(f'eventModifier{i}')})
                plan.set_edits.append({'sid': sid, 'field': f'eventModifier{i}_Count',
                                       'old': st.row.get(f'eventModifier{i}_Count'),
                                       'new': src_set.row.get(f'eventModifier{i}_Count')})
            for grp in ('night1BossModifier', 'night2BossModifier'):
                for i in range(1, 17):
                    plan.set_edits.append({'sid': sid, 'field': f'{grp}{i}',
                                           'old': st.row.get(f'{grp}{i}'),
                                           'new': src_set.row.get(f'{grp}{i}')})
                    plan.set_edits.append({'sid': sid, 'field': f'{grp}{i}_Count',
                                           'old': st.row.get(f'{grp}{i}_Count'),
                                           'new': src_set.row.get(f'{grp}{i}_Count')})
        plan.touched_rows = {T_FLAG: changed}
        plan.notes.append(f'要改 {changed} 个 flag 行字段')
        return plan

    def plan_recompute_pools(self, sid: int) -> Plan:
        st = self.sets.get(sid)
        plan = Plan(op='recompute_pools', title=f'按实际 pattern 重算 set {sid} 的池子')
        if not st:
            return plan.fail(f'set {sid} 不存在')
        actual = self.pool_of(sid)
        if not actual['event'] and not actual['night1']:
            plan.notes.append('空 set：池子会全部清 0')
        plan.set_edits.extend(self._pool_field_edits(sid, actual['event'], actual['night1'], actual['night2']))
        plan.notes.append(f'实际：事件 {actual["event"]} / 夜1 {actual["night1"]} / 夜2 {actual["night2"]}')
        return plan

    def _pool_field_edits(self, sid: int, ev: dict, n1: dict, n2: dict) -> list[dict]:
        """按计数更新池子：**值留在原槽位**，只改计数；新值优先塞空槽。

        之前按 merge 重新排槽，会把 210/180/601 这些值互相搬家，校对时看着像乱改。
        """
        st = self.sets.get(sid)
        if not st:
            return []
        row = st.row
        out: list[dict] = []
        for prefix, slots, counts in (('eventModifier', 8, ev),
                                      ('night1BossModifier', 16, n1),
                                      ('night2BossModifier', 16, n2)):
            vals = [_i(row.get(f'{prefix}{i}')) for i in range(1, slots + 1)]
            cnts = [_i(row.get(f'{prefix}{i}_Count')) for i in range(1, slots + 1)]
            val2slot: dict[int, int] = {}
            for i, v in enumerate(vals):
                if v:
                    val2slot.setdefault(v, i)
            new_vals, new_cnts = list(vals), list(cnts)
            # 1) 已有值：计数跟着走（不再出现的写 0，值保留）
            for v, slot in val2slot.items():
                new_cnts[slot] = counts.get(v, 0)
            # 2) 计数里出现的新值：先塞 value=0 的空槽，再塞计数为 0 的槽
            free = [i for i in range(slots) if not new_vals[i]]
            for v, c in counts.items():
                if v in val2slot:
                    continue
                if free:
                    s = free.pop(0)
                else:
                    cand = [i for i in range(slots) if new_cnts[i] == 0]
                    if not cand:
                        break          # 槽位满了，丢弃（8/16 个槽一般够用）
                    s = cand[0]
                new_vals[s], new_cnts[s] = v, c
            # 3) 输出差异
            for i in range(slots):
                self._pool_pair(out, sid, row, f'{prefix}{i + 1}', new_vals[i], new_cnts[i])
        return out

    @staticmethod
    def _pool_pair(out: list, sid: int, row: dict, base: str, val, cnt):
        o1, o2 = row.get(base), row.get(base + '_Count')
        if o1 != val:
            out.append({'sid': sid, 'field': base, 'old': o1, 'new': val})
        if o2 != cnt:
            out.append({'sid': sid, 'field': base + '_Count', 'old': o2, 'new': cnt})

    # ---------------- 地点 / 缩圈（Step 3：载入 pattern 改内容） ----------------

    def plan_spot_add(self, pid: int, attach_id: int, tile: int,
                      variation_id: int = 0) -> Plan:
        p = self.patterns.get(pid)
        plan = Plan(op='spot_add', title=f'给 pid {pid} 加一个地点')
        if not p:
            return plan.fail(f'pid {pid} 不存在')
        tile = int(tile)
        attach_id = int(attach_id)

        # 成组点（大空洞 4 组）：官方种子里整组出现，加代表点时要按配套表把整组一起加，
        # 否则种子会出现官方不存在的「残缺组」。
        adds = [(attach_id, tile)]
        grp = self.group_rule(attach_id)
        if grp:
            members = [int(x) for x in grp.get('members') or []]
            sets = [[int(t) for t in s] for s in (grp.get('sets') or [])]
            if attach_id in members and sets:
                pos = members.index(attach_id)
                idx = next((i for i, s in enumerate(sets)
                            if len(s) == len(members) and s[pos] == tile), None)
                if idx is None:
                    plan.warnings.append(
                        f'tile {tile} 不在「{grp.get("name", "组")}」的配套表里 —— '
                        f'只加这一个点，种子里会缺组员')
                else:
                    adds = list(zip(members, sets[idx]))
                    labels = grp.get('labels') or []
                    lb = labels[idx] if idx < len(labels) else f'第 {idx + 1} 套'
                    plan.notes.append(f'「{grp.get("name", "组")}」整组一起加（{lb}）：'
                                      + '、'.join(f'{m}={t}' for m, t in adds))

        existing = {_i(r.get('attachId')) for r in p.spots}
        src = int(p.spots[0]['_id']) if p.spots else None
        added = []
        for aid, t in adds:
            if aid in existing:
                if len(adds) > 1:
                    plan.warnings.append(f'组员 {aid} 已经在种子里，跳过')
                continue
            used = [_i(r.get('mapIndex')) for r in p.spots if _i(r.get('smallBaseMapId')) == t]
            mi = (max(used) + 1) if used else 0
            plan.spot_adds.append({'pid': pid, 'source_row': src, 'attachId': aid,
                                   'tile': t, 'variationId': int(variation_id or 0), 'mapIndex': mi})
            added.append((aid, t, mi))
        for aid, t, mi in added:
            plan.notes.append(f'新地点 attach {aid} / tile {t}，mapIndex = {mi}')
        return plan

    def plan_spot_remove(self, pid: int, row_id: int) -> Plan:
        p = self.patterns.get(pid)
        plan = Plan(op='spot_remove', title=f'删掉 pid {pid} 的一个地点')
        if not p:
            return plan.fail(f'pid {pid} 不存在')
        row = next((r for r in p.spots if int(r['_id']) == int(row_id)), None)
        if not row:
            return plan.fail(f'pid {pid} 里没有这一行（row {row_id}）')
        if len(p.spots) <= 1:
            plan.warnings.append('这是这个种子最后一个地点，删完就是一个空种子（游戏里可能异常）')
        plan.spot_removes.append(int(row_id))
        plan.notes.append(f'删掉 tile {_i(row.get("smallBaseMapId"))} / attach {_i(row.get("attachId"))}')
        return plan

    def plan_spot_field(self, pid: int, row_id: int, field: str, value) -> Plan:
        p = self.patterns.get(pid)
        plan = Plan(op='spot_field', title=f'改 pid {pid} 地点行的 {field}')
        if not p:
            return plan.fail(f'pid {pid} 不存在')
        row = next((r for r in p.spots if int(r['_id']) == int(row_id)), None)
        if not row:
            return plan.fail(f'pid {pid} 里没有这一行（row {row_id}）')
        old = row.get(field)
        if old == value:
            plan.notes.append('没有实际变化')
            return plan
        plan.spot_field_edits.append({'row_id': int(row_id), 'field': field, 'old': old, 'new': value})
        return plan

    def plan_spot_tile(self, pid: int, row_id: int, tile: int,
                       variation_id: int | None = None) -> Plan:
        """把某个地点换成另一种建筑（改 smallBaseMapId）；mapIndex 按新 tile 重排。
        大空洞这类「成组出现」的点，同组其他地点会按配套表自动跟着改。"""
        p = self.patterns.get(pid)
        plan = Plan(op='spot_tile', title=f'改 pid {pid} 地点的建筑')
        if not p:
            return plan.fail(f'pid {pid} 不存在')
        row = next((r for r in p.spots if int(r['_id']) == int(row_id)), None)
        if not row:
            return plan.fail(f'pid {pid} 里没有这一行（row {row_id}）')
        tile = int(tile)
        if tile <= 0:
            return plan.fail('tile 必须大于 0')
        old_tile = _i(row.get('smallBaseMapId'))
        vary = None if variation_id is None else int(variation_id)
        if old_tile == tile and (vary is None or _i(row.get('variationId')) == vary):
            plan.notes.append('没有实际变化')
            return plan

        if old_tile != tile:
            used = [_i(r.get('mapIndex')) for r in p.spots
                    if _i(r.get('smallBaseMapId')) == tile and int(r['_id']) != int(row_id)]
            mi = (max(used) + 1) if used else 0
            plan.spot_field_edits.append({'row_id': int(row_id), 'field': 'smallBaseMapId',
                                          'old': old_tile, 'new': tile})
            plan.spot_field_edits.append({'row_id': int(row_id), 'field': 'mapIndex',
                                          'old': _i(row.get('mapIndex')), 'new': mi})
            plan.spot_field_edits.append({'row_id': int(row_id), 'field': 'variationId',
                                          'old': _i(row.get('variationId')),
                                          'new': 0 if vary is None else vary})
            plan.notes.append(f'tile {old_tile} → {tile}，mapIndex 改成 {mi}')
            self._apply_group(plan, p, _i(row.get('attachId')), tile)
        elif vary is not None:
            plan.spot_field_edits.append({'row_id': int(row_id), 'field': 'variationId',
                                          'old': _i(row.get('variationId')), 'new': vary})
            plan.notes.append(f'variationId → {vary}')
        return plan

    def group_rule(self, attach_id: int):
        """成组点规则（代表 attachId → 组定义），由编辑器按地图档案注入。"""
        return (self.groups or {}).get(int(attach_id))

    def _apply_group(self, plan: Plan, p: Pattern, attach_id: int, tile: int) -> None:
        """大空洞：这 4 组在官方种子里 100% 整组出现、tile 固定配套（2026-11-16 实测 80/80）。
        改组里任何一个点，同组其他点按配套表补齐，避免出现官方不存在的组合。"""
        grp = self.group_rule(attach_id)
        if not grp:
            return
        members = [int(x) for x in grp.get('members') or []]
        sets = [[int(t) for t in s] for s in (grp.get('sets') or [])]
        if attach_id not in members or not sets:
            return
        pos = members.index(attach_id)
        cand = [i for i, s in enumerate(sets)
                if len(s) == len(members) and s[pos] == int(tile)]
        if not cand:
            plan.warnings.append(
                f'tile {tile} 不在「{grp.get("name", "组")}」的配套表里 —— 同组不会跟着改，'
                f'游戏里可能不是官方组合')
            return

        def _diff(i):
            """和现状差几行（用于在有多个候选套时挑最贴近现状的那套，
            这样 1148 这种独立二选一的点不会被硬改）。"""
            d = 0
            for m, t in zip(members, sets[i]):
                row2 = next((r for r in p.spots if _i(r.get('attachId')) == m), None)
                if row2 and _i(row2.get('smallBaseMapId')) != t:
                    d += 1
            return d

        idx = min(cand, key=_diff)
        changed = []
        for m, t in zip(members, sets[idx]):
            if m == attach_id:
                continue
            row2 = next((r for r in p.spots if _i(r.get('attachId')) == m), None)
            if not row2:
                plan.warnings.append(f'组员 {m} 在这个种子里没有地点行，跳过')
                continue
            old_t = _i(row2.get('smallBaseMapId'))
            if old_t == t:
                continue
            plan.spot_field_edits.append({'row_id': int(row2['_id']), 'field': 'smallBaseMapId',
                                          'old': old_t, 'new': t})
            plan.spot_field_edits.append({'row_id': int(row2['_id']), 'field': 'mapIndex',
                                          'old': _i(row2.get('mapIndex')), 'new': 0})
            changed.append(f'{m}: {old_t}→{t}')
        labels = grp.get('labels') or []
        label = labels[idx] if idx < len(labels) else f'第 {idx + 1} 套'
        plan.notes.append(f'「{grp.get("name", "组")}」整组换成『{label}』'
                          + (('，连带：' + '；'.join(changed)) if changed else '（同组本来就是这套）'))

    def plan_playarea(self, pid: int, fields: dict) -> Plan:
        """改这个种子的缩圈 / 夜晚 BOSS（直接给 playarea 行字段）。"""
        p = self.patterns.get(pid)
        plan = Plan(op='playarea', title=f'改 pid {pid} 的缩圈/夜王')
        if not p:
            return plan.fail(f'pid {pid} 不存在')
        if p.playarea is None:
            return plan.fail(f'pid {pid} 没有 playarea 行')
        for k, v in fields.items():
            old = p.playarea.get(k)
            if old == v:
                continue
            plan.area_field_edits.append({'pid': pid, 'field': k, 'old': old, 'new': v})
        for e in plan.area_field_edits:
            plan.notes.append(f'{e["field"]}: {e["old"]} → {e["new"]}')
        if not plan.area_field_edits:
            plan.notes.append('没有实际变化')
        return plan

    # ---------------- flag 行（直接编辑 LotResultMapPatternFlag） ----------------

    FLAG_EDITABLE = ('eventFlag', 'modifier', 'modifierSet')

    def _flag_rows(self, p: Pattern) -> list[dict]:
        return list(p.flags)

    def _flag_conflicts(self, rows: list[dict]) -> list[str]:
        """同一个种子内不允许出现「冲突行」：地形行/gate 行/完全重复行各只能一条。

        规则来源：官方 520 个种子从来没出现过两行地形、两行 gate；
        结果表里同 (eventFlag, modifier, modifierSet) 重复也会让引擎行为不确定。
        """
        errs: list[str] = []
        terrain = [r for r in rows if _i(r.get('modifierSet')) == 0
                   and 7600 <= _i(r.get('eventFlag')) <= 7699]
        if len(terrain) > 1:
            errs.append(f'这个种子已经有 {len(terrain)} 行地形 flag（只能 1 行）')
        gate = [r for r in rows if _i(r.get('modifierSet')) == 0
                and _i(r.get('modifier')) in GATE_NAMES]
        gms = [_i(r.get('modifier')) for r in gate]
        if len(gms) != len(set(gms)):
            errs.append('同一个 gate 型号出现了多行（每种 gate 抽签位只能 1 行）')
        seen: dict[tuple, int] = {}
        for r in rows:
            k = (_i(r.get('eventFlag')), _i(r.get('modifier')), _i(r.get('modifierSet')))
            seen[k] = seen.get(k, 0) + 1
        dup = [k for k, n in seen.items() if n > 1]
        if dup:
            errs.append('重复行：' + '、'.join(f'({a},{b},{c})' for a, b, c in dup))
        return errs

    def plan_flag_field(self, pid: int, row_id: int, field: str, value) -> Plan:
        """改一行 flag 的 eventFlag / modifier / modifierSet（patternId 不允许改）。"""
        p = self.patterns.get(pid)
        plan = Plan(op='flag_field', title=f'改 pid {pid} 的 flag 行 {row_id}')
        if not p:
            return plan.fail(f'pid {pid} 不存在')
        if field not in self.FLAG_EDITABLE:
            return plan.fail(f'{field} 不允许编辑（只有 {" / ".join(self.FLAG_EDITABLE)}）')
        row = next((r for r in p.flags if int(r['_id']) == int(row_id)), None)
        if not row:
            return plan.fail(f'pid {pid} 里没有 flag 行 {row_id}')
        old = _i(row.get(field))
        new = _i(value)
        if old == new:
            plan.notes.append('没有实际变化')
            return plan

        trial = [{**r, field: new} if int(r['_id']) == int(row_id) else r for r in p.flags]
        errs = self._flag_conflicts(trial)
        for e in errs:
            plan.fail(e)

        trow = next(r for r in trial if int(r['_id']) == int(row_id))
        trial_ef = _i(trow.get('eventFlag'))
        trial_mod = _i(trow.get('modifier'))
        trial_ms = _i(trow.get('modifierSet'))
        note, _lv = flag_note(trial_ef, trial_mod, trial_ms)
        plan.flag_row_edits.append({'pid': pid, 'row_id': int(row_id),
                                    'field': field, 'old': old, 'new': new})
        plan.notes.append(f'{field}: {old} → {new}' + (f'（{note}）' if note else ''))
        return plan

    def plan_flag_add(self, pid: int, event_flag: int, modifier: int,
                      modifier_set: int, source_row: int | None = None) -> Plan:
        """给种子插一行 flag（自建：三个值手动填）。行 id 在应用时塞进该种子的号段。"""
        p = self.patterns.get(pid)
        plan = Plan(op='flag_add', title=f'给 pid {pid} 插一行 flag')
        if not p:
            return plan.fail(f'pid {pid} 不存在')
        ef, mod, ms = _i(event_flag), _i(modifier), _i(modifier_set)
        if ef < 0 or mod < 0 or ms < 0:
            return plan.fail('eventFlag / modifier / modifierSet 不能是负数')
        if ef == 0 and mod == 0 and ms == 0:
            return plan.fail('三个值都是 0 的行没有意义')
        trial = list(p.flags) + [{'eventFlag': ef, 'modifier': mod, 'modifierSet': ms}]
        for e in self._flag_conflicts(trial):
            plan.fail(e)
        src = None
        if source_row is not None:
            src = next((int(r['_id']) for r in p.flags if int(r['_id']) == int(source_row)), None)
            if src is None:
                plan.warnings.append(f'模板行 {source_row} 不在这个种子里，改用第一行当模板')
        if src is None:
            src = int(p.flags[0]['_id']) if p.flags else None
        if src is None:
            plan.warnings.append('这个种子一行 flag 都没有，拿表里第一行当模板')
        note, lv = flag_note(ef, mod, ms)
        plan.flag_adds.append({'pid': pid, 'source_row': src,
                               'eventFlag': ef, 'modifier': mod, 'modifierSet': ms})
        plan.notes.append(f'新行 ({ef}, {mod}, {ms})' + (f'（{note}）' if note else ''))
        if not note:
            plan.warnings.append('这一行的语义还没确认，保存前请再核对一次')
        return plan

    def plan_flag_remove(self, pid: int, row_id: int) -> Plan:
        p = self.patterns.get(pid)
        plan = Plan(op='flag_remove', title=f'删掉 pid {pid} 的 flag 行 {row_id}')
        if not p:
            return plan.fail(f'pid {pid} 不存在')
        row = next((r for r in p.flags if int(r['_id']) == int(row_id)), None)
        if not row:
            return plan.fail(f'pid {pid} 里没有 flag 行 {row_id}')
        ef, mod, ms = _i(row.get('eventFlag')), _i(row.get('modifier')), _i(row.get('modifierSet'))
        if ms == 0 and ef in TERRAIN_FLAGS:
            plan.warnings.append('这是地形 flag 行，删掉后这个种子在游戏里可能异常')
        if len(p.flags) <= 1:
            plan.warnings.append('这是这个种子最后一行 flag，删完种子会缺关键行')
        note, _lv = flag_note(ef, mod, ms)
        plan.flag_removes.append(int(row_id))
        plan.notes.append(f'删掉 ({ef}, {mod}, {ms})' + (f'（{note}）' if note else ''))
        return plan

    # ------------------------------------------------------------ 事件预设
    def event_slots(self) -> dict:
        """事件 key → {attach 基号: 槽 tile}，只包含官方该事件真实出现过的位置。

        位置按 attach 的 ±2000 孪生合并（2106 与 106 是同一处）；同一位置官方有多种写法时取最先出现的。
        """
        if getattr(self, '_ev_slots', None) is None:
            out: dict[str, dict[int, int]] = {}
            for pt in self.patterns.values():
                rows = pt.flags
                ms = next((_i(r.get('modifierSet')) for r in rows
                           if _i(r.get('modifierSet')) in EVENT_MS), 0)
                key = next((k for k, v in EVENT_PRESETS.items() if v['ms'] == ms), None)
                if not key:
                    continue
                d = out.setdefault(key, {})
                for sp in pt.spots:
                    a, t = _i(sp.get('attachId')), _i(sp.get('smallBaseMapId'))
                    if not (a and 2000 <= t <= 2199):
                        continue
                    base = a - 2000 if a >= 2000 else a
                    d.setdefault(base, t)
            self._ev_slots = out
        return self._ev_slots

    def _gate_mod(self, p: Pattern) -> int:
        for r in p.flags:
            if _i(r.get('modifierSet')) == 0 and _i(r.get('modifier')) in GATE_NAMES:
                return _i(r.get('modifier'))
        return 0

    def official_spot_blocks(self) -> dict:
        """事件 key → 官方专属点位段 [(attachId, tile)]。

        判据（docs/事件位置清单.md §8）：这个 attach 在该事件的官方种子里 ≥50% 出现、
        在其它事件的种子里 ≤10% 出现。tile 取这些种子里用得最多的那个。
        """
        cached = getattr(self, '_ev_blocks', None)
        if cached is not None:
            return cached
        spot_sets = {pid: {_i(r.get('attachId')) for r in p.spots} for pid, p in self.patterns.items()}
        gate_of: dict = {}
        for pid, p in self.patterns.items():
            gate_of[pid] = self._gate_mod(p)
        tile_count: dict = {}      # gate → attach → {tile: n}
        for pid, p in self.patterns.items():
            g = gate_of[pid]
            for r in p.spots:
                a, t = _i(r.get('attachId')), _i(r.get('smallBaseMapId'))
                if a <= 0:
                    continue
                d = tile_count.setdefault(g, {}).setdefault(a, {})
                d[t] = d.get(t, 0) + 1
        blocks = {}
        for key, meta in EVENT_PRESETS.items():
            g = meta['gate']
            seeds = [pid for pid, gg in gate_of.items() if gg == g]
            others = [pid for pid, gg in gate_of.items() if gg != g]
            out = []
            pick = []
            for a in sorted(tile_count.get(g) or {}):
                f = sum(1 for pid in seeds if a in spot_sets[pid]) / max(1, len(seeds))
                o = sum(1 for pid in others if a in spot_sets[pid]) / max(1, len(others))
                if f < 0.5 or o > 0.1:
                    continue
                pick.append(a)
            # 点位组合是成套的：直接照抄「最像这整套」的那个官方种子，不逐点投票
            if pick:
                rows_of = {}
                for pid in seeds:
                    rows_of[pid] = {_i(r.get('attachId')): _i(r.get('smallBaseMapId'))
                                    for r in self.patterns[pid].spots}
                best = max(seeds, key=lambda pid: sum(1 for a in pick if a in rows_of[pid]))
                out = [(a, rows_of[best][a]) for a in pick if a in rows_of[best]]
                plan_src = best
            blocks[key] = out
        self._ev_blocks = blocks
        return blocks

    def _plan_spot_upsert(self, plan: Plan, p: Pattern, attach: int, tile: int) -> None:
        """把 attach 这个点设成 tile：已有行就改建筑，没有就加一行（mapIndex 顺延）。"""
        attach, tile = int(attach), int(tile)
        if attach <= 0 or tile <= 0:
            plan.fail(f'点位参数不合法：attach={attach} tile={tile}')
            return
        row = next((r for r in p.spots if _i(r.get('attachId')) == attach), None)
        if row is not None:
            old_tile = _i(row.get('smallBaseMapId'))
            if old_tile == tile:
                return
            used = [_i(r.get('mapIndex')) for r in p.spots
                    if _i(r.get('smallBaseMapId')) == tile and int(r['_id']) != int(row['_id'])]
            used += [e['new'] for e in plan.spot_field_edits
                     if e['field'] == 'mapIndex' and int(e['row_id']) != int(row['_id'])]  # 不够精确，仅防撞
            mi = (max(used) + 1) if used else 0
            plan.spot_field_edits.append({'row_id': int(row['_id']), 'field': 'smallBaseMapId',
                                          'old': old_tile, 'new': tile})
            plan.spot_field_edits.append({'row_id': int(row['_id']), 'field': 'mapIndex',
                                          'old': _i(row.get('mapIndex')), 'new': mi})
            plan.spot_field_edits.append({'row_id': int(row['_id']), 'field': 'variationId',
                                          'old': _i(row.get('variationId')), 'new': 0})
            plan.notes.append(f'点位 attach {attach}：tile {old_tile} → {tile}（mapIndex {mi}）')
            return
        used = [_i(r.get('mapIndex')) for r in p.spots if _i(r.get('smallBaseMapId')) == tile]
        used += [e['mapIndex'] for e in plan.spot_adds if int(e['tile']) == tile]
        mi = (max(used) + 1) if used else 0
        src = int(p.spots[0]['_id']) if p.spots else None
        plan.spot_adds.append({'pid': p.pid, 'source_row': src, 'attachId': attach,
                               'tile': tile, 'variationId': 0, 'mapIndex': mi})
        plan.notes.append(f'新地点 attach {attach} / tile {tile}（mapIndex {mi}）')

    def plan_event_preset(self, pid: int, event: str, night: str = 'first',
                          spot: dict | None = None, official: bool = False) -> Plan:
        """套用事件预设：gate 行 + 事件行（夜可单独选）+ 可选点位。

        - night: 'first'→800 / 'second'→801 / 'none' 或 ''→不配事件行
        - spot: {'attachId': .., 'tile': ..} 玩家在地图上点的位置（slot 类事件的槽点）
        - official: 照抄官方专属点位段（EVENT_PRESETS 里 spot='official' 的那些）
        """
        meta = EVENT_PRESETS.get(event)
        plan = Plan(op='event_preset', title=f'pid {pid} 套用事件「{event}」')
        if not meta:
            return plan.fail(f'没有这个事件：{event}（可选：{" / ".join(EVENT_PRESETS)}）')
        p = self.patterns.get(pid)
        if not p:
            return plan.fail(f'pid {pid} 不存在')
        nmod = {'first': 800, 'second': 801, '': None, 'none': None, None: None}.get(
            str(night).lower(), 'bad')
        if nmod == 'bad':
            return plan.fail(f'夜只能是 first / second / none，收到 {night!r}')
        ef_n = meta['flags'][0] if nmod == 800 else meta['flags'][1] if nmod == 801 else None
        ms = meta['ms']

        rows = [dict(r) for r in p.flags]
        adds: list[dict] = []
        removes: list[int] = []

        # 0) 已有别的事件：保留（官方没有两事件的样本，但按主人要求：新行照官方写法、插在前面，200 不动）
        olds = [r for r in rows if _i(r.get('modifierSet')) in EVENT_MS
                and _i(r.get('modifierSet')) != ms]
        coexist = bool(olds) and nmod is not None
        if coexist:
            parts = []
            for r in olds:
                note, _lv = flag_note(_i(r.get('eventFlag')), _i(r.get('modifier')), _i(r.get('modifierSet')))
                parts.append(f"行 {int(r['_id'])}（{note or '事件行'}）")
            plan.warnings.append(f'这个种子已经有 {"、".join(parts)}；这次保留它、再装「{meta["name"]}」，gate 行照官方放前面、事件行放尾部，旧 gate 型号不变')

        # 1) gate 行：共存时保留旧 gate（如 200），新事件的 gate 型号另起一行插在其后
        gate_flag = int(meta.get('gateFlag') or 0)
        gates = [r for r in rows if _i(r.get('modifierSet')) == 0
                 and (_i(r.get('modifier')) in GATE_NAMES
                      or (_i(r.get('modifier')) == 0 and _i(r.get('eventFlag')) == 0))]
        last_gate = int(gates[-1]['_id']) if gates else None
        new_gate = False
        if not gates:
            rows.append({'eventFlag': gate_flag, 'modifier': meta['gate'], 'modifierSet': 0})
            adds.append({'pid': pid, 'source_row': int(p.flags[0]['_id']) if p.flags else None,
                         'eventFlag': gate_flag, 'modifier': meta['gate'], 'modifierSet': 0,
                         'at_front': True})
            new_gate = True
            plan.notes.append(f'新增 gate 行 ({gate_flag}, {meta["gate"]}, 0)（{GATE_NAMES[meta["gate"]]}，放最前）')
        elif coexist:
            same = next((g for g in gates if _i(g.get('modifier')) == meta['gate']), None)
            if same is None:
                rows.append({'eventFlag': gate_flag, 'modifier': meta['gate'], 'modifierSet': 0})
                adds.append({'pid': pid, 'source_row': int(gates[0]['_id']),
                             'eventFlag': gate_flag, 'modifier': meta['gate'], 'modifierSet': 0,
                             'insert_after': last_gate})
                new_gate = True
                plan.notes.append(f'新增 gate 行 ({gate_flag}, {meta["gate"]}, 0)（{GATE_NAMES[meta["gate"]]}，插在已有 gate 后面）')
            else:
                if _i(same.get('eventFlag')) != gate_flag:
                    plan.flag_row_edits.append({'pid': pid, 'row_id': int(same['_id']), 'field': 'eventFlag',
                                                'old': _i(same.get('eventFlag')), 'new': gate_flag})
                    same['eventFlag'] = gate_flag
                plan.notes.append(f'gate 行已存在：({gate_flag}, {meta["gate"]}, 0)（{GATE_NAMES[meta["gate"]]}）')
        elif len(gates) > 1:
            plan.fail(f'这个种子已经有 {len(gates)} 行事件 gate，先清掉再套预设')
        else:
            g = gates[0]
            if _i(g.get('modifier')) != meta['gate']:
                plan.flag_row_edits.append({'pid': pid, 'row_id': int(g['_id']), 'field': 'modifier',
                                            'old': _i(g.get('modifier')), 'new': meta['gate']})
                g['modifier'] = meta['gate']
            if _i(g.get('eventFlag')) != gate_flag:
                plan.flag_row_edits.append({'pid': pid, 'row_id': int(g['_id']), 'field': 'eventFlag',
                                            'old': _i(g.get('eventFlag')), 'new': gate_flag})
                g['eventFlag'] = gate_flag
            plan.notes.append(f'gate：({gate_flag}, {meta["gate"]}, 0)（{GATE_NAMES[meta["gate"]]}）')

        # 1.5) 共存时保留旧事件行；不共存时清掉（官方一颗种子只挂一个事件）
        if nmod is None:
            for r in list(rows):
                if _i(r.get('modifierSet')) in EVENT_MS and _i(r.get('modifierSet')) != ms:
                    removes.append(int(r['_id']))
                    rows.remove(r)
                    plan.notes.append(f'去掉旧事件行 ({_i(r.get("eventFlag"))}, {_i(r.get("modifier"))}, {_i(r.get("modifierSet"))})')

        # 2) 事件行（modifierSet = meta['ms']）
        ev_rows = [r for r in rows if _i(r.get('modifierSet')) == ms]
        if len(ev_rows) > 1:
            plan.fail(f'这个种子已经有 {len(ev_rows)} 行 ms={ms} 的事件行，先清掉再套预设')
        if nmod is None:
            for r in ev_rows:
                removes.append(int(r['_id']))
                rows.remove(r)
                plan.notes.append(f'去掉事件行 ({_i(r.get("eventFlag"))}, {_i(r.get("modifier"))}, {ms})')
            if ev_rows:
                plan.warnings.append('没有事件行了：这个种子会退回「无事件」，只剩 gate 抽签位')
        elif ev_rows:
            r = ev_rows[0]
            if _i(r.get('eventFlag')) != ef_n or _i(r.get('modifier')) != nmod:
                plan.flag_row_edits.append({'pid': pid, 'row_id': int(r['_id']), 'field': 'eventFlag',
                                            'old': _i(r.get('eventFlag')), 'new': ef_n})
                plan.flag_row_edits.append({'pid': pid, 'row_id': int(r['_id']), 'field': 'modifier',
                                            'old': _i(r.get('modifier')), 'new': nmod})
                r['eventFlag'], r['modifier'] = ef_n, nmod
            plan.notes.append(f'事件行 ({ef_n}, {nmod}, {ms})（{NIGHT_MODIFIERS[nmod]}）')
        else:
            rows.append({'eventFlag': ef_n, 'modifier': nmod, 'modifierSet': ms})
            add = {'pid': pid, 'source_row': int(p.flags[0]['_id']) if p.flags else None,
                   'eventFlag': ef_n, 'modifier': nmod, 'modifierSet': ms}
            add['before_tail'] = True                  # 官方样式：事件行靠后，放 3700/99999 之前
            adds.append(add)
            where = '放在尾部（3700 之前）'
            plan.notes.append(f'新增事件行 ({ef_n}, {nmod}, {ms})（{NIGHT_MODIFIERS[nmod]}，{where}）')

        # 3) 四种干扰者要带 set3100 集合行（modifier 220）
        if not meta.get('set3100'):
            # 只有在「剩下的行里没有别的干扰者事件」时才清 set3100
            keep3100 = any(_i(x.get('modifierSet')) in (3040, 3050, 3060, 3070) for x in rows)
            if not keep3100:
                for r in [x for x in rows if _i(x.get('modifierSet')) == 3100]:
                    removes.append(int(r['_id']))
                    rows.remove(r)
                    plan.notes.append('去掉旧 set3100 行 (0, 220, 3100)')
        if meta.get('set3100'):
            have = [r for r in rows if _i(r.get('modifierSet')) == 3100]
            if not have:
                rows.append({'eventFlag': 0, 'modifier': 220, 'modifierSet': 3100})
                adds.append({'pid': pid, 'source_row': int(p.flags[0]['_id']) if p.flags else None,
                             'eventFlag': 0, 'modifier': 220, 'modifierSet': 3100})
                plan.notes.append('新增 set3100 行 (0, 220, 3100)（四种干扰者集合）')
        for e in self._flag_conflicts(rows):
            plan.fail(e)
        plan.flag_adds.extend(adds)
        plan.flag_removes.extend(removes)

        # 4) 点位
        pts: list[tuple[int, int]] = []
        # 槽 = 把种子里已有的建筑换成官方该事件用过的槽；位置必须「官方出过这个事件」
        if spot and meta['spot'] == 'slot':
            aid = _i(spot.get('attachId'))
            have = {_i(r.get('attachId')) for r in p.spots}
            if aid not in have:
                plan.fail(f'这个种子没有 attach {aid} 这个点；槽是「替换已有建筑」，只能选这个种子里已经有的点位')
                return plan
            base = aid - 2000 if aid >= 2000 else aid
            allowed = self.event_slots().get(event) or {}
            if base not in allowed:
                plan.fail(f'这个位置官方从没出过「{meta["name"]}」；只有官方出过该事件的位置才能放'
                          f'（可用位置：{"、".join(map(str, sorted(allowed)))}）')
                return plan
            spot = {'attachId': aid, 'tile': allowed[base]}
            plan.notes.append(f'位置 {base} 官方出过{meta["name"]}，按官方写 tile {allowed[base]}')
        if official:
            if meta['spot'] != 'official':
                plan.warnings.append(f'「{meta["name"]}」官方种子没有专属点位段，照抄不会加点')
            pts = self.official_spot_blocks().get(event) or []
            if pts:
                plan.notes.append(f'照抄官方 {len(pts)} 个点位：' + '、'.join(str(a) for a, _t in pts))
        if spot:
            a, t = _i(spot.get('attachId')), _i(spot.get('tile'))
            pts.append((a, t))
            if meta['spot'] == 'slot' and t not in SLOT_TILES:
                plan.warnings.append(f'tile {t} 不在官方 14 个槽位里（{"/".join(map(str, SLOT_TILES))}），'
                                     f'写进去可能不是「槽」')
            elif meta['spot'] == 'slot':
                    canon = SLOT_TILES[t]
                    if canon != a and canon % 2000 != a % 2000:
                        plan.warnings.append(f'官方把 tile {t} 只配在 attach {canon} 上'
                                             f'（你点的是 {a}）；位置可能和预期不同，建议选 attach {canon}')
        if meta.get('unimplemented'):
            plan.warnings.append(f'「{meta["name"]}」的事件 flag 在事件脚本里没有被引用，'
                                 f'游戏里可能不生效（官方也没有任何种子用它）')
        if not pts and meta['spot'] == 'slot':
            plan.warnings.append('这类事件需要位置：还没选点，套用后只有 gate + 事件行（可以之后再点地图加槽）')
        seen = set()
        for a, t in pts:
            if (a, t) in seen:
                continue
            seen.add((a, t))
            self._plan_spot_upsert(plan, p, a, t)
        return plan

    @staticmethod
    def _merge_pool(order: list, counts: dict) -> list[tuple[int, int]]:
        """保留原有槽位顺序，再按首次出现补新值。"""
        out = []
        used = set()
        for v in order:
            if v in counts:
                out.append((v, counts[v]))
                used.add(v)
            else:
                out.append((v, 0))
        for v, c in counts.items():
            if v not in used:
                out.append((v, c))
        return out
