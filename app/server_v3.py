# -*- coding: utf-8 -*-
"""Step 3：三栏界面（左 set 面板 / 中地图 / 右详情）的后端。

跟老 server.py 并存，跑在另一个端口（默认 8779）：
  python app\\server_v3.py 8779  →  http://127.0.0.1:8779/

所有改动都落在 Session 的工作副本上（work\\edit\\...），点「保存」才封包写 bin。
"""
from __future__ import annotations

import json
import os
import re
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / 'src'))

from app.core.project import Project, DEF_DIR                 # noqa: E402
from app.core.patternset import (                             # noqa: E402
    PatternModel, RAREMAP_NAMES, T_FLAG, T_AREA, T_SPOT,
    flag_note, GATE_NAMES, TERRAIN_FLAGS, EVENT_FLAGS,
    EVENT_PRESETS, SLOT_TILES, event_preset_meta,
)
from app.core.pswriter import Session, save_to_bin            # noqa: E402
from app.core import render                                   # noqa: E402

try:                                                          # noqa: E402
    from app.version import __version__ as VERSION, APP_NAME
except ImportError:            # 直接 python app\server_v3.py 时（app 目录进 sys.path[0]）
    from version import __version__ as VERSION, APP_NAME      # noqa: F401

WEB = ROOT / 'app' / 'web4'
ASSETS = ROOT / 'assets'
MAPS_FILE = ROOT / 'src' / 'data' / 'maps.json'
NAMES_FILE = ROOT / 'src' / 'data' / 'tile_names.json'
NIGHT_FILE = ROOT / 'src' / 'data' / 'night_boss_names.json'
ATTACH_TILES_FILE = ROOT / 'src' / 'data' / 'attach_tiles.json'
ATTACH_OVR_FILE = ROOT / 'src' / 'data' / 'attach_overrides.json'
_MAPS_CACHE = {'mtime': None, 'data': {}}
_NAMES_CACHE = {'mtime': None, 'data': {}}
_NIGHT_CACHE = {'mtime': None, 'data': {}}
_AT_CACHE = {'mtime': None, 'data': {}}


def _json_file(path: Path, cache: dict, key: str) -> dict:
    try:
        mt = path.stat().st_mtime
    except OSError:
        return cache['data'] or {}
    if mt != cache['mtime']:
        try:
            cache['data'] = json.loads(path.read_text(encoding='utf-8')).get(key) or {}
            cache['mtime'] = mt
        except Exception:  # noqa: BLE001
            pass
    return cache['data']


def TILE_NAMES() -> dict:
    """tile 名称表（smallBaseMapId → {en, cn}）。改完立即生效。"""
    return _json_file(NAMES_FILE, _NAMES_CACHE, 'tiles')


def NIGHT_NAMES() -> dict:
    """夜晚 BOSS 名称表（playarea 的 bossId → {en, cn}）。"""
    return _json_file(NIGHT_FILE, _NIGHT_CACHE, 'bosses')


def attach_tiles_extra() -> dict:
    """点位额外候选：{attachId(int): [tile...]}。只存用户手加的增量，官方候选实时算。"""
    raw = _json_file(ATTACH_TILES_FILE, _AT_CACHE, 'attachTiles')
    out = {}
    for k, v in (raw or {}).items():
        try:
            aid = int(k)
        except (TypeError, ValueError):
            continue
        tiles = []
        for t in (v or []):
            try:
                tiles.append(int(t))
            except (TypeError, ValueError):
                pass
        if tiles:
            out[aid] = sorted(set(tiles))
    return out



def attach_extra_of(aid: int) -> list:
    """某个点位的额外候选建筑。"""
    return list(attach_tiles_extra().get(int(aid), []))


def _png_size(path: Path) -> tuple[int, int] | None:
    """读 PNG 的 IHDR 宽高（不依赖 Pillow）。"""
    try:
        with open(path, 'rb') as f:
            head = f.read(24)
    except OSError:
        return None
    if len(head) < 24 or head[:8] != b'\x89PNG\r\n\x1a\n' or head[12:16] != b'IHDR':
        return None
    return (int.from_bytes(head[16:20], 'big'), int.from_bytes(head[20:24], 'big'))


def _int_list(raw) -> list:
    """「1,2 3」→ [1,2,3]；坏值跳过。"""
    out = []
    for tok in str(raw or '').replace('，', ',').replace(' ', ',').split(','):
        tok = tok.strip()
        if not tok:
            continue
        try:
            out.append(int(tok))
        except ValueError:
            continue
    return out


def _new_terrain_save(body: dict) -> dict:
    """「新增特异地形」问卷落盘：写 maps.json 新档案（+ 复制底图），返回待接线清单。"""
    key = str(body.get('key') or '').strip().lower()
    if not re.fullmatch(r'[a-z0-9_]{2,32}', key):
        return {'ok': False, 'error': '档案 key 只能用小写字母/数字/下划线（2–32 位）'}
    name = str(body.get('name') or '').strip()
    terrain = str(body.get('terrain') or '').strip()
    if not name:
        return {'ok': False, 'error': '请填显示名称'}
    if not terrain:
        return {'ok': False, 'error': '请填地形参数名（如 [NewMap]）'}
    try:
        rare = int(body.get('rare'))
    except (TypeError, ValueError):
        return {'ok': False, 'error': 'rare 编号必须是整数'}
    try:
        data = json.loads(MAPS_FILE.read_text(encoding='utf-8'))
    except Exception:  # noqa: BLE001
        return {'ok': False, 'error': 'maps.json 读不出来'}
    maps = data.setdefault('maps', {})
    if key in maps:
        return {'ok': False, 'error': f'档案 key「{key}」已经存在了'}
    used = set(range(0, 6))          # 现有 6 种：0..5（见 RAREMAP_NAMES）
    for v in maps.values():
        try:
            used.add(int((v or {}).get('rare')))
        except (TypeError, ValueError):
            continue
    if rare in used:
        return {'ok': False, 'error': f'rare 编号 {rare} 已经被占用了（现在是 {sorted(used)}）'}

    warnings = []
    prof = {'name': name, 'terrain': terrain, 'rare': rare}
    # 底图：给了路径就复制进 assets/map/
    bg = str(body.get('bg') or '').strip()
    if bg:
        src = Path(bg)
        if not src.exists() or src.suffix.lower() != '.png':
            return {'ok': False, 'error': f'底图不存在或不是 .png：{bg}'}
        dst = ASSETS / 'map' / f'{key}.png'
        if dst.exists():
            return {'ok': False, 'error': f'assets/map/{key}.png 已经存在了，换个档案 key'}
        size = _png_size(src)
        if size and size != (1536, 1536):
            warnings.append(f'底图是 {size[0]}×{size[1]}，现有 6 张都是 1536×1536；不是这个尺寸的话缩放/坐标会对不上')
        (ASSETS / 'map').mkdir(parents=True, exist_ok=True)
        import shutil
        shutil.copy2(src, dst)
        prof['bg'] = f'{key}.png'
    else:
        warnings.append('没给底图：档案先占位，assets/map/ 里补上 <key>.png 才能显示')
        prof['bg'] = f'{key}.png'

    # 坐标：同现有地图 / 新布局（世界角点）
    same_as = str(body.get('sameAs') or '').strip()
    if same_as:
        if same_as not in maps:
            return {'ok': False, 'error': f'参考地图「{same_as}」不存在'}
        prof['sameAs'] = same_as
    else:
        corners = _int_list(body.get('corners'))
        if len(corners) != 4:
            return {'ok': False, 'error': '新布局要填 4 个世界坐标：左上 X、左上 Z、右下 X、右下 Z'}
        prof['calib'] = {'x0': corners[0], 'z0': corners[1],
                         'x1': corners[2], 'z1': corners[3]}
        warnings.append('新布局的 4 个世界角点已记下，但编辑器目前坐标是全局 OX/OZ —— 这块要接线才能画准')

    # 地图类型 flag：默认 7600+N / 10+N
    if bool(body.get('autoFlags', True)):
        prof['eventFlag'] = 7600 + rare
        prof['modifier'] = 10 + rare
    else:
        try:
            prof['eventFlag'] = int(body.get('eventFlag'))
            prof['modifier'] = int(body.get('modifier'))
        except (TypeError, ValueError):
            return {'ok': False, 'error': '手动填的 eventFlag / modifier 必须是整数'}

    pool = _int_list(body.get('attachPool'))
    if pool:
        prof['attachPool'] = pool
    playareas = _int_list(body.get('playareaIds'))
    if playareas:
        prof['playareaIds'] = playareas

    if bool(body.get('twoLayer')):
        b1 = str(body.get('bgUnder') or '').strip()
        if b1:
            src = Path(b1)
            if not src.exists() or src.suffix.lower() != '.png':
                return {'ok': False, 'error': f'地下层底图不存在或不是 .png：{b1}'}
            dst = ASSETS / 'map' / f'{key}_b1.png'
            if dst.exists():
                return {'ok': False, 'error': f'assets/map/{key}_b1.png 已经存在了'}
            import shutil
            shutil.copy2(src, dst)
            prof['bgUnder'] = f'{key}_b1.png'
            prof['layers'] = ['surface', 'under']
        else:
            warnings.append('勾了双层但没给 B1 底图：先按单层处理')

    groups_raw = str(body.get('groups') or '').strip()
    if groups_raw:
        try:
            groups = json.loads(groups_raw)
            if isinstance(groups, dict) and groups:
                prof['groups'] = groups
        except json.JSONDecodeError:
            warnings.append('成组点那栏不是合法 JSON，忽略了')

    note = str(body.get('note') or '').strip()
    if note:
        prof['note'] = note

    maps[key] = prof
    MAPS_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    _MAPS_CACHE['mtime'] = None
    return {
        'ok': True, 'key': key, 'rare': rare,
        'warnings': warnings,
        'pending': [
            f'把 {rare} 加进 RAREMAP_NAMES（名字「{name}」）',
            f'把 {7600 + rare if prof.get("eventFlag") else rare} 加进 MAPTYPE_FLAGS，否则地图类型行会被当成事件行',
            f'把「{terrain}」加进 TERRAIN_OF_RARE → {rare}',
            '「新建 set」现在卡在 find_official_set：要么拿别的 set 当模板，要么先建普通 set 再改组合',
            '给空 set 加第一行地点（选 attach + tile + 变体）的入口还没做',
        ],
    }


def _attach_override_names() -> dict:
    """人工登记（点位 → 新增点位）里填过的名字：{attachId(int): 名字}。"""
    try:
        pts = json.loads(ATTACH_OVR_FILE.read_text(encoding='utf-8')).get('points') or {}
    except Exception:  # noqa: BLE001
        return {}
    out = {}
    for k, v in pts.items():
        try:
            nm = (v or {}).get('name') or ''
            if nm:
                out[int(k)] = str(nm)
        except (TypeError, ValueError):
            continue
    return out


def _unknown_attaches(p: Project) -> list:
    """spot 行引用了、但坐标表里没有（也没在人工校准表里）的 attachId：[{id, count}]。

    别人用别的版本 / 别的 mod 的 bin 时，这里会冒出来；不提示的话地图上会静默少圈。
    """
    try:
        overrides = p.attach_overrides() or {}
    except Exception:  # noqa: BLE001
        overrides = {}
    cnt = {}
    for sp in (getattr(p.model, 'spots', None) or ()):
        try:
            aid = int(sp.get('attachId') or 0)
        except (TypeError, ValueError):
            continue
        if not aid or aid in p.model.attach or aid in overrides:
            continue
        cnt[aid] = cnt.get(aid, 0) + 1
    return [{'id': k, 'count': v} for k, v in sorted(cnt.items())]


def attach_is_calibrated(p, aid: int) -> bool:
    """是否校准过：在任一地形的 attachPool 里，或有坐标修正（overrides）。"""
    if not p:
        return False
    if int(aid) in (p.attach_overrides() or {}):
        return True
    for prof in (p.map_profiles() or {}).values():
        if not isinstance(prof, dict):
            continue
        pool = prof.get('attachPool') or []
        if int(aid) in {int(x) for x in pool}:
            return True
        ovs = prof.get('overrides') or {}
        if str(aid) in {str(k) for k in ovs}:
            return True
    return False


def _save_attach_override(aid: int, world=None, name=None, orig=None, reset: bool = False) -> None:
    """写 src/data/attach_overrides.json：world 覆盖显示坐标；reset 删掉这个点的覆盖。
    只影响显示/摆点，不写回 bin（与旧校准器产物同格式，orig 记录官方坐标）。"""
    data = {}
    if ATTACH_OVR_FILE.exists():
        try:
            data = json.loads(ATTACH_OVR_FILE.read_text(encoding='utf-8'))
        except Exception:  # noqa: BLE001
            data = {}
    data.setdefault('source', '编辑器「点位 → 校准」')
    data.setdefault('note', 'world 是画布上的世界坐标，只影响显示与摆点，不写回 bin')
    pts = data.setdefault('points', {})
    key = str(int(aid))
    if reset:
        pts.pop(key, None)
    else:
        old = pts.get(key) or {}
        row = {'world': [round(float(world[0]), 3), round(float(world[1]), 3)]}
        o = old.get('orig') if orig is None else orig
        if o:
            row['orig'] = [round(float(o[0]), 3), round(float(o[1]), 3)]
        nm = old.get('name') if name is None else str(name)
        if nm:
            row['name'] = nm
        pts[key] = row
    ATTACH_OVR_FILE.write_text(
        json.dumps(data, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')


def _attach_list_payload(p: Project) -> dict:
    """点位表数据：全部 AttachPoint + 校准状态 + 官方/额外/新建筑候选。"""
    overrides = p.attach_overrides() or {}
    calibrated = set()
    for prof in (p.map_profiles() or {}).values():
        if not isinstance(prof, dict):
            continue
        for x in (prof.get('attachPool') or ()):
            try:
                calibrated.add(int(x))
            except (TypeError, ValueError):
                pass
        for k in (prof.get('overrides') or {}):
            try:
                calibrated.add(int(k))
            except (TypeError, ValueError):
                pass
    calibrated |= {int(k) for k in overrides}

    extra = attach_tiles_extra()
    spread = _new_tile_spread()
    official = p.official_tiles()

    def label(t):
        return tile_label(t) or p._define_name(t) or str(t)

    def new_of(aid):
        out = []
        for ts, aids in spread.items():
            try:
                t = int(ts)
            except (TypeError, ValueError):
                continue
            if t in (official.get(aid) or ()) or t in (extra.get(aid) or ()):
                continue
            if aid in aids or aid - 2000 in aids or aid + 2000 in aids:
                out.append(t)
        return sorted(out)

    points = []
    param_ids = set()
    for aid, ap in p.model.attach.items():
        aid = int(aid)
        gx, gz = ap.get('gridXNo'), ap.get('gridZNo')
        if gx is None or gz is None:
            continue
        orig = [gx * 256 + 128 + (ap.get('posX') or 0),
                gz * 256 + 128 + (ap.get('posZ') or 0)]
        ov = overrides.get(aid)
        world = list(ov) if ov else orig
        off = sorted(t for t in (official.get(aid) or ()) if p.model.variation.get(t))
        ex = [t for t in (extra.get(aid) or []) if p.model.variation.get(t)]
        new = [t for t in new_of(aid) if t not in off and t not in ex]
        points.append({
            'id': aid,
            'name': (ap.get('_name') or '').strip(),
            'grid': [gx, gz],
            'world': [round(world[0], 1), round(world[1], 1)],
            'orig': [round(orig[0], 1), round(orig[1], 1)],
            'size': p.model.attach_size(ap.get('_name') or ''),
            'calibrated': aid in overrides,
            'isNew': False,
            'official': [{'tile': t, 'name': label(t)} for t in off],
            'extra': [{'tile': t, 'name': label(t)} for t in ex],
            'new': [{'tile': t, 'name': label(t)} for t in new],
        })
        param_ids.add(aid)
    ovnames = _attach_override_names()
    for aid, ov in overrides.items():
        aid = int(aid)
        if aid in param_ids or not ov:
            continue
        points.append({
            'id': aid, 'name': ovnames.get(aid, ''), 'grid': [0, 0],
            'world': [round(ov[0], 1), round(ov[1], 1)],
            'orig': None, 'size': None,
            'calibrated': True, 'isNew': True,
            'official': [], 'extra': [], 'new': [],
        })
    points.sort(key=lambda x: x['id'])
    groups = {}
    try:
        for mp in (MAPS() or {}).values():
            for rep, g in ((mp or {}).get('groups') or {}).items():
                if not isinstance(g, dict):
                    continue
                mem = []
                for x in (g.get('members') or ()):
                    try:
                        mem.append(int(x))
                    except (TypeError, ValueError):
                        pass
                if mem:
                    groups[str(rep)] = {
                        'rep': int(g.get('rep') or rep),
                        'name': str(g.get('name') or ''),
                        'members': mem,
                    }
    except Exception:  # noqa: BLE001
        groups = {}
    return {
        'count': len(points),
        'points': points,
        'tiles': [{'tile': t, 'name': label(t)} for t in sorted(int(x) for x in p.model.variation)],
        'groups': groups,
    }


def tile_label(t) -> str:
    """tile 的显示名：中文名 > 英文名 > 空。"""
    d = TILE_NAMES().get(str(t)) or {}
    return d.get('cn') or d.get('en') or ''


def boss_label(b) -> str:
    d = NIGHT_NAMES().get(str(b)) or {}
    return d.get('cn') or d.get('en') or ''


def tile_variants(p, tile) -> list:
    """这个 tile 有哪些属性变体（variationId 0 基 → 名字）。
    名字优先用名称表里手工填的（有的变体不代表属性，图标推出来的不准）。"""
    v = p.model.variation.get(tile) or {}
    custom = (TILE_NAMES().get(str(tile)) or {}).get('variants') or {}
    out = []
    for slot in range(1, 11):
        if not v.get(f'variationValue_{slot}'):
            continue
        icon = v.get(f'variationIconId_{slot}') or 0
        vid = slot - 1
        auto = p.attr_name(icon) or '无属性'
        mine = (custom.get(str(vid)) or '').strip()
        out.append({'v': vid, 'name': mine or auto, 'auto': auto,
                    'icon': icon, 'custom': bool(mine)})
    return out


def NEW_TILES() -> dict:
    """名称表里手工登记的新建筑：{tile(str): {en, cn, attaches: [attachId...]}}。"""
    return {k: v for k, v in TILE_NAMES().items()
            if isinstance(v, dict) and v.get('new')}


_SPREAD_CACHE = {'key': None, 'data': {}}


def _new_tile_spread() -> dict:
    """新建筑 → 它可出现的点位集合：{tile(str): [attachId...]}。

    规则：名称表里给新建筑填的「预设 attach 点」= 归类种子，再按联通性（共享建筑）
    传播到同类点位。官方建筑不参与这套，随机时各走各的。
    图用 LRSBS 直接行 + ±2000 孪生合并，但只保留 LRSBS 里真实存在的点位，
    避免合并出 4650 这类幽灵点位把范围撑大。
    """
    p: Project = STATE['project']
    nt = NEW_TILES()
    if not p or not nt:
        return {}
    try:
        key = (str(p.bin_path), NAMES_FILE.stat().st_mtime)
    except OSError:
        key = (str(p.bin_path), None)
    if _SPREAD_CACHE['key'] == key:
        return _SPREAD_CACHE['data']

    direct: dict[int, set] = {}
    for r in (p.model.spots or []):
        a, t = r.get('attachId'), r.get('smallBaseMapId')
        try:
            a, t = int(a), int(t)
        except (TypeError, ValueError):
            continue
        if a > 0 and t > 0:
            direct.setdefault(a, set()).add(t)
    real = set(direct)
    graph: dict[int, set] = {}
    for a in real:
        s = set(direct.get(a) or ())
        for off in (-2000, 2000):
            if (a + off) in real:
                s |= direct.get(a + off) or set()
        graph[a] = s
    by_tile: dict[int, set] = {}
    for a, ts in graph.items():
        for t in ts:
            by_tile.setdefault(t, set()).add(a)

    out: dict[str, list] = {}
    for k, info in nt.items():
        try:
            tile = int(k)
        except (TypeError, ValueError):
            continue
        seeds = []
        for x in (info.get('attaches') or []):
            try:
                a = int(x)
            except (TypeError, ValueError):
                continue
            if a in real:
                seeds.append(a)
        if not seeds:
            continue
        seen = set(seeds)
        queue = list(seeds)
        while queue:
            a = queue.pop()
            for t in graph.get(a) or ():
                for nb in by_tile.get(t) or ():
                    if nb not in seen:
                        seen.add(nb)
                        queue.append(nb)
        out[str(tile)] = sorted(seen)
    _SPREAD_CACHE['key'] = key
    _SPREAD_CACHE['data'] = out
    return out


def MAPS() -> dict:
    """地图档案（按文件 mtime 自动重读 —— 校准器保存后会直接改它，不许重启）。"""
    try:
        mt = MAPS_FILE.stat().st_mtime
    except OSError:
        return _MAPS_CACHE['data'] or {}
    if mt != _MAPS_CACHE['mtime']:
        try:
            _MAPS_CACHE['data'] = json.loads(MAPS_FILE.read_text(encoding='utf-8'))['maps']
            _MAPS_CACHE['mtime'] = mt
        except Exception:  # noqa: BLE001
            pass
    return _MAPS_CACHE['data']

# rareMap → 地图档案 id
TERRAIN_OF_RARE = {0: 'limveld', 1: 'mountaintop', 2: 'crater', 3: 'rotted',
                   4: 'great_hollow', 5: 'shroud'}
OX, OZ = 10504.44, 10491.71
TILE, CENTER = 256.0, 128.0

STATE: dict = {'project': None, 'session': None, 'model': None,
               'sel_set': None, 'sel_pid': None, 'dirty': False, 'rev': 0,
               'last_save': None, 'layer': 'surface'}
LOCK = threading.Lock()


def _cur_layer() -> str:
    """当前看的地图层（只有 Great Hollow 这类多层的图有意义）。"""
    return STATE.get('layer') if STATE.get('layer') in ('surface', 'under') else 'surface'


def _json(h, obj, code=200):
    body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
    h.send_response(code)
    h.send_header('Content-Type', 'application/json; charset=utf-8')
    h.send_header('Content-Length', str(len(body)))
    h.end_headers()
    h.wfile.write(body)


def _browse(path: str = '') -> dict:
    """给界面的路径选择器用：列出某个目录下的子文件夹和 .bin 文件。"""
    p = Path(path).expanduser() if path else Path.home()
    if p.is_file():
        p = p.parent
    if not p.exists() or not p.is_dir():
        return {'ok': False, 'error': f'目录不存在：{p}'}
    dirs, bins = [], []
    try:
        for e in p.iterdir():
            try:
                if e.name.startswith('$'):
                    continue
                if e.is_dir():
                    dirs.append(e.name)
                elif e.suffix.lower() == '.bin':
                    bins.append([e.name, e.stat().st_size])
            except OSError:
                continue
    except OSError as ex:
        return {'ok': False, 'error': f'读不了目录：{ex}'}
    dirs.sort(key=str.lower)
    bins.sort(key=lambda x: x[0].lower())
    roots = []
    if os.name == 'nt':
        for ch in 'CDEFGHIJKLMNOPQRSTUVWXYZAB':
            r = f'{ch}:\\'
            if Path(r).exists():
                roots.append(r)
    else:
        roots = ['/']
    return {'ok': True, 'path': str(p),
            'parent': str(p.parent) if p.parent != p else '',
            'dirs': dirs, 'bins': bins, 'roots': roots}


def _detect_bin() -> str:
    """自动识别游戏目录里的 regulation.bin（Steam 安装位置）。

    先查注册表里的 Steam 路径，再顺着 libraryfolders.vdf 遍历各库；
    每个库里优先 `Game\\moremap\\regulation.bin`，其次 `Game\\regulation.bin`。
    找不到返回空串（前端再退回系统对话框/手填路径）。
    """
    roots: list[Path] = []
    try:
        import winreg
        keys = (
            (winreg.HKEY_CURRENT_USER, r'Software\Valve\Steam'),
            (winreg.HKEY_LOCAL_MACHINE, r'SOFTWARE\WOW6432Node\Valve\Steam'),
            (winreg.HKEY_LOCAL_MACHINE, r'SOFTWARE\Valve\Steam'),
        )
        for hive, key in keys:
            try:
                with winreg.OpenKey(hive, key) as k:
                    for name in ('SteamPath', 'InstallPath'):
                        try:
                            val, _ = winreg.QueryValueEx(k, name)
                        except OSError:
                            continue
                        p = Path(val)
                        if p.is_dir():
                            roots.append(p)
            except OSError:
                continue
    except ImportError:            # 非 Windows（理论上不会跑）
        pass

    libs = list(roots)
    for r in roots:
        vdf = r / 'steamapps' / 'libraryfolders.vdf'
        if not vdf.is_file():
            continue
        try:
            text = vdf.read_text(encoding='utf-8', errors='replace')
        except OSError:
            continue
        for m in re.finditer(r'"path"\s+"([^"]+)"', text):
            p = Path(m.group(1).replace('\\\\', '\\'))
            if p.is_dir():
                libs.append(p)

    seen: set[str] = set()
    for lib in libs:
        key = str(lib).lower()
        if key in seen:
            continue
        seen.add(key)
        game = lib / 'steamapps' / 'common' / 'ELDEN RING NIGHTREIGN' / 'Game'
        for rel in ('moremap/regulation.bin', 'regulation.bin'):
            p = game / rel
            if p.is_file():
                return str(p)
    return ''


def _file(h, path: Path, ctype: str):
    data = path.read_bytes()
    h.send_response(200)
    h.send_header('Content-Type', ctype)
    h.send_header('Content-Length', str(len(data)))
    h.send_header('Cache-Control', 'no-store')
    h.end_headers()
    h.wfile.write(data)


# ---------------------------------------------------------------- 状态

CUSTOM_SETS_FILE = ROOT / 'work' / 'custom_sets.json'
RANDOM_SEL_FILE = ROOT / 'work' / 'random_sel.json'
_SEL_CACHE = {'mtime': None, 'data': {}}


def _random_sel_all() -> dict:
    return _json_file(RANDOM_SEL_FILE, _SEL_CACHE, 'sels')


def _random_sel() -> dict:
    """当前 bin 的随机勾选：{attach: [...], playarea: [...], night: [...]}。没记录就返回空（=全选）。"""
    return _random_sel_all().get(_bin_key()) or {}


def _save_random_sel(sel: dict):
    data = _random_sel_all()
    data[_bin_key()] = sel
    RANDOM_SEL_FILE.parent.mkdir(parents=True, exist_ok=True)
    RANDOM_SEL_FILE.write_text(
        json.dumps({'sels': data}, ensure_ascii=False, indent=2), encoding='utf-8')
    _SEL_CACHE['mtime'] = None


def _random_pool() -> dict:
    """随机表候选池。表1 = 点位（校准/未校准）+ 建筑（全局，带权重）；
    表2 = 夜王 / 缩圈。"""
    p: Project = STATE['project']
    m: PatternModel = STATE['model']
    if not p or not m:
        return {'calibrated': [], 'uncalibrated': [], 'playarea': [], 'night': [],
                'night1': [], 'night2': [], 'tiles': []}
    prof = MAPS().get(_terrain_id(STATE['sel_set'])) or {}
    # 已校准 = 主人删完后留下的点；未校准 = 显示用的白圈点（删过的，默认不参与随机）
    calibrated = [int(a) for a in (prof.get('calibrated') or prof.get('attachPool') or [])]
    if not calibrated:
        calibrated = sorted(int(a) for a in _anchor_map())
    show = [int(a) for a in (prof.get('attachPool') or [])] or calibrated
    cal_set = set(calibrated)
    uncal = sorted(a for a in show if a not in cal_set)
    try:
        areas = [int(x['id']) for x in _playarea_options()]
    except Exception:  # noqa: BLE001
        areas = []
    bosses = sorted(int(b) for b in p.boss_modifier())
    try:
        n1, n2, _mods = m._night_sets()
    except Exception:  # noqa: BLE001
        n1, n2 = [], []
    # 建筑池：所有校准点用过的 tile 并集（含 ±2000 孪生），每个带变体槽
    try:
        at = m._attach_tiles()
        tids = set()
        for a in calibrated:
            tids |= set(at.get(int(a)) or set())
        tiles = []
        for t in sorted(int(x) for x in tids if x):
            # 变体名走 tile_variants（名称表里手工填的优先），和右栏/名称表一致
            vs = [{'v': x['v'], 'name': x['name']} for x in tile_variants(p, t)]
            tiles.append({'id': t, 'name': tile_label(t), 'variants': vs})
        # 新建筑：名称表里手工登记的（随机表里带「新」标，权重可单独配）
        for k in NEW_TILES():
            try:
                t = int(k)
            except (TypeError, ValueError):
                continue
            if any(x['id'] == t for x in tiles):
                continue
            vs = [{'v': x['v'], 'name': x['name']} for x in tile_variants(p, t)]
            try:
                nm = tile_label(t) or p.model._define_name(t)
            except Exception:  # noqa: BLE001
                nm = tile_label(t)
            tiles.append({'id': t, 'name': nm, 'variants': vs, 'new': True})
    except Exception:  # noqa: BLE001
        tiles = []
    return {'calibrated': calibrated, 'uncalibrated': uncal, 'playarea': areas,
            'night': bosses, 'night1': n1, 'night2': n2, 'tiles': tiles}


def _custom_sets() -> dict:
    """{bin 路径: {sid: [boss, rare]}} —— 空 set 创建时选的夜王/地图类型没处存，
    记在这里，插入种子时按它来，避免被源种子的组合覆盖。"""
    try:
        return json.loads(CUSTOM_SETS_FILE.read_text(encoding='utf-8'))
    except Exception:  # noqa: BLE001
        return {}


def _save_custom_sets(data: dict):
    CUSTOM_SETS_FILE.parent.mkdir(parents=True, exist_ok=True)
    CUSTOM_SETS_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')


def _bin_key() -> str:
    p = STATE.get('project')
    return str(p.bin_path) if p else ''


def _remember_combo(sid, combo):
    if not combo:
        return
    data = _custom_sets()
    data.setdefault(_bin_key(), {})[str(sid)] = [int(combo[0]), int(combo[1])]
    _save_custom_sets(data)


def _forget_combo(sid):
    data = _custom_sets()
    data.get(_bin_key(), {}).pop(str(sid), None)
    _save_custom_sets(data)


def _inject_combos():
    m = STATE.get('model')
    if m is None:
        return
    raw = _custom_sets().get(_bin_key()) or {}
    m.set_combos = {int(k): (int(v[0]), int(v[1])) for k, v in raw.items() if len(v) >= 2}


def _refresh_groups():
    """把当前地形的「成组点」规则注入模型（大空洞：4 组各只显示代表点，改一个带动整组）。"""
    m = STATE.get('model')
    if m is None:
        return
    prof = MAPS().get(_terrain_id(STATE['sel_set'])) or {}
    m.groups = {int(k): v for k, v in (prof.get('groups') or {}).items()}
    m.attach_pool = [int(a) for a in (prof.get('attachPool') or [])]
    # 校准点：大空洞有单独的 calibrated（删完后留下的），其它地图就是 attachPool，
    # 都没有（limveld）→ 用这张图自动算出来的建筑位
    m.calib_points = [int(a) for a in (prof.get('calibrated') or prof.get('attachPool') or [])]
    if not m.calib_points:
        m.calib_points = sorted(int(a) for a in _anchor_map())
    sel = _random_sel()
    m.random_sel = {
        'attach': [int(a) for a in (sel.get('attach') or [])],
        'playarea': [int(a) for a in (sel.get('playarea') or [])],
        'night': [int(a) for a in (sel.get('night') or [])],
        'tiles': {int(k): int(v) for k, v in (sel.get('tiles') or {}).items()},
        'variants': {int(k): {int(v): int(w) for v, w in (vv or {}).items()}
                     for k, vv in (sel.get('variants') or {}).items()},
        'lock_jail': bool(sel.get('lock_jail', True)),
    }
    _inject_combos()
    # 新建筑：按「预设 attach 点 + 联通性传播」算好，注入成 attachId → set(tile)
    spread = _new_tile_spread()
    mt: dict[int, set] = {}
    for ts, aids in spread.items():
        try:
            t = int(ts)
        except (TypeError, ValueError):
            continue
        for a in aids:
            mt.setdefault(int(a), set()).add(t)
    m.new_tiles = mt


def _reload_model():
    s = STATE['session']
    STATE['model'] = s.model() if s else None
    _refresh_groups()
    STATE['rev'] += 1


def _terrain_id(sid) -> str:
    m = STATE['model']
    if m is None or sid is None:
        return 'limveld'
    st = m.sets.get(sid)
    rare = st.rare_map if st else None
    return TERRAIN_OF_RARE.get(rare, 'limveld')


def _playarea_options() -> list:
    """1缩/2缩可选点：只留[Standard]和当前地形的（老界面同款规则）。

    2026-11-16：游戏原始 bin（moremap）里 PlayAreaCreateParam 的 `_name` 可能整列为空，
    所以地图档案给了 `playareaIds` 白名单时直接按 id 列，不再依赖名字。
    """
    p: Project = STATE['project']
    if not p:
        return []
    prof = MAPS().get(_terrain_id(STATE['sel_set'])) or {}
    want = prof.get('playareaIds')
    terrain = prof.get('terrain') or '[Standard]'
    allow = ('[Standard]', terrain)
    rows = p.params.rows('PlayAreaCreateParam')
    named = any((r.get('_name') or '').strip() for r in rows.values())
    if not want and not named:
        # 游戏原始 bin 整列名字都是空的 → 只能反过来用「当前地形种子实际用过的缩圈点」
        want = _playarea_ids_from_seeds()
    seen = set()
    out = []
    for k, r in rows.items():
        nm = (r.get('_name') or '').strip()
        if want:
            if int(k) not in want:
                continue
        else:
            if not nm or int(k) >= 20000:
                continue
            mt = re.match(r'\[[^\]]+\]', nm)
            pre = mt.group(0) if mt else ''
            if pre and pre not in allow:
                continue
            # 只有走名字筛时才去重（2xxxx 是 1000 段的无名副本）；白名单模式全保留
            sig = (r.get('gridXNo'), r.get('gridZNo'), r.get('posX'), r.get('posZ'))
            if sig in seen:
                continue
            seen.add(sig)
        out.append({'id': int(k), 'name': nm or f'{k}',
                    'grid': [r.get('gridXNo'), r.get('gridZNo')],
                    'pos': [r.get('posX'), r.get('posZ')]})
    out.sort(key=lambda x: x['id'])
    return out


def _playarea_ids_from_seeds():
    """当前地形（rareMap）的种子实际用过的 playArea1/2 集合（名字不可用时的兜底）。"""
    m = STATE.get('model')
    p: Project = STATE['project']
    if not m or not p:
        return None
    st = m.sets.get(STATE['sel_set'])
    rare = st.rare_map if st else None
    if rare is None:
        return None
    pids = {pt.pid for s in m.sets.values() if s.rare_map == rare for pt in s.patterns}
    ids = set()
    for r in p.params.rows('LotResultPlayAreaParam').values():
        if r.get('patternId') in pids:
            for k in ('playArea1', 'playArea2'):
                v = r.get(k)
                if v:
                    ids.add(int(v))
    return ids or None


TWIN_OFFSETS = (0, -1000, -2000, -3000, 1000, 2000)


def _anchor_map() -> dict:
    """当前地形的建筑位（校准坐标）：attachId → world。"""
    p: Project = STATE['project']
    if not p:
        return {}
    key = _terrain_id(STATE['sel_set'])
    cache = STATE.setdefault('_anchor_cache', {})
    if key not in cache:
        cache[key] = {a['attachId']: list(a['world']) for a in p.attach_points(key)}
    return cache[key]


def _resolve_anchor(aid: int):
    """地点 attachId → 对应的建筑位（原号或孪生号）。返回 (anchorId, world) 或 (None, None)。"""
    amap = _anchor_map()
    for k in TWIN_OFFSETS:
        c = aid + k
        if c > 0 and c in amap:
            return c, amap[c]
    return None, None


def _layer_attach_set():
    """当前层能显示的 attachId 集合；None = 这张图不分层（全都显示）。"""
    prof = MAPS().get(_terrain_id(STATE['sel_set'])) or {}
    ids = (prof.get('layers') or {}).get(_cur_layer())
    return set(ids) if ids else None


def _spot_payload(row) -> dict:
    """spot 行 → 画图用（借 project.model 的 describe_spot 算图标/坐标）。

    能认到建筑位时，**位置直接用建筑位的校准坐标**（2026-11-15：大圈要跟着小圈走）；
    认不到才退回原始坐标 / 人工校准表。
    """
    p: Project = STATE['project']
    sp = p.model.describe_spot(row)
    _aid, w = _resolve_anchor(int(sp['attachId'] or 0))
    if w:
        sp['world'] = list(w)
    else:
        ov = p.attach_overrides().get(sp['attachId'])
        if ov:
            sp['world'] = list(ov)
    sp['attrName'] = p.attr_name(sp.get('attrIcon'))     # 426xx → 中文属性名
    sp['tileName'] = tile_label(sp.get('tile'))         # tile 名称表
    tid = sp.get('tile')
    vid = int(row.get('variationId') or 0)
    if tid:
        vs = tile_variants(p, tid)
        sp['variantName'] = next((x['name'] for x in vs if x['v'] == vid), '')
        # 这个地点可选的变体列表（右栏下拉用：0 · 无属性 / 1 · 火焰…）
        sp['variants'] = [{'v': x['v'], 'name': x['name'], 'icon': x['icon'],
                           'auto': x['auto'], 'custom': x['custom']} for x in vs]
    return sp


def _tree() -> dict:
    p: Project = STATE['project']
    m: PatternModel = STATE['model']
    s: Session = STATE['session']
    if not p or not m:
        return {'ok': False, 'error': '还没有打开 bin'}
    _refresh_groups()
    bosses = [{'id': b['id'], 'name': b['name']} for b in p.bosses() if b['id'] <= 9]
    custom_ids = _custom_sets().get(_bin_key()) or {}
    sets = []
    for sid, st in sorted(m.sets.items()):
        combo = st.combo
        sets.append({
            'sid': sid, 'name': st.name,
            'boss': combo[0] if combo else None,
            'rare': combo[1] if combo else None,
            'rareName': RAREMAP_NAMES.get(combo[1]) if combo else None,
            'bossName': m.boss_name(combo[0]) if combo else None,
            'count': st.count, 'declared': st.declared_count,
            'weight': st.row.get('weight'), 'chaosW': st.row.get('chaosMatchWeight'),
            'range': m.pid_range(sid),
            # 自建 set 判定：默认命名「源名 (Custom)」/ 前缀 [Custom]；
            # 用户起了自定义名（不带上述标记）时，回退到 custom_sets.json 里登记过的 sid
            # （官方 set 名都以 "[组合]" 开头，所以只认非 [ 开头的）。
            'status': ('custom' if (st.name.startswith('[Custom]') or st.name.endswith('(Custom)')
                                    or (not st.name.startswith('[') and str(sid) in custom_ids))
                       else 'official'),
            'patterns': [{'pid': pt.pid, 'spots': pt.spot_count,
                          'night': list(pt.boss_modifier)} for pt in st.patterns],
        })

    terrain = _terrain_id(STATE['sel_set'])
    prof = MAPS().get(terrain) or {}
    lay = _cur_layer()
    anchors = p.attach_points(terrain)
    anchors = [a for a in anchors if not a.get('layer') or a['layer'] == lay]
    type_map = {}
    for tname, ids in (prof.get('types') or {}).items():
        for a in ids or []:
            type_map[int(a)] = tname
    for a in anchors:
        a['type'] = type_map.get(a['attachId'], 'white')
    out = {
        'ok': True,
        'bin': str(p.bin_path),
        'maps': [{'id': k, 'name': v['name']} for k, v in MAPS().items()],
        'bosses': bosses,
        'rares': [{'id': k, 'name': v} for k, v in sorted(RAREMAP_NAMES.items())],
        'sets': sets,
        'selSet': STATE['sel_set'], 'selPid': STATE['sel_pid'],
        'dirty': STATE['dirty'], 'rev': STATE['rev'],
        'history': s.history if s else [],
        'work': str(s.dir) if s else None,
        'lastSave': STATE['last_save'],
        'map': {'ox': OX, 'oz': OZ, 'tile': TILE, 'center': CENTER},
        'terrain': terrain,
        'layer': lay,
        'layers': ['surface', 'under'] if prof.get('bgUnder') else ['surface'],
        'groups': prof.get('groups') or {},
        # 夜晚 BOSS 候选：bossId → 它固定的 bossModifier（2026-11-16 实测 36 个）
        'nightBosses': [{'id': int(b), 'modifier': int(m), 'name': boss_label(b)}
                        for b, m in sorted(p.boss_modifier().items())],
        'anchors': anchors,
        # 种子里引用了、坐标表里没有的 attachId（别人 bin / 新版本 DLC 最常见）
        'unknownAttach': _unknown_attaches(p),
        'playareas': _playarea_options(),
        # flag 语义图例（只放已确定的；UI 上给自建插入当选项提示）
        'eventPresets': event_preset_meta(),
        'slotTiles': {str(k): v for k, v in sorted(SLOT_TILES.items())},
        'slotTileByAttach': {str(v): k for k, v in sorted(SLOT_TILES.items())},
        # 每个事件官方出过的「位置」：{事件 key: {attach 基号(str): 槽 tile}}；孪生 ±2000 已合并
        'evSlots': {k: {str(a): t for a, t in sorted(v.items())} for k, v in m.event_slots().items()},
        'officialSpots': {k: len(v) for k, v in (m.official_spot_blocks() or {}).items()},
        'flagLegend': {
            'terrain': {str(k): v for k, v in sorted(TERRAIN_FLAGS.items())},
            'gate': {str(k): v for k, v in sorted(GATE_NAMES.items())},
            'event': {str(k): v for k, v in sorted(EVENT_FLAGS.items())},
        },
    }
    pid = STATE['sel_pid']
    if pid is not None and pid in m.patterns:
        pt = m.patterns[pid]
        lay_ids = _layer_attach_set()
        keep = [r for r in pt.spots
                if lay_ids is None or int(r.get('attachId') or 0) in lay_ids]
        spots = [_spot_payload(r) for r in keep]
        ovnames = _attach_override_names()
        for sp in spots:            # 未登记 attach：显示名称表里登记过的名字
            if not sp.get('attachName'):
                try:
                    sp['attachName'] = ovnames.get(int(sp.get('attachId') or 0), '')
                except (TypeError, ValueError):
                    pass
        for sp, xy in zip(spots, render.layout(spots)):
            if xy:
                sp['px'], sp['py'] = xy
        out['pidInfo'] = {
            'pid': pid,
            'set': STATE['sel_set'],
            'spots': [{'row': int(r['_id']), 'attachId': r.get('attachId'),
                       'tile': r.get('smallBaseMapId'), 'variationId': r.get('variationId'),
                       'mapIndex': r.get('mapIndex')} for r in keep],
            'spotView': [{**{k: sp.get(k) for k in ('attachId', 'tile', 'tileName', 'icon', 'attrIcon',
                                                    'attrName', 'variantName', 'realName', 'name',
                                                    'attachName', 'world', 'px', 'py', 'variants')},
                          'row': int(keep[i]['_id']), 'mapIndex': keep[i].get('mapIndex'),
                          'variationId': keep[i].get('variationId')}
                         for i, sp in enumerate(spots)],
            'playarea': pt.playarea,
            'flags': [{'row': int(r['_id']), 'eventFlag': r.get('eventFlag'),
                       'modifier': r.get('modifier'), 'modifierSet': r.get('modifierSet'),
                       'name': (r.get('_name') or ''),
                       'note': flag_note(r.get('eventFlag') or 0, r.get('modifier') or 0,
                                         r.get('modifierSet') or 0)[0],
                       'level': flag_note(r.get('eventFlag') or 0, r.get('modifier') or 0,
                                          r.get('modifierSet') or 0)[1]} for r in pt.flags],
            'night': list(pt.boss_modifier),
            'combo': list(pt.combo) if pt.combo else None,
        }
    return out


# ---------------------------------------------------------------- 计划

def _plan(op: str, args: dict):
    m: PatternModel = STATE['model']
    if m is None:
        raise ValueError('先打开 bin')
    _refresh_groups()
    if op == 'create_set':
        nm = str(args.get('name') or '').strip() or None
        return m.plan_create_set(int(args['boss']), int(args['rare']),
                                 name=nm, fields=args.get('fields'),
                                 copy_pools=bool(args.get('copy_pools')))
    if op == 'insert_pattern':
        return m.plan_insert_pattern(int(args['set']), source_pid=args.get('source'),
                                     night=tuple(args['night']) if args.get('night') else None,
                                     recompute_pools=not bool(args.get('keep_pools')))
    if op == 'delete_pattern':
        return m.plan_delete_pattern(int(args['pid']))
    if op == 'random_pattern':
        # 随机内容由「随机表」决定（表1 点位/建筑、表2 夜王/缩圈）
        # 随机表还没配置过（全空）→ 默认三类都随机，否则第一次用会「什么都不随机」
        sel = m.random_sel or {}
        has_any = bool(sel.get('attach')) or bool(sel.get('playarea')) or bool(sel.get('night'))
        opts = {
            'attach': True if not has_any else bool(sel.get('attach')),
            'playarea': True if not has_any else bool(sel.get('playarea')),
            'night': True if not has_any else bool(sel.get('night')),
        }
        return m.plan_random_pattern(int(args['set']), opts=opts)
    if op == 'delete_set':
        return m.plan_delete_set(int(args['sid']))
    if op == 'set_fields':
        return m.plan_set_fields(int(args['sid']), args['fields'])
    if op == 'change_combo':
        return m.plan_change_combo(int(args['sid']), int(args['boss']), int(args['rare']),
                                   recopy_pools=bool(args.get('recopy')))
    if op == 'recompute_pools':
        return m.plan_recompute_pools(int(args['sid']))
    if op == 'spot_add':
        return m.plan_spot_add(int(args['pid']), int(args['attachId']),
                               int(args['tile']), int(args.get('variationId') or 0))
    if op == 'spot_remove':
        return m.plan_spot_remove(int(args['pid']), int(args['row']))
    if op == 'spot_field':
        return m.plan_spot_field(int(args['pid']), int(args['row']),
                                 str(args['field']), args['value'])
    if op == 'spot_tile':
        return m.plan_spot_tile(int(args['pid']), int(args['row']), int(args['tile']),
                                None if args.get('variationId') is None else int(args['variationId']))
    if op == 'playarea':
        return m.plan_playarea(int(args['pid']), args['fields'])
    if op == 'flag_field':
        return m.plan_flag_field(int(args['pid']), int(args['row']),
                                 str(args['field']), args['value'])
    if op == 'flag_add':
        return m.plan_flag_add(int(args['pid']), int(args['eventFlag']),
                               int(args['modifier']), int(args['modifierSet']),
                               None if args.get('sourceRow') is None else int(args['sourceRow']))
    if op == 'flag_remove':
        return m.plan_flag_remove(int(args['pid']), int(args['row']))
    if op == 'event_preset':
        spot = None
        if args.get('attachId'):
            spot = {'attachId': int(args['attachId'])}
            if args.get('tile'):
                spot['tile'] = int(args['tile'])
        return m.plan_event_preset(int(args['pid']), str(args['event']),
                                   night=str(args.get('night') or 'first'),
                                   spot=spot, official=bool(args.get('official')))
    raise ValueError(f'未知操作：{op}')


RANDOM_LOG_FILE = ROOT / 'work' / 'random_log.jsonl'


def _log_random(entry: dict):
    """把一次随机的结果追加进开发者日志（jsonl，一行一条）。"""
    try:
        RANDOM_LOG_FILE.parent.mkdir(parents=True, exist_ok=True)
        with open(RANDOM_LOG_FILE, 'a', encoding='utf-8') as fp:
            fp.write(json.dumps(entry, ensure_ascii=False) + '\n')
    except Exception:  # noqa: BLE001
        pass


def _random_entry(plan, pid: int, sid: int) -> dict:
    """从 plan 里抽出一条随机记录。"""
    import time as _t
    np_ = (plan.new_pids or [{}])[0]
    ov = np_.get('spot_overrides') or {}
    tiles = {}
    varis = {}
    for o in ov.values():
        t = int(o.get('tile') or 0)
        tiles[t] = tiles.get(t, 0) + 1
        if t:
            varis[f'{t}:{o.get("variationId") or 0}'] = varis.get(f'{t}:{o.get("variationId") or 0}', 0) + 1
    return {
        'time': _t.strftime('%Y-%m-%d %H:%M:%S'),
        'pid': pid, 'set': sid,
        'template_pid': np_.get('source_pid'),
        'combo': list(np_.get('combo') or ()),
        'spots_total': np_.get('spots'),
        'spots_randomized': len(ov),
        'tile_hist': {str(k): v for k, v in sorted(tiles.items())},
        'variant_hist': varis,
        'playarea': np_.get('playarea_overrides') or {},
        'night': list(np_.get('night') or ()),
        'notes': plan.notes,
        'warnings': plan.warnings,
    }


def _export_random_log() -> dict:
    """把 work\\random_log.jsonl 汇总导出成带时间戳的 JSON，返回路径。"""
    import time as _t
    if not RANDOM_LOG_FILE.exists():
        return {'ok': False, 'error': '还没有随机日志（先随机几张）'}
    entries = []
    for line in RANDOM_LOG_FILE.read_text(encoding='utf-8').splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            entries.append(json.loads(line))
        except Exception:  # noqa: BLE001
            continue
    out = ROOT / 'work' / f'random_log_{_t.strftime("%Y%m%d_%H%M%S")}.json'
    out.write_text(json.dumps({
        'exported_at': _t.strftime('%Y-%m-%d %H:%M:%S'),
        'bin': str(STATE['project'].bin_path) if STATE.get('project') else '',
        'count': len(entries),
        'entries': entries,
    }, ensure_ascii=False, indent=2), encoding='utf-8')
    return {'ok': True, 'path': str(out), 'count': len(entries)}


def _apply_random_batch(args: dict) -> dict:
    """一次生成 N 个随机种子（每张都重新挑模板/随机内容）。"""
    sid = int(args['set'])
    n = max(1, min(50, int(args.get('count') or 1)))
    pids = []
    for i in range(n):
        plan = _plan('random_pattern', {'set': sid})
        if not plan.ok:
            return {'ok': False, 'error': f'第 {i + 1} 张失败：' + '；'.join(plan.errors),
                    'done': len(pids), 'pids': pids}
        rep = STATE['session'].apply(plan)
        if not rep.ok:
            return {'ok': False, 'error': f'第 {i + 1} 张失败：' + '；'.join(rep.errors),
                    'done': len(pids), 'pids': pids}
        _reload_model()
        pids.append(plan.new_pids[0]['pid'])
        _log_random(_random_entry(plan, pids[-1], sid))
    STATE['dirty'] = True
    STATE['sel_set'] = sid
    STATE['sel_pid'] = pids[-1] if pids else STATE.get('sel_pid')
    return {'ok': True, 'pids': pids, 'count': len(pids), 'tree': _tree()}


def _apply(op: str, args: dict) -> dict:
    if op == 'random_batch':
        return _apply_random_batch(args)
    plan = _plan(op, args)
    if not plan.ok:
        return {'ok': False, 'error': '；'.join(plan.errors), 'plan': plan.summary()}
    s: Session = STATE['session']
    rep = s.apply(plan)
    if rep.ok:
        # 空 set 的身份要记下来（创建/改组合），删 set 时清掉
        if plan.op == 'create_set':
            for ns in plan.new_sets:
                _remember_combo(ns['sid'], ns.get('combo'))
        elif plan.op == 'change_combo':
            _remember_combo(int(args['sid']), (int(args['boss']), int(args['rare'])))
        elif plan.op == 'delete_set':
            _forget_combo(int(args['sid']))
        STATE['dirty'] = True
        _reload_model()
        # 选择跟着走
        if plan.new_sets:
            STATE['sel_set'] = max(STATE['model'].sets)
            STATE['sel_pid'] = None
        if plan.new_pids:
            STATE['sel_set'] = plan.new_pids[0]['set']
            STATE['sel_pid'] = plan.new_pids[0]['pid']
            if plan.op == 'random_pattern':
                _log_random(_random_entry(plan, plan.new_pids[0]['pid'], plan.new_pids[0]['set']))
        if plan.removed_sets:
            STATE['sel_set'] = None
            STATE['sel_pid'] = None
        m = STATE['model']
        if STATE['sel_pid'] is not None and STATE['sel_pid'] not in m.patterns:
            STATE['sel_pid'] = None
        if STATE['sel_set'] is not None and STATE['sel_set'] not in m.sets:
            STATE['sel_set'] = None
    return {'ok': rep.ok, 'error': '；'.join(rep.errors) if rep.errors else None,
            'checks': rep.checks, 'changes': rep.changes,
            'warnings': rep.warnings, 'plan': plan.summary()}


def _map_png() -> bytes:
    p: Project = STATE['project']
    m: PatternModel = STATE['model']
    pid = STATE['sel_pid']
    if not m:
        return b''
    spots = []
    if pid is not None and pid in m.patterns:
        lay_ids = _layer_attach_set()
        spots = [_spot_payload(r) for r in m.patterns[pid].spots
                 if lay_ids is None or int(r.get('attachId') or 0) in lay_ids]
    terrain = _terrain_id(STATE['sel_set'])
    prof = MAPS().get(terrain) or {}
    bgname = prof.get('bg') or 'limveld.png'
    if _cur_layer() == 'under' and prof.get('bgUnder'):
        bgname = prof['bgUnder']
    bg = ASSETS / 'map' / bgname
    allowed = {a['attachId'] for a in p.attach_points(terrain)}
    return render.png_bytes([], spots, rev=str(STATE['rev']), bg=bg, allowed=allowed, rings=False, labels=False)


def _basemap_png(terrain: str | None = None) -> bytes:
    """干净底图：不带任何建筑图标（点位校准器用）。terrain 缺省 = 当前选中 set 的地形。"""
    tid = terrain or _terrain_id(STATE['sel_set'])
    prof = MAPS().get(tid) or {}
    path = ASSETS / 'map' / (prof.get('bg') or 'limveld.png')
    try:
        return path.read_bytes()
    except OSError:
        return b''


# ---------------------------------------------------------------- HTTP

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        u = urlparse(self.path)
        q = parse_qs(u.query)
        path = u.path
        if path in ('/', '/index.html'):
            return _file(self, WEB / 'index.html', 'text/html; charset=utf-8')
        if path == '/app.js':
            return _file(self, WEB / 'app.js', 'application/javascript; charset=utf-8')
        if path == '/style.css':
            return _file(self, WEB / 'style.css', 'text/css; charset=utf-8')
        if path.startswith('/pin/'):
            iid = path.rsplit('/', 1)[-1].replace('.png', '')
            f = ASSETS / 'icon' / 'pin' / f'{iid}.png'
            if f.exists():
                return _file(self, f, 'image/png')
            return _json(self, {'error': 'no pin'}, 404)
        if path == '/api3/version':
            return _json(self, {'ok': True, 'name': APP_NAME, 'version': VERSION})
        if path == '/api3/detect_bin':
            return _json(self, {'ok': True, 'path': _detect_bin()})
        if path == '/api3/browse':
            return _json(self, _browse((q.get('path') or [''])[0]))
        if path == '/api3/tree':
            return _json(self, _tree())
        if path == '/api3/map.png':
            data = _map_png()
            if not data:
                return _json(self, {'error': 'no pid'}, 404)
            self.send_response(200)
            self.send_header('Content-Type', 'image/png')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return None
        if path == '/api3/basemap':
            data = _basemap_png((q.get('terrain') or [None])[0])
            if not data:
                return _json(self, {'error': 'no basemap'}, 404)
            self.send_response(200)
            self.send_header('Content-Type', 'image/png')
            self.send_header('Cache-Control', 'max-age=600')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return None
        if path == '/api3/attach':
            p = STATE['project']
            aid = int(q.get('id', ['0'])[0])
            cand = p.attach_candidates(aid)
            tiles = cand.get('tiles') or []
            # 新建筑：点位落在「预设 attach 点 + 联通性传播」的集合里 → 加进候选
            spread = _new_tile_spread()
            twins = (aid, aid - 2000, aid + 2000)
            for ts, aids in spread.items():
                try:
                    t = int(ts)
                except (TypeError, ValueError):
                    continue
                if t in tiles or not any(a in aids for a in twins):
                    continue
                try:
                    sv = p.spot_view(aid, t)
                except Exception:  # noqa: BLE001
                    sv = {}
                tiles.append(t)
                cand.setdefault('tileInfo', []).append({
                    'tile': t, 'define': p._define_name(t), 'variation': True,
                    'icon': sv.get('icon'), 'realName': sv.get('realName'),
                    'attrIcon': sv.get('attrIcon'),
                    'attrName': p.attr_name(sv.get('attrIcon')),
                    'variants': p.tile_variants(t), 'new': True})
            # 额外候选：点位表里给这个点手加的建筑
            for t in attach_extra_of(aid):
                if t in tiles or not p.model.variation.get(t):
                    continue
                try:
                    sv = p.spot_view(aid, t)
                except Exception:  # noqa: BLE001
                    sv = {}
                tiles.append(t)
                cand.setdefault('tileInfo', []).append({
                    'tile': t, 'define': p._define_name(t), 'variation': True,
                    'icon': sv.get('icon'), 'realName': sv.get('realName'),
                    'attrIcon': sv.get('attrIcon'),
                    'attrName': p.attr_name(sv.get('attrIcon')),
                    'variants': p.tile_variants(t), 'extra': True})
            cand['tiles'] = tiles
            cand['names'] = {str(t): tile_label(t) or p._define_name(t) for t in tiles}
            for it in (cand.get('tileInfo') or []):
                it['name'] = tile_label(it.get('tile')) or p._define_name(it.get('tile'))
            return _json(self, {'ok': True, 'candidate': cand})
        if path == '/api3/attachlist':
            p = STATE['project']
            if not p:
                return _json(self, {'ok': False, 'error': '还没有打开 bin'})
            return _json(self, {'ok': True, **_attach_list_payload(p)})
        if path == '/api3/names':
            p = STATE['project']
            tiles = TILE_NAMES()
            bosses = NIGHT_NAMES()
            if p and not bosses:
                bosses = {str(b): {'en': '', 'cn': ''} for b in sorted(p.boss_modifier())}
            variants = {}
            if p:
                for t in tiles:
                    vs = tile_variants(p, int(t))
                    if vs:
                        variants[str(t)] = vs
            # 名称表「添加建筑」下拉的候选：param 里全部 tile（带是否已在名称表里）
            all_tiles = []
            if p:
                for t in sorted(int(x) for x in p.model.variation):
                    try:
                        nm = tile_label(t) or p.model._define_name(t)
                    except Exception:  # noqa: BLE001
                        nm = tile_label(t)
                    all_tiles.append({'tile': t, 'name': nm,
                                      'inNames': str(t) in tiles})
            return _json(self, {'ok': True, 'tiles': tiles, 'bosses': bosses,
                                'variants': variants, 'allTiles': all_tiles})
        if path == '/api3/random':
            return _json(self, {'ok': True, 'pool': _random_pool(), 'sel': _random_sel()})
        if path == '/api3/randomlog':
            try:
                return _json(self, _export_random_log())
            except Exception as e:  # noqa: BLE001
                return _json(self, {'ok': False, 'error': f'{type(e).__name__}: {e}'})
        if path == '/api3/cell':
            p = STATE['project']
            gx = int(q.get('gx', ['0'])[0])
            gz = int(q.get('gz', ['0'])[0])
            return _json(self, {'ok': True, **p.cell_candidates(gx, gz)})
        if path == '/api3/raw':
            p = STATE['project']
            aid = int(q.get('attach', ['0'])[0])
            tile = int(q.get('tile', ['0'])[0])
            return _json(self, {'ok': True, 'fields': p.raw_fields(aid, tile)})
        return _json(self, {'error': 'not found'}, 404)

    def do_POST(self):
        n = int(self.headers.get('Content-Length') or 0)
        try:
            body = json.loads(self.rfile.read(n) or b'{}')
        except Exception:  # noqa: BLE001  （含 UnicodeDecodeError：非 UTF-8 请求体）
            return _json(self, {'ok': False, 'error': 'bad json'}, 400)

        with LOCK:
            try:
                if self.path == '/api3/open':
                    return self._open(body)
                if self.path == '/api3/select':
                    if 'set' in body:
                        STATE['sel_set'] = int(body['set']) if body['set'] is not None else None
                        STATE['sel_pid'] = None
                    if 'pid' in body:
                        STATE['sel_pid'] = int(body['pid']) if body['pid'] is not None else None
                        if STATE['sel_pid'] is not None:
                            pt = STATE['model'].patterns.get(STATE['sel_pid'])
                            if pt and pt.flags:
                                STATE['sel_set'] = int(pt.flags[0]['patternSetId'])
                    STATE['rev'] += 1
                    return _json(self, _tree())
                if self.path == '/api3/random':
                    sel = {
                        'attach': [int(x) for x in (body.get('attach') or [])],
                        'playarea': [int(x) for x in (body.get('playarea') or [])],
                        'night': [int(x) for x in (body.get('night') or [])],
                        'tiles': {int(k): int(v) for k, v in (body.get('tiles') or {}).items()},
                        'variants': {int(k): {int(v): int(w) for v, w in (vv or {}).items()}
                                     for k, vv in (body.get('variants') or {}).items()},
                        'lock_jail': bool(body.get('lock_jail', True)),
                    }
                    _save_random_sel(sel)
                    return _json(self, {'ok': True,
                                        'count': len(sel['attach']) + len(sel['playarea'])
                                        + len(sel['night']) + len(sel['tiles'])})
                if self.path == '/api3/names':
                    tiles = body.get('tiles') or {}
                    bosses = body.get('bosses')
                    data = {
                        '_note': 'tile（smallBaseMapId）名称表。en 来自 Smithbox 社区命名，cn 可手工补；'
                                 '编辑器的「名称表」界面会改这个文件，改完立即生效。',
                        'tiles': tiles,
                    }
                    NAMES_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
                    _NAMES_CACHE['mtime'] = None
                    if bosses is not None:
                        bdata = {
                            '_note': '夜晚 BOSS（playarea 的 bossId，47xx/52xx）名称表；'
                                     '编辑器的「名称表 → 夜晚 BOSS」会改这个文件。',
                            'bosses': bosses,
                        }
                        NIGHT_FILE.write_text(json.dumps(bdata, ensure_ascii=False, indent=2), encoding='utf-8')
                        _NIGHT_CACHE['mtime'] = None
                    return _json(self, {'ok': True, 'count': len(tiles),
                                        'bossCount': len(bosses or {})})
                if self.path == '/api3/attach_tiles':
                    raw = body.get('extra') or {}
                    out = {}
                    for k, v in raw.items():
                        try:
                            aid = int(k)
                        except (TypeError, ValueError):
                            continue
                        tiles = []
                        for t in (v or []):
                            try:
                                tiles.append(int(t))
                            except (TypeError, ValueError):
                                pass
                        if tiles:
                            out[str(aid)] = sorted(set(tiles))
                    data = {
                        '_note': '点位额外候选建筑（attachId → tile 列表）。只存手加的增量，'
                                 '官方候选仍从 LotResultSmallBaseAndSpot 实时算；'
                                 '编辑器的「名称表 → 点位」会改这个文件。',
                        'attachTiles': out,
                    }
                    ATTACH_TILES_FILE.write_text(
                        json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
                    _AT_CACHE['mtime'] = None
                    return _json(self, {'ok': True, 'count': len(out)})
                if self.path == '/api3/new_terrain':
                    return _json(self, _new_terrain_save(body))
                if self.path == '/api3/attach_calib':
                    p = STATE['project']
                    if not p:
                        return _json(self, {'ok': False, 'error': '还没有打开 bin'})
                    try:
                        aid = int(body.get('id') or 0)
                    except (TypeError, ValueError):
                        aid = 0
                    if not aid:
                        return _json(self, {'ok': False, 'error': '缺少点位编号'})
                    if body.get('reset'):
                        _save_attach_override(aid, reset=True)
                        msg = '已还原为官方坐标'
                    else:
                        w = body.get('world') or []
                        try:
                            world = [float(w[0]), float(w[1])]
                        except (TypeError, ValueError, IndexError):
                            return _json(self, {'ok': False, 'error': 'world 需要 [x, z]'})
                        ap = (p.model.attach or {}).get(aid) or {}
                        gx, gz = ap.get('gridXNo'), ap.get('gridZNo')
                        orig = None
                        if gx is not None and gz is not None:
                            orig = [gx * 256 + 128 + (ap.get('posX') or 0),
                                    gz * 256 + 128 + (ap.get('posZ') or 0)]
                        _save_attach_override(aid, world=world, name=body.get('name'), orig=orig)
                        msg = '已保存点位校准'
                    STATE['rev'] = STATE.get('rev', 0) + 1
                    return _json(self, {'ok': True, 'message': msg, 'tree': _tree()})
                if self.path == '/api3/layer':
                    lay = str(body.get('layer') or 'surface')
                    if lay not in ('surface', 'under'):
                        return _json(self, {'ok': False, 'error': 'layer 只能是 surface / under'})
                    STATE['layer'] = lay
                    STATE['rev'] += 1
                    return _json(self, _tree())
                if self.path == '/api3/plan':
                    plan = _plan(str(body.get('op')), body.get('args') or {})
                    return _json(self, {'ok': plan.ok, 'plan': plan.summary(),
                                        'errors': plan.errors, 'warnings': plan.warnings})
                if self.path == '/api3/apply':
                    out = _apply(str(body.get('op')), body.get('args') or {})
                    out['tree'] = _tree()
                    return _json(self, out)
                if self.path == '/api3/save':
                    return self._save(body)
                if self.path == '/api3/rollback':
                    return self._rollback(body)
            except Exception as e:  # noqa: BLE001
                return _json(self, {'ok': False, 'error': f'{type(e).__name__}: {e}'})
        return _json(self, {'error': 'not found'}, 404)

    # ---- 动作 ----
    def _open(self, body):
        raw = str(body['path']).strip().strip('"')
        p_in = Path(raw)
        if p_in.is_dir():
            # 路径选择器点的是文件夹：只认里面的 regulation.bin，没有就报错
            direct = p_in / 'regulation.bin'
            if not direct.is_file():
                return _json(self, {'ok': False,
                                    'error': f'这个文件夹里没有 regulation.bin：{p_in}'})
            p_in = direct
        if not p_in.exists():
            return _json(self, {'ok': False, 'error': f'找不到：{p_in}'})
        p = Project(str(p_in))
        STATE['project'] = p
        STATE['session'] = Session(p, work_root=ROOT / 'work' / 'edit', name='ui')
        STATE['_anchor_cache'] = {}
        STATE['sel_set'] = None
        STATE['sel_pid'] = None
        STATE['dirty'] = False
        STATE['last_save'] = None
        _reload_model()
        m = STATE['model']
        if m.sets:
            prefer = next((sid for sid in sorted(m.sets) if m.sets[sid].patterns), min(m.sets))
            STATE['sel_set'] = prefer
            if m.sets[prefer].patterns:
                STATE['sel_pid'] = m.sets[prefer].patterns[0].pid
        return _json(self, _tree())

    def _save(self, body):
        s: Session = STATE['session']
        p: Project = STATE['project']
        if not s:
            return _json(self, {'ok': False, 'error': '先打开 bin'})
        target = Path(str(body.get('target') or p.bin_path))
        rep = save_to_bin(p, s.params_dir, target_bin=target, base_bin=p.bin_path)
        if rep.get('ok'):
            STATE['dirty'] = False
            STATE['last_save'] = {'ts': time.strftime('%Y-%m-%d %H:%M:%S'),
                                  'target': str(target), 'backup': rep.get('backup')}
        return _json(self, {'ok': bool(rep.get('ok')), 'error': rep.get('error'),
                            'checks': rep.get('checks'), 'backup': rep.get('backup'),
                            'target': str(target)})

    def _rollback(self, body):
        s: Session = STATE['session']
        if not s:
            return _json(self, {'ok': False, 'error': '先打开 bin'})
        rep = s.rollback(int(body.get('n') or 0))
        STATE['dirty'] = True
        _reload_model()
        m = STATE['model']
        if STATE['sel_pid'] is not None and STATE['sel_pid'] not in m.patterns:
            STATE['sel_pid'] = None
        if STATE['sel_set'] is not None and STATE['sel_set'] not in m.sets:
            STATE['sel_set'] = None
        return _json(self, {'ok': rep.ok, 'error': '；'.join(rep.errors) if rep.errors else None,
                            'tree': _tree()})


def main():
    global WEB
    port = 8779
    args = sys.argv[1:]
    i = 0
    while i < len(args):
        a = args[i]
        if a.startswith('--web='):
            WEB = Path(a.split('=', 1)[1]).resolve()
        elif a == '--web' and i + 1 < len(args):
            WEB = Path(args[i + 1]).resolve()
            i += 1
        elif a.isdigit():
            port = int(a)
        i += 1
    srv = ThreadingHTTPServer(('127.0.0.1', port), Handler)
    print(f'http://127.0.0.1:{port}/  (web={WEB})')
    srv.serve_forever()


if __name__ == '__main__':
    main()
