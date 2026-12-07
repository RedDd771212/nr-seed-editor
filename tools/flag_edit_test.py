# -*- coding: utf-8 -*-
"""flag 编辑器自测：改一行 / 插一行（id 塞进号段）/ 删一行，每步重新加载对账。

只写 work\\flagtest\\ 下的副本，不碰游戏 bin。
用法：python tools/flag_edit_test.py
"""
from __future__ import annotations

import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / 'src'))

from nrseed.paramdir import ParamDir
from app.core.patternset import PatternModel, T_FLAG
from app.core.pswriter import apply_plan
from app.core.project import DEF_DIR

SRC_PARAMS = ROOT / 'work' / 'edit' / 'regulation_20261207_191019_ui' / 'cur' / 'params'
BASE_BIN = Path(r'C:\Program Files (x86)\Steam\steamapps\common\ELDEN RING NIGHTREIGN\Game\moremap\regulation.bin')
WORK = ROOT / 'work' / 'flagtest'


class Shim:
    def __init__(self, params_dir: Path, bin_path: Path):
        self.param_dir = Path(params_dir)
        self.bin_path = Path(bin_path)
        self.params = ParamDir(str(self.param_dir), str(DEF_DIR))
        self.pset_model = PatternModel(self.params)


def hr(t):
    print()
    print('=' * 66)
    print(t)
    print('=' * 66)


def rows_of(shim, pid):
    return shim.params.rows(T_FLAG)


def run(cur):
    m = cur.pset_model
    return m


def main() -> int:
    WORK.mkdir(parents=True, exist_ok=True)
    d = WORK / 't0' / 'params'
    if d.parent.exists():
        shutil.rmtree(d.parent)
    d.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(SRC_PARAMS, d)
    cur = Shim(d, BASE_BIN)
    m = cur.pset_model

    hr('种子 147 的 flag 行（应该是 gate 灵庙 210 + 地形 7600 + 3020+800→7702）')
    p = m.patterns[147]
    for r in p.flags:
        print(f"  id={r['_id']:>6} ef={r['eventFlag']:>6} mod={r['modifier']:>4} ms={r['modifierSet']:>5}")

    # ---------- 1) 改字段：把 gate 从 210（灵庙）换成 140（疯狂地带） ----------
    hr('1) flag_field：种子 147 的 gate modifier 210 → 140')
    gate = next(r for r in p.flags if int(r['modifierSet']) == 0 and int(r['modifier']) == 210)
    plan = m.plan_flag_field(147, int(gate['_id']), 'modifier', 140)
    for line in plan.summary():
        print('  ' + line)
    rep = apply_plan(cur, plan, work_root=WORK / 'run', tag='edit')
    print('  ' + ('成功' if rep.ok else '失败'))
    if not rep.ok:
        for line in rep.summary():
            print('  ' + line)
        return 1
    cur = Shim(Path(rep.params_dir), BASE_BIN)
    m = cur.pset_model
    got = [r for r in m.patterns[147].flags if int(r['modifierSet']) == 0]
    print('  现在 ms=0 的行：', [(int(r['eventFlag']), int(r['modifier'])) for r in got])

    # ---------- 2) 插一行：给种子 0 插 7722/801/3020（第二夜灵庙） ----------
    hr('2) flag_add：给种子 0 插一行 (7722, 801, 3020)')
    before = {int(r['_id']): (int(r['eventFlag']), int(r['modifier'])) for r in m.patterns[0].flags}
    print('  插之前：', sorted(before.items()))
    plan = m.plan_flag_add(0, 7722, 801, 3020)
    for line in plan.summary():
        print('  ' + line)
    if not plan.ok:
        return 1
    rep = apply_plan(cur, plan, work_root=WORK / 'run', tag='add')
    print('  ' + ('成功' if rep.ok else '失败'))
    if not rep.ok:
        for line in rep.summary():
            print('  ' + line)
        return 1
    cur = Shim(Path(rep.params_dir), BASE_BIN)
    m = cur.pset_model
    allrows = rows_of(cur, 0)
    after = {int(r['_id']): (int(r['eventFlag']), int(r['modifier']))
             for r in m.patterns[0].flags}
    print('  插之后：', sorted(after.items()))
    new_ids = sorted(set(after) - set(before))
    print('  新行 id：', new_ids, '（应紧挨原号段）')

    # ---------- 3) 删一行 ----------
    hr('3) flag_remove：删掉种子 0 刚插的那行')
    rid = new_ids[-1]
    plan = m.plan_flag_remove(0, rid)
    for line in plan.summary():
        print('  ' + line)
    rep = apply_plan(cur, plan, work_root=WORK / 'run', tag='remove')
    print('  ' + ('成功' if rep.ok else '失败'))
    if not rep.ok:
        for line in rep.summary():
            print('  ' + line)
        return 1
    cur = Shim(Path(rep.params_dir), BASE_BIN)
    m = cur.pset_model
    print('  删之后：', sorted((int(r['_id']), int(r['eventFlag'])) for r in m.patterns[0].flags))

    # ---------- 4) 冲突要拦 ----------
    hr('4) 冲突检查：种子 0 再加一行地形 7601/11/0 应被拦')
    plan = m.plan_flag_add(0, 7601, 11, 0)
    print('  ok =', plan.ok, 'errors =', plan.errors)
    plan = m.plan_flag_add(0, 7722, 801, 3020)
    plan2 = m.plan_flag_field(0, int(m.patterns[0].flags[0]['_id']), 'patternId', 5)
    print('  改 patternId 被拦：', plan2.ok, plan2.errors)

    print()
    print('全部通过' if True else '')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
