'use strict';
/* ============================================================
   NR 地图种子编辑器 · web4
   纯原生 JS（ES2020+）：无框架、无构建、无外链。
   接口契约见 app/server_v3.py 里的 /api3 路由。版本号见 app/version.py。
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
let DRAG = null;                // 主地图拖拽状态
let SUPPRESS_CLICK_UNTIL = 0;   // 拖动结束后紧跟的那次 click / dblclick 要吞掉
let FILTER_BIN = null;     // 夜王筛选下拉已按哪个 bin 填过
let LAST_SEL_PID = null;
/* 事件预设状态 */
let EV_SEL = null;          // 当前事件 key
let EV_NIGHT = null;        // first / second / none
let EV_OFFICIAL = false;    // 照抄官方点位
let EV_PICK = null;         // {attachId, tile, name} 玩家在地图上点的位置
let EV_PICK_MODE = false;   // 地图点选模式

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

/** action = {label, onClick}：给一条「撤销」之类的按钮，带按钮的 toast 停得久一点。 */
function toast(msg, kind, action) {
  const box = $('toasts');
  const el = document.createElement('div');
  el.className = 'toast' + (kind ? ' ' + kind : '');
  el.textContent = String(msg == null ? '' : msg);
  let life = 2500;
  if (action && action.label && action.onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'toast-act';
    b.textContent = action.label;
    b.addEventListener('click', () => { el.remove(); action.onClick(); });
    el.appendChild(b);
    life = 8000;
  }
  box.appendChild(el);
  while (box.children.length > 3) box.removeChild(box.firstElementChild);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 220); }, life);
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
  /* 小弹窗自动聚焦：有输入框就聚焦第一个输入框（回车 = 主按钮），否则直接聚焦主按钮，
     这样「回车确认」不用再去找鼠标。名称表 / 随机表这种大弹窗不抢焦点。 */
  if (!wide) {
    // 先找文本 / 数字输入框（回车能直接确认），没有再退到下拉框，最后才是主按钮
    const first = $('modalBody').querySelector('input:not([type=checkbox]):not([type=hidden]), textarea')
      || $('modalBody').querySelector('select');
    const ok = $('modalFoot').querySelector('button.primary, button.danger');
    const target = first || ok;
    if (target) { try { target.focus(); } catch (e) { /* noop */ } }
  }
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

/* ---------- 视图：zoom=1 全图；放大后可拖拽平移（手感与随机表地图一致） ---------- */
const VIEW = { zoom: 1, offX: 0, offY: 0, side: 600, dpr: 1 };
const ZOOM_MAX = 10;

/** CSS 像素 / 地图单位（1536 坐标系） */
function viewScale() { return VIEW.side / MAP_SIZE * VIEW.zoom; }

function clampView() {
  const W = MAP_SIZE * viewScale();
  VIEW.offX = W <= VIEW.side ? (VIEW.side - W) / 2 : clamp(VIEW.offX, VIEW.side - W, 0);
  VIEW.offY = W <= VIEW.side ? (VIEW.side - W) / 2 : clamp(VIEW.offY, VIEW.side - W, 0);
}

function redrawMap() { drawBase(); drawOverlay(); }

function fit() {
  const w = $('mapWrap');
  const side = Math.max(220, Math.floor(Math.min(w.clientWidth, w.clientHeight) - 16));
  const box = $('mapBox');
  box.style.width = side + 'px';
  box.style.height = side + 'px';
  // 边长变了（窗口缩放 / 候选条出现）也要保持原来的视野中心，不跳位
  const s0 = viewScale();
  const cx = (VIEW.side / 2 - VIEW.offX) / s0, cy = (VIEW.side / 2 - VIEW.offY) / s0;
  VIEW.side = side;
  VIEW.dpr = Math.min(2, window.devicePixelRatio || 1);
  const bw = Math.round(side * VIEW.dpr);
  if (cv.width !== bw || cv.height !== bw) { cv.width = bw; cv.height = bw; hcv.width = bw; hcv.height = bw; }
  const s1 = viewScale();
  if (VIEW.zoom <= 1.0001) VIEW.zoom = 1;
  VIEW.offX = VIEW.side / 2 - cx * s1; VIEW.offY = VIEW.side / 2 - cy * s1;
  clampView();
  redrawMap();
  syncZoomUi();
}

/** 以视野中心缩放（按钮 / 键盘用；滚轮是以光标为中心） */
function zoomBy(f) {
  const s0 = viewScale();
  const cx = (VIEW.side / 2 - VIEW.offX) / s0, cy = (VIEW.side / 2 - VIEW.offY) / s0;
  VIEW.zoom = clamp(VIEW.zoom * f, 1, ZOOM_MAX);
  const s1 = viewScale();
  VIEW.offX = VIEW.side / 2 - cx * s1; VIEW.offY = VIEW.side / 2 - cy * s1;
  clampView();
  redrawMap(); syncZoomUi(); syncCursor();
}

function resetView() {
  VIEW.zoom = 1;
  clampView();
  redrawMap(); syncZoomUi(); syncCursor();
}

function syncZoomUi() {
  const bar = $('zoomBar');
  if (!bar) return;
  bar.hidden = !(T && T.ok);
  const atMin = VIEW.zoom <= 1.0001, atMax = VIEW.zoom >= ZOOM_MAX - 0.0001;
  $('zmPct').textContent = Math.round(VIEW.zoom * 100) + '%';
  $('zmOut').disabled = atMin;
  $('zmReset').disabled = atMin;
  $('zmIn').disabled = atMax;
}

/** 鼠标形状：拖动中 > 指着圈 > 放大后可抓取 > 默认十字 */
function syncCursor() {
  if (DRAG && DRAG.moved) cv.style.cursor = 'grabbing';
  else if (HOVER) cv.style.cursor = 'pointer';
  else cv.style.cursor = VIEW.zoom > 1.0001 ? 'grab' : 'crosshair';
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

/** 底图缺失时的棋盘格 + 提示文字（只画一次，缓存成位图，拖动时直接贴） */
let FALLBACK_CV = null, FALLBACK_FAIL = null;
function fallbackCanvas() {
  if (FALLBACK_CV && FALLBACK_FAIL === IMG_FAIL) return FALLBACK_CV;
  const c = FALLBACK_CV || document.createElement('canvas');
  c.width = c.height = MAP_SIZE;
  const g = c.getContext('2d');
  const t = 48;
  for (let y = 0; y < MAP_SIZE; y += t) {
    for (let x = 0; x < MAP_SIZE; x += t) {
      g.fillStyle = ((x / t + y / t) % 2) ? '#171a1f' : '#1d2128';
      g.fillRect(x, y, t, t);
    }
  }
  if (IMG_FAIL) {
    g.fillStyle = 'rgba(138,148,163,.95)';
    g.font = '28px "Microsoft YaHei",sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('地图素材缺失，运行检查环境.bat', MAP_SIZE / 2, MAP_SIZE / 2);
  }
  FALLBACK_CV = c; FALLBACK_FAIL = IMG_FAIL;
  return c;
}

/** 底图只在图片变化时重画；悬停/选中只重画覆盖层（3000 种子也不卡）。 */
function drawBase() {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#171a1f';
  ctx.fillRect(0, 0, cv.width, cv.height);
  const s = viewScale() * VIEW.dpr;
  ctx.setTransform(s, 0, 0, s, VIEW.offX * VIEW.dpr, VIEW.offY * VIEW.dpr);
  ctx.drawImage(IMG || fallbackCanvas(), 0, 0, MAP_SIZE, MAP_SIZE);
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

/** 圆圈层：只画这个种子里实际有建筑的「地点圈」；校准点不再单独画点。 */
function buildCircles() {
  CIRCLES = [];
  if (!T || !T.ok || !T.map) return;
  const ox = T.map.ox, oz = T.map.oz;
  const anchors = T.anchors || [];
  const views = (T.pidInfo && T.pidInfo.spotView) || [];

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
}

function isSel(c) {
  if (!SEL || c.kind !== 'spot') return false;
  return SEL.kind === 'spot' && SEL.row === c.spot.row;
}

function drawCircles() {
  const PI2 = Math.PI * 2;
  const k = 1 / VIEW.zoom;        // 圈跟着地图放大，但描边保持屏幕上的粗细
  if (EV_PICK_MODE && T && T.ok && T.map) {
    // 只把「官方出过这个事件」的点位亮出来（槽是替换，不能新增）
    const ox = T.map.ox, oz = T.map.oz;
    const slots = ((T.evSlots) || {})[EV_SEL] || {};
    for (const c of CIRCLES) {
      if (c.kind !== 'spot' || !c.spot || !c.spot.attachId) continue;
      const a = int(c.spot.attachId);
      const base = a >= 2000 ? a - 2000 : a;
      if (!slots[base]) continue;
      hctx.strokeStyle = 'rgba(255,180,60,.95)';
      hctx.lineWidth = 2 * k;
      hctx.beginPath(); hctx.arc(c.x, c.y, c.r + 6, 0, PI2); hctx.stroke();
    }
  }
  for (const c of CIRCLES) {                    // 只画地点圈
    if (c.kind !== 'spot') continue;
    const sel = isSel(c), hov = HOVER === c;
    if (sel) {
      hctx.strokeStyle = 'rgba(120,200,255,.55)';
      hctx.lineWidth = 2 * k;
      hctx.beginPath(); hctx.arc(c.x, c.y, c.r + 7, 0, PI2); hctx.stroke();
    }
    hctx.strokeStyle = sel ? 'rgba(255,255,255,1)'
      : (hov ? `rgba(${c.color},1)` : `rgba(${c.color},.8)`);
    hctx.lineWidth = (sel ? 4.5 : (hov ? 4 : 2.6)) * k;
    hctx.beginPath(); hctx.arc(c.x, c.y, c.r, 0, PI2); hctx.stroke();
    if (sel) {
      hctx.strokeStyle = 'rgba(77,163,255,.95)';
      hctx.lineWidth = 1.5 * k;
      hctx.beginPath(); hctx.arc(c.x, c.y, c.r - 4, 0, PI2); hctx.stroke();
    }
  }
}

function nearestCircle(x, y) {
  const pad = 16 / viewScale();     // 点选半径至少 16 CSS px：圈再密、图再小也点得中
  let best = null, bd = 1e9;
  for (const c of CIRCLES) {
    const d = Math.hypot(c.x - x, c.y - y);
    if (d > Math.max(c.r + 6, pad)) continue;
    if (d < bd) { best = c; bd = d; }
  }
  return best;
}

/** 事件预点点选：找最近的建筑位（任意 attach 点位都能点）。 */
function nearestAnchor(x, y) {
  if (!T || !T.ok || !T.map) return null;
  const ox = T.map.ox, oz = T.map.oz;
  let best = null, bd = 1e9;
  for (const a of (T.anchors || [])) {
    if (!a.world) continue;
    const d = Math.hypot(a.world[0] - ox - x, oz - a.world[1] - y);
    if (d < bd) { bd = d; best = a; }
  }
  return bd <= 32 ? best : null;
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
  hctx.setTransform(1, 0, 0, 1, 0, 0);
  hctx.clearRect(0, 0, hcv.width, hcv.height);
  buildCircles();
  if (!T || !T.ok || !T.map) return;
  const s = viewScale() * VIEW.dpr;
  hctx.setTransform(s, 0, 0, s, VIEW.offX * VIEW.dpr, VIEW.offY * VIEW.dpr);
  drawCircles();
  drawAreaMarkers();
  // 已选的事件位置用橙色十字圈标出来，避免「以为点了 A 其实是 B」
  if (EV_PICK && T.anchors && T.map) {
    const a = T.anchors.find(k => int(k.attachId) === int(EV_PICK.attachId));
    if (a && a.world) {
      const px = a.world[0] - T.map.ox, py = T.map.oz - a.world[1];
      hctx.save();
      hctx.strokeStyle = '#ff9d3c'; hctx.lineWidth = 2.5;
      hctx.beginPath(); hctx.arc(px, py, 11, 0, Math.PI * 2); hctx.stroke();
      hctx.beginPath(); hctx.moveTo(px - 16, py); hctx.lineTo(px + 16, py);
      hctx.moveTo(px, py - 16); hctx.lineTo(px, py + 16); hctx.stroke();
      hctx.fillStyle = '#ff9d3c'; hctx.font = '12px sans-serif';
      hctx.fillText('事件位置 ' + int(EV_PICK.attachId), px + 14, py - 14);
      hctx.restore();
    }
  }
}

/** 屏幕坐标 → 地图坐标（1536 坐标系），随缩放 / 平移换算 */
function evPos(ev) {
  const r = cv.getBoundingClientRect();
  const s = viewScale();
  return [(ev.clientX - r.left - VIEW.offX) / s, (ev.clientY - r.top - VIEW.offY) / s];
}

/** 放大后把某个地点圈移到视野中央（右栏点行时用） */
function focusCircle(row) {
  if (VIEW.zoom <= 1.0001) return;
  const c = CIRCLES.find(k => k.kind === 'spot' && int(k.spot.row) === row);
  if (!c) return;
  const s = viewScale();
  VIEW.offX = VIEW.side / 2 - c.x * s;
  VIEW.offY = VIEW.side / 2 - c.y * s;
  clampView();
  redrawMap();
}

function showMapTip(ev, c) {
  const tip = $('mapTip');
  if (!tip) return;
  if (!c || !c.spot) { tip.hidden = true; return; }
  const wrap = $('mapWrap').getBoundingClientRect();
  const v = c.spot;
  const nm = v.tileName || v.realName || '（未命名）';
  const vn = v.variantName || (v.variationId ? `变体 ${v.variationId}` : '');
  tip.textContent = `${nm}${vn ? ' · ' + vn : ''} · attach ${v.attachId != null ? v.attachId : '?'}`;
  tip.style.left = (ev.clientX - wrap.left) + 'px';
  tip.style.top = (ev.clientY - wrap.top) + 'px';
  tip.hidden = false;
}

cv.addEventListener('wheel', ev => {
  if (!T || !T.ok) return;
  ev.preventDefault();
  const r = cv.getBoundingClientRect();
  const mx = ev.clientX - r.left, my = ev.clientY - r.top;
  const s0 = viewScale();
  const wx = (mx - VIEW.offX) / s0, wy = (my - VIEW.offY) / s0;   // 光标下的地图点，缩放后保持不动
  const dy = ev.deltaY * (ev.deltaMode === 1 ? 33 : 1);
  VIEW.zoom = clamp(VIEW.zoom * Math.exp(-dy * 0.0015), 1, ZOOM_MAX);
  const s1 = viewScale();
  VIEW.offX = mx - wx * s1;
  VIEW.offY = my - wy * s1;
  clampView();
  redrawMap(); syncZoomUi(); syncCursor();
}, { passive: false });

cv.addEventListener('pointerdown', ev => {
  if (ev.button !== 0 || VIEW.zoom <= 1.0001) return;
  DRAG = { x: ev.clientX, y: ev.clientY, ox: VIEW.offX, oy: VIEW.offY, moved: false };
  try { cv.setPointerCapture(ev.pointerId); } catch (e) { /* noop */ }
});

cv.addEventListener('pointermove', ev => {
  if (!DRAG) return;
  const dx = ev.clientX - DRAG.x, dy = ev.clientY - DRAG.y;
  if (!DRAG.moved && Math.hypot(dx, dy) > 4) { DRAG.moved = true; syncCursor(); }
  if (!DRAG.moved) return;
  VIEW.offX = DRAG.ox + dx;
  VIEW.offY = DRAG.oy + dy;
  clampView();
  redrawMap();
});

function endDrag() {
  if (!DRAG) return;
  const moved = DRAG.moved;
  DRAG = null;
  if (moved) SUPPRESS_CLICK_UNTIL = performance.now() + 250;   // 拖完别顺手选中 / 双击
  syncCursor();
}
cv.addEventListener('pointerup', endDrag);
cv.addEventListener('pointercancel', endDrag);

cv.addEventListener('click', ev => {
  if (!T || !T.ok) return;
  if (performance.now() < SUPPRESS_CLICK_UNTIL) return;
  const [x, y] = evPos(ev);
  if (EV_PICK_MODE) {
    // 事件预设的「在地图上点一个点」：只认「官方出过这个事件的位置」（同位置不同 attach 都算）
    const hit = nearestCircle(x, y);
    if (!hit) { toast('只能点这个种子已有的点位：槽是替换已有建筑，不是新增', 'warn'); return; }
    EV_PICK_MODE = false;
    drawOverlay();
    const m = evMeta()[EV_SEL] || {};
    const tile = evAllowedTile(hit.spot.attachId);
    if (!tile) {
      toast('这个位置官方没出过「' + (m.name || '这个事件') + '」；只能选官方出过的位置', 'warn');
      renderTabBody();
      return;
    }
    EV_PICK = { attachId: hit.spot.attachId, tile: tile, name: '槽 ' + tile };
    renderTabBody();
    toast('已选 attach ' + hit.spot.attachId + ' → 官方槽 tile ' + tile, 'ok');
    return;
  }
  const c = nearestCircle(x, y);
  if (!c) { SEL = null; drawOverlay(); renderFoot(); return; }   // 点空白只取消选中，不关候选条
  SEL = { kind: 'spot', row: c.spot.row };         // 点地点：只高亮 + 右栏定位
  // 面板里正选着「需要位置」的事件时，点哪个点就等于把事件位置选在哪个点（和点选按钮一致）
  const em = evMeta()[EV_SEL];
  const evSlot = !!(em && em.spot === 'slot' && c.spot.attachId);
  if (evSlot) {
    const tile = evAllowedTile(c.spot.attachId);
    if (tile) {
      EV_PICK = { attachId: c.spot.attachId, tile: tile, name: '槽 ' + tile };
      renderTabBody();
      toast('事件位置已选 attach ' + c.spot.attachId + ' → 官方槽 tile ' + tile, 'ok');
    } else {
      EV_PICK = null;
      renderTabBody();
      toast('这个位置官方没出过「' + (em.name || '这个事件') + '」，不能放', 'warn');
    }
  }
  if (!evSlot && TAB !== 'spots') setTab('spots');   // 右栏不在地点页时，自动切过去再定位
  drawOverlay();
  renderFoot();
  highlightSpotRow(c.spot.row);
});

cv.addEventListener('mousemove', ev => {
  if (!T || !T.ok) return;
  if (DRAG && DRAG.moved) { showMapTip(ev, null); return; }
  const [x, y] = evPos(ev);
  const c = nearestCircle(x, y);
  showMapTip(ev, c);
  if (c !== HOVER) {
    HOVER = c;
    syncCursor();
    drawOverlay();
    renderFoot();
  }
});

cv.addEventListener('mouseleave', () => {
  showMapTip(null, null);
  if (HOVER) { HOVER = null; drawOverlay(); renderFoot(); }
  syncCursor();                       // 移开后把鼠标形状也恢复掉
});

cv.addEventListener('dblclick', ev => {
  if (!T || !T.ok) return;
  if (performance.now() < SUPPRESS_CLICK_UNTIL) return;
  const [x, y] = evPos(ev);
  const c = nearestCircle(x, y);
  if (c && c.kind === 'spot') {
    if (T.selPid != null) openTilePicker(c.spot.row, c.spot.attachId, T.selPid);
    return;
  }
  if (VIEW.zoom > 1.0001) resetView();   // 双击空白 = 回到全图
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
  const box = $('picker');
  PICK = null;
  box.hidden = true;
  box.innerHTML = '';
  // 候选条是浮层，收起后地图的位置和大小都不变，不用重算
}

/** 候选条浮在地图区底部：底边要停在底部提示条上面（提示条换行变高时也别被盖住） */
function syncPickerBottom() {
  const box = $('picker'), foot = $('foot');
  if (!box || box.hidden || !foot) return;
  box.style.bottom = (foot.offsetHeight + 8) + 'px';
}

function evAllowedTile(attachId) {
  // 该事件在「这个位置」官方用过的槽 tile（位置按 attach 的 ±2000 孪生合并）；没有 → 0
  const meta = evMeta()[EV_SEL] || {};
  if (meta.spot !== 'slot') return 0;
  const slots = ((T && T.evSlots) || {})[EV_SEL] || {};
  const a = int(attachId);
  const base = a >= 2000 ? a - 2000 : a;
  return int(slots[base] || 0);
}

function evSlotPositions() {
  // 该事件官方出过的位置列表（给提示文案用）
  const slots = ((T && T.evSlots) || {})[EV_SEL] || {};
  return Object.keys(slots).map(Number).sort((a, b) => a - b);
}

function slotTileOptions() {
  const by = (T && T.slotTiles) || {};
  return Object.entries(by).map(([tile, attach]) => ({
    tile: int(tile), icon: null, attrIcon: null, attrName: '',
    label: '槽 ' + tile + '（官方配 attach ' + attach + '）',
  }));
}

function tilesOf(cand) {
  return (cand.tileInfo || []).map(t => ({
    tile: t.tile, icon: t.icon, attrIcon: t.attrIcon, attrName: t.attrName,
    label: t.name || t.realName || t.define || String(t.tile),
    isNew: !!t.new,
    extra: !!t.extra,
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
  syncPickerBottom();
  const cells = PICK.tiles.map((t, i) => (
    `<button type="button" class="pk" data-i="${i}" title="${esc(t.label)}">`
    + (t.icon ? `<img src="/pin/${t.icon}.png" alt="">` : `<span class="noicon">${t.tile}</span>`)
    + `<img class="attr" src="/pin/${t.attrIcon || 'none_attr'}.png" title="${esc(t.attrName || '无属性')}" alt="">`
    + (t.isNew ? '<span class="pk-new">新</span>' : '')
    + (t.extra ? '<span class="pk-extra">额外</span>' : '')
    + `<span class="pk-n">${esc(t.label)}</span></button>`
  )).join('');
  box.innerHTML = '<div class="pk-row"><span class="pk-head">' + esc(PICK.title)
    + '</span><button type="button" class="iconbtn" id="pkX" title="关闭（Esc）">✕</button></div>'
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
  } else if (PICK.kind === 'event') {
    EV_PICK = { attachId: int(PICK.attachId), tile: int(t.tile), name: t.label || String(t.tile) };
    closePicker();
    renderTabBody();
    toast('已选 attach ' + EV_PICK.attachId + ' / tile ' + EV_PICK.tile, 'ok');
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
  updateUnknownAttach();
}

/** 顶栏提示：种子里引用了、坐标表里没有的 attachId（别人 bin / 新版本 DLC 最常见）。 */
function updateUnknownAttach() {
  const btn = $('btnUnknown');
  if (!btn) return;
  const list = (T && T.ok && T.unknownAttach) || [];
  btn.hidden = !list.length;
  if (!list.length) return;
  btn.textContent = `⚠ ${list.length} 个未登记 attach 点`;
  btn.title = '这些 attachId 不在坐标表里（地图上不会画圈）；点开看编号，去名称表登记';
}

function openUnknownAttach() {
  const list = (T && T.ok && T.unknownAttach) || [];
  if (!list.length) return;
  const rows = list.map(x => `<tr><td class="mono">${x.id}</td><td>${x.count}</td></tr>`).join('');
  openModal({
    title: `未登记的 attach 点（${list.length} 个）`,
    body: '<div class="hint">这些 attach 点出现在这个 bin 的种子里，但坐标表（SmallBaseAndSpotAttachPoint）里没有，'
      + '所以地图上不会画圈；不影响打开和保存。<br>'
      + '处理办法：去「名称表 → 点位 → ＋ 新增点位」，填编号和名字，然后在地图上点一下校准；'
      + '校准之后这里不再提示，地图上也恢复画圈。</div>'
      + '<div class="tblwrap" style="max-height:46vh"><table class="tbl">'
      + '<thead><tr><th>attachId</th><th>被引用次数</th></tr></thead><tbody>' + rows + '</tbody></table></div>',
    foot: [
      { label: '去名称表点位', cls: 'primary', onClick: () => { closeModal(); openNames('point'); } },
      { label: '关闭', onClick: closeModal },
    ],
  });
}
$('btnUnknown').addEventListener('click', openUnknownAttach);

/* ---------- 新增特异地形：问卷 → maps.json 档案 ---------- */

const TERRAIN_DEFAULTS = [
  ['limveld', '宁姆韦德（普通）'], ['crater', '火山口（The Crater）'],
  ['mountaintop', '山顶（Mountaintop）'], ['rotted', '腐败森林（Rotted Woods）'],
  ['shroud', '隐城（Shrouded City）'], ['great_hollow', '大空洞（Great Hollow）'],
];

function openNewTerrain() {
  const maps = (T && T.maps && T.maps.length) ? T.maps.map(m => [m.id, m.name]) : TERRAIN_DEFAULTS;
  const opts = maps.map(([k, n]) => `<option value="${esc(k)}">${esc(k)} · ${esc(n)}</option>`).join('');
  openModal({
    title: '新增特异地形',
    wide: true,
    body:
      '<div class="nt">'
      + '<h4>一、身份（必填）</h4>'
      + '<div class="nt2">'
      + '<label>类型编号 rare<br><input id="ntRare" class="inp sm mono" type="text" value="6" spellcheck="false"></label>'
      + '<label>显示名称<br><input id="ntName" class="inp sm" type="text" spellcheck="false" placeholder="例：新特异地形"></label>'
      + '</div>'
      + '<div class="nt2">'
      + '<label>档案 key（小写英文/拼音，2–32 位）<br><input id="ntKey" class="inp sm mono" type="text" spellcheck="false" placeholder="newmap"></label>'
      + '<label>游戏地形参数名<br><input id="ntTerrain" class="inp sm mono" type="text" spellcheck="false" placeholder="[NewMap]"></label>'
      + '</div>'
      + '<div class="nt2">'
      + '<label class="ntchk"><input id="ntAutoFlags" type="checkbox" checked> 地图类型 flag 按 7600+N / 10+N 自动（推荐）</label>'
      + '<label id="ntFlagBox" class="ntchk">手动：<input id="ntEf" class="inp sm mono" type="text" spellcheck="false" placeholder="eventFlag" disabled> / '
      + '<input id="ntMod" class="inp sm mono" type="text" spellcheck="false" placeholder="modifier" disabled></label>'
      + '</div>'
      + '<h4>二、底图与坐标</h4>'
      + '<label>底图 PNG 路径（1536×1536；提交时复制到 assets/map/&lt;key&gt;.png，留空=稍后补）<br>'
      + '<input id="ntBg" class="inp sm mono" type="text" spellcheck="false" placeholder="D:\\path\\to\\map.png" style="width:100%"></label>'
      + '<div class="nt2">'
      + '<label>坐标布局<br><select id="ntSameAs" class="sel"><option value="">新布局（填下面的角点）</option>' + opts + '</select>'
      + '<div class="hint">同现有地图 = 世界坐标完全共用；新布局需要 4 个世界角点。</div></label>'
      + '<label>新布局世界角点<br><input id="ntCorners" class="inp sm mono" type="text" spellcheck="false" placeholder="x0,z0,x1,z1（左上/右下）" style="width:100%"></label>'
      + '</div>'
      + '<h4>三、可选（别人自己填的可以跳过）</h4>'
      + '<div class="nt2">'
      + '<label>缩圈 id 列表（playareaIds，逗号分隔）<br><input id="ntPlayareas" class="inp sm mono" type="text" spellcheck="false" placeholder="11000,11001"></label>'
      + '<label>常见建筑位 attachPool（逗号分隔）<br><input id="ntPool" class="inp sm mono" type="text" spellcheck="false" placeholder="1103,1135,1138"></label>'
      + '</div>'
      + '<div class="nt2">'
      + '<label class="ntchk"><input id="ntTwoLayer" type="checkbox"> 有地下层 B1（双层）</label>'
      + '<label>B1 底图 PNG 路径<br><input id="ntBgUnder" class="inp sm mono" type="text" spellcheck="false" placeholder="留空=还没有" style="width:100%"></label>'
      + '</div>'
      + '<label>成组点 groups（JSON，可空）<br><textarea id="ntGroups" class="inp mono" rows="3" spellcheck="false" placeholder=\'{"1":{"rep":1141,"name":"上城属性","members":[1141]} }\' style="width:100%"></textarea></label>'
      + '<label>备注 / 来源<br><input id="ntNote" class="inp" type="text" spellcheck="false" placeholder="例如：配套 mod 名、谁做的图" style="width:100%"></label>'
      + '</div>',
    foot: [
      { label: '取消', onClick: closeModal },
      { label: '保存档案', cls: 'primary', onClick: el => guard(el, saveNewTerrain) },
    ],
  });
  const af = $('ntAutoFlags');
  if (af) af.addEventListener('change', () => {
    const on = !af.checked;
    $('ntEf').disabled = !on;
    $('ntMod').disabled = !on;
  });
}

async function saveNewTerrain() {
  const rare = int($('ntRare').value);
  if (rare < 0 || rare > 99) { toast('rare 编号填 0–99', 'warn'); return; }
  const name = $('ntName').value.trim();
  const key = $('ntKey').value.trim().toLowerCase();
  const terrain = $('ntTerrain').value.trim();
  if (!name) { toast('请填显示名称', 'warn'); return; }
  if (!/^[a-z0-9_]{2,32}$/.test(key)) { toast('档案 key 用小写字母/数字/下划线（2–32 位）', 'warn'); return; }
  if (!terrain) { toast('请填地形参数名，例如 [NewMap]', 'warn'); return; }
  const sameAs = $('ntSameAs').value;
  const corners = $('ntCorners').value.trim();
  if (!sameAs && !corners) { toast('新布局要填 4 个世界角点，或选一张同布局的现有地图', 'warn'); return; }
  const payload = {
    rare, name, key, terrain,
    autoFlags: $('ntAutoFlags').checked,
    eventFlag: int($('ntEf').value), modifier: int($('ntMod').value),
    bg: $('ntBg').value.trim(), sameAs, corners,
    playareaIds: $('ntPlayareas').value.trim(),
    attachPool: $('ntPool').value.trim(),
    twoLayer: $('ntTwoLayer').checked,
    bgUnder: $('ntBgUnder').value.trim(),
    groups: $('ntGroups').value.trim(),
    note: $('ntNote').value.trim(),
  };
  const r = await api('/api3/new_terrain', payload);
  if (!r || !r.ok) { toast((r && r.error) || '保存失败', 'err'); return; }
  const warn = (r.warnings || []).map(t => `<li>${esc(t)}</li>`).join('');
  const pend = (r.pending || []).map(t => `<li>${esc(t)}</li>`).join('');
  openModal({
    title: `已登记地形 ${r.rare}（${r.key}）`,
    body: '<div class="hint">档案写进了 src/data/maps.json' + (payload.bg ? '，底图已复制到 assets/map/' + r.key + '.png' : '') + '。</div>'
      + (warn ? '<div class="hint"><b>提醒：</b><ul>' + warn + '</ul></div>' : '')
      + '<div class="hint"><b>还要接线（否则界面里选不到 / 用不了）：</b><ul>' + pend + '</ul></div>',
    foot: [{ label: '知道了', cls: 'primary', onClick: closeModal }],
  });
}
$('btnNewTerrain').addEventListener('click', openNewTerrain);

function renderLayerBar() {  const bar = $('layerBar');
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
  const at = v.attachId != null ? `attach ${v.attachId} · ` : '';
  return `${at}${v.tile} · ${nm} · ${vn}`;
}

function renderFoot() {
  const f = $('foot');
  if (!T || !T.ok) { f.textContent = '填 bin 路径 → 打开；改动都落在工作副本上，点「保存」才写回 bin。'; return; }
  const c = HOVER;
  if (c && c.kind === 'spot') { f.textContent = '地点：' + spotDesc(c.spot); return; }
  if (SEL && SEL.kind === 'spot') {
    const v = ((T.pidInfo && T.pidInfo.spotView) || []).find(x => x.row === SEL.row);
    if (v) { f.textContent = '已选：' + spotDesc(v); return; }
  }
  if (T.selPid == null) { f.textContent = '在左栏点一个 set，再在右栏「种子」列表里点一个 pid。'; return; }
  f.textContent = '点圈 = 定位到右栏那一行 · 双击圈 = 换建筑 · 滚轮缩放 · 放大后拖动平移 · 双击空白复位 · 1-4 切页签';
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
    T = r; SEL = null; HOVER = null; closePicker(); evReset();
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
  if (PICK.kind === 'event' && T.selPid == null) closePicker();
}

/** 所有写操作都走这里：失败有 toast，成功刷新整棵状态树。silent = 成功时不弹提示（由调用方自己给带「撤销」的提示）。 */
async function applyOp(op, args, okMsg, silent) {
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
  if (!silent) toast(okMsg || ('完成' + (chg ? `（${chg} 行）` : '')), 'ok');
  return r;
}

/** 可撤销的快删：直接执行，不再弹确认框，成功后给一个「撤销」按钮（省掉「预演 → 确认」两步）。 */
async function quickRemove(op, args, label) {
  return guard(null, async () => {
    const r = await applyOp(op, args, '', true);
    if (!r || !r.ok) return r;
    const hist = (T && T.history) || [];
    const n = hist.length ? hist[hist.length - 1].n : null;
    const done = `已删除${label || ''}`;
    if (n == null) { toast(done, 'ok'); return r; }
    toast(done, 'ok', { label: '撤销', onClick: () => undoIfStep(n) });
    return r;
  });
}

/** 撤销指定的那一步（删错了点 toast 里的「撤销」时用）。 */
async function undoIfStep(n) {
  const hist = (T && T.history) || [];
  if (!hist.length) return;
  if (hist[hist.length - 1].n === n) { await undo(); return; }
  const r = await api('/api3/rollback', { n });
  if (!r || r.ok !== true) {
    toast((r && r.error) || '撤销失败', 'err');
    if (r && r.tree) { T = r.tree; renderAll(); }
    return;
  }
  T = r.tree || r; SEL = null; HOVER = null; PREVIEW = null; closePicker(); closeAllDrops();
  renderAll();
  toast(`已撤销第 ${n} 步`, 'ok');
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

/** set 设置折叠条：折叠后这一条自己显示 set 摘要，展开时只当标题。 */
function setSummary(s) {
  const parts = [`set ${s.sid}`];
  if (s.name) parts.push(`「${s.name}」`);
  if (s.bossName) parts.push(s.bossName);
  if (s.rareName) parts.push(s.rareName);
  parts.push(`${s.count}/${s.declared}`);
  return parts.join(' · ');
}
function syncSetBar() {
  const bar = $('setBar'), rs = $('rSet');
  if (!bar || !rs) return;
  bar.hidden = rs.hidden;                 // 没选 set 时整块都不显示
  rs.classList.toggle('is-col', !!LAYOUT.setcol);
  const btn = $('setBarBtn');
  btn.textContent = LAYOUT.setcol ? '▸' : '▾';
  btn.title = LAYOUT.setcol ? '展开 set 设置' : '折叠 set 设置';
  const s = (T && T.ok) ? curSet() : null;
  $('setBarTtl').textContent = s ? (LAYOUT.setcol ? setSummary(s) : 'set 设置') : '';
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
  const hasPid = !!(T && T.ok && T.selPid != null);
  $('setActions').innerHTML =
    '<button id="btnInsert" class="btn sm" type="button" title="克隆一个已有种子，接在 set 末尾">插入种子</button>'
    + '<button id="btnRand1" class="btn sm" type="button" title="按随机表给这个 set 随机生成一张">随机生成一个</button>'
    + '<button id="btnBatch" class="btn sm" type="button" title="一次生成多张，有进度">批量随机…</button>'
    + '<button id="btnRandomTable" class="btn sm" type="button" title="配置随机池：点位 / 建筑 / 夜王 / 缩圈">随机表</button>'
    + '<button id="btnRecalc" class="btn sm" type="button" title="按当前种子重算这个 set 的池子">重算池子</button>'
    + `<button id="btnDelPid" class="btn sm danger" type="button"${hasPid ? '' : ' disabled'}`
    + ` title="${hasPid ? `删掉当前选中的种子 ${T.selPid}` : '先在上面的种子列表里点一个种子'}">删这个种子</button>`
    + '<button id="btnDelSet" class="btn sm danger" type="button">删整个 set</button>';
}

function renderTabs() {
  const box = $('rTabs');
  const info = T && T.ok ? T.pidInfo : null;
  if (!info) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  const pa = info.playarea || {};
  const nBoss = (pa.bossId1 ? 1 : 0) + (pa.bossId2 ? 1 : 0);
  const nExtra = (pa.extraBossId1 > 0 ? 1 : 0) + (pa.extraBossId2 > 0 ? 1 : 0);
  const counts = {
    spots: (info.spots || []).length,
    area: ((pa.playArea1 ? 1 : 0) + (pa.playArea2 ? 1 : 0)) + '/2',
    night: nBoss + '/2+' + nExtra + '/2',
    flags: (info.flags || []).length,
  };
  const labels = { spots: '地点', area: '缩圈', night: '夜王', flags: 'Flag' };
  const tips = {
    spots: '地点（快捷键 1）',
    area: '缩圈（快捷键 2）',
    night: `夜王（快捷键 3）：已设 ${nBoss}/2 · 额外 ${nExtra}/2`,
    flags: 'Flag（快捷键 4）',
  };
  box.innerHTML = Object.keys(labels).map(k => (
    `<button type="button" class="tab${k === TAB ? ' on' : ''}" data-tab="${k}" title="${tips[k]}">${labels[k]}`
    + `<span class="cnt">${counts[k]}</span></button>`
  )).join('')
    + '<span class="tabx">'
    + '<button type="button" class="iconbtn" id="btnUnsel" title="取消选中这个 pid">✕</button>'
    + '</span>';
}

function tabSpots(info) {
  const views = info.spotView || [];
  if (!views.length) return '<div class="empty sm">这个种子里一个地点都没有，所以地图上没有圈可点。换一个 pid 试试。</div>';
  const rows = views.map(v => {
    const icon = v.icon ? `<img src="/pin/${v.icon}.png" alt="" loading="lazy">` : '';
    // 无属性也显示图标：名称表同款兜底图
    const attrIc = v.attrIcon || 'none_attr';
    const attr = `<img class="attrmini" src="/pin/${attrIc}.png" alt="" title="${esc(v.attrName || '无属性')}">`
      + (v.attrName ? `<span title="${esc(v.attrName)}">${esc(v.attrName)}</span>` : '');
    const grp = grpOf(v.attachId);
    const grpTxt = grp ? `<span class="grp" title="成组点「${esc(grp.name)}」：换建筑会连带同组地点">组</span>` : '';
    const tname = v.tileName || v.realName || '';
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
      + `<td class="tile"><div class="tilein"><button type="button" class="link" data-tile="${v.row}" data-attach="${v.attachId}"`
      + ` title="${v.tile} · ${esc(tname)}（attach ${v.attachId}）· 点这里换建筑">${v.tile} · ${esc(tname)}</button>${grpTxt}</div></td>`
      + `<td class="attr">${attr}</td>`
      + `<td><select class="sel sm" data-var="${v.row}" title="这个地点的属性变体（名称表里改过名的会显示自定义名）">${vopts}</select></td>`
      + `<td class="w"><button type="button" class="iconbtn danger" data-del="${v.row}" title="删掉这个地点">✕</button></td>`
      + '</tr>';
  }).join('');
  return '<div class="tblwrap"><table class="tbl spots"><thead><tr><th></th><th>建筑（点开换）</th><th>属性</th>'
    + '<th>变体</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>'
    + '<div class="hint">变体下拉选完立即生效；点建筑名或双击地图上的大圈都能换建筑。名称被省略时把鼠标停在名字上能看全。</div>';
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
  const slot = (n, extra) => {
    const pre = extra ? 'extraBoss' : 'boss';
    const key = (extra ? 'e' : 'b') + n;
    const bid = pa[pre + 'Id' + n], mod = pa[pre + 'Modifier' + n];
    const opts = (T.nightBosses || []).map(b => (
      `<option value="${b.id}" data-mod="${b.modifier}"${b.id === bid ? ' selected' : ''}>`
      + `${b.id}${b.name ? ' · ' + esc(b.name) : ''} · mod ${b.modifier}</option>`
    )).join('');
    const none = extra
      ? `<option value="" data-none="1"${!bid || bid < 0 ? ' selected' : ''}>（无额外 BOSS）</option>` : '';
    const label = (n === 1 ? '夜1' : '夜2') + (extra ? ' 额外' : '');
    return '<div class="nslot">'
      + `<div class="frow"><label>${label}</label><select class="sel sm" data-nsel="${key}">`
      + `<option value="">（自己填）</option>${none}${opts}</select>`
      + `<button type="button" class="btn sm" data-applynight="${key}" title="把下面两个框里的值写进去（改完数字点它）">应用</button></div>`
      + `<div class="frow"><label>bossId</label><input class="inp num sm" type="number" data-nboss="${key}" value="${bid > 0 ? int(bid) : ''}">`
      + '<label style="flex:0 0 auto">modifier</label>'
      + `<input class="inp num sm" type="number" data-nmod="${key}" value="${mod > 0 ? int(mod) : ''}"></div>`
      + '</div>';
  };
  return '<div class="form">' + slot(1, false) + slot(1, true) + slot(2, false) + slot(2, true)
    + '<div class="hint">下拉选一个 BOSS 就直接生效（自动带出 modifier）；额外 BOSS 选「无额外 BOSS」= -1。'
    + '下拉没有的、或要改 modifier，就自己填数字再点「应用」。「应用」只写 LotResultPlayAreaParam。</div></div>';
}

function flagLevelBadge(level) {
  if (level === 'ok') return '<span class="flv ok">已确定</span>';
  if (level === 'doubt') return '<span class="flv doubt">存疑</span>';
  return '<span class="flv unk">未确认</span>';
}

function flagLegendHtml() {
  const lg = (T && T.flagLegend) || {};
  const list = (obj, n) => Object.entries(obj || {}).map(([k, v]) => `${k}=${esc(v)}`).join('　');
  const parts = [
    ['地形（modifierSet 0）', list(lg.terrain)],
    ['事件 gate（modifier = 抽签位）', list(lg.gate)],
    ['突发事件 flag', list(lg.event)],
  ].filter(x => x[1]);
  if (!parts.length) return '';
  return '<div class="flaglegend">' + parts.map(([k, v]) => `<div><b>${k}</b>：${v}</div>`).join('') + '</div>';
}

/* ---------- 事件预设（flag 页签顶部） ---------- */
const EV_SPOT_KIND = { slot: '需要位置', none: '不需要位置', official: '照抄官方点位' };

function evMeta() { return (T && T.eventPresets) || {}; }

/** 这个种子当前挂的是哪个事件（按 gate 行的 modifier 反查）。 */
function evGateKey(info) {
  const meta = evMeta();
  for (const f of info.flags || []) {
    if (int(f.modifierSet) !== 0) continue;
    for (const k in meta) if (int(meta[k].gate) === int(f.modifier)) return k;
  }
  return '';
}

function evNightOf(info, key) {
  const m = evMeta()[key];
  if (!m) return '';
  for (const f of info.flags || []) {
    if (int(f.modifierSet) !== int(m.ms)) continue;
    return int(f.modifier) === 801 ? 'second' : 'first';
  }
  return '';
}

function evPresetHtml(info) {
  const meta = evMeta();
  const keys = Object.keys(meta);
  if (!keys.length) return '';
  const cur = (EV_SEL && meta[EV_SEL]) ? EV_SEL : (evGateKey(info) || keys[0]);
  EV_SEL = cur;
  const m = meta[cur];
  if (EV_NIGHT == null) EV_NIGHT = evNightOf(info, cur) || 'first';
  const opt = keys.map(k => '<option value="' + k + '"' + (k === cur ? ' selected' : '') + '>'
    + esc(meta[k].name) + ' · ' + (EV_SPOT_KIND[meta[k].spot] || '')
    + (meta[k].set3100 ? ' · set3100' : '') + '</option>').join('');
  let spotHtml;
  if (m.spot === 'slot') {
    const pos = evSlotPositions();
    spotHtml = '<button id="btnEvPick" class="btn sm" type="button">'
      + (EV_PICK ? '已选 attach ' + EV_PICK.attachId + ' / tile ' + EV_PICK.tile + '（重选）'
                 : '在地图上点一个位置')
      + '</button><span class="hint sm">只能点官方出过这个事件的位置（'
      + (pos.length ? pos.join(' / ') : '暂无') + '），会把那个点换成对应槽</span>';
  } else if (m.spot === 'official') {
    const n = int(((T && T.officialSpots) || {})[cur]);
    spotHtml = '<label class="chk"><input type="checkbox" id="evOfficial"' + (EV_OFFICIAL ? ' checked' : '')
      + '> 照抄官方 ' + n + ' 个点位</label><span class="hint sm">从官方种子里挑最像的一整套照搬</span>';
  } else {
    spotHtml = '<span class="hint sm">这类事件不配点位，只写 gate 行和事件行</span>';
  }
  const nights = { first: '第一夜', second: '第二夜', none: '不配事件行' };
  return '<div class="evpanel">'
    + '<div class="evrow"><b>事件预设</b>'
    + '<select id="evSel" class="inp sm">' + opt + '</select>'
    + '<select id="evNight" class="inp sm">'
    + Object.keys(nights).map(v => '<option value="' + v + '"'
      + (EV_NIGHT === v ? ' selected' : '') + '>' + nights[v] + '</option>').join('')
    + '</select></div>'
    + '<div class="evrow">' + spotHtml + '</div>'
    + '<div class="evrow"><button id="btnEvPlan" class="btn sm" type="button">预演</button>'
    + '<span class="hint sm">预演先列出要改的行，确认后才写表</span></div>'
    + '</div>';
}

function evApplyPlan() {
  if (!T || T.selPid == null || !EV_SEL) return;
  const args = { pid: T.selPid, event: EV_SEL, night: EV_NIGHT || 'first' };
  if (EV_OFFICIAL) args.official = true;
  if (EV_PICK) { args.attachId = EV_PICK.attachId; args.tile = EV_PICK.tile; }
  const nm = (evMeta()[EV_SEL] || {}).name || EV_SEL;
  planThenApply('event_preset', args, `套用事件「${nm}」→ pid ${T.selPid}`, '确认套用');
}

function evReset() {
  EV_SEL = null; EV_NIGHT = null; EV_OFFICIAL = false; EV_PICK = null; EV_PICK_MODE = false;
}

function tabFlags(info) {
  const fl = info.flags || [];
  const rows = fl.map(f => `<tr>
      <td class="mono rowno">${f.row}</td>
      <td><input class="inp sm mono" data-ff="eventFlag" data-row="${f.row}" type="text" spellcheck="false" value="${esc(f.eventFlag)}"></td>
      <td><input class="inp sm mono" data-ff="modifier" data-row="${f.row}" type="text" spellcheck="false" value="${esc(f.modifier)}"></td>
      <td><input class="inp sm mono" data-ff="modifierSet" data-row="${f.row}" type="text" spellcheck="false" value="${esc(f.modifierSet)}"></td>
      <td class="fn">${esc(f.note || '')} ${flagLevelBadge(f.level)}</td>
      <td class="fdel"><button type="button" class="iconbtn danger" data-flagdel="${f.row}" title="删掉这一行">✕</button></td>
    </tr>`).join('');
  return evPresetHtml(info)
    + '<div class="tblwrap"><table class="tbl flagtbl"><thead><tr><th>行 id</th><th>eventFlag</th>'
    + '<th>modifier</th><th>modifierSet</th><th>含义</th><th></th></tr></thead><tbody>'
    + (rows || '<tr><td colspan="6" class="empty sm">这个种子没有 flag 行</td></tr>')
    + '</tbody></table></div>'
    + '<div class="flagadd">'
    + '<span class="muted">插入一行：</span>'
    + '<input id="faEf" class="inp sm mono" type="text" spellcheck="false" placeholder="eventFlag">'
    + '<input id="faMod" class="inp sm mono" type="text" spellcheck="false" placeholder="modifier">'
    + '<input id="faMs" class="inp sm mono" type="text" spellcheck="false" placeholder="modifierSet">'
    + '<button id="btnFlagAdd" class="btn sm" type="button">＋ 插入</button>'
    + '</div>'
    + '<div class="hint">插入会把行 id 塞进这个种子的号段（段末 +1，被占就整段顺延）。'
    + '三个值手动填；预设组合还没做。patternId 是种子号，不可改。</div>'
    + flagLegendHtml();
}

function commitFlagField(inp) {
  if (!T || !T.pidInfo) return;
  const row = int(inp.dataset.row);
  const field = inp.dataset.ff;
  const cur = (T.pidInfo.flags || []).find(f => f.row === row);
  if (!cur) return;
  const v = int(inp.value);
  if (v === int(cur[field])) return;
  guard(inp, () => applyOp('flag_field', { pid: T.selPid, row, field, value: v }, `已改 flag 行 ${row} 的 ${field}`));
}

function addFlagRow() {
  if (!T || T.selPid == null) return;
  const ef = int(q('#faEf').value), mod = int(q('#faMod').value), ms = int(q('#faMs').value);
  guard(q('#btnFlagAdd'), () => planThenApply('flag_add',
    { pid: T.selPid, eventFlag: ef, modifier: mod, modifierSet: ms },
    `给种子 ${T.selPid} 插一行 flag (${ef}, ${mod}, ${ms})`, '确认插入'));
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
  syncSetBar();
  $('rEmpty').hidden = !!s;
  if (!s) {
    $('rEmpty').textContent = ok ? '在左栏点一个 set' : '先打开 bin';
    $('rTabs').hidden = true;
    $('rTabs').innerHTML = '';
    syncVSplitter();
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
  syncVSplitter();
}

/** 右栏内部那条上下分隔条：只在种子区出现时才显示 */
function syncVSplitter() {
  const sv = $('spV'), rs = $('rSeeds');
  if (sv && rs) sv.hidden = rs.hidden;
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
  else if (id === 'btnDelPid') { if (T.selPid != null) askDeletePid(T.selPid); }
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

function setTab(tab) {
  if (!tab) return;
  TAB = tab;
  PREVIEW = null;
  closeAllDrops();
  renderTabs();
  renderTabBody();
  $('rBody').scrollTop = 0;
  drawOverlay();
}

$('rTabs').addEventListener('click', ev => {
  if (ev.target.closest('#btnUnsel')) { selectPid(null); return; }
  const tab = ev.target.closest('.tab[data-tab]');
  if (!tab) return;
  setTab(tab.dataset.tab);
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

/** 按当前下拉 + 两个输入框的值写进去（点「应用」或回车时用）。 */
function applyNight(key) {
  if (!T || T.selPid == null) return;
  const bid = int(q(`[data-nboss="${key}"]`, $('rBody')).value);
  const mod = int(q(`[data-nmod="${key}"]`, $('rBody')).value);
  applyNightFields(key, bid, mod);
}

/** 直接给 bossId / modifier（从下拉里选完就生效，不用再点「应用」）。 */
function applyNightFields(key, bid, mod) {
  if (!T || T.selPid == null) return;
  const extra = key[0] === 'e';
  const n = int(key.slice(1));
  const pre = extra ? 'extraBoss' : 'boss';
  if (!bid) {
    if (!extra) { toast('bossId 不能为空', 'warn'); return; }
    // 额外 BOSS 留空 = 取消（-1 / 0）
    guard(null, () => applyOp('playarea', { pid: T.selPid, fields: { [pre + 'Id' + n]: -1, [pre + 'Modifier' + n]: 0 } },
      `已清${n} 夜额外 BOSS`));
    return;
  }
  const fields = {};
  fields[pre + 'Id' + n] = bid;
  fields[pre + 'Modifier' + n] = mod;
  const nm = (extra ? (n === 1 ? '夜1 额外' : '夜2 额外') : (n === 1 ? '夜1' : '夜2'));
  guard(null, () => applyOp('playarea', { pid: T.selPid, fields }, `已设 ${nm} → ${bossText(bid)}`));
}

$('rBody').addEventListener('click', ev => {
  const t = ev.target;
  const del = t.closest('[data-del]');
  if (del) { askDeleteSpot(T.selPid, int(del.dataset.del)); return; }
  const fdel = t.closest('[data-flagdel]');
  if (fdel) {
    // 单行 flag 直接删 + toast 给「撤销」；整批清空之类仍然走预演确认
    quickRemove('flag_remove', { pid: T.selPid, row: int(fdel.dataset.flagdel) }, ` flag 行 ${fdel.dataset.flagdel}`);
    return;
  }
  if (t.closest('#btnFlagAdd')) { addFlagRow(); return; }
  if (t.closest('#btnEvPick')) {
    EV_PICK_MODE = true;
    drawOverlay();
    toast('在地图上点一个点位（蓝色小圈）', 'ok');
    return;
  }
  if (t.closest('#btnEvPlan')) { evApplyPlan(); return; }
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
    const row = int(tr.dataset.row);
    SEL = { kind: 'spot', row };
    document.querySelectorAll('#rBody tr[data-row]').forEach(x => x.classList.toggle('on', x === tr));
    focusCircle(row);          // 地图放大着时，顺手把这个圈移到视野中央（没放大就只是重画）
    renderFoot();
  }
});

$('rBody').addEventListener('change', ev => {
  const t = ev.target;
  if (t.id === 'evSel') {
    EV_SEL = t.value; EV_NIGHT = null; EV_OFFICIAL = false; EV_PICK = null; renderTabBody(); return;
  }
  if (t.id === 'evNight') { EV_NIGHT = t.value; renderTabBody(); return; }
  if (t.id === 'evOfficial') { EV_OFFICIAL = !!t.checked; return; }
  if (t.dataset && t.dataset.nsel) {
    const key = t.dataset.nsel;
    const opt = t.selectedOptions[0];
    const bid = int(t.value);
    q(`[data-nboss="${key}"]`, $('rBody')).value = bid > 0 ? bid : '';
    q(`[data-nmod="${key}"]`, $('rBody')).value = (bid > 0 && opt && opt.dataset.mod != null) ? int(opt.dataset.mod) : '';
    // 选中一个真 BOSS（或「无额外 BOSS」）就直接生效，省掉再点一次「应用」
    if (bid > 0 || (opt && opt.dataset.none)) applyNightFields(key, bid > 0 ? bid : 0, bid > 0 ? int(opt.dataset.mod) : 0);
    return;
  }
  if (t.dataset && t.dataset.var) commitVar(t);
  if (t.dataset && t.dataset.ff) commitFlagField(t);
});

$('rBody').addEventListener('keydown', ev => {
  if (ev.key !== 'Enter') return;
  const t = ev.target;
  if (t.dataset && t.dataset.var) { commitVar(t); return; }
  if (t.dataset && t.dataset.ff) { commitFlagField(t); return; }
  if (t.dataset && t.dataset.nboss) applyNight(t.dataset.nboss);
  else if (t.dataset && t.dataset.nmod) applyNight(t.dataset.nmod);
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

/** 删地点：直接删，错了点 toast 里的「撤销」。整张地图 / 整个 pid 的删除仍然走预演确认。 */
function askDeleteSpot(pid, row) {
  if (pid == null || row == null || Number.isNaN(row)) return;
  const v = (((T && T.pidInfo) || {}).spotView || []).find(x => int(x.row) === row);
  const label = v ? (v.name || v.tileName || v.realName || ('tile ' + v.tile)) : ('row ' + row);
  quickRemove('spot_remove', { pid, row }, `「${label}」`);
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

/* ---------- 打开 bin：输入框有路径就直接开；空着弹应用内路径选择 ---------- */
async function openBin() {
  const inp = $('binPath');
  const path = inp.value.trim();
  if (!path) { openPicker(); return; }
  await guard($('btnOpen'), async () => {
    const r = await api('/api3/open', { path });
    if (!r || r.ok !== true) { inp.classList.add('bad'); toast((r && r.error) || '打开失败', 'err'); return; }
    inp.classList.remove('bad');
    adoptTree(r);
    toast('已打开（改动都在副本上，点保存才写 bin）', 'ok');
  });
}

/** 自动识别游戏里的 regulation.bin；找不到返回空串。 */
async function detectBinPath() {
  try {
    const r = await api('/api3/detect_bin');
    return (r && r.ok && r.path) ? r.path : '';
  } catch (e) {
    return '';
  }
}

/* 路径选择器：一个列表里同时列出子文件夹和 .bin 文件。
   单击选中，双击文件夹进入 / 双击 bin 直接打开。底部「打开」：
   - 选的是 bin    → 直接加载
   - 选的是文件夹 → 用里面的 regulation.bin，没有就报错 */
let PICKD = { path: '', parent: '', sel: null };

function joinPath(base, name) {
  const sep = /^[A-Za-z]:$/.test(base) || base.includes('\\') ? '\\' : '/';
  return base.replace(/[\\/]+$/, '') + sep + name;
}

function fmtSize(n) {
  n = Number(n) || 0;
  return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB'
    : n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B';
}

async function openPicker() {
  const auto = await detectBinPath();
  openModal({
    title: '选择 regulation.bin（选文件，或选它所在的文件夹）',
    body: '<div class="pickbar">'
      + '<button type="button" class="btn" id="pickUp" title="上一级">↑ 上级</button>'
      + '<input id="pickPath" class="inp mono" type="text" spellcheck="false" placeholder="路径">'
      + '<button type="button" class="btn" id="pickGo">转到</button>'
      + '</div><div class="pickroots" id="pickRoots"></div><div class="picklist" id="pickList"></div>',
    foot: [
      { label: '打开', cls: 'primary', id: 'pickOpen', disabled: true, onClick: () => pickerOpen() },
      { label: '取消', onClick: closeModal },
    ],
    wide: true,
  });
  $('pickGo').addEventListener('click', () => loadPicker($('pickPath').value.trim()));
  $('pickPath').addEventListener('keydown', ev => {
    if (ev.key !== 'Enter') return;
    ev.preventDefault();
    loadPicker($('pickPath').value.trim());
  });
  $('pickUp').addEventListener('click', () => { if (PICKD.parent) loadPicker(PICKD.parent); });
  const list = $('pickList');
  list.addEventListener('click', ev => {
    const row = ev.target.closest('.prow');
    if (row && row.dataset.path) selectRow(row);
  });
  list.addEventListener('dblclick', ev => {
    const row = ev.target.closest('.prow');
    if (!row) return;
    if (row.dataset.kind === 'bin') pickerOpen();
    else if (row.dataset.path) loadPicker(row.dataset.path);
  });
  await loadPicker(auto ? auto.replace(/[\\/][^\\/]+$/, '') : '');
}

function selectRow(row) {
  $('pickList').querySelectorAll('.prow.sel').forEach(x => x.classList.remove('sel'));
  row.classList.add('sel');
  PICKD.sel = { kind: row.dataset.kind, path: row.dataset.path };
  const ok = $('pickOpen');
  if (ok) ok.disabled = false;
}

async function loadPicker(p) {
  const list = $('pickList');
  const r = await api('/api3/browse?path=' + encodeURIComponent(p || ''));
  if (!r || r.ok !== true) { toast((r && r.error) || '读目录失败', 'err'); return; }
  PICKD = { path: r.path, parent: r.parent || '', sel: null };
  $('pickPath').value = r.path;
  const roots = $('pickRoots');
  roots.innerHTML = (r.roots || []).map(x =>
    `<button type="button" class="btn tiny" data-root="${esc(x)}">${esc(x.replace(/[\\/]+$/, ''))}</button>`).join('');
  roots.onclick = ev => {
    const b = ev.target.closest('button[data-root]');
    if (b) loadPicker(b.dataset.root);
  };
  const rows = [];
  if (r.parent) rows.push(`<div class="prow" data-kind="up" data-path="${esc(r.parent)}"><span class="ic">↑</span><span class="nm">上级目录</span></div>`);
  (r.dirs || []).forEach(d => rows.push(`<div class="prow" data-kind="dir" data-path="${esc(joinPath(r.path, d))}"><span class="ic">📁</span><span class="nm">${esc(d)}</span></div>`));
  (r.bins || []).forEach(([n, sz]) => rows.push(`<div class="prow" data-kind="bin" data-path="${esc(joinPath(r.path, n))}"><span class="ic">📄</span><span class="nm">${esc(n)}</span><span class="sz">${esc(fmtSize(sz))}</span></div>`));
  list.innerHTML = rows.length ? rows.join('') : '<div class="prow muted">（这个目录里没有子文件夹或 .bin）</div>';
  const ok = $('pickOpen');
  if (ok) ok.disabled = true;
  $('pickUp').disabled = !r.parent;
}

async function pickerOpen() {
  const sel = PICKD.sel;
  if (!sel) return;
  const r = await api('/api3/open', { path: sel.path });
  if (!r || r.ok !== true) { toast((r && r.error) || '打开失败', 'err'); return; }
  closeModal();
  $('binPath').value = sel.path;
  $('binPath').classList.remove('bad');
  adoptTree(r);
  toast('已打开（改动都在副本上，点保存才写 bin）', 'ok');
}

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
    page: (page === 'boss' || page === 'point') ? page : 'tile',
    q: '',
    modOf: {},
    points: [],
    groups: {},
    extraMap: {},
    pSel: null,
    pointTiles: [],
    pointLoaded: false,
    openGroups: new Set(),
    lastClick: null,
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
  await loadPoints();
  renderNames();
}

/** 点位页数据：全部 AttachPoint + 官方/额外/新建筑候选。 */
async function loadPoints() {
  if (!NM) return;
  if (!(T && T.ok)) { NM.pointLoaded = true; NM.points = []; return; }
  const r = await api('/api3/attachlist');
  if (!r || !r.ok) { NM.pointLoaded = true; NM.points = []; return; }
  NM.points = r.points || [];
  NM.groups = r.groups || {};
  NM.pointTiles = r.tiles || [];
  NM.extraMap = {};
  for (const p of NM.points) {
    const tiles = (p.extra || []).map(x => x.tile);
    if (tiles.length) NM.extraMap[p.id] = tiles;
  }
  NM.pointLoaded = true;
}

/** 点位表用：查这个 attach 属于哪个组（大空洞成套点），返回 {rep,name,members} 或 null。 */
function nmGrpOf(aid) {
  for (const k of Object.keys((NM && NM.groups) || {})) {
    const g = NM.groups[k];
    if ((g.members || []).includes(aid)) return Object.assign({ rep: Number(g.rep || k) }, g);
  }
  return null;
}

function renderNames() {
  const root = $('nmRoot');
  if (!root || !NM) return;
  const q = NM.q.trim().toLowerCase();
  const isTile = NM.page === 'tile';
  const isBoss = NM.page === 'boss';
  const isPoint = NM.page === 'point';
  const matchKeys = src => Object.keys(src).map(Number)
    .filter(k => !q || String(k).includes(q) || JSON.stringify(src[k]).toLowerCase().includes(q))
    .sort((a, b) => a - b);
  const src = isTile ? NM.tiles : NM.bosses;
  const total = isPoint ? (NM.points || []).length : Object.keys(src).length;
  const shown = isPoint
    ? (NM.points || []).filter(p => !q || String(p.id).includes(q)
      || String(p.name || '').toLowerCase().includes(q)).length
    : matchKeys(src).length;
  const info = (q ? `筛选出 ${shown} / ${total} 个` : `${total} 个`)
    + (isTile ? '建筑' : isBoss ? '夜晚 BOSS' : '点位');
  const bar = '<div class="nm-bar">'
    + `<button type="button" class="ptab${isTile ? ' on' : ''}" data-npage="tile">建筑</button>`
    + `<button type="button" class="ptab${isBoss ? ' on' : ''}" data-npage="boss">夜晚 BOSS</button>`
    + `<button type="button" class="ptab${isPoint ? ' on' : ''}" data-npage="point">点位</button>`
    + `<input id="nmQ" class="inp" type="text" spellcheck="false" placeholder="${isPoint ? '按 attach 编号或名字过滤' : '按 id 或名称过滤'}" value="${esc(NM.q)}">`
    + (isTile ? '<button type="button" class="btn sm" id="nmAddBtn">+ 添加新建筑</button>' : '')
    + (isPoint ? '<button type="button" class="btn sm" id="nmNewPoint">+ 新增点位</button>' : '')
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
  } else if (isBoss) {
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
  } else {
    // 点位页：全部 AttachPoint，官方候选只读，额外候选可增删（存 attach_tiles.json）
    const noBin = !(T && T.ok);
    const pc = NM.points || [];
    const visible = pc.filter(p => !q || String(p.id).includes(q)
      || String(p.name || '').toLowerCase().includes(q));
    const pointRow = p => {
      const sel = NM.pSel === p.id;
      const cal = p.isNew && !p.orig ? '<span class="badge new">新增</span>'
        : p.calibrated ? '<span class="badge cal">已校准</span>'
          : '<span class="muted" title="未校准：地图上按官方数据画">未校准</span>';
      const chip = x => `<span class="at-chip" title="${esc(x.name)}">${x.tile}</span>`;
      const off = (p.official || []).map(chip)
        .concat((p.new || []).map(x => `<span class="at-chip isnew" title="名称表里的新建筑：${esc(x.name)}">${x.tile}</span>`));
      const extra = NM.extraMap[p.id] || [];
      const ex = extra.map(t => {
        const nm = ((p.official || []).find(x => x.tile === t) || {}).name
          || ((p.new || []).find(x => x.tile === t) || {}).name || '';
        return `<span class="at-chip me">${t}${nm ? ' · ' + esc(nm) : ''}`
          + `<button type="button" class="at-x" data-atdel="${p.id}:${t}" title="移除">✕</button></span>`;
      }).join('');
      return `<tr data-atrow="${p.id}"${sel ? ' class="onsel"' : ''} title="双击 = 校准这个点位">`
        + `<td class="mono">${p.id}</td>`
        + `<td title="${esc(p.name || '')}">${esc(p.name || '—')}</td>`
        + `<td class="mono">${p.world ? p.world[0] + ',' + p.world[1] : '未定位'}</td>`
        + `<td>${cal}</td>`
        + `<td class="atlist">${off.join('') || '<span class="muted">—</span>'}</td>`
        + `<td class="atlist">${ex || '<span class="muted">—</span>'}`
        + ` <button type="button" class="iconbtn atadd" data-atadd="${p.id}" title="给这个点加额外候选建筑">＋</button></td>`
        + '</tr>';
    };
    const rows = [];
    const single = [];
    const grpMap = new Map();
    visible.forEach(p => {
      const g = q ? null : nmGrpOf(p.id);
      if (!g) { single.push(p); return; }
      const rep = g.rep;
      if (!grpMap.has(rep)) grpMap.set(rep, { name: g.name || ('组 ' + rep), points: [] });
      grpMap.get(rep).points.push(p);
    });
    single.sort((a, b) => a.id - b.id).forEach(p => rows.push(pointRow(p)));
    [...grpMap.entries()].sort((a, b) => a[0] - b[0]).forEach(([rep, g]) => {
      const open = NM.openGroups.has(rep);
      const calN = g.points.filter(x => x.calibrated).length;
      rows.push(`<tr class="grprow"><td class="mono">${rep}</td>`
        + `<td colspan="2">组:${esc(g.name)} · ${g.points.length} 个点位</td>`
        + `<td>${calN}/${g.points.length} 校准</td>`
        + `<td colspan="2"><button type="button" class="btn sm" data-grp="${rep}">${open ? '收起' : '展开'}</button>`
        + ' <span class="muted">组点成套：换套在地图上双击精改</span></td></tr>');
      if (open) g.points.forEach(p => rows.push(pointRow(p)));
    });
    html = (noBin
      ? '<div class="nm-warn">未打开 bin：点位列表需要打开 regulation.bin 后才能显示。</div>'
      : '<div class="nm-warn info">点位 = 游戏里的建筑位。官方候选来自官方种子实际用过的建筑（只读）；'
        + '「额外」是你手加的，精改地图换建筑时一并可选。保存后写 src/data/attach_tiles.json。</div>')
      + '<div class="nm-att-add" id="nmAttAdd" hidden><span>加到 <b id="nmAttAid">—</b>：</span>'
      + '<input id="nmAttTile" class="inp" type="number" list="nmAttTiles" placeholder="tile id（输入可筛选）" spellcheck="false">'
      + '<datalist id="nmAttTiles">' + (NM.pointTiles || []).map(t => (
        `<option value="${t.tile}">${esc(t.name || '')}</option>`)).join('') + '</datalist>'
      + '<button type="button" class="btn primary sm" id="nmAttOk">添加</button>'
      + '<button type="button" class="btn sm" id="nmAttX">取消</button></div>'
      + '<div class="nm-att-add" id="nmPointAdd" hidden><span>新增点位：</span>'
      + '<input id="nmPointId" class="inp" type="number" placeholder="attach 编号（任意，别和现有重复）" style="flex:0 0 230px" spellcheck="false">'
      + '<input id="nmPointName" class="inp" type="text" placeholder="名字（可选）" style="flex:1 1 160px" spellcheck="false">'
      + '<button type="button" class="btn primary sm" id="nmPointOk">创建并校准</button>'
      + '<button type="button" class="btn sm" id="nmPointX">取消</button></div>'
      + '<div class="tblwrap" style="max-height:54vh"><table class="tbl nm pt">'
      + '<colgroup><col style="width:70px"><col style="width:200px"><col style="width:120px">'
      + '<col style="width:86px"><col><col></colgroup>'
      + '<thead><tr><th>attach</th><th>名字</th><th>坐标</th><th>校准</th>'
      + '<th>官方候选</th><th>额外候选</th></tr></thead>'
      + '<tbody>' + (rows || '<tr><td colspan="6" class="muted">没有匹配项</td></tr>') + '</tbody></table></div>';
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

/* ---------- 点位表：额外候选 ---------- */
function nmAttCommit() {
  if (!NM) return;
  const aidEl = $('nmAttAid');
  const tileEl = $('nmAttTile');
  const aid = int(aidEl ? aidEl.textContent : 0);
  const tile = int(tileEl ? tileEl.value : 0);
  if (!aid || !tile) { toast('请填写 tile id', 'warn'); return; }
  if (!(NM.pointTiles || []).some(x => int(x.tile) === tile)) {
    toast('param 里没有这个 tile，先确认 id', 'err');
    return;
  }
  const p = (NM.points || []).find(x => int(x.id) === aid);
  if (p && ((p.official || []).some(x => int(x.tile) === tile)
    || (p.new || []).some(x => int(x.tile) === tile))) {
    toast('这个建筑已经是官方候选了，不用再加', 'warn');
    return;
  }
  const arr = (NM.extraMap[aid] || []).filter(x => String(x) !== String(tile));
  arr.push(tile);
  NM.extraMap[aid] = arr;
  if ($('nmAttAdd')) $('nmAttAdd').hidden = true;
  renderNames();
  toast('已加入额外候选（点「保存」后生效）', 'ok');
}

/** 新增一个 attach 点位：先按地图中心创建，然后打开校准窗口让用户点位置。 */
async function nmPointCommit() {
  if (!NM) return;
  const idEl = $('nmPointId');
  const id = int(idEl ? idEl.value : 0);
  if (!id) { toast('请填 attach 编号', 'warn'); return; }
  if ((NM.points || []).some(x => int(x.id) === id)) {
    toast('这个编号已经在点位表里了，双击那一行校准即可', 'warn');
    return;
  }
  const name = ($('nmPointName') && $('nmPointName').value.trim()) || '';
  const world = [T.map.ox + MAP_SIZE / 2, T.map.oz - MAP_SIZE / 2];
  const r = await api('/api3/attach_calib', { id, world, name });
  if (!r || !r.ok) { toast((r && r.error) || '新增点位失败', 'err'); return; }
  if (r.tree) T = r.tree;
  await loadPoints();
  if ($('nmPointAdd')) $('nmPointAdd').hidden = true;
  renderNames();
  toast(`已创建点位 ${id}，点一下地图定位`, 'ok');
  openCalib(id);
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
  // 点位「额外候选」与名称表一起保存（attach_tiles.json，只在有改动时有意义）
  const at = await api('/api3/attach_tiles', { extra: NM.extraMap || {} });
  if (!at || !at.ok) { toast((at && at.error) || '保存点位额外候选失败', 'err'); return; }
  toast(`已保存，共 ${r.count} 条` + (r.bossCount != null ? `（夜晚 BOSS ${r.bossCount} 条）` : ''), 'ok');
  closeModal();
  const t = await api('/api3/tree');       // 名称缓存已清，刷新后新名字立刻生效
  if (t && t.ok) { T = t; renderAll(); }
}

/* ============================================================
   点位校准弹窗（双击点位表里的行）
   ============================================================ */
let CALIB = null;

async function openCalib(aid) {
  if ($('calibLayer')) return;           // 已经打开校准层，避免重复叠加
  const p = ((NM && NM.points) || []).find(x => x.id === aid);
  if (!p) return;
  CALIB = {
    aid,
    p,
    world: [p.world[0], p.world[1]],
    orig: p.orig ? [p.orig[0], p.orig[1]] : null,
    // 校准底图：干净底图（不带图标），默认当前 set 的地形
    terrain: (T && T.terrain) || 'limveld',
    img: null,
    obs: null,
  };
  const defTerr = CALIB.terrain;
  const layer = document.createElement('div');
  layer.className = 'calib-layer';
  layer.id = 'calibLayer';
  layer.innerHTML = '<div class="calib-win">'
    + '<div class="calib-head"><b>校准点位 ' + aid
    + (p.name ? ' · ' + esc(p.name) : '') + '</b>'
    + '<span class="muted">点击地图设定位置 · 正方形 1:1 显示</span>'
    + '<span class="grow"></span>'
    + '<label class="calib-terr">底图'
    + '<select class="sel" id="calibTerr">'
    + ((T && T.maps) || []).map(m => '<option value="' + esc(m.id) + '"'
        + (m.id === defTerr ? ' selected' : '') + '>' + esc(m.name) + '</option>').join('')
    + '</select></label>'
    + '<button type="button" class="iconbtn" data-calib="cancel" title="关闭">✕</button></div>'
    + '<div class="nm-warn info">灰点 = 官方推算位置（参考），金色点 = 校准位置。'
    + '点地图一下 = 设新位置；保存后精改地图和圈都用新坐标。</div>'
    + '<div class="calib-map" id="calibBox"><canvas id="calibCv"></canvas></div>'
    + '<div class="calib-foot" id="calibFoot"></div>'
    + '<div class="calib-btns">'
    + '<button type="button" class="btn" data-calib="reset">还原官方</button>'
    + '<span class="grow"></span>'
    + '<button type="button" class="btn" data-calib="cancel">取消</button>'
    + '<button type="button" class="btn primary" data-calib="save">保存</button>'
    + '</div></div>';
  document.body.appendChild(layer);
  layer.addEventListener('click', ev => {
    const b = ev.target.closest('[data-calib]');
    if (!b) return;
    if (b.dataset.calib === 'reset') calibReset();
    else if (b.dataset.calib === 'cancel') closeCalib();
    else calibSave(b);
  });
  calibSetup();
}

function closeCalib() {
  if (CALIB && CALIB.obs) { try { CALIB.obs.disconnect(); } catch (e) { /* noop */ } }
  CALIB = null;
  const layer = $('calibLayer');
  if (layer) layer.remove();
}

function calibSetup() {
  const cv = $('calibCv');
  if (!cv || !CALIB) return;
  const box = $('calibBox');
  /* 正方形 1:1 + DPR 放大：地图是 1536×1536，显示用 same 边长，点世界再除 scale 保证精度
     （之前按 0.72 比例拉伸 + CSS 100% 拉伸，会变形、发糊，且点击换算对不上） */
  const layout = () => {
    const side = Math.max(320, Math.min(box.clientWidth || 760, box.clientHeight || 560) - 2);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.style.width = side + 'px';
    cv.style.height = side + 'px';
    cv.width = Math.round(side * dpr);
    cv.height = Math.round(side * dpr);
    calibDraw();
  };
  layout();
  requestAnimationFrame(layout);
  if (window.ResizeObserver) {
    try {
      CALIB.obs = new ResizeObserver(layout);
      CALIB.obs.observe(box);
    } catch (e) { /* noop */ }
  }
  const sel = $('calibTerr');
  if (sel) sel.addEventListener('change', () => { CALIB.terrain = sel.value; calibLoadBase(); });
  calibLoadBase();
  cv.addEventListener('click', ev => {
    const r = cv.getBoundingClientRect();
    const x = (ev.clientX - r.left) * (cv.width / r.width);
    const y = (ev.clientY - r.top) * (cv.height / r.height);
    const scale = cv.width / MAP_SIZE;
    CALIB.world = [
      Math.round((T.map.ox + x / scale) * 10) / 10,
      Math.round((T.map.oz - y / scale) * 10) / 10,
    ];
    calibDraw();
  });
}

/** 加载校准用干净底图（不带建筑图标）；切换地形时重新加载 */
function calibLoadBase() {
  if (!CALIB) return;
  const im = new Image();
  im.onload = () => { if (CALIB) { CALIB.img = im; calibDraw(); } };
  im.onerror = () => { if (CALIB) { CALIB.img = null; calibDraw(); } };
  im.src = '/api3/basemap?terrain=' + encodeURIComponent(CALIB.terrain);
}

function calibDraw() {
  const cv = $('calibCv');
  if (!cv || !CALIB || !cv.width) return;
  const c = cv.getContext('2d');
  const scale = cv.width / MAP_SIZE;   // 内部像素 / 世界单位
  const k = scale;                     // 点/线宽按比例放大，DPR 2 时依然清晰
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, cv.width, cv.height);
  c.fillStyle = '#0f1114';
  c.fillRect(0, 0, cv.width, cv.height);
  if (CALIB.img) {
    c.setTransform(scale, 0, 0, scale, 0, 0);
    c.drawImage(CALIB.img, 0, 0, MAP_SIZE, MAP_SIZE);
    c.setTransform(1, 0, 0, 1, 0, 0);
  } else {
    c.fillStyle = 'rgba(138,148,163,.85)';
    c.font = '13px "Microsoft YaHei",sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText('底图加载中…', cv.width / 2, cv.height / 2);
    c.textAlign = 'start';
    c.textBaseline = 'alphabetic';
  }
  const toPx = w => [(w[0] - T.map.ox) * scale, (T.map.oz - w[1]) * scale];
  if (CALIB.orig) {
    const [ox, oy] = toPx(CALIB.orig);
    const [gx0, gy0] = toPx(CALIB.world);
    c.strokeStyle = 'rgba(200,205,212,.55)';
    c.lineWidth = Math.max(1, 1.2 * k);
    c.setLineDash([4 * k, 4 * k]);
    c.beginPath(); c.moveTo(ox, oy); c.lineTo(gx0, gy0); c.stroke();
    c.setLineDash([]);
    c.strokeStyle = 'rgba(226,231,238,.95)';
    c.lineWidth = Math.max(1, 1.5 * k);
    c.beginPath(); c.arc(ox, oy, 10 * k, 0, Math.PI * 2); c.stroke();
    c.fillStyle = 'rgba(226,231,238,.95)';
    c.beginPath(); c.arc(ox, oy, 4 * k, 0, Math.PI * 2); c.fill();
    c.font = 'bold ' + Math.max(11, 11 * k) + 'px sans-serif';
    c.fillText('官方', ox + 14 * k, oy + 4 * k);
  }
  const [x, y] = toPx(CALIB.world);
  c.strokeStyle = '#d8b45a';
  c.fillStyle = 'rgba(216,180,90,.3)';
  c.lineWidth = Math.max(1.5, 2 * k);
  c.beginPath(); c.arc(x, y, 14 * k, 0, Math.PI * 2); c.fill(); c.stroke();
  c.fillStyle = '#d8b45a';
  c.beginPath(); c.arc(x, y, 3.5 * k, 0, Math.PI * 2); c.fill();
  const foot = $('calibFoot');
  if (foot) {
    const p = CALIB.p;
    foot.innerHTML = `<span class="mono">attach ${CALIB.aid}</span>`
      + (p.calibrated ? '<span class="badge cal">已校准</span>' : '<span class="muted">未校准</span>')
      + ` <span class="mono">world ${CALIB.world[0]}, ${CALIB.world[1]}</span>`
      + (CALIB.orig ? ` <span class="muted">官方 ${CALIB.orig[0]}, ${CALIB.orig[1]}</span>` : '');
  }
}

async function calibSave(el) {
  if (!CALIB) return;
  const aid = CALIB.aid;
  const r = await api('/api3/attach_calib', { id: aid, world: CALIB.world });
  if (!r || !r.ok) { toast((r && r.error) || '保存校准失败', 'err'); return; }
  if (r.tree) T = r.tree;
  await loadPoints();
  closeCalib();
  renderNames();
  renderAll();
  toast(`点位 ${aid} 已校准，圈位已更新`, 'ok');
}

async function calibReset() {
  if (!CALIB) return;
  const aid = CALIB.aid;
  const r = await api('/api3/attach_calib', { id: aid, reset: true });
  if (!r || !r.ok) { toast((r && r.error) || '还原失败', 'err'); return; }
  if (r.tree) T = r.tree;
  await loadPoints();
  closeCalib();
  renderNames();
  renderAll();
  toast(`点位 ${aid} 已还原官方位置`, 'ok');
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
    const grp = t.closest('[data-grp]');
    if (grp) {
      const rep = int(grp.dataset.grp);
      if (NM.openGroups.has(rep)) NM.openGroups.delete(rep); else NM.openGroups.add(rep);
      renderNames();
      return;
    }
    if (t.closest('#nmNewPoint')) {
      if ($('nmPointAdd')) $('nmPointAdd').hidden = false;
      if ($('nmPointId')) {
        $('nmPointId').value = '';
        try { $('nmPointId').focus(); } catch (e) { /* noop */ }
      }
      return;
    }
    if (t.closest('#nmPointX')) { if ($('nmPointAdd')) $('nmPointAdd').hidden = true; return; }
    if (t.closest('#nmPointOk')) { nmPointCommit(); return; }
    const padd = t.closest('[data-atadd]');
    if (padd) {
      const id = int(padd.dataset.atadd);
      if ($('nmAttAid')) $('nmAttAid').textContent = String(id);
      if ($('nmAttTile')) $('nmAttTile').value = '';
      if ($('nmAttAdd')) $('nmAttAdd').hidden = false;
      if ($('nmAttTile')) { try { $('nmAttTile').focus(); } catch (e) { /* noop */ } }
      return;
    }
    const pdel = t.closest('[data-atdel]');
    if (pdel) {
      const parts = String(pdel.dataset.atdel).split(':');
      const arr = (NM.extraMap[parts[0]] || []).filter(x => String(x) !== parts[1]);
      if (arr.length) NM.extraMap[parts[0]] = arr; else delete NM.extraMap[parts[0]];
      renderNames();
      toast('已移除额外候选（点「保存」后生效）', 'ok');
      return;
    }
    if (t.closest('#nmAttOk')) { nmAttCommit(); return; }
    if (t.closest('#nmAttX')) { if ($('nmAttAdd')) $('nmAttAdd').hidden = true; return; }
    const prow = t.closest('[data-atrow]');
    if (prow) {
      const id = int(prow.dataset.atrow);
      const now = Date.now();
      // 点击不重建表格（重建会打断原生双击、重置滚动），双击在这里手动识别
      if (NM.lastClick && NM.lastClick.id === id && now - NM.lastClick.t < 450) {
        NM.lastClick = null;
        openCalib(id);
        return;
      }
      NM.lastClick = { id, t: now };
      NM.pSel = id;
      document.querySelectorAll('#nmRoot [data-atrow]').forEach(tr => {
        tr.classList.toggle('onsel', int(tr.dataset.atrow) === id);
      });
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

$('modalBody').addEventListener('dblclick', ev => {
  const row = ev.target.closest('[data-atrow]');
  if (!row || !NM) return;
  openCalib(int(row.dataset.atrow));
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
/* ---------- 键盘 ---------- */
const TAB_ORDER = ['spots', 'area', 'night', 'flags'];

function isTyping(el) {
  if (!el || !el.tagName) return false;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag !== 'INPUT') return !!el.isContentEditable;
  return !['checkbox', 'radio', 'button', 'range'].includes(el.type);
}

/** ↑↓ 在种子列表里换 pid（按当前筛选后的顺序） */
function stepSeed(dir) {
  const s = curSet();
  if (!s || !T || !T.ok || T.selPid == null) return;
  const f = PID_FILTER.trim();
  const rows = f ? s.patterns.filter(p => String(p.pid).includes(f)) : s.patterns;
  const i = rows.findIndex(p => p.pid === T.selPid);
  const nx = i < 0 ? rows[0] : rows[i + dir];
  if (!nx) return;
  selectPid(nx.pid);
}

document.addEventListener('keydown', ev => {
  const modalOpen = !$('modalMask').hidden;

  if (ev.key === 'Escape') {
    if ($('calibLayer')) { closeCalib(); return; }
    if (modalOpen) { closeModal(); return; }
    if (PICK) { closePicker(); return; }
    if (EV_PICK_MODE) {
      EV_PICK_MODE = false; drawOverlay(); renderTabBody();
      toast('已取消点选', 'ok');
      return;
    }
    closeAllDrops();
    return;
  }

  // 弹窗开着：只处理「回车 = 主按钮」，其它全局快捷键一律不抢
  if (modalOpen) {
    if (ev.key === 'Enter' && !ev.isComposing && !ev.ctrlKey && !ev.altKey && !ev.shiftKey) {
      const t = ev.target;
      if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'BUTTON' || t.tagName === 'SELECT'
        || (t.tagName === 'INPUT' && t.type === 'checkbox'))) return;
      const b = q('#modalFoot button.primary:not(:disabled), #modalFoot button.danger:not(:disabled)');
      if (b) { ev.preventDefault(); b.click(); }
    }
    return;
  }

  const ctrl = ev.ctrlKey || ev.metaKey;
  if (ctrl && !ev.altKey && (ev.key === 's' || ev.key === 'S')) {
    ev.preventDefault();
    if (T && T.ok) $('btnSave').click();
    return;
  }
  if (ctrl && !ev.altKey && !ev.shiftKey && (ev.key === 'z' || ev.key === 'Z')) { ev.preventDefault(); undo(); return; }
  if (ctrl || ev.altKey) return;
  if (isTyping(ev.target)) return;

  if (ev.key === '/') { ev.preventDefault(); const f = $('pidFilter'); if (f) f.focus(); return; }
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
    if (!T || !T.ok || T.selPid == null) return;
    ev.preventDefault();
    stepSeed(ev.key === 'ArrowDown' ? 1 : -1);
    return;
  }
  if (ev.key >= '1' && ev.key <= '4' && ev.key.length === 1) {
    if (!T || !T.ok || T.selPid == null) return;
    setTab(TAB_ORDER[int(ev.key) - 1]);
    return;
  }
  if (ev.key === 'Delete' || ev.key === 'Backspace') {
    if (!T || !T.ok || T.selPid == null || !SEL || SEL.kind !== 'spot') return;
    ev.preventDefault();
    askDeleteSpot(T.selPid, SEL.row);   // 直接删，toast 里有「撤销」
  }
});

/* ---------- 地图缩放条 ---------- */
['zmIn', 'zmOut', 'zmReset'].forEach(id => {
  const el = $(id);
  if (!el) return;
  el.addEventListener('click', () => {
    if (id === 'zmIn') zoomBy(1.25);
    else if (id === 'zmOut') zoomBy(0.8);
    else resetView();
  });
});

/* ---------- 侧栏布局：可拖宽 / 可折叠（宽度与折叠状态记在 localStorage） ---------- */
const LAYOUT_KEY = 'nr.layout.v1';
const LAYOUT_DEF = { left: 300, right: 360, leftMin: 200, leftMax: 560, rightMin: 340, rightMax: 680, mapMin: 320, seedsMin: 60, seedsMax: 560, bodyMin: 150 };
const LAYOUT = { left: LAYOUT_DEF.left, right: LAYOUT_DEF.right, lcol: false, rcol: false, seedsH: null, scol: false, setcol: false };
try {
  const s = JSON.parse(localStorage.getItem(LAYOUT_KEY) || 'null');
  if (s && typeof s === 'object') {
    LAYOUT.left = clamp(int(s.left) || LAYOUT_DEF.left, LAYOUT_DEF.leftMin, LAYOUT_DEF.leftMax);
    LAYOUT.right = clamp(int(s.right) || LAYOUT_DEF.right, LAYOUT_DEF.rightMin, LAYOUT_DEF.rightMax);
    LAYOUT.lcol = !!s.lcol; LAYOUT.rcol = !!s.rcol;
    // 种子列表高度：老版本存的布局里没有这一项，按「自动」处理
    LAYOUT.seedsH = s.seedsH == null ? null : clamp(int(s.seedsH), LAYOUT_DEF.seedsMin, LAYOUT_DEF.seedsMax);
    LAYOUT.scol = !!s.scol;
    LAYOUT.setcol = !!s.setcol;
  }
} catch (e) { /* 本地存储读不了就用默认宽度 */ }

function saveLayout() {
  try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(LAYOUT)); } catch (e) { /* 写不了就算了 */ }
}

/** 拖动时一帧最多重排一次地图 */
let FIT_PENDING = false;
function fitSoon() {
  if (FIT_PENDING) return;
  FIT_PENDING = true;
  requestAnimationFrame(() => { FIT_PENDING = false; fit(); });
}

function applyLayout() {
  const l = $('left'), r = $('right');
  if (!l || !r) return;
  l.hidden = LAYOUT.lcol; r.hidden = LAYOUT.rcol;
  l.style.width = LAYOUT.left + 'px';
  r.style.width = LAYOUT.right + 'px';
  $('spL').classList.toggle('collapsed', LAYOUT.lcol);
  $('spR').classList.toggle('collapsed', LAYOUT.rcol);
  const bl = $('spLBtn'), br = $('spRBtn');
  bl.textContent = LAYOUT.lcol ? '›' : '‹';
  br.textContent = LAYOUT.rcol ? '‹' : '›';
  bl.title = LAYOUT.lcol ? '展开左栏' : '折叠左栏（地图更大）';
  br.title = LAYOUT.rcol ? '展开右栏' : '折叠右栏（地图更大）';
  // 右栏内部：种子列表高度与折叠
  const rs = $('rSeeds'), sl = $('seedList'), sv = $('spV');
  if (rs && sl && sv) {
    rs.classList.toggle('is-col', LAYOUT.scol);
    if (LAYOUT.seedsH != null) {
      sl.style.height = LAYOUT.seedsH + 'px';
      sl.style.minHeight = LAYOUT_DEF.seedsMin + 'px';
      sl.style.maxHeight = 'none';
    } else {
      sl.style.height = ''; sl.style.minHeight = ''; sl.style.maxHeight = '';
    }
    sv.classList.toggle('collapsed', LAYOUT.scol);
    const bv = $('spVBtn');
    bv.textContent = LAYOUT.scol ? '▴' : '▾';
    bv.title = LAYOUT.scol ? '展开种子列表' : '折叠种子列表（下面的表格更大）';
    sv.hidden = rs.hidden;
  }
  syncSetBar();
  fitSoon();
}

function bindSplitter(spId, btnId, side) {
  const sp = $(spId), btn = $(btnId);
  if (!sp || !btn) return;
  const isL = side === 'left';
  const colKey = isL ? 'lcol' : 'rcol';
  const def = isL ? LAYOUT_DEF.left : LAYOUT_DEF.right;
  const min = isL ? LAYOUT_DEF.leftMin : LAYOUT_DEF.rightMin;
  const max = isL ? LAYOUT_DEF.leftMax : LAYOUT_DEF.rightMax;
  let drag = null;
  sp.addEventListener('pointerdown', ev => {
    if (ev.button !== 0 || ev.target.closest('.spbtn')) return;
    drag = { x0: ev.clientX, w0: LAYOUT[side], moved: false, id: ev.pointerId };
    try { sp.setPointerCapture(ev.pointerId); } catch (e) { /* 抓不住也照样能拖 */ }
    sp.classList.add('drag');
    document.body.style.cursor = 'col-resize';
    ev.preventDefault();
  });
  sp.addEventListener('pointermove', ev => {
    if (!drag) return;
    const dx = ev.clientX - drag.x0;
    if (!drag.moved && Math.abs(dx) < 3) return;      // 没动就不算拖，避免误触
    drag.moved = true;
    const mw = $('main').getBoundingClientRect().width;
    const other = isL ? (LAYOUT.rcol ? 0 : LAYOUT.right) : (LAYOUT.lcol ? 0 : LAYOUT.left);
    // 给地图留至少 mapMin 像素：两侧再宽也不能把地图挤没（分隔条各 5px）
    const cap = Math.max(min, Math.min(max, Math.floor(mw - other - LAYOUT_DEF.mapMin - 10)));
    const w = clamp(isL ? drag.w0 + dx : drag.w0 - dx, min, cap);
    if (w === LAYOUT[side]) return;
    LAYOUT[side] = w;
    applyLayout();
  });
  const end = ev => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    sp.classList.remove('drag');
    document.body.style.cursor = '';
    try { sp.releasePointerCapture(ev.pointerId); } catch (e) { /* 已经松手了 */ }
    if (moved) saveLayout();
  };
  sp.addEventListener('pointerup', end);
  sp.addEventListener('pointercancel', end);
  sp.addEventListener('dblclick', ev => {
    if (ev.target.closest('.spbtn')) return;
    LAYOUT[side] = def; LAYOUT[colKey] = false;
    applyLayout(); saveLayout();
  });
  btn.addEventListener('click', ev => {
    ev.stopPropagation();
    LAYOUT[colKey] = !LAYOUT[colKey];
    applyLayout(); saveLayout();
  });
}
bindSplitter('spL', 'spLBtn', 'left');
bindSplitter('spR', 'spRBtn', 'right');

/** 右栏内部：拖动改种子列表高度 · 双击复位 · 箭头折叠种子区 */
function bindVSplitter() {
  const sp = $('spV'), btn = $('spVBtn');
  if (!sp || !btn) return;
  let drag = null;
  sp.addEventListener('pointerdown', ev => {
    if (ev.button !== 0 || ev.target.closest('.spbtn')) return;
    const sl = $('seedList');
    drag = { y0: ev.clientY, h0: sl ? sl.offsetHeight : 0, moved: false };
    try { sp.setPointerCapture(ev.pointerId); } catch (e) { /* 抓不住也照样能拖 */ }
    sp.classList.add('drag');
    document.body.style.cursor = 'row-resize';
    ev.preventDefault();
  });
  sp.addEventListener('pointermove', ev => {
    if (!drag) return;
    const dy = ev.clientY - drag.y0;
    if (!drag.moved && Math.abs(dy) < 3) return;      // 没动就不算拖，避免误触
    drag.moved = true;
    const right = $('right'), rs = $('rSeeds'), sl = $('seedList');
    const head = rs.querySelector('.sec-h');
    // 右栏里除种子列表外始终占位的东西：set 折叠条、set 头、种子区表头与按钮、分隔条、页签栏
    const fixed = $('setBar').offsetHeight + $('rSet').offsetHeight + (head ? head.offsetHeight : 0)
      + $('setActions').offsetHeight + sp.offsetHeight + $('rTabs').offsetHeight;
    // 给下面的表格留至少 bodyMin 像素：种子列表再高也不能把表格挤没
    const cap = Math.max(LAYOUT_DEF.seedsMin, Math.min(LAYOUT_DEF.seedsMax,
      Math.floor(right.clientHeight - fixed - LAYOUT_DEF.bodyMin - 8)));
    const h = clamp(Math.round(drag.h0 + dy), LAYOUT_DEF.seedsMin, cap);
    if (h === LAYOUT.seedsH && !LAYOUT.scol) return;
    LAYOUT.scol = false;      // 折叠着拖：顺手展开
    LAYOUT.seedsH = h;
    applyLayout();
  });
  const end = ev => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    sp.classList.remove('drag');
    document.body.style.cursor = '';
    try { sp.releasePointerCapture(ev.pointerId); } catch (e) { /* 已经松手了 */ }
    if (moved) saveLayout();
  };
  sp.addEventListener('pointerup', end);
  sp.addEventListener('pointercancel', end);
  sp.addEventListener('dblclick', ev => {
    if (ev.target.closest('.spbtn')) return;
    LAYOUT.seedsH = null; LAYOUT.scol = false;
    applyLayout(); saveLayout();
  });
  btn.addEventListener('click', ev => {
    ev.stopPropagation();
    LAYOUT.scol = !LAYOUT.scol;
    applyLayout(); saveLayout();
  });
}
bindVSplitter();
$('setBar').addEventListener('click', () => {
  LAYOUT.setcol = !LAYOUT.setcol;
  applyLayout(); saveLayout();
});
applyLayout();

window.addEventListener('resize', () => { fit(); syncPickerBottom(); });

/* ---------- 版本号（来源：app/version.py → GET /api3/version） ---------- */
let VER = '';
async function initVersion() {
  const r = await api('/api3/version');
  const tag = $('verTag');
  if (!tag) return;
  if (r && r.ok && r.version) {
    VER = r.version;
    tag.textContent = 'v' + r.version;
    document.title = (r.name || 'NR 地图种子编辑器') + ' v' + r.version;
  }
}
$('verTag').addEventListener('click', () => {
  openModal({
    title: '版本',
    body: '<p style="margin:4px 0 10px">版本 <b class="mono">v' + esc(VER || '?') + '</b></p>'
      + '<p class="muted" style="margin:0">自动更新：后续版本接入，这一版只显示当前版本号。</p>',
    foot: [{ label: '知道了', onClick: closeModal }],
  });
});

(async function boot() {
  fit();
  await initVersion();
  const t = await api('/api3/tree');
  if (t && t.ok) T = t;
  renderAll();
  const qs = new URLSearchParams(location.search);
  if (qs.get('names')) openNames(qs.get('names') === 'boss' ? 'boss' : 'tile');
  if (qs.get('random')) openRandomTable();
})();
