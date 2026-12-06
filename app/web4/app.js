'use strict';
/* ============================================================
   NR 地图种子编辑器 · web4
   纯原生 JS（ES2020+）：无框架、无构建、无外链。
   接口契约见 docs/UI重构_MiniMax任务书.md 第 4 / 5 节。
   ============================================================ */

const $ = id => document.getElementById(id);
const MAP_SIZE = 1536;

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const int = v => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : 0; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/* ---------- 全局状态 ---------- */
let T = null;              // /api3/tree
let IMG = null;            // 底图
let IMG_FAIL = false;      // 底图加载失败
let IMG_REV = null;        // 已经请求过的 rev（同一 rev 不重复拉图）
let CIRCLES = [];          // 当前可点选的圈（小圈=建筑位，大圈=地点）
let ANCHOR_BY_ID = new Map();
let SEL = null;            // {kind:'spot',row} | {kind:'anchor',attachId}
let HOVER = null;
let PICK = null;           // 底部候选条状态
let PREVIEW = null;        // {key:'pa1'|'pa2', id} 缩圈悬停预演
let TAB = 'spots';         // 右栏当前 tab
let PID_FILTER = '';
let FILTER_BIN = null;     // 夜王筛选下拉已按哪个 bin 填过
let LAST_SEL_PID = null;

/* ============================================================
   基础：请求 / toast / 忙碌 / 弹窗
   ============================================================ */
async function api(path, body) {
  const opt = body === undefined
    ? { method: 'GET', headers: { Accept: 'application/json' } }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  let r;
  try { r = await fetch(path, opt); }
  catch (e) {
    const msg = '网络错误：' + (e && e.message || e);
    toast(msg, 'err');
    return { ok: false, error: msg };
  }
  let j;
  try { j = await r.json(); }
  catch (e) {
    const msg = 'HTTP ' + r.status + '：返回的不是 JSON';
    toast(msg, 'err');
    return { ok: false, error: msg };
  }
  return j;
}

function toast(msg, kind) {
  const box = $('toasts');
  const el = document.createElement('div');
  el.className = 'toast' + (kind ? ' ' + kind : '');
  el.textContent = String(msg == null ? '' : msg);
  box.appendChild(el);
  while (box.children.length > 3) box.removeChild(box.firstElementChild);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 220); }, 2500);
}

/** 包一层：按钮转圈 + 顶栏进度线；异常统一提示，绝不静默失败。 */
async function guard(el, fn) {
  if (el && el.dataset.busy) return;
  if (el) el.dataset.busy = '1';
  document.body.classList.add('busy');
  try { return await fn(); }
  catch (e) { console.error(e); toast('出错了：' + (e && e.message || e), 'err'); }
  finally {
    if (el) delete el.dataset.busy;
    document.body.classList.remove('busy');
    syncChrome();
  }
}

let MODAL_ON_CLOSE = null;
function openModal({ title, body, foot, wide, onClose }) {
  $('modalTitle').textContent = title || '';
  $('modalBox').classList.toggle('wide', !!wide);
  const b = $('modalBody');
  b.innerHTML = '';
  if (body instanceof Node) b.appendChild(body);
  else if (body != null) b.innerHTML = String(body);
  const f = $('modalFoot');
  f.innerHTML = '';
  (foot || []).forEach(bt => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'btn' + (bt.cls ? ' ' + bt.cls : '');
    el.textContent = bt.label;
    if (bt.id) el.id = bt.id;
    if (bt.disabled) el.disabled = true;
    el.addEventListener('click', () => { if (bt.onClick) bt.onClick(el); });
    f.appendChild(el);
  });
  MODAL_ON_CLOSE = onClose || null;
  $('modalMask').hidden = false;
  closeAllDrops();
}
function closeModal() {
  const mask = $('modalMask');
  if (mask.hidden) return;
  mask.hidden = true;
  $('modalBody').innerHTML = '';
  $('modalBody').classList.remove('rm-b');
  $('modalFoot').innerHTML = '';
  if (RMMAP) { if (RMMAP.obs) RMMAP.obs.disconnect(); RMMAP = null; }
  const cb = MODAL_ON_CLOSE;
  MODAL_ON_CLOSE = null;
  if (cb) cb();
}
function node(html) {
  const t = document.createElement('template');
  t.innerHTML = String(html).trim();
  return t.content.firstElementChild;
}

/** 二次确认（自绘，不用 confirm/alert）。onOk 返回 false 时不关窗。 */
function confirmModal({ title, text, okLabel, danger, onOk }) {
  openModal({
    title,
    body: `<div class="modal-msg">${esc(text)}</div>`,
    foot: [
      { label: '取消', onClick: closeModal },
      {
        label: okLabel || '确认', cls: danger ? 'danger' : 'primary',
        onClick: el => guard(el, async () => { const r = await onOk(); if (r !== false) closeModal(); }),
      },
    ],
  });
}

/* ============================================================
   名称 / 文本小工具
   ============================================================ */
function curSet() {
  if (!T || !T.ok || T.selSet == null) return null;
  return (T.sets || []).find(s => s.sid === T.selSet) || null;
}
function rarName(id) {
  const r = (T && T.rares || []).find(x => x.id === id);
  return r ? r.name : '—';
}
function bossNameOf(id) {
  const b = (T && T.bosses || []).find(x => x.id === id);
  return b ? b.name : (id == null ? '—' : String(id));
}
/** 夜晚 BOSS：tree 里的 night 是 modifier 值，按 modifier 反查名字 */
function nightName(mod) {
  if (mod == null || mod === 0) return '—';
  const b = (T && T.nightBosses || []).find(x => x.modifier === mod);
  return b ? (b.name || ('boss ' + b.id)) : ('mod ' + mod);
}
function areaText(id) {
  const a = (T && T.playareas || []).find(x => x.id === id);
  if (!a) return id ? `${id}（不在候选里）` : '（未设置）';
  const nm = a.name && String(a.name) !== String(a.id) ? ' ' + a.name : '';
  return `${a.id}${nm}`;
}
function bossText(id) {
  if (!id) return '（未设置）';
  const b = (T && T.nightBosses || []).find(x => x.id === id);
  if (!b) return `${id}（未收录）`;
  return `${b.id}${b.name ? ' ' + b.name : ''} · mod ${b.modifier}`;
}
/** 成组点（档案 groups 可能是 {key:{name,members}} 或 {attachId:"名字"}） */
function grpOf(aid) {
  const gs = (T && T.groups) || {};
  for (const k in gs) {
    const g = gs[k];
    if (g && typeof g === 'object') {
      if ((g.members || []).includes(aid)) return { name: g.name || k, members: g.members || [] };
    } else if (String(k) === String(aid)) {
      return { name: String(g), members: [aid] };
    }
  }
  return null;
}

/* ============================================================
   地图：底图 canvas + 覆盖层 canvas
   ============================================================ */
const cv = $('map'), ctx = cv.getContext('2d');
const hcv = $('hl'), hctx = hcv.getContext('2d');

function fit() {
  const w = $('mapWrap');
  const s = Math.max(220, Math.floor(Math.min(w.clientWidth, w.clientHeight) - 16));
  const box = $('mapBox');
  box.style.width = s + 'px';
  box.style.height = s + 'px';
}

function indexAnchors() {
  ANCHOR_BY_ID = new Map();
  if (!T || !T.ok) return;
  for (const a of (T.anchors || [])) ANCHOR_BY_ID.set(a.attachId, a);
}

function colorOf(a) {
  const t = a && a.type;
  if (t === 'blue') return '77,163,255';       // 城 / 塔
  if (t === 'green') return '65,209,138';      // 野外 BOSS / 据点
  return '235,235,240';                        // 其他：白圈
}

/** 底图只在图片变化时重画；悬停/选中只重画覆盖层（3000 种子也不卡）。 */
function drawBase() {
  ctx.clearRect(0, 0, MAP_SIZE, MAP_SIZE);
  if (IMG) { ctx.drawImage(IMG, 0, 0, MAP_SIZE, MAP_SIZE); return; }
  const c = 48;
  for (let y = 0; y < MAP_SIZE; y += c) {
    for (let x = 0; x < MAP_SIZE; x += c) {
      ctx.fillStyle = ((x / c + y / c) % 2) ? '#171a1f' : '#1d2128';
      ctx.fillRect(x, y, c, c);
    }
  }
  if (IMG_FAIL) {
    ctx.fillStyle = 'rgba(138,148,163,.95)';
    ctx.font = '28px "Microsoft YaHei",sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('地图素材缺失，运行检查环境.bat', MAP_SIZE / 2, MAP_SIZE / 2);
  }
}

function loadMap() {
  const hint = $('mapHint');
  if (!T || !T.ok) { hint.hidden = false; IMG = null; IMG_FAIL = false; IMG_REV = null; drawBase(); return; }
  hint.hidden = true;
  const rev = T.rev;
  if (IMG_REV === rev) return;
  IMG_REV = rev;
  const im = new Image();
  im.onload = () => { if (IMG_REV !== rev) return; IMG = im; IMG_FAIL = false; drawBase(); if (RMMAP) rmMapDraw(); };
  im.onerror = () => { if (IMG_REV !== rev) return; IMG = null; IMG_FAIL = true; drawBase(); if (RMMAP) rmMapDraw(); };
  im.src = '/api3/map.png?rev=' + rev + '&t=' + Date.now();
}

/** 圆圈层：小圈=建筑位（全部保留），大圈=地点（认到建筑位就跟着建筑位走）。 */
function buildCircles() {
  CIRCLES = [];
  if (!T || !T.ok || !T.map) return;
  const ox = T.map.ox, oz = T.map.oz;
  const anchors = T.anchors || [];
  const views = (T.pidInfo && T.pidInfo.spotView) || [];

  for (const a of anchors) {
    CIRCLES.push({
      kind: 'anchor', x: a.world[0] - ox, y: oz - a.world[1], r: 7,
      color: colorOf(a), anchor: a, hidden: false,
    });
  }
  for (const sp of views) {
    let anchor = null;
    const base = sp.attachId;
    for (const k of [base, base - 1000, base - 2000, base - 3000, base + 1000, base + 2000]) {
      if (k > 0) { const a = ANCHOR_BY_ID.get(k); if (a) { anchor = a; break; } }
    }
    if (!anchor && sp.world) {
      for (const a of anchors) {
        if (Math.abs(a.world[0] - sp.world[0]) < 14 && Math.abs(a.world[1] - sp.world[1]) < 14) { anchor = a; break; }
      }
    }
    let x, y;
    if (anchor) { x = anchor.world[0] - ox; y = oz - anchor.world[1]; }
    else if (sp.world) { x = sp.world[0] - ox; y = oz - sp.world[1]; }
    else if (sp.px != null) { x = sp.px; y = sp.py; }
    else continue;
    CIRCLES.push({
      kind: 'spot', x, y, r: 38,
      color: anchor ? colorOf(anchor) : '235,235,240',
      spot: sp, anchor, hidden: false,
    });
  }
  // 同位置有地点时只显示一个圈（大圈优先）
  const spots = CIRCLES.filter(c => c.kind === 'spot');
  for (const c of CIRCLES) {
    if (c.kind !== 'anchor') continue;
    for (const s of spots) {
      if (Math.hypot(s.x - c.x, s.y - c.y) <= 1.5) { c.hidden = true; break; }
    }
  }
}

function isSel(c) {
  if (!SEL) return false;
  if (c.kind === 'spot') return SEL.kind === 'spot' && SEL.row === c.spot.row;
  return SEL.kind === 'anchor' && SEL.attachId === c.anchor.attachId;
}

function drawCircles() {
  const PI2 = Math.PI * 2;
  for (const c of CIRCLES) {                    // 先画小圈（在下）
    if (c.kind !== 'anchor' || c.hidden) continue;
    const sel = isSel(c), hov = HOVER === c;
    hctx.strokeStyle = 'rgba(20,22,26,.8)';
    hctx.lineWidth = 4;
    hctx.beginPath(); hctx.arc(c.x, c.y, c.r, 0, PI2); hctx.stroke();
    hctx.strokeStyle = sel ? '#fff' : `rgba(${c.color},${hov ? 1 : .92})`;
    hctx.lineWidth = sel ? 3 : 1.8;
    hctx.beginPath(); hctx.arc(c.x, c.y, c.r, 0, PI2); hctx.stroke();
    hctx.fillStyle = sel ? '#fff' : `rgba(${c.color},.9)`;
    hctx.beginPath(); hctx.arc(c.x, c.y, sel ? 3.2 : 2, 0, PI2); hctx.fill();
  }
  for (const c of CIRCLES) {                    // 再画大圈（在上）
    if (c.kind !== 'spot') continue;
    const sel = isSel(c), hov = HOVER === c;
    if (sel) {
      hctx.strokeStyle = 'rgba(120,200,255,.55)';
      hctx.lineWidth = 2;
      hctx.beginPath(); hctx.arc(c.x, c.y, c.r + 7, 0, PI2); hctx.stroke();
    }
    hctx.strokeStyle = sel ? 'rgba(255,255,255,1)'
      : (hov ? `rgba(${c.color},1)` : `rgba(${c.color},.8)`);
    hctx.lineWidth = sel ? 4.5 : (hov ? 4 : 2.6);
    hctx.beginPath(); hctx.arc(c.x, c.y, c.r, 0, PI2); hctx.stroke();
    if (sel) {
      hctx.strokeStyle = 'rgba(77,163,255,.95)';
      hctx.lineWidth = 1.5;
      hctx.beginPath(); hctx.arc(c.x, c.y, c.r - 4, 0, PI2); hctx.stroke();
    }
  }
}

function nearestCircle(x, y) {
  let best = null, bd = 1e9, bestSpot = null, bsd = 1e9;
  for (const c of CIRCLES) {
    if (c.hidden) continue;
    const d = Math.hypot(c.x - x, c.y - y);
    const limit = c.kind === 'spot' ? c.r + 6 : 15;
    if (d > limit) continue;
    if (d < bd) { best = c; bd = d; }
    if (c.kind === 'spot' && d < bsd) { bestSpot = c; bsd = d; }
  }
  // 同一个圆心时优先大圈（有地点就选地点），容差 1.5px：
  // 只有当大圈不比最近的那个圈远超过 1.5px 时才选大圈（否则点在空建筑位上会被旁边的大圈抢走）
  if (bestSpot && bsd - bd <= 1.5) return bestSpot;
  return best;
}

/* 1缩 / 2缩 标记：1 橙、2 蓝；悬停候选时虚线预演 */
function areaWorld(a) {
  return [a.grid[0] * 256 + 128 + a.pos[0], a.grid[1] * 256 + 128 + a.pos[1]];
}
function drawAreaMarkers() {
  const pa = T.pidInfo && T.pidInfo.playarea;
  if (!pa || !T.map) return;
  const byId = new Map();
  for (const o of (T.playareas || [])) byId.set(o.id, o);
  const one = (id, label, color, preview) => {
    const a = byId.get(id);
    if (!a) return;
    const [wx, wz] = areaWorld(a);
    const x = wx - T.map.ox, y = T.map.oz - wz;
    hctx.save();
    hctx.beginPath(); hctx.arc(x, y, 17, 0, Math.PI * 2);
    hctx.fillStyle = 'rgba(12,14,18,.85)'; hctx.fill();
    hctx.lineWidth = preview ? 2 : 3;
    if (preview) hctx.setLineDash([5, 4]);
    hctx.strokeStyle = color; hctx.stroke();
    hctx.setLineDash([]);
    hctx.fillStyle = color;
    hctx.font = 'bold 17px "Microsoft YaHei",sans-serif';
    hctx.textAlign = 'center'; hctx.textBaseline = 'middle';
    hctx.fillText(label, x, y + 1);
    hctx.restore();
  };
  const p1 = (PREVIEW && PREVIEW.key === 'pa1') ? PREVIEW.id : pa.playArea1;
  const p2 = (PREVIEW && PREVIEW.key === 'pa2') ? PREVIEW.id : pa.playArea2;
  one(p1, '1', 'rgba(255,196,84,1)', !!(PREVIEW && PREVIEW.key === 'pa1'));
  one(p2, '2', 'rgba(120,200,255,1)', !!(PREVIEW && PREVIEW.key === 'pa2'));
}

function drawOverlay() {
  hctx.clearRect(0, 0, MAP_SIZE, MAP_SIZE);
  buildCircles();
  if (!T || !T.ok || !T.map) return;
  drawCircles();
  drawAreaMarkers();
}

function evPos(ev) {
  const r = cv.getBoundingClientRect();
  return [(ev.clientX - r.left) * cv.width / r.width, (ev.clientY - r.top) * cv.height / r.height];
}

cv.addEventListener('click', ev => {
  if (!T || !T.ok) return;
  const [x, y] = evPos(ev);
  const c = nearestCircle(x, y);
  if (!c) { SEL = null; drawOverlay(); closePicker(); return; }
  if (c.kind === 'spot') {
    SEL = { kind: 'spot', row: c.spot.row };       // 点地点：只高亮 + 右栏定位
    drawOverlay();
    closePicker();
    highlightSpotRow(c.spot.row);
  } else {
    SEL = { kind: 'anchor', attachId: c.anchor.attachId };   // 点空建筑位：高亮 + 候选条
    drawOverlay();
    openAnchorPicker(c.anchor);
  }
});

cv.addEventListener('mousemove', ev => {
  if (!T || !T.ok) return;
  const [x, y] = evPos(ev);
  const c = nearestCircle(x, y);
  if (c !== HOVER) {
    HOVER = c;
    cv.style.cursor = c ? 'pointer' : 'crosshair';
    drawOverlay();
    renderFoot();
  }
});

cv.addEventListener('mouseleave', () => {
  if (HOVER) { HOVER = null; drawOverlay(); renderFoot(); }
  cv.style.cursor = 'crosshair';          // 移开后把鼠标形状也恢复掉
});

cv.addEventListener('dblclick', ev => {
  if (!T || !T.ok || T.selPid == null) return;
  const [x, y] = evPos(ev);
  const c = nearestCircle(x, y);
  if (c && c.kind === 'spot') openTilePicker(c.spot.row, c.spot.attachId, T.selPid);
});

function highlightSpotRow(row) {
  const trs = Array.from(document.querySelectorAll('#rBody tr[data-row]'));
  trs.forEach(tr => tr.classList.toggle('on', int(tr.dataset.row) === row));
  const cur = trs.find(tr => int(tr.dataset.row) === row);
  if (cur) cur.scrollIntoView({ block: 'nearest' });
}

/* ============================================================
   底部建筑候选条
   ============================================================ */
function closePicker() {
  PICK = null;
  const box = $('picker');
  box.hidden = true;
  box.innerHTML = '';
}

function tilesOf(cand) {
  return (cand.tileInfo || []).map(t => ({
    tile: t.tile, icon: t.icon, attrIcon: t.attrIcon, attrName: t.attrName,
    label: t.name || t.realName || t.define || String(t.tile),
    isNew: !!t.new,
  }));
}

async function openAnchorPicker(anchor) {
  if (T.selPid == null) { toast('先在右栏「种子」列表里点一个 pid', 'warn'); return; }
  const r = await api('/api3/attach?id=' + anchor.attachId);
  if (!r || !r.ok) { toast((r && r.error) || '读不到这个建筑位', 'err'); return; }
  PICK = {
    kind: 'anchor', attachId: anchor.attachId, tiles: tilesOf(r.candidate || {}),
    title: (anchor.attachName || ('attach ' + anchor.attachId)) + ' · 选一个建筑加到 pid ' + T.selPid,
  };
  renderPicker();
}

async function openTilePicker(row, attachId, pid) {
  const r = await api('/api3/attach?id=' + attachId);
  if (!r || !r.ok) { toast((r && r.error) || '读不到这个建筑位', 'err'); return; }
  PICK = {
    kind: 'tile', row, attachId, pid, tiles: tilesOf(r.candidate || {}),
    title: '换建筑（attach ' + attachId + '）· 点图标替换',
  };
  renderPicker();
}

function renderPicker() {
  const box = $('picker');
  if (!PICK) { box.hidden = true; return; }
  box.hidden = false;
  const cells = PICK.tiles.map((t, i) => (
    `<button type="button" class="pk" data-i="${i}" title="${esc(t.label)}">`
    + (t.icon ? `<img src="/pin/${t.icon}.png" alt="">` : `<span class="noicon">${t.tile}</span>`)
    + `<img class="attr" src="/pin/${t.attrIcon || 'none_attr'}.png" title="${esc(t.attrName || '无属性')}" alt="">`
    + (t.isNew ? '<span class="pk-new">新</span>' : '')
    + `<span class="pk-n">${esc(t.label)}</span></button>`
  )).join('');
  box.innerHTML = '<div class="pk-row"><span class="pk-head">' + esc(PICK.title)
    + '</span><button type="button" class="iconbtn" id="pkX" title="关闭">✕</button></div>'
    + '<div class="pk-cells">' + (cells || '<span class="muted">这个位置没有候选建筑</span>') + '</div>';
}

$('picker').addEventListener('click', ev => {
  if (ev.target.closest('#pkX')) { closePicker(); return; }
  const cell = ev.target.closest('.pk[data-i]');
  if (!cell || !PICK) return;
  const t = PICK.tiles[int(cell.dataset.i)];
  if (!t) return;
  if (PICK.kind === 'anchor') {
    guard(cell, async () => {
      const r = await applyOp('spot_add', { pid: T.selPid, attachId: PICK.attachId, tile: t.tile, variationId: 0 }, '已加一个地点');
      if (r && r.ok) closePicker();
    });
  } else {
    guard(cell, async () => {
      const r = await applyOp('spot_tile', { pid: PICK.pid, row: PICK.row, tile: t.tile }, '已换建筑');
      if (r && r.ok) closePicker();
    });
  }
});

/* ============================================================
   顶栏 / 左栏 / 图层条
   ============================================================ */
function syncChrome() {
  const ok = !!(T && T.ok);
  const hist = (T && T.history) || [];
  $('btnSave').disabled = !ok;
  $('btnUndo').disabled = !hist.length;
  $('histInfo').textContent = hist.length ? `已操作 ${hist.length} 步` : '还没改过';
  $('stDirty').hidden = !(ok && T.dirty);
  if (!ok) {
    $('stBin').textContent = '';
    $('stSel').textContent = '还没有打开 bin';
    return;
  }
  const bin = String(T.bin || '');
  $('stBin').textContent = bin ? bin.split(/[\\/]/).pop() : '';
  $('stBin').title = bin;
  const inp = $('binPath');
  if (bin && !inp.value.trim()) inp.value = bin;   // 回填当前 bin 路径（刷新后也能看到）
  const s = curSet();
  $('stSel').textContent = (s ? `set ${s.sid}` : '没有选中 set')
    + (T.selPid != null ? ` · pid ${T.selPid}` : '');
}

function renderLayerBar() {
  const bar = $('layerBar');
  const lays = (T && T.ok && T.layers) || ['surface'];
  bar.hidden = lays.length < 2;
  for (const b of bar.querySelectorAll('.lay')) {
    b.hidden = !lays.includes(b.dataset.layer);
    b.classList.toggle('on', b.dataset.layer === ((T && T.layer) || 'surface'));
  }
}
$('layerBar').addEventListener('click', ev => {
  const b = ev.target.closest('.lay');
  if (!b || !T || !T.ok) return;
  guard(b, async () => {
    const r = await api('/api3/layer', { layer: b.dataset.layer });
    if (!r || !r.ok) { toast((r && r.error) || '切层失败', 'err'); return; }
    T = r; SEL = null; HOVER = null; closePicker();
    renderAll();
    toast(b.dataset.layer === 'under' ? '已切到下层 B1' : '已切到上层 L0', 'ok');
  });
});

function spotDesc(v) {
  const nm = v.tileName || v.realName || '（未命名）';
  const vn = v.variantName || (v.variationId ? `变体 ${v.variationId}` : '无变体');
  return `${v.tile} · ${nm} · ${vn}`;
}

function renderFoot() {
  const f = $('foot');
  if (!T || !T.ok) { f.textContent = '填 bin 路径 → 打开；改动都落在工作副本上，点「保存」才写回 bin。'; return; }
  const c = HOVER;
  if (c && c.kind === 'spot') { f.textContent = '地点：' + spotDesc(c.spot); return; }
  if (c && c.kind === 'anchor') {
    f.textContent = `空建筑位 attach ${c.anchor.attachId} · ${c.anchor.attachName || ''}`;
    return;
  }
  if (SEL && SEL.kind === 'spot') {
    const v = ((T.pidInfo && T.pidInfo.spotView) || []).find(x => x.row === SEL.row);
    if (v) { f.textContent = '已选：' + spotDesc(v); return; }
  }
  if (T.selPid == null) { f.textContent = '在左栏点一个 set，再在右栏「种子」列表里点一个 pid。'; return; }
  f.textContent = '点小圈 = 加地点 · 点大圈 = 定位到右栏那一行 · 双击大圈 = 换建筑 · 悬停 = 高亮';
}

function renderTree() {
  const box = $('tree');
  if (!T || !T.ok) { box.innerHTML = '<div class="empty">先打开 bin</div>'; return; }
  const f = $('bossFilter');
  if (FILTER_BIN !== T.bin) {
    f.innerHTML = '<option value="">全部夜王</option>'
      + (T.bosses || []).map(b => `<option value="${b.id}">${b.id} · ${esc(b.name)}</option>`).join('');
    FILTER_BIN = T.bin;
  }
  const want = f.value === '' ? null : int(f.value);
  const rows = (T.sets || []).filter(s => want === null || s.boss === want);
  if (!rows.length) { box.innerHTML = '<div class="empty">没有符合条件的 set</div>'; return; }
  box.innerHTML = rows.map(s => {
    const on = s.sid === T.selSet;
    // 后端只在名字以 [Custom] 开头时给 status='custom'，但新建 set 会被命名成「源名 (Custom)」，
    // 所以再按后缀兜一层，否则新建的 set 不会显示「自建」徽章。
    const isCustom = s.status === 'custom' || /\(Custom\)\s*$/.test(s.name || '');
    const badge = isCustom ? '<span class="badge custom">自建</span>'
      : (s.count !== s.declared ? '<span class="badge warn" title="实际种子数 ≠ param 声明">容量≠实际</span>' : '');
    const rng = s.range ? `${s.range[0]}..${s.range[1]}` : '—';
    let html = `<div class="srow${on ? ' on' : ''}" data-sid="${s.sid}" title="${esc(s.name)}｜weight ${s.weight ?? 0} · chaosW ${s.chaosW ?? 0}">`
      + `<span class="sid mono">${s.sid}</span>`
      + `<span class="nm">${esc(s.name)} <span class="rng mono">${rng}</span></span>`
      + `<span class="wt mono">w${s.weight ?? 0}</span>`
      + `<span class="cnt mono" title="实际 / 声明">${s.count}/${s.declared}</span>${badge}</div>`;
    // 左栏只列 set；pid 统一在右栏「种子」列表里选，避免两处重复
    return html;
  }).join('');
}

$('tree').addEventListener('click', ev => {
  const pb = ev.target.closest('.pbtn');
  if (pb) { selectPid(int(pb.dataset.pid)); return; }
  const row = ev.target.closest('.srow');
  if (row) selectSet(int(row.dataset.sid));
});
$('bossFilter').addEventListener('change', () => renderTree());

async function selectSet(sid) {
  await guard(null, async () => {
    const r = await api('/api3/select', { set: sid });
    if (!r || !r.ok) { toast((r && r.error) || '选择失败', 'err'); return; }
    T = r; SEL = null; HOVER = null; closePicker(); LAST_SEL_PID = null;
    renderAll();
  });
}
async function selectPid(pid) {
  await guard(null, async () => {
    const r = await api('/api3/select', { pid });
    if (!r || !r.ok) { toast((r && r.error) || '选择失败', 'err'); return; }
    T = r; SEL = null; HOVER = null; closePicker();
    renderAll();
  });
}

/* ============================================================
   执行：apply / plan 预演
   ============================================================ */
const q = (sel, root) => (root || document).querySelector(sel);

function validateSel() {
  if (!SEL) return;
  if (!T || !T.ok) { SEL = null; return; }
  if (SEL.kind === 'spot') {
    const rows = ((T.pidInfo && T.pidInfo.spots) || []).map(s => s.row);
    if (!rows.includes(SEL.row)) SEL = null;
  } else if (!ANCHOR_BY_ID.has(SEL.attachId)) SEL = null;
}

function syncPicker() {
  if (!PICK) return;
  if (!T || !T.ok || T.selPid == null) { closePicker(); return; }
  if (PICK.kind === 'tile' && PICK.pid !== T.selPid) closePicker();
  if (PICK.kind === 'anchor' && !ANCHOR_BY_ID.has(PICK.attachId)) closePicker();
}

/** 所有写操作都走这里：失败有 toast，成功刷新整棵状态树。 */
async function applyOp(op, args, okMsg) {
  const r = await api('/api3/apply', { op, args });
  if (!r || r.ok !== true) {
    toast((r && r.error) || '执行失败', 'err');
    if (r && r.tree) { T = r.tree; renderAll(); }
    return r || { ok: false };
  }
  if (r.tree) T = r.tree;
  (r.warnings || []).forEach(w => toast(w, 'warn'));
  renderAll();
  const chg = Object.entries(r.changes || {}).map(([k, v]) => `${k}:${v}`).join(' ');
  toast(okMsg || ('完成' + (chg ? `（${chg} 行）` : '')), 'ok');
  return r;
}

function planHtml(plan) {
  return (plan || []).map(l => {
    const s = String(l);
    if (/✗/.test(s)) return `<span class="pl-err">${esc(s)}</span>`;
    if (/!/.test(s)) return `<span class="pl-warn">${esc(s)}</span>`;
    if (/可以执行/.test(s)) return `<span class="pl-ok">${esc(s)}</span>`;
    return esc(s);
  }).join('\n');
}

/** 先预演、再让用户确认、确认后才 apply。 */
async function showPlanStep(op, args, { title, okLabel, danger, pre, onBack }) {
  const p = await api('/api3/plan', { op, args });
  if (!p || p.ok === false) { toast((p && p.error) || '预演失败', 'err'); return false; }
  const bad = (p.errors || []).length > 0;
  openModal({
    title: title || '确认执行',
    body: (pre ? `<div class="modal-msg">${esc(pre)}</div>` : '')
      + `<div class="planbox">${planHtml(p.plan) || '（没有可展示的预演内容）'}</div>`
      + (bad ? `<div class="hint" style="color:var(--err)">预演发现 ${p.errors.length} 个错误，不能执行。</div>` : '')
      + ((p.warnings || []).length && !bad ? `<div class="hint">有 ${p.warnings.length} 条警告，请先看一眼上面的预演。</div>` : ''),
    foot: [
      ...(onBack ? [{ label: '返回修改', onClick: onBack }] : []),
      { label: '取消', onClick: closeModal },
      {
        label: okLabel || '确认执行', cls: danger ? 'danger' : 'primary', disabled: bad,
        onClick: el => guard(el, async () => { const r = await applyOp(op, args); if (r && r.ok) closeModal(); }),
      },
    ],
  });
  return true;
}
const planThenApply = (op, args, title, okLabel) => showPlanStep(op, args, { title, okLabel });

/* ============================================================
   右栏：Set 概览 / 种子列表 / 操作 / Tab
   ============================================================ */
function bossOptions(cur) {
  const list = (T.bosses || []).map(b => `<option value="${b.id}"${b.id === cur ? ' selected' : ''}>${b.id} · ${esc(b.name)}</option>`);
  if (cur != null && !(T.bosses || []).some(b => b.id === cur)) {
    list.unshift(`<option value="${cur}" selected>${cur}（不在夜王表里）</option>`);
  }
  return list.join('');
}
function rareOptions(cur) {
  const list = (T.rares || []).map(r => `<option value="${r.id}"${r.id === cur ? ' selected' : ''}>${r.id} · ${esc(r.name)}</option>`);
  if (cur != null && !(T.rares || []).some(r => r.id === cur)) {
    list.unshift(`<option value="${cur}" selected>${cur}</option>`);
  }
  return list.join('');
}

function renderSetHead(s) {
  const rng = s.range ? `${s.range[0]} ~ ${s.range[1]}` : '（空）';
  $('setHead').innerHTML =
    `<div class="row1"><input id="setName" class="inp name" type="text" spellcheck="false" value="${esc(s.name)}" title="回车保存 set 名称">`
    + `<span class="kv"><b>sid</b><span class="mono">${s.sid}</span></span>`
    + `<span class="kv"><b>pid</b><span class="mono">${rng}</span></span></div>`
    + `<div class="row2"><select id="cbBoss" class="sel sm" title="夜王">${bossOptions(s.boss)}</select>`
    + `<select id="cbRare" class="sel sm" title="地图类型 / 特殊地形">${rareOptions(s.rare)}</select>`
    + `<button id="btnCombo" class="btn sm" type="button" title="改成这个组合（会先给预演）">改组合</button></div>`;
}

function renderSetParams(s) {
  $('setParams').innerHTML =
    `<div class="row3" style="margin-top:8px">`
    + `<span class="kv"><b>数量</b><span class="mono">${s.count}/${s.declared}</span></span>`
    + `<label class="kv"><b>weight</b><input id="fWeight" class="inp num sm" type="number" value="${int(s.weight)}"></label>`
    + `<label class="kv"><b>chaosW</b><input id="fChaos" class="inp num sm" type="number" value="${int(s.chaosW)}"></label>`
    + `<button id="btnSetFields" class="btn sm" type="button" title="把 weight / chaosMatchWeight 写回 param">保存这两个值</button>`
    + `</div>`;
}

function renderSeeds(s) {
  const f = PID_FILTER.trim();
  const rows = f ? s.patterns.filter(p => String(p.pid).includes(f)) : s.patterns;
  $('seedCount').textContent = f ? `${rows.length}/${s.patterns.length}` : String(s.patterns.length);
  $('seedList').innerHTML = rows.length ? rows.map(p => {
    const n1 = nightName(p.night[0]), n2 = nightName(p.night[1]);
    return `<div class="seed${p.pid === T.selPid ? ' on' : ''}" data-pid="${p.pid}">`
      + `<span class="pid mono">${p.pid}</span><span class="sp mono">${p.spots} 点</span>`
      + `<span class="nm" title="${esc(n1)} / ${esc(n2)}">${esc(n1)} / ${esc(n2)}</span></div>`;
  }).join('') : '<div class="empty sm">没有匹配的 pid</div>';
  if (T.selPid == null) LAST_SEL_PID = null;
  else if (LAST_SEL_PID !== T.selPid) {
    LAST_SEL_PID = T.selPid;
    const cur = $('seedList').querySelector('.seed.on');
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  }
}

function renderActions() {
  $('setActions').innerHTML =
    '<button id="btnInsert" class="btn sm" type="button" title="克隆一个已有种子，接在 set 末尾">插入种子</button>'
    + '<button id="btnRand1" class="btn sm" type="button" title="按随机表给这个 set 随机生成一张">随机生成一个</button>'
    + '<button id="btnBatch" class="btn sm" type="button" title="一次生成多张，有进度">批量随机…</button>'
    + '<button id="btnRandomTable" class="btn sm" type="button" title="配置随机池：点位 / 建筑 / 夜王 / 缩圈">随机表</button>'
    + '<button id="btnRecalc" class="btn sm" type="button" title="按当前种子重算这个 set 的池子">重算池子</button>'
    + '<button id="btnDelSet" class="btn sm danger" type="button">删整个 set</button>';
}

function renderTabs() {
  const box = $('rTabs');
  const info = T && T.ok ? T.pidInfo : null;
  if (!info) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  const pa = info.playarea || {};
  const counts = {
    spots: (info.spots || []).length,
    area: ((pa.playArea1 ? 1 : 0) + (pa.playArea2 ? 1 : 0)) + '/2',
    night: ((pa.bossId1 ? 1 : 0) + (pa.bossId2 ? 1 : 0)) + '/2',
    flags: (info.flags || []).length,
  };
  const labels = { spots: '地点', area: '缩圈', night: '夜王', flags: 'Flag' };
  box.innerHTML = Object.keys(labels).map(k => (
    `<button type="button" class="tab${k === TAB ? ' on' : ''}" data-tab="${k}">${labels[k]}`
    + `<span class="cnt">${counts[k]}</span></button>`
  )).join('')
    + '<span class="tabx">'
    + '<button type="button" class="btn sm danger" id="btnDelPid" title="删掉当前选中的这个种子（pid）">删种子</button>'
    + '<button type="button" class="iconbtn" id="btnUnsel" title="取消选中这个 pid">✕</button>'
    + '</span>';
}

function tabSpots(info) {
  const views = info.spotView || [];
  if (!views.length) return '<div class="empty sm">这个种子还没有地点。点地图上的小圈（建筑位）加一个。</div>';
  const rows = views.map(v => {
    const icon = v.icon ? `<img src="/pin/${v.icon}.png" alt="" loading="lazy">` : '';
    // 无属性也显示图标：名称表同款兜底图
    const attrIc = v.attrIcon || 'none_attr';
    const attr = `<img class="attrmini" src="/pin/${attrIc}.png" alt="" title="${esc(v.attrName || '无属性')}">`
      + (v.attrName ? `<span title="${esc(v.attrName)}">${esc(v.attrName)}</span>` : '');
    const w = v.world ? `${Math.round(v.world[0])}, ${Math.round(v.world[1])}` : '';
    const grp = grpOf(v.attachId);
    const grpTxt = grp ? ` <span class="grp" title="成组点：换建筑会连带同组地点">组:${esc(grp.name)}</span>` : '';
    const on = SEL && SEL.kind === 'spot' && SEL.row === v.row;
    const vs = v.variants || [];
    const cur = int(v.variationId);
    let vopts = vs.map(x => `<option value="${x.v}"${x.v === cur ? ' selected' : ''}>${x.v} · ${esc(x.name)}</option>`).join('');
    if (!vs.some(x => x.v === cur)) {
      const tail = v.variantName ? ` · ${esc(v.variantName)}` : '';
      vopts = `<option value="${cur}" selected>${cur}${tail}</option>` + vopts;
    }
    if (!vopts) vopts = `<option value="${cur}">${cur}</option>`;
    return `<tr data-row="${v.row}" class="${on ? 'on' : ''}">`
      + `<td class="ic">${icon}</td>`
      + `<td class="tile"><button type="button" class="link" data-tile="${v.row}" data-attach="${v.attachId}"`
      + ` title="点这里换建筑（attach ${v.attachId}）">${v.tile} · ${esc(v.tileName || v.realName || '')}</button>${grpTxt}</td>`
      + `<td class="attr">${attr}</td>`
      + `<td><select class="sel sm" data-var="${v.row}" title="这个地点的属性变体（名称表里改过名的会显示自定义名）">${vopts}</select></td>`
      + `<td class="w mono">${w}</td>`
      + `<td class="w"><button type="button" class="iconbtn danger" data-del="${v.row}" title="删掉这个地点">✕</button></td>`
      + '</tr>';
  }).join('');
  return '<div class="tblwrap"><table class="tbl spots"><thead><tr><th></th><th>建筑（点开换）</th><th>属性</th>'
    + '<th>变体</th><th>世界坐标</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>'
    + '<div class="hint">变体下拉选完立即生效；点建筑名或双击地图上的大圈都能换建筑。</div>';
}

function areaDropdown(key, cur, label) {
  const items = (T.playareas || []).map(a => (
    `<div class="aitem${a.id === cur ? ' on' : ''}" data-pa="${key}" data-id="${a.id}">${esc(areaText(a.id))}</div>`
  )).join('');
  return `<div class="frow"><label>${label}</label><div class="drop" data-key="${key}">`
    + `<button type="button" class="btn sm dbtn" data-dbtn>${esc(areaText(cur))}</button>`
    + `<div class="dlist" hidden>${items || '<div class="aitem">（没有候选）</div>'}</div></div></div>`;
}

function tabArea(info) {
  const pa = info.playarea || {};
  const byId = id => (T.playareas || []).find(a => a.id === id);
  const coord = id => {
    const a = byId(id);
    if (!a) return id ? '（不在候选里）' : '（未设置）';
    const [wx, wz] = areaWorld(a);
    return `格 ${a.grid[0]},${a.grid[1]} · 世界 ${Math.round(wx)}, ${Math.round(wz)}`;
  };
  return '<div class="form">'
    + areaDropdown('pa1', pa.playArea1, '1 缩')
    + areaDropdown('pa2', pa.playArea2, '2 缩')
    + `<div class="kvline"><b>1 缩坐标</b><span class="mono">${coord(pa.playArea1)}</span></div>`
    + `<div class="kvline"><b>2 缩坐标</b><span class="mono">${coord(pa.playArea2)}</span></div>`
    + '<div class="hint">下拉里悬停候选，地图上会虚线预演；点一下就应用。</div></div>';
}

function tabNight(info) {
  const pa = info.playarea || {};
  const slot = n => {
    const bid = pa['bossId' + n], mod = pa['bossModifier' + n];
    const opts = (T.nightBosses || []).map(b => (
      `<option value="${b.id}" data-mod="${b.modifier}"${b.id === bid ? ' selected' : ''}>`
      + `${b.id}${b.name ? ' · ' + esc(b.name) : ''} · mod ${b.modifier}</option>`
    )).join('');
    return '<div class="nslot">'
      + `<div class="frow"><label>${n} 夜</label><select class="sel sm" data-nsel="${n}">`
      + `<option value="">（自己填）</option>${opts}</select>`
      + `<button type="button" class="btn sm" data-applynight="${n}">应用</button></div>`
      + `<div class="frow"><label>bossId</label><input class="inp num sm" type="number" data-nboss="${n}" value="${bid ? int(bid) : ''}">`
      + '<label style="flex:0 0 auto">modifier</label>'
      + `<input class="inp num sm" type="number" data-nmod="${n}" value="${mod != null ? int(mod) : ''}"></div>`
      + '</div>';
  };
  return '<div class="form">' + slot(1) + slot(2)
    + '<div class="hint">选下拉会自动带出 modifier；也可以直接填 bossId 与 modifier，再点「应用」。</div></div>';
}

function tabFlags(info) {
  const fl = info.flags || [];
  if (!fl.length) return '<div class="empty sm">这个种子没有 flag 行</div>';
  return '<div class="tblwrap"><table class="tbl"><thead><tr><th>eventFlag</th><th>modifier</th><th>modifierSet</th>'
    + '<th>名称</th></tr></thead><tbody>'
    + fl.map(f => `<tr><td class="mono">${esc(f.eventFlag)}</td><td class="mono">${esc(f.modifier)}</td>`
      + `<td class="mono">${esc(f.modifierSet)}</td><td>${esc(f.name || '')}</td></tr>`).join('')
    + '</tbody></table></div>';
}

function renderTabBody() {
  const body = $('rBody');
  const info = T && T.ok ? T.pidInfo : null;
  if (!info) { body.innerHTML = '<div class="empty sm">在种子列表里点一个种子</div>'; return; }
  body.innerHTML = TAB === 'spots' ? tabSpots(info)
    : TAB === 'area' ? tabArea(info)
      : TAB === 'night' ? tabNight(info)
        : tabFlags(info);
}

function renderRight() {
  const ok = !!(T && T.ok);
  const s = ok ? curSet() : null;
  $('rSet').hidden = !s;
  $('rSeeds').hidden = !s;
  $('rEmpty').hidden = !!s;
  if (!s) {
    $('rEmpty').textContent = ok ? '在左栏点一个 set' : '先打开 bin';
    $('rTabs').hidden = true;
    $('rTabs').innerHTML = '';
    $('rBody').innerHTML = ok
      ? '<div class="empty sm">在左栏点一个 set，再在「种子」列表里点一个 pid。</div>'
      : '<div class="empty sm">打开 bin 后，在这里编辑 set 与种子。</div>';
    return;
  }
  $('rEmpty').textContent = '';
  renderSetHead(s);
  renderSetParams(s);
  renderSeeds(s);
  renderActions();
  renderTabs();
  renderTabBody();
}

/* ---------- 右栏事件（全部委托，容器不重建） ---------- */
$('seedList').addEventListener('click', ev => {
  const row = ev.target.closest('.seed');
  if (!row) return;
  const pid = int(row.dataset.pid);
  selectPid(pid === T.selPid ? null : pid);
});

$('setHead').addEventListener('keydown', ev => {
  if (ev.key !== 'Enter' || ev.target.id !== 'setName') return;
  const s = curSet();
  const v = ev.target.value.trim();
  if (!s || !v || v === s.name) return;
  guard(ev.target, () => applyOp('set_fields', { sid: s.sid, fields: { _name: v } }, '已改 set 名称'));
});
$('setHead').addEventListener('click', ev => {
  const b = ev.target.closest('#btnCombo');
  const s = curSet();
  if (!b || !s) return;
  const boss = int($('cbBoss').value), rare = int($('cbRare').value);
  if (boss === s.boss && rare === s.rare) { toast('组合没变', 'warn'); return; }
  guard(b, () => planThenApply('change_combo', { sid: s.sid, boss, rare }, `改组合 → set ${s.sid}`, '确认改组合'));
});

function saveSetFields() {
  const s = curSet();
  if (!s) return;
  const fields = { weight: int($('fWeight').value), chaosMatchWeight: int($('fChaos').value) };
  guard($('btnSetFields'), () => applyOp('set_fields', { sid: s.sid, fields }, '已保存 weight / chaosW'));
}
$('setParams').addEventListener('click', ev => { if (ev.target.closest('#btnSetFields')) saveSetFields(); });
$('setParams').addEventListener('keydown', ev => {
  if (ev.key === 'Enter' && (ev.target.id === 'fWeight' || ev.target.id === 'fChaos')) saveSetFields();
});

$('setActions').addEventListener('click', ev => {
  const b = ev.target.closest('button[id]');
  const s = curSet();
  if (!b || !s) return;
  const id = b.id;
  if (id === 'btnInsert') openInsert(s);
  else if (id === 'btnRand1') guard(b, () => planThenApply('random_pattern', { set: s.sid }, `随机生成一个 → set ${s.sid}`, '确认生成'));
  else if (id === 'btnBatch') openBatch(s);
  else if (id === 'btnRandomTable') openRandomTable();
  else if (id === 'btnRecalc') guard(b, () => planThenApply('recompute_pools', { sid: s.sid }, `重算池子 → set ${s.sid}`, '确认重算'));
  else if (id === 'btnDelSet') {
    confirmModal({
      title: `删掉 set ${s.sid}？`,
      text: `「${s.name}」里的 ${s.patterns.length} 个种子会一起删掉。下一步会先给预演，确认后才执行；执行后可以用左下角「撤销一步」回来。`,
      okLabel: '预演并删除', danger: true,
      onOk: async () => {
        closeModal();
        await showPlanStep('delete_set', { sid: s.sid }, { title: `删除 set ${s.sid} · 预演`, okLabel: '确认删除', danger: true });
        return false;
      },
    });
  }
});

$('rTabs').addEventListener('click', ev => {
  if (ev.target.closest('#btnDelPid')) { askDeletePid(T.selPid); return; }
  if (ev.target.closest('#btnUnsel')) { selectPid(null); return; }
  const tab = ev.target.closest('.tab[data-tab]');
  if (!tab) return;
  TAB = tab.dataset.tab;
  PREVIEW = null;
  closeAllDrops();
  renderTabs();
  renderTabBody();
  $('rBody').scrollTop = 0;
  drawOverlay();
});

function commitVar(inp) {
  if (!T || !T.pidInfo) return;
  const row = int(inp.dataset.var);
  const v = clamp(int(inp.value), 0, 9);
  inp.value = v;
  const sp = (T.pidInfo.spots || []).find(s => s.row === row);
  if (sp && int(sp.variationId) === v) return;
  guard(inp, () => applyOp('spot_field', { pid: T.selPid, row, field: 'variationId', value: v }, '已改变体'));
}

function applyArea(key, id) {
  if (!T || T.selPid == null) return;
  PREVIEW = null;
  closeAllDrops();
  const field = key === 'pa1' ? 'playArea1' : 'playArea2';
  guard(null, () => applyOp('playarea', { pid: T.selPid, fields: { [field]: id } },
    `已设 ${key === 'pa1' ? '1' : '2'} 缩 → ${areaText(id)}`));
}

function applyNight(n) {
  if (!T || T.selPid == null) return;
  const bid = int(q(`[data-nboss="${n}"]`, $('rBody')).value);
  const mod = int(q(`[data-nmod="${n}"]`, $('rBody')).value);
  if (!bid) { toast('bossId 不能为空', 'warn'); return; }
  const fields = {};
  fields['bossId' + n] = bid;
  fields['bossModifier' + n] = mod;
  guard(null, () => applyOp('playarea', { pid: T.selPid, fields }, `已设 ${n} 夜 → ${bossText(bid)}`));
}

$('rBody').addEventListener('click', ev => {
  const t = ev.target;
  const del = t.closest('[data-del]');
  if (del) { askDeleteSpot(T.selPid, int(del.dataset.del)); return; }
  const tile = t.closest('[data-tile]');
  if (tile) { openTilePicker(int(tile.dataset.tile), int(tile.dataset.attach), T.selPid); return; }
  const ap = t.closest('[data-applynight]');
  if (ap) { applyNight(int(ap.dataset.applynight)); return; }
  const dbtn = t.closest('.dbtn');
  if (dbtn) { toggleDrop(dbtn.closest('.drop')); return; }
  const ai = t.closest('.aitem[data-pa]');
  if (ai) { applyArea(ai.dataset.pa, int(ai.dataset.id)); return; }
  const tr = t.closest('tr[data-row]');
  if (tr && !t.closest('input,button,select')) {
    SEL = { kind: 'spot', row: int(tr.dataset.row) };
    document.querySelectorAll('#rBody tr[data-row]').forEach(x => x.classList.toggle('on', x === tr));
    drawOverlay();
  }
});

$('rBody').addEventListener('change', ev => {
  const t = ev.target;
  if (t.dataset && t.dataset.nsel) {
    const n = int(t.dataset.nsel);
    const opt = t.selectedOptions[0];
    const bid = int(t.value);
    q(`[data-nboss="${n}"]`, $('rBody')).value = bid || '';
    q(`[data-nmod="${n}"]`, $('rBody')).value = (bid && opt && opt.dataset.mod != null) ? int(opt.dataset.mod) : '';
    return;
  }
  if (t.dataset && t.dataset.var) commitVar(t);
});

$('rBody').addEventListener('keydown', ev => {
  if (ev.key !== 'Enter') return;
  const t = ev.target;
  if (t.dataset && t.dataset.var) { commitVar(t); return; }
  if (t.dataset && t.dataset.nboss) applyNight(int(t.dataset.nboss));
  else if (t.dataset && t.dataset.nmod) applyNight(int(t.dataset.nmod));
});

/* 缩圈候选悬停 → 地图虚线预演 */
$('rBody').addEventListener('mousemove', ev => {
  const ai = ev.target.closest ? ev.target.closest('.aitem[data-pa]') : null;
  if (!ai) { if (PREVIEW) { PREVIEW = null; drawOverlay(); } return; }
  const key = ai.dataset.pa, id = int(ai.dataset.id);
  if (PREVIEW && PREVIEW.key === key && PREVIEW.id === id) return;
  PREVIEW = { key, id };
  drawOverlay();
});

/* ---------- 自绘下拉 ---------- */
function closeAllDrops() {
  document.querySelectorAll('.drop.open').forEach(d => {
    d.classList.remove('open');
    const l = d.querySelector('.dlist');
    if (l) l.hidden = true;
  });
}
function toggleDrop(drop) {
  const was = drop.classList.contains('open');
  closeAllDrops();
  if (was) return;
  drop.classList.add('open');
  const l = drop.querySelector('.dlist');
  l.hidden = false;
  const cur = l.querySelector('.aitem.on');
  if (cur) l.scrollTop = Math.max(0, cur.offsetTop - l.clientHeight / 2);
}
document.addEventListener('click', ev => { if (!ev.target.closest('.drop')) closeAllDrops(); });

/* ============================================================
   各类操作
   ============================================================ */
function askDeletePid(pid) {
  if (pid == null) return;
  confirmModal({
    title: `删掉 pid ${pid}？`,
    text: '这个种子的地点、缩圈与夜王设置会一起删掉。执行后可以用左下角「撤销一步」回来。',
    okLabel: '预演并删除', danger: true,
    onOk: async () => {
      closeModal();
      await showPlanStep('delete_pattern', { pid }, { title: `删除 pid ${pid} · 预演`, okLabel: '确认删除', danger: true });
      return false;
    },
  });
}

function askDeleteSpot(pid, row) {
  if (pid == null || row == null || Number.isNaN(row)) return;
  const v = (((T && T.pidInfo) || {}).spotView || []).find(x => int(x.row) === row);
  const label = v ? (v.name || v.tileName || v.realName || ('tile ' + v.tile)) : ('row ' + row);
  confirmModal({
    title: '删除地点',
    text: `把「${label}」从 pid ${pid} 里删掉？执行后可以用左下角「撤销一步」回来。`,
    okLabel: '预演并删除', danger: true,
    onOk: async () => {
      closeModal();
      await showPlanStep('spot_remove', { pid, row }, { title: '删除地点 · 预演', okLabel: '确认删除', danger: true });
      return false;
    },
  });
}

let NS_KEEP = null;
function openNewSet() {
  if (!T || !T.ok) { toast('先打开 bin', 'warn'); return; }
  const v0 = NS_KEEP || { boss: ((T.bosses || [])[0] || {}).id || 0, rare: 0, name: '', pools: true };
  const body = () => '<div class="form">'
    + `<div class="frow"><label>夜王</label><select id="nsBoss" class="sel">${bossOptions(v0.boss)}</select></div>`
    + `<div class="frow"><label>地图类型</label><select id="nsRare" class="sel">${rareOptions(v0.rare)}</select></div>`
    + `<div class="frow"><label>名称</label><input id="nsName" class="inp" type="text" spellcheck="false" value="${esc(v0.name)}" placeholder="留空 = 后端自动命名"></div>`
    + `<label class="chk"><input id="nsPools" type="checkbox"${v0.pools ? ' checked' : ''}>照抄官方池子（不勾则把事件 / 夜晚 BOSS 池清 0）</label>`
    + '<div class="hint">夜王 + 地形必须和某个官方 set 的组合一致，否则预演会报错。名称留空 = 自动命名「源 set 名 (Custom)」。</div>'
    + '</div>';
  const show = () => openModal({
    title: '新建 set',
    body: body(),
    foot: [
      { label: '取消', onClick: closeModal },
      {
        label: '预演', cls: 'primary',
        onClick: el => guard(el, async () => {
          NS_KEEP = {
            boss: int($('nsBoss').value), rare: int($('nsRare').value),
            name: $('nsName').value.trim(), pools: $('nsPools').checked,
          };
          const args = { boss: NS_KEEP.boss, rare: NS_KEEP.rare, copy_pools: NS_KEEP.pools };
          if (NS_KEEP.name) args.name = NS_KEEP.name;
          await showPlanStep('create_set', args, { title: '新建 set · 预演', okLabel: '确认创建', onBack: show });
        }),
      },
    ],
  });
  show();
}

function openInsert(s) {
  if (!s.patterns.length) { toast('这个 set 还没有种子可克隆，先随机生成一个', 'warn'); return; }
  const srcOpts = s.patterns.map(p => (
    `<option value="${p.pid}"${p.pid === T.selPid ? ' selected' : ''}>${p.pid} · ${p.spots} 点 · `
    + `${esc(nightName(p.night[0]))} / ${esc(nightName(p.night[1]))}</option>`
  )).join('');
  const body = () => '<div class="form">'
    + `<div class="frow"><label>源 pid</label><select id="isSrc" class="sel">${srcOpts}</select></div>`
    + '<div class="frow"><label>1 夜 mod</label><input id="isN1" class="inp num" type="number" placeholder="留空 = 沿用源"></div>'
    + '<div class="frow"><label>2 夜 mod</label><input id="isN2" class="inp num" type="number" placeholder="留空 = 沿用源"></div>'
    + '<label class="chk"><input id="isKeep" type="checkbox">保留源种子在 set 池子里的贡献（keep_pools）</label>'
    + '<div class="hint">新 pid 接在这个 set 的末尾。夜晚 BOSS 填的是 modifier 值（「夜王」页里那个 modifier）。</div>'
    + '</div>';
  const show = () => openModal({
    title: `插入种子 → set ${s.sid}`,
    body: body(),
    foot: [
      { label: '取消', onClick: closeModal },
      {
        label: '预演', cls: 'primary',
        onClick: el => guard(el, async () => {
          const src = s.patterns.find(p => p.pid === int($('isSrc').value)) || s.patterns[0];
          const r1 = $('isN1').value.trim(), r2 = $('isN2').value.trim();
          const args = { set: s.sid, source: src.pid };
          if (r1 !== '' || r2 !== '') args.night = [r1 === '' ? src.night[0] : int(r1), r2 === '' ? src.night[1] : int(r2)];
          if ($('isKeep').checked) args.keep_pools = true;
          await showPlanStep('insert_pattern', args, { title: `插入种子 → set ${s.sid} · 预演`, okLabel: '确认插入', onBack: show });
        }),
      },
    ],
  });
  show();
}

function openBatch(s) {
  const MAX = 50;
  const body = () => '<div class="form">'
    + `<div class="frow"><label>数量</label><input id="btN" class="inp num" type="number" min="1" max="${MAX}" value="5">`
    + `<span class="muted">1 ~ ${MAX} 张</span></div>`
    + '<label class="chk"><input id="btStep" type="checkbox">逐张生成（显示真实进度；中途失败时已生成的会保留）</label>'
    + '<div class="prog" id="btProg" hidden><i></i></div>'
    + `<div class="hint" id="btMsg">按随机表配置给 set ${s.sid} 追加种子，完成后自动选中最后一张。</div>`
    + '</div>';
  openModal({
    title: `批量随机 → set ${s.sid}`,
    body: body(),
    foot: [
      { label: '取消', onClick: closeModal },
      {
        label: '开始生成', cls: 'primary',
        onClick: el => guard(el, async () => {
          const n = clamp(int($('btN').value) || 1, 1, MAX);
          const step = $('btStep').checked;
          const prog = $('btProg'), bar = prog.querySelector('i'), msg = $('btMsg');
          prog.hidden = false;
          if (!step) {
            prog.classList.add('indet');
            msg.textContent = `正在生成 ${n} 张…`;
            const r = await api('/api3/apply', { op: 'random_batch', args: { set: s.sid, count: n } });
            prog.classList.remove('indet');
            bar.style.width = '100%';
            if (r && r.tree) T = r.tree;
            renderAll();
            if (!r || r.ok !== true) {
              toast((r && r.error) || '批量随机失败', 'err');
              msg.textContent = '失败：' + ((r && r.error) || '未知错误')
                + (r && r.done ? `（已完成 ${r.done} 张）` : '');
              return;
            }
            toast(`已生成 ${r.count || n} 张，选中最后一张`, 'ok');
            closeModal();
            return;
          }
          let done = 0;
          for (let i = 0; i < n; i++) {
            msg.textContent = `正在生成第 ${i + 1} / ${n} 张…`;
            bar.style.width = Math.round(i / n * 100) + '%';
            const r = await api('/api3/apply', { op: 'random_pattern', args: { set: s.sid } });
            if (r && r.tree) T = r.tree;
            renderAll();
            if (!r || r.ok !== true) {
              toast((r && r.error) || '生成失败', 'err');
              msg.textContent = `第 ${i + 1} 张失败：${(r && r.error) || '未知错误'}（已生成 ${done} 张）`;
              return;
            }
            done++;
          }
          bar.style.width = '100%';
          toast(`已生成 ${done} 张，选中最后一张`, 'ok');
          closeModal();
        }),
      },
    ],
  });
}

async function doSave() {
  await guard($('btnSave'), async () => {
    const r = await api('/api3/save', {});
    if (r && r.ok) {
      const t = await api('/api3/tree');
      if (t && t.ok) T = t;
      renderAll();
      toast('已保存到 bin\n备份：' + (r.backup || '（无）'), 'ok');
      return;
    }
    const checks = (r && r.checks) || [];
    openModal({
      title: '保存失败',
      body: `<div class="modal-msg" style="color:var(--err)">${esc((r && r.error) || '未知错误')}</div>`
        + (checks.length ? '<div class="checks">' + checks.map(c => (
          `<div class="${c[1] ? 'ok' : 'bad'}">${c[1] ? '✓' : '✗'} ${esc(c[0])}</div>`
        )).join('') + '</div>' : '')
        + '<div class="hint">工作副本没有被改动，可以继续编辑或用「撤销一步」退回去。</div>',
      foot: [{ label: '知道了', cls: 'primary', onClick: closeModal }],
    });
  });
}

async function undo() {
  const hist = (T && T.history) || [];
  if (!hist.length) return;
  const n = hist[hist.length - 1].n;
  await guard($('btnUndo'), async () => {
    const r = await api('/api3/rollback', { n });
    if (!r || r.ok !== true) {
      toast((r && r.error) || '撤销失败', 'err');
      if (r && r.tree) { T = r.tree; renderAll(); }
      return;
    }
    T = r.tree || r; SEL = null; HOVER = null; PREVIEW = null; closePicker(); closeAllDrops();
    renderAll();
    toast(`已撤销第 ${n} 步`, 'ok');
  });
}

function adoptTree(t) {
  T = t;
  SEL = null; HOVER = null; PREVIEW = null;
  IMG_REV = null; FILTER_BIN = null; LAST_SEL_PID = null;
  PID_FILTER = '';
  const pf = $('pidFilter');
  if (pf) pf.value = '';
  closePicker(); closeAllDrops();
  renderAll();
}

async function openBin() {
  const inp = $('binPath');
  const path = inp.value.trim();
  if (!path) { inp.classList.add('bad'); toast('先填 bin 路径', 'warn'); inp.focus(); return; }
  await guard($('btnOpen'), async () => {
    const r = await api('/api3/open', { path });
    if (r && r.needChoose && r.bins) {
      openModal({
        title: '这个文件夹里有多个 bin，选一个',
        body: '<div class="dlist" style="position:static;max-height:50vh;box-shadow:none">'
          + r.bins.map(b => `<div class="aitem" data-bin="${esc(b)}">${esc(b)}</div>`).join('') + '</div>',
        foot: [{ label: '取消', onClick: closeModal }],
      });
      return;
    }
    if (!r || r.ok !== true) { inp.classList.add('bad'); toast((r && r.error) || '打开失败', 'err'); return; }
    inp.classList.remove('bad');
    adoptTree(r);
    toast('已打开（改动都在副本上，点保存才写 bin）', 'ok');
  });
}

$('modalBody').addEventListener('click', ev => {
  const it = ev.target.closest('.aitem[data-bin]');
  if (!it) return;
  const bin = it.dataset.bin;
  const base = $('binPath').value.trim().replace(/[\\/]+$/, '');
  const full = /^[A-Za-z]:[\\/]/.test(bin) || bin.startsWith('\\\\') ? bin : (base + '\\' + bin);
  closeModal();
  $('binPath').value = full;
  openBin();
});

/* ============================================================
   总渲染
   ============================================================ */
function renderAll() {
  fit();
  indexAnchors();
  validateSel();
  syncChrome();
  renderLayerBar();
  renderTree();
  renderRight();
  renderFoot();
  syncPicker();
  drawOverlay();
  loadMap();
}

/* ============================================================
   名称表弹窗
   ============================================================ */
let NM = null;   // {tiles, bosses, variants, page, q, modOf}

async function openNames(page) {
  const r = await api('/api3/names');
  if (!r || !r.ok) { toast((r && r.error) || '读不到名称表', 'err'); return; }
  NM = {
    tiles: JSON.parse(JSON.stringify(r.tiles || {})),
    bosses: JSON.parse(JSON.stringify(r.bosses || {})),
    variants: r.variants || {},
    allTiles: r.allTiles || [],
    page: page === 'boss' ? 'boss' : 'tile',
    q: '',
    modOf: {},
  };
  for (const b of ((T && T.nightBosses) || [])) NM.modOf[b.id] = b.modifier;
  openModal({
    title: '名称表',
    wide: true,
    body: '<div id="nmRoot"></div>',
    foot: [
      { label: '关闭', onClick: closeModal },
      { label: '保存', cls: 'primary', onClick: el => guard(el, saveNames) },
    ],
  });
  renderNames();
}

function renderNames() {
  const root = $('nmRoot');
  if (!root || !NM) return;
  const q = NM.q.trim().toLowerCase();
  const isTile = NM.page === 'tile';
  const matchKeys = src => Object.keys(src).map(Number)
    .filter(k => !q || String(k).includes(q) || JSON.stringify(src[k]).toLowerCase().includes(q))
    .sort((a, b) => a - b);
  const src = isTile ? NM.tiles : NM.bosses;
  const total = Object.keys(src).length;
  const shown = matchKeys(src).length;
  const info = (q ? `筛选出 ${shown} / ${total} 个` : `${total} 个`) + (isTile ? '建筑' : '夜晚 BOSS');
  const bar = '<div class="nm-bar">'
    + `<button type="button" class="ptab${isTile ? ' on' : ''}" data-npage="tile">建筑</button>`
    + `<button type="button" class="ptab${!isTile ? ' on' : ''}" data-npage="boss">夜晚 BOSS</button>`
    + `<input id="nmQ" class="inp" type="text" spellcheck="false" placeholder="按 id 或名称过滤" value="${esc(NM.q)}">`
    + (isTile ? '<button type="button" class="btn sm" id="nmAddBtn">+ 添加新建筑</button>' : '')
    + `<span class="nm-info">${info}</span>`
    + '</div>';
  const addForm = isTile
    ? ('<div class="nm-add" id="nmAdd" hidden>'
      + '<input id="nmAddId" class="inp" type="number" list="nmTileList" placeholder="tile id（输入可筛选）" spellcheck="false">'
      + '<datalist id="nmTileList">' + (NM.allTiles || []).map(t => (
        `<option value="${t.tile}">${t.inNames ? '[已有] ' : ''}${esc(t.name || '')}</option>`
      )).join('') + '</datalist>'
      + '<input id="nmAddEn" class="inp" placeholder="英文名（可选）" spellcheck="false">'
      + '<input id="nmAddCn" class="inp" placeholder="中文名（可选）" spellcheck="false">'
      + '<input id="nmAddAtt" class="inp" placeholder="预设 attach 点，逗号分隔，如 601,602" spellcheck="false">'
      + '<button type="button" class="btn primary sm" id="nmAddOk">添加</button>'
      + '<button type="button" class="btn sm" id="nmAddX">取消</button>'
      + '<div class="nm-add-hint">新建筑走「预设 attach 点 + 联通性传播」：只填一个种子点（如监牢 601），'
      + '系统自动找同类点位；官方建筑不受影响。</div></div>')
    : '';
  let html;
  if (isTile) {
    const keys = matchKeys(NM.tiles);
    const noBin = !(T && T.ok);
    const rows = keys.map(k => {
      const v = NM.tiles[k] || {};
      const vs = NM.variants[k] || NM.variants[String(k)] || [];
      const vtxt = vs.length ? vs.map(x => (
        `<span class="vpair" title="variationId ${x.v}${x.auto ? ' · 自动识别：' + esc(x.auto) : ''}">`
        + `<b>${x.v}</b>${x.icon ? `<img class="attrmini" src="/pin/${x.icon}.png" alt="">` : '<img class="attrmini" src="/pin/none_attr.png" alt="">'}`
        + `<input class="vmin" type="text" spellcheck="false" data-vk="${k}" data-v="${x.v}"`
        + ` value="${esc(x.custom ? x.name : '')}" placeholder="${esc(x.auto || '')}"></span>`
      )).join('') : (noBin ? '<span class="muted">打开 bin 后显示</span>' : '<span class="muted">—</span>');
      const isNew = !!v.new;
      const att = isNew
        ? (v.attaches || []).map(a => `<span class="nm-att">${a}</span>`).join('') || '<span class="muted">—</span>'
        : '<span class="muted">—</span>';
      return `<tr${isNew ? ' class="isnew"' : ''}><td class="mono">${k}${isNew ? '<span class="badge new">新</span>' : ''}</td>`
        + `<td>${esc(v.en || '')}</td>`
        + `<td><input class="inp sm" type="text" spellcheck="false" data-ncn="${k}" value="${esc(v.cn || '')}" placeholder="（未填）"></td>`
        + `<td class="varlist">${vtxt}</td>`
        + `<td class="nm-attlist">${att}</td>`
        + `<td class="nm-x"><button type="button" class="iconbtn nmdel" data-nmdel="${k}" title="从名称表移除">✕</button></td></tr>`;
    }).join('');
    html = (noBin ? '<div class="nm-warn">未打开 bin：「属性变体」列需要打开 regulation.bin 后才能显示（其余名称来自本地文件）。</div>' : '')
      + '<div class="tblwrap" style="max-height:52vh"><table class="tbl nm">'
      + '<colgroup><col style="width:76px"><col><col style="width:170px"><col style="width:290px">'
      + '<col style="width:170px"><col style="width:36px"></colgroup>'
      + '<thead><tr>'
      + '<th>tile</th><th>英文名</th><th>中文名</th><th>属性变体</th><th>预设 attach 点</th><th></th>'
      + '</tr></thead><tbody>' + (rows || '<tr><td colspan="6" class="muted">没有匹配项</td></tr>') + '</tbody></table></div>';
  } else {
    const keys = matchKeys(NM.bosses);
    const rows = keys.map(k => {
      const v = NM.bosses[k] || {};
      const mod = NM.modOf[k];
      return `<tr><td class="mono">${k}</td><td class="mono">${mod == null ? '—' : mod}</td><td>${esc(v.en || '')}</td>`
        + `<td><input class="inp sm" type="text" spellcheck="false" data-nbcn="${k}" value="${esc(v.cn || '')}" placeholder="（未填）"></td></tr>`;
    }).join('');
    html = '<div class="tblwrap" style="max-height:56vh"><table class="tbl nm">'
      + '<colgroup><col style="width:76px"><col style="width:86px"><col><col style="width:210px"></colgroup>'
      + '<thead><tr>'
      + '<th>bossId</th><th>modifier</th><th>英文名</th><th>中文名</th>'
      + '</tr></thead><tbody>' + (rows || '<tr><td colspan="4" class="muted">没有匹配项</td></tr>') + '</tbody></table></div>';
  }
  root.innerHTML = bar + addForm + html;
  const inp = $('nmQ');
  if (inp) { inp.focus(); const L = inp.value.length; try { inp.setSelectionRange(L, L); } catch (e) { /* noop */ } }
}

function nmAddToggle(show) {
  const box = $('nmAdd');
  if (!box) return;
  box.hidden = !show;
  if (!show) return;
  for (const id of ['nmAddId', 'nmAddEn', 'nmAddCn', 'nmAddAtt']) {
    const el = $(id);
    if (el) el.value = '';
  }
  const inp = $('nmAddId');
  if (inp) inp.focus();
}

function nmAddCommit() {
  if (!NM) return;
  const idEl = $('nmAddId');
  const idRaw = idEl ? int(idEl.value) : 0;
  if (!idRaw) { toast('先输入 tile id', 'warn'); return; }
  const k = String(idRaw);
  const hit = (NM.allTiles || []).find(t => int(t.tile) === idRaw);
  if (!hit) {
    toast('param 里没有这个 tile，游戏加载会出问题，先确认 id', 'err');
    return;
  }
  if (NM.tiles[k] && !NM.tiles[k].new) {
    toast('这个 tile 已经在名称表里了，直接改那一行就行', 'warn');
    return;
  }
  const atEl = $('nmAddAtt');
  const att = String((atEl && atEl.value) || '').split(/[,，\s]+/)
    .map(x => int(x)).filter(x => x > 0);
  if (!att.length) { toast('至少填一个预设 attach 点（如 601）', 'warn'); return; }
  const row = Object.assign({}, NM.tiles[k] || {});
  const enEl = $('nmAddEn'), cnEl = $('nmAddCn');
  const en = String((enEl && enEl.value) || '').trim();
  const cn = String((cnEl && cnEl.value) || '').trim();
  if (en) row.en = en;
  if (cn) row.cn = cn;
  row.new = true;
  row.attaches = att;
  NM.tiles[k] = row;
  NM.q = '';
  renderNames();
  nmAddToggle(false);
  toast('已加入名称表（点「保存」后生效）', 'ok');
}

async function saveNames() {
  if (!NM) return;
  // 中文名 / 变体名是单向渲染的输入框，保存前必须先回写到 NM 副本
  document.querySelectorAll('#nmRoot input[data-ncn]').forEach(inp => {
    const k = inp.dataset.ncn;
    if (!NM.tiles[k]) return;
    const val = inp.value.trim();
    if (val) NM.tiles[k].cn = val; else delete NM.tiles[k].cn;
  });
  document.querySelectorAll('#nmRoot input[data-nbcn]').forEach(inp => {
    const k = inp.dataset.nbcn;
    if (!NM.bosses[k]) NM.bosses[k] = {};
    const val = inp.value.trim();
    if (val) NM.bosses[k].cn = val; else delete NM.bosses[k].cn;
  });
  // 变体自定义名：空 = 用自动识别的属性名（与旧界面一致）
  document.querySelectorAll('#nmRoot .vmin').forEach(inp => {
    const k = inp.dataset.vk, v = inp.dataset.v;
    if (k == null || v == null || !NM.tiles[k]) return;
    const vs = Object.assign({}, NM.tiles[k].variants || {});
    const val = inp.value.trim();
    if (val) vs[v] = val; else delete vs[v];
    if (Object.keys(vs).length) NM.tiles[k].variants = vs; else delete NM.tiles[k].variants;
  });
  const clean = src => {
    const out = {};
    for (const k of Object.keys(src)) {
      const v = Object.assign({}, src[k]);
      const cn = String(v.cn || '').trim();
      if (cn) v.cn = cn; else delete v.cn;
      out[k] = v;                       // en / variants 等原样回传，避免被后端整体覆盖抹掉
    }
    return out;
  };
  const r = await api('/api3/names', { tiles: clean(NM.tiles), bosses: clean(NM.bosses) });
  if (!r || !r.ok) { toast((r && r.error) || '保存名称表失败', 'err'); return; }
  toast(`已保存，共 ${r.count} 条` + (r.bossCount != null ? `（夜晚 BOSS ${r.bossCount} 条）` : ''), 'ok');
  closeModal();
  const t = await api('/api3/tree');       // 名称缓存已清，刷新后新名字立刻生效
  if (t && t.ok) { T = t; renderAll(); }
}

/* ============================================================
   随机表弹窗
   ============================================================ */
let RM = null;

function rmNightIds(pool) {
  if (pool.night && pool.night.length) return pool.night;
  return [...new Set([...(pool.night1 || []), ...(pool.night2 || [])])];
}

/* ---------- 随机表：点位地图（左） ---------- */
let RMMAP = null;

/** 只画「已校准」的点位：id → 地图坐标（1536 空间） */
function rmMapMarks() {
  const ox = T.map.ox, oz = T.map.oz;
  const out = [];
  for (const id of (RM.pool.calibrated || [])) {
    const a = ANCHOR_BY_ID.get(Number(id));
    if (a) out.push({ id: Number(id), x: a.world[0] - ox, y: oz - a.world[1] });
  }
  return out;
}

function rmMapMetrics() {
  const st = RMMAP;
  if (!st || !st.cw) return null;
  return { scale: Math.min(st.cw, st.ch) / MAP_SIZE * st.zoom };
}

function rmMapDraw() {
  const st = RMMAP;
  if (!st || !st.cv) return;
  const m = rmMapMetrics();
  if (!m) return;
  const ctx = st.cv.getContext('2d');
  const { cw, ch, scale } = { ...st, ...m };
  const W = MAP_SIZE * scale, H = MAP_SIZE * scale;
  st.offX = W <= cw ? (cw - W) / 2 : clamp(st.offX == null ? cw - W : st.offX, cw - W, 0);
  st.offY = H <= ch ? (ch - H) / 2 : clamp(st.offY == null ? ch - H : st.offY, ch - H, 0);
  ctx.setTransform(st.dpr, 0, 0, st.dpr, 0, 0);
  ctx.fillStyle = '#0f1114';
  ctx.fillRect(0, 0, cw, ch);
  ctx.save();
  ctx.translate(st.offX, st.offY);
  ctx.scale(scale, scale);
  if (IMG) ctx.drawImage(IMG, 0, 0, MAP_SIZE, MAP_SIZE);
  ctx.restore();
  if (!IMG) {
    ctx.fillStyle = 'rgba(138,148,163,.85)';
    ctx.font = '13px "Microsoft YaHei",sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(IMG_FAIL ? '地图素材缺失' : '地图加载中…', cw / 2, ch / 2);
  }
  for (const mk of (st.marks || [])) {
    const px = st.offX + mk.x * scale, py = st.offY + mk.y * scale;
    if (px < -14 || px > cw + 14 || py < -14 || py > ch + 14) continue;
    const on = RM.attach.has(mk.id), hov = st.hover === mk.id;
    ctx.beginPath();
    ctx.arc(px, py, hov ? 9 : (on ? 6 : 5), 0, Math.PI * 2);
    ctx.fillStyle = on ? (hov ? '#ffe9a8' : '#d8b45a') : (hov ? 'rgba(255,255,255,.55)' : 'rgba(150,158,170,.35)');
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = on ? 'rgba(18,20,24,.9)' : 'rgba(110,120,135,.75)';
    ctx.stroke();
    if (hov) {
      ctx.beginPath();
      ctx.arc(px, py, 13, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,.85)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
  }
}

function rmMapHit(mx, my) {
  const st = RMMAP, m = rmMapMetrics();
  if (!st || !m) return null;
  let best = null, bd = 12;
  for (const mk of (st.marks || [])) {
    const d = Math.hypot(st.offX + mk.x * m.scale - mx, st.offY + mk.y * m.scale - my);
    if (d < bd) { bd = d; best = mk; }
  }
  return best;
}

/** 点地图圆点 = 勾选/取消该点位（与右侧列表同一效果） */
function rmMapToggle(id) {
  if (RM.attach.has(id)) RM.attach.delete(id); else RM.attach.add(id);
  const inp = q(`#rmRoot input[data-rm="attach"][data-id="${id}"]`);
  if (inp) inp.checked = RM.attach.has(id);
  const n = q('#rmRoot .rm-foot-note');
  if (n) n.textContent = rmSummary();
  rmMapDraw();
}

function rmMapSetup() {
  const wrap = $('rmMapBox'), cv = $('rmMap');
  if (!wrap || !cv || !RM || !T || !T.ok) return;
  if (RMMAP && RMMAP.obs) RMMAP.obs.disconnect();
  const st = RMMAP || (RMMAP = {});
  st.zoom = st.zoom || 1;
  st.cv = cv;
  st.wrap = wrap;
  st.marks = rmMapMarks();
  st.hover = null;
  st.drag = null;
  st.cw = 0; st.ch = 0;
  st.offX = null; st.offY = null;

  const syncSize = () => {
    const cw = wrap.clientWidth, ch = wrap.clientHeight;
    if (!cw || !ch) return;
    const dpr = window.devicePixelRatio || 1;
    st.cw = cw; st.ch = ch; st.dpr = dpr;
    cv.width = Math.round(cw * dpr);
    cv.height = Math.round(ch * dpr);
    const scale = Math.min(cw, ch) / MAP_SIZE * st.zoom;
    st.offX = (cw - MAP_SIZE * scale) / 2;
    st.offY = (ch - MAP_SIZE * scale) / 2;
    rmMapDraw();
  };
  st.obs = new ResizeObserver(syncSize);
  st.obs.observe(wrap);
  syncSize();

  cv.addEventListener('wheel', ev => {
    ev.preventDefault();
    const m = rmMapMetrics();
    if (!m) return;
    const r = cv.getBoundingClientRect();
    const mx = ev.clientX - r.left, my = ev.clientY - r.top;
    const wx = (mx - st.offX) / m.scale, wy = (my - st.offY) / m.scale;
    st.zoom = clamp(st.zoom * Math.exp(-ev.deltaY * 0.0015), 1, 12);
    const scale = Math.min(st.cw, st.ch) / MAP_SIZE * st.zoom;
    st.offX = mx - wx * scale;
    st.offY = my - wy * scale;
    rmMapDraw();
  }, { passive: false });

  cv.addEventListener('pointerdown', ev => {
    if (ev.button !== 0) return;
    st.drag = { x: ev.clientX, y: ev.clientY, ox: st.offX, oy: st.offY, moved: false };
    cv.setPointerCapture(ev.pointerId);
  });

  cv.addEventListener('pointermove', ev => {
    const r = cv.getBoundingClientRect();
    const mx = ev.clientX - r.left, my = ev.clientY - r.top;
    if (st.drag) {
      const dx = ev.clientX - st.drag.x, dy = ev.clientY - st.drag.y;
      if (!st.drag.moved && Math.hypot(dx, dy) > 3) {
        st.drag.moved = true;
        wrap.classList.add('drag');
      }
      if (st.drag.moved) {
        st.offX = st.drag.ox + dx;
        st.offY = st.drag.oy + dy;
        rmMapDraw();
      }
      return;
    }
    const hit = rmMapHit(mx, my);
    const id = hit ? hit.id : null;
    if (id !== st.hover) {
      st.hover = id;
      rmMapDraw();
      const tip = $('rmTip');
      if (tip) {
        if (hit) {
          tip.textContent = hit.id + ' · ' + RM.nameOf.attach(hit.id);
          tip.style.left = mx + 'px';
          tip.style.top = my + 'px';
          tip.hidden = false;
        } else tip.hidden = true;
      }
    }
  });

  cv.addEventListener('pointerup', ev => {
    const drag = st.drag;
    st.drag = null;
    wrap.classList.remove('drag');
    if (!drag || drag.moved) return;
    const r = cv.getBoundingClientRect();
    const hit = rmMapHit(ev.clientX - r.left, ev.clientY - r.top);
    if (hit) rmMapToggle(hit.id);
  });

  cv.addEventListener('pointerleave', () => {
    st.hover = null;
    rmMapDraw();
    const tip = $('rmTip');
    if (tip) tip.hidden = true;
  });
}

async function openRandomTable() {
  if (!T || !T.ok) { toast('先打开 bin', 'warn'); return; }
  const r = await api('/api3/random');
  if (!r || !r.ok) { toast((r && r.error) || '读不到随机表', 'err'); return; }
  const pool = r.pool || {}, sel = r.sel || {};
  const has = Object.keys(sel).length > 0;
  const aName = new Map(), pName = new Map(), nName = new Map();
  for (const a of (T.anchors || [])) aName.set(a.attachId, a.attachName || '');
  for (const a of (T.playareas || [])) pName.set(a.id, a.name || '');
  for (const b of (T.nightBosses || [])) nName.set(b.id, b.name || '');
  const tileW = {}, varW = {};
  for (const t of (pool.tiles || [])) {
    tileW[t.id] = has && sel.tiles && sel.tiles[t.id] != null ? int(sel.tiles[t.id]) : 10;
    varW[t.id] = {};
    for (const v of (t.variants || [])) {
      const sv = has && sel.variants && sel.variants[t.id] ? sel.variants[t.id][v.v] : null;
      varW[t.id][v.v] = sv != null ? int(sv) : 10;
    }
  }
  RM = {
    pool, page: 'p1', open: {},
    attach: new Set((has ? (sel.attach || []) : [...(pool.calibrated || []), ...(pool.uncalibrated || [])]).map(Number)),
    playarea: new Set((has ? (sel.playarea || []) : (pool.playarea || [])).map(Number)),
    night: new Set((has ? (sel.night || []) : rmNightIds(pool)).map(Number)),
    tileW, varW,
    lock: has ? !!sel.lock_jail : true,
    nameOf: {
      attach: id => aName.get(Number(id)) || ('attach ' + id),
      playarea: id => { const n = pName.get(Number(id)); return n && String(n) !== String(id) ? n : ('缩圈 ' + id); },
      night: id => nName.get(Number(id)) || ('boss ' + id),
    },
  };
  openModal({
    title: '随机表',
    wide: true,
    body: '<div id="rmRoot"></div>',
    foot: [
      { label: '导出随机日志', onClick: el => guard(el, exportRandomLog) },
      { label: '关闭', onClick: closeModal },
      { label: '保存', cls: 'primary', onClick: el => guard(el, saveRandom) },
    ],
  });
  $('modalBody').classList.add('rm-b');
  renderRandom();
}

function rmSummary() {
  const tiles = Object.values(RM.tileW).filter(w => w > 0).length;
  return `已选点位 ${RM.attach.size} · 建筑 ${tiles} · 夜王 ${RM.night.size} · 缩圈 ${RM.playarea.size}`;
}

function rmChkList(ids, set, key, nameOf) {
  const html = (ids || []).map(id => (
    `<label class="rm-item"><input type="checkbox" data-rm="${key}" data-id="${id}"${set.has(Number(id)) ? ' checked' : ''}>`
    + `<span class="rid">${id}</span><span class="rnm" title="${esc(nameOf(id))}">${esc(nameOf(id))}</span></label>`
  )).join('');
  return html || '<div class="empty sm">（没有）</div>';
}

function rmPage1() {
  const pool = RM.pool;
  const tiles = (pool.tiles || []).map(t => {
    const w = int(RM.tileW[t.id]);
    const vs = t.variants || [];
    let html = `<div class="rm-tile${w ? '' : ' off'}">`
      + (vs.length ? `<span class="rm-exp" data-rmexp="${t.id}" title="展开 / 收起变体">${RM.open[t.id] ? '▾' : '▸'}</span>`
        : '<span class="rm-exp"></span>')
      + `<span class="rid">${t.id}</span>${t.new ? '<span class="rm-new" title="名称表里登记的新建筑">新</span>' : ''}<span class="rnm" title="${esc(t.name || '')}">${esc(t.name || '')}</span>`
      + `<input class="inp xs num rmw" type="number" min="0" max="999" data-rmw="${t.id}" value="${w}" title="权重，0 = 不参与"></div>`;
    if (RM.open[t.id] && vs.length) {
      html += vs.map(v => (
        `<div class="rm-var"><span class="rm-exp"></span><span class="rid">v${v.v}</span>`
        + `<span class="rnm" title="${esc(v.name || '')}">${esc(v.name || '')}</span>`
        + `<input class="inp xs num rmw" type="number" min="0" max="999" data-rmvw="${t.id}" data-v="${v.v}"`
        + ` value="${int(RM.varW[t.id][v.v])}"></div>`
      )).join('');
    }
    return html;
  }).join('');
  return '<div class="rm-grid">'
    + '<div class="rm-box"><h4>点位 · 已校准<span class="grow"></span>'
    + '<button type="button" class="btn sm" data-rmall="attach:cal:1">全选</button>'
    + '<button type="button" class="btn sm" data-rmall="attach:cal:0">全不选</button></h4>'
    + `<div class="rm-list">${rmChkList(pool.calibrated, RM.attach, 'attach', RM.nameOf.attach)}</div></div>`
    + '<div class="rm-box"><h4>点位 · 未校准<span class="grow"></span>'
    + '<button type="button" class="btn sm" data-rmall="attach:uncal:1">全选</button>'
    + '<button type="button" class="btn sm" data-rmall="attach:uncal:0">全不选</button></h4>'
    + `<div class="rm-list">${rmChkList(pool.uncalibrated, RM.attach, 'attach', RM.nameOf.attach)}</div></div>`
    + '<div class="rm-box" style="grid-column:1 / -1"><h4>建筑权重（0 = 不参与；点 ▸ 展开变体）<span class="grow"></span>'
    + '<button type="button" class="btn sm" data-rmall="tiles:1">全部 10</button>'
    + '<button type="button" class="btn sm" data-rmall="tiles:0">全部 0</button></h4>'
    + `<div class="rm-list">${tiles || '<div class="empty sm">（没有建筑）</div>'}</div></div>`
    + '</div>';
}

function rmPage2() {
  const pool = RM.pool;
  return '<div class="rm-grid">'
    + '<div class="rm-box"><h4>夜晚 BOSS<span class="grow"></span>'
    + '<button type="button" class="btn sm" data-rmall="night:1">全选</button>'
    + '<button type="button" class="btn sm" data-rmall="night:0">全不选</button></h4>'
    + `<div class="rm-list">${rmChkList(rmNightIds(pool), RM.night, 'night', RM.nameOf.night)}</div></div>`
    + '<div class="rm-box"><h4>缩圈<span class="grow"></span>'
    + '<button type="button" class="btn sm" data-rmall="playarea:1">全选</button>'
    + '<button type="button" class="btn sm" data-rmall="playarea:0">全不选</button></h4>'
    + `<div class="rm-list">${rmChkList(pool.playarea, RM.playarea, 'playarea', RM.nameOf.playarea)}</div></div>`
    + '<div class="rm-box" style="grid-column:1 / -1"><h4>其它</h4><div class="rm-list">'
    + `<label class="chk"><input type="checkbox" id="rmLock"${RM.lock ? ' checked' : ''}>监牢去重（同一个监牢在一张图里只出现一次）</label>`
    + '</div></div></div>';
}

function renderRandom() {
  const root = $('rmRoot');
  if (!root || !RM) return;
  const keep = Array.from(root.querySelectorAll('.rm-list')).map(el => el.scrollTop);
  const isP1 = RM.page === 'p1';
  root.innerHTML = '<div class="rm-pages">'
    + `<button type="button" class="ptab${isP1 ? ' on' : ''}" data-rpage="p1">表1 · 点位 / 建筑</button>`
    + `<button type="button" class="ptab${isP1 ? '' : ' on'}" data-rpage="p2">表2 · 夜王 / 缩圈</button>`
    + '<span class="grow"></span><span class="rm-foot-note">' + esc(rmSummary()) + '</span></div>'
    + '<div class="rm-layout' + (isP1 ? '' : ' no-map') + '">'
    + (isP1
      ? '<div class="rm-map" id="rmMapBox">'
        + '<canvas id="rmMap"></canvas>'
        + '<div class="rm-map-hint">滚轮缩放 · 拖动平移 · 点圆点切换勾选</div>'
        + '<div class="rm-tip" id="rmTip" hidden></div>'
        + '</div>'
      : '')
    + '<div class="rm-panel">' + (isP1 ? rmPage1() : rmPage2()) + '</div>'
    + '</div>';
  Array.from(root.querySelectorAll('.rm-list')).forEach((el, i) => { if (keep[i]) el.scrollTop = keep[i]; });
  if (isP1) rmMapSetup();
  else if (RMMAP && RMMAP.obs) { RMMAP.obs.disconnect(); }
}

function rmBulk(spec) {
  const [kind, arg, val] = String(spec).split(':');
  const on = val === '1';
  const pool = RM.pool;
  const setAll = (ids, set) => (ids || []).forEach(id => { if (on) set.add(Number(id)); else set.delete(Number(id)); });
  if (kind === 'attach') setAll(arg === 'cal' ? pool.calibrated : pool.uncalibrated, RM.attach);
  else if (kind === 'night') setAll(rmNightIds(pool), RM.night);
  else if (kind === 'playarea') setAll(pool.playarea, RM.playarea);
  else if (kind === 'tiles') {
    for (const t of (pool.tiles || [])) {
      RM.tileW[t.id] = on ? 10 : 0;
      for (const v of (t.variants || [])) RM.varW[t.id][v.v] = on ? 10 : 0;
    }
  }
  renderRandom();
}

async function saveRandom() {
  if (!RM) return;
  const tiles = {}, variants = {};
  for (const t of (RM.pool.tiles || [])) {
    tiles[t.id] = int(RM.tileW[t.id]);
    const vs = RM.varW[t.id] || {};
    if (Object.keys(vs).length) {
      variants[t.id] = {};
      for (const k of Object.keys(vs)) variants[t.id][k] = int(vs[k]);
    }
  }
  const r = await api('/api3/random', {
    attach: [...RM.attach], playarea: [...RM.playarea], night: [...RM.night],
    tiles, variants, lock_jail: !!RM.lock,
  });
  if (!r || !r.ok) { toast((r && r.error) || '保存随机表失败', 'err'); return; }
  toast('随机表已保存', 'ok');
  closeModal();
}

async function exportRandomLog() {
  const r = await api('/api3/randomlog');
  if (!r || !r.ok) { toast((r && r.error) || '导出失败', 'err'); return; }
  toast(`随机日志已导出（${r.count} 条）\n${r.path}`, 'ok');
}

/* 弹窗内的委托事件（名称表 / 随机表 / bin 选择） */
$('modalBody').addEventListener('click', ev => {
  const t = ev.target;
  if (NM) {
    const pg = t.closest('[data-npage]');
    if (pg) { NM.page = pg.dataset.npage; renderNames(); return; }
    if (t.closest('#nmAddBtn')) { nmAddToggle(true); return; }
    if (t.closest('#nmAddX')) { nmAddToggle(false); return; }
    if (t.closest('#nmAddOk')) { nmAddCommit(); return; }
    const del = t.closest('[data-nmdel]');
    if (del) {
      const k = del.dataset.nmdel;
      if (NM.tiles[k]) {
        delete NM.tiles[k];
        renderNames();
        toast('已从名称表移除（点「保存」后生效）', 'ok');
      }
      return;
    }
  }
  if (RM) {
    const pg = t.closest('[data-rpage]');
    if (pg) { RM.page = pg.dataset.rpage; renderRandom(); return; }
    const ex = t.closest('[data-rmexp]');
    if (ex) { const id = int(ex.dataset.rmexp); RM.open[id] = !RM.open[id]; renderRandom(); return; }
    const all = t.closest('[data-rmall]');
    if (all) { rmBulk(all.dataset.rmall); return; }
  }
});

$('modalBody').addEventListener('input', ev => {
  const t = ev.target;
  if (!NM) return;
  if (t.id === 'nmQ') { NM.q = t.value; renderNames(); return; }
  if (t.dataset.ncn != null) {
    const k = t.dataset.ncn;
    NM.tiles[k] = NM.tiles[k] || {};
    NM.tiles[k].cn = t.value;
    return;
  }
  if (t.dataset.nbcn != null) {
    const k = t.dataset.nbcn;
    NM.bosses[k] = NM.bosses[k] || {};
    NM.bosses[k].cn = t.value;
  }
});

$('modalBody').addEventListener('change', ev => {
  const t = ev.target;
  if (!RM) return;
  if (t.dataset.rm) {
    const id = int(t.dataset.id);
    const set = RM[t.dataset.rm];
    if (t.checked) set.add(id); else set.delete(id);
    const n = q('.rm-foot-note');
    if (n) n.textContent = rmSummary();
    return;
  }
  if (t.id === 'rmLock') { RM.lock = t.checked; return; }
  if (t.dataset.rmw != null) {
    const id = int(t.dataset.rmw);
    RM.tileW[id] = clamp(int(t.value), 0, 999);
    t.value = RM.tileW[id];
    const box = t.closest('.rm-tile');
    if (box) box.classList.toggle('off', !RM.tileW[id]);
    const n = q('.rm-foot-note');
    if (n) n.textContent = rmSummary();
    return;
  }
  if (t.dataset.rmvw != null) {
    const id = int(t.dataset.rmvw), v = int(t.dataset.v);
    RM.varW[id][v] = clamp(int(t.value), 0, 999);
    t.value = RM.varW[id][v];
  }
});

/* ============================================================
   启动
   ============================================================ */
$('btnOpen').addEventListener('click', openBin);
$('binPath').addEventListener('keydown', ev => { if (ev.key === 'Enter') openBin(); });
$('binPath').addEventListener('input', () => $('binPath').classList.remove('bad'));
$('btnSave').addEventListener('click', () => {
  if (!T || !T.ok) return;
  confirmModal({
    title: '把改动写回 bin？',
    text: '会先把当前 bin 备份一份，再把工作副本写回去。',
    okLabel: '保存',
    onOk: async () => { closeModal(); await doSave(); return false; },
  });
});
$('btnNames').addEventListener('click', () => openNames('tile'));
$('btnNewSet').addEventListener('click', openNewSet);
$('btnUndo').addEventListener('click', undo);
$('pidFilter').addEventListener('input', ev => {
  PID_FILTER = ev.target.value;
  const s = curSet();
  if (s) renderSeeds(s);
});
$('modalX').addEventListener('click', closeModal);
$('modalMask').addEventListener('click', ev => { if (ev.target === $('modalMask')) closeModal(); });
document.addEventListener('keydown', ev => {
  if (ev.key !== 'Escape') return;
  if (!$('modalMask').hidden) { closeModal(); return; }
  if (PICK) { closePicker(); return; }
  closeAllDrops();
});
window.addEventListener('resize', () => { fit(); });

(async function boot() {
  fit();
  const t = await api('/api3/tree');
  if (t && t.ok) T = t;
  renderAll();
  const qs = new URLSearchParams(location.search);
  if (qs.get('names')) openNames(qs.get('names') === 'boss' ? 'boss' : 'tile');
  if (qs.get('random')) openRandomTable();
})();
