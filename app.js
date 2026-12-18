/* ============================================================
   CM Centro de Estética — Calculadora de Presupuestos
   App dirigida por datos: todo sale de la hoja precios_app.
   ============================================================ */
'use strict';

const SHEET_ID = window.CM_FALLBACK.sheetId;
const SHEET_URL = 'https://docs.google.com/spreadsheets/d/' + SHEET_ID;
/* gid estable de cada pestaña (no cambia si renombrás las pestañas) */
const SHEET_GIDS = { precios: '0', configuracion: '1069254731' };

/* ---------------- Utils ---------------- */
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();

function num(v) {
  if (typeof v === 'number') return v;
  let s = String(v == null ? '' : v).replace(/[^\d.,-]/g, '');
  if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');       // 15.000 → 15000
  else if (/^-?\d{1,3}(,\d{3})+$/.test(s)) s = s.replace(/,/g, '');     // 15,000 → 15000
  else if ((s.match(/,/g) || []).length === 1 && (s.match(/\./g) || []).length <= 1) s = s.replace(',', '.');
  const n = parseFloat(s);
  return isNaN(n) ? 0 : n;
}

function fmt(n) {
  const moneda = (catalog.config.MONEDA || '$').trim();
  return moneda + new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 }).format(Math.round(n));
}

function retiroLabel(qty, maxU) {
  return qty >= maxU ? `full (${maxU} uñas)` : `${qty} uñas`;
}

function parseCSV(text) {
  const rows = []; let row = [], cur = '', q = false;
  text = String(text).replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += ch;
    } else {
      if (ch === '"') q = true;
      else if (ch === ',') { row.push(cur); cur = ''; }
      else if (ch === '\n') { row.push(cur); cur = ''; rows.push(row); row = []; }
      else if (ch === '\r') { /* skip */ }
      else cur += ch;
    }
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows.filter(r => r.some(c => String(c).trim() !== ''));
}

/* ---------------- Estado / datos ---------------- */
let catalog = { items: [], byCat: {}, config: {}, ts: 0, source: 'init' };

const state = {
  tab: 'MANOS',
  tecnica: { MANOS: null, PIES: null },
  retiro: null,
  retiroQty: 10,
  retiroGrupo: 'SERVICE',
  extras: { MANOS: { DISENO: {}, DECORACION: {}, RECONSTRUCCION: {} }, PIES: { DISENO: {}, DECORACION: {}, RECONSTRUCCION: {} } },
  extrasZona: 'MANOS',
  pago: 'efectivo',
  panelOpen: false
};

const SECTIONS = [
  { id: 'tecnicas', cats: ['TECNICA'], title: 'TÉCNICAS', emoji: '💅', mode: 'single' },
  { id: 'retiro', cats: ['RETIRO_SERVICE', 'RETIRO_NEWSET'], title: 'RETIRO', emoji: '🗑️', mode: 'retiro' },
  { id: 'disenos', cats: ['DISENO'], title: 'DISEÑOS', emoji: '🎨', mode: 'multi' },
  { id: 'decoraciones', cats: ['DECORACION'], title: 'DECORACIONES', emoji: '✨', mode: 'multi' },
  { id: 'reconstrucciones', cats: ['RECONSTRUCCION'], title: 'RECONSTRUCCIONES', emoji: '🛠️', mode: 'multi' }
];
const CAT_EMOJI = { TECNICA: '💅', RETIRO_SERVICE: '🗑️', RETIRO_NEWSET: '🧺', DISENO: '🎨', DECORACION: '✨', RECONSTRUCCION: '🛠️' };

function itemKey(it) { return it.cat + '|' + it.srv + '|' + it.nombre; }

/* Extras por zona: en COMBO se edita la zona elegida con el interruptor del sheet */
const CATS_EXTRA = ['DISENO', 'DECORACION', 'RECONSTRUCCION'];
function zonaExtras() {
  if (state.tab === 'COMBO') return state.extrasZona === 'PIES' ? 'PIES' : 'MANOS';
  return state.tab === 'PIES' ? 'PIES' : 'MANOS';
}
function extrasDe(cat, zona) {
  if (!state.extras) state.extras = {};
  if (!state.extras[zona] || typeof state.extras[zona] !== 'object') state.extras[zona] = {};
  if (!state.extras[zona][cat] || typeof state.extras[zona][cat] !== 'object') state.extras[zona][cat] = {};
  return state.extras[zona][cat];
}
function zonasExtras() { return state.tab === 'COMBO' ? ['MANOS', 'PIES'] : [zonaExtras()]; }
function contarCat(cat, zonas) {
  return (zonas || zonasExtras()).reduce((s, z) => s + Object.values(extrasDe(cat, z)).filter(q => q > 0).length, 0);
}

function buildCatalog(preciosRows, configRows) {
  const head = (preciosRows[0] || []).map(h => norm(h));
  const ix = (n) => head.indexOf(n);
  const iCat = ix('categoria'), iSrv = ix('servicio');
  const iNom = ix('tecnica') >= 0 ? ix('tecnica') : ix('nombre');
  const iPre = ix('precio'), iUni = ix('unidad'), iAct = ix('activo'), iOrd = ix('orden'), iIco = ix('icono');

  const items = [];
  for (let r = 1; r < preciosRows.length; r++) {
    const row = preciosRows[r];
    if (!row || !row[iCat] || !String(row[iCat]).trim()) continue;
    const it = {
      cat: String(row[iCat]).toUpperCase().trim(),
      srv: String(row[iSrv] || 'TODOS').toUpperCase().trim(),
      nombre: String(row[iNom] || '').trim(),
      precio: num(row[iPre]),
      unidad: (iUni >= 0 && row[iUni] ? String(row[iUni]) : 'servicio').toLowerCase().trim(),
      activo: !(iAct >= 0 && row[iAct] && String(row[iAct]).toUpperCase().trim() === 'NO'),
      orden: iOrd >= 0 && row[iOrd] !== '' && row[iOrd] != null ? num(row[iOrd]) : 999,
      icono: iIco >= 0 && row[iIco] ? String(row[iIco]).trim() : ''
    };
    if (!it.nombre) continue;
    it.key = itemKey(it);
    items.push(it);
  }

  const byCat = {};
  items.forEach(it => { (byCat[it.cat] = byCat[it.cat] || []).push(it); });
  Object.values(byCat).forEach(arr => arr.sort((a, b) => a.orden - b.orden || a.nombre.localeCompare(b.nombre)));

  const config = {};
  (configRows || []).forEach(r => { if (r && r[0]) config[String(r[0]).toUpperCase().trim()] = String(r[1] == null ? '' : r[1]).trim(); });

  catalog = { items, byCat, config, ts: Date.now(), source: 'hoja' };
  sanitizeState();
}

function sanitizeState() {
  const keys = new Set(catalog.items.map(i => i.key));
  if (state.tecnica.MANOS && !keys.has(state.tecnica.MANOS)) state.tecnica.MANOS = null;
  if (state.tecnica.PIES && !keys.has(state.tecnica.PIES)) state.tecnica.PIES = null;
  if (state.retiro && !keys.has(state.retiro)) state.retiro = null;
  const maxU = Math.max(1, num(catalog.config.MAX_UNAS) || 10);
  state.retiroQty = Math.min(Math.max(1, num(state.retiroQty) || 10), maxU);
  // migración: estado viejo {DISENO:{…}} → por zona {MANOS:{…}, PIES:{…}}
  if (state.extras && (state.extras.DISENO || state.extras.DECORACION || state.extras.RECONSTRUCCION)) {
    const old = state.extras;
    const z0 = state.tab === 'PIES' ? 'PIES' : 'MANOS';
    state.extras = { MANOS: { DISENO: {}, DECORACION: {}, RECONSTRUCCION: {} }, PIES: { DISENO: {}, DECORACION: {}, RECONSTRUCCION: {} } };
    CATS_EXTRA.forEach(c => { state.extras[z0][c] = old[c] || {}; });
  }
  ['MANOS', 'PIES'].forEach(z => {
    if (!state.extras[z] || typeof state.extras[z] !== 'object') state.extras[z] = {};
    CATS_EXTRA.forEach(c => { if (!state.extras[z][c] || typeof state.extras[z][c] !== 'object') state.extras[z][c] = {}; });
  });
  if (state.extrasZona !== 'MANOS' && state.extrasZona !== 'PIES') state.extrasZona = 'MANOS';
  if (state.retiroGrupo !== 'SERVICE' && state.retiroGrupo !== 'NEWSET') state.retiroGrupo = 'SERVICE';
  CATS_EXTRA.forEach(c => ['MANOS', 'PIES'].forEach(z => {
    Object.keys(state.extras[z][c]).forEach(k => { if (!keys.has(k)) delete state.extras[z][c][k]; });
  }));
}

/* ---------------- Persistencia ---------------- */
function saveState() { try { localStorage.setItem('cm_state', JSON.stringify(state)); } catch (e) {} }
function loadState() {
  try {
    const s = JSON.parse(localStorage.getItem('cm_state') || 'null');
    if (s && s.tecnica) Object.assign(state, s, { panelOpen: false });
  } catch (e) {}
}
function saveSnapshot(preciosRows, configRows) {
  try { localStorage.setItem('cm_snapshot', JSON.stringify({ ts: Date.now(), precios: preciosRows, config: configRows })); } catch (e) {}
}
function loadSnapshot() {
  try { return JSON.parse(localStorage.getItem('cm_snapshot') || 'null'); } catch (e) { return null; }
}

/* ---------------- Carga de precios ---------------- */
async function fetchCSV(sheetName) {
  const urls = [
    SHEET_URL + '/export?format=csv&gid=' + (SHEET_GIDS[sheetName] || ''),
    SHEET_URL + '/gviz/tq?tqx=out:csv&sheet=' + encodeURIComponent(sheetName)
  ];
  let lastErr = new Error('sin datos');
  for (const url of urls) {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 9000);
    try {
      const r = await fetch(url, { cache: 'no-store', signal: ctrl.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const t = await r.text();
      if (/<!doctype html|<html/i.test(t)) throw new Error('sin acceso');
      const rows = parseCSV(t);
      if (rows.length) return rows;
      throw new Error('hoja vacía');
    } catch (e) {
      lastErr = e;
    } finally {
      clearTimeout(to);
    }
  }
  throw lastErr;
}

async function loadCatalog(force) {
  const banner = $('#banner');
  try {
    const [p, c] = await Promise.all([fetchCSV('precios'), fetchCSV('configuracion')]);
    if (!p.length || p.length < 2) throw new Error('hoja vacía');
    buildCatalog(p, c);
    saveSnapshot(p, c);
    const hace = (Date.now() - catalog.ts) / 60000;
    banner.className = 'banner ok';
    banner.textContent = '✅ Precios al día desde tu hoja · ' + new Date().toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
    if (force) toast('Precios actualizados ✓');
  } catch (e) {
    const snap = loadSnapshot() || { ts: 0, precios: window.CM_FALLBACK.precios, config: window.CM_FALLBACK.configuracion };
    buildCatalog(snap.precios, snap.config);
    catalog.source = 'guardados';
    catalog.ts = snap.ts || 0;
    banner.className = 'banner ' + (snap.ts ? 'warn' : 'err');
    banner.textContent = snap.ts
      ? '⚠️ Sin conexión a la hoja — mostrando precios guardados (' + new Date(snap.ts).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) + '). Tocá ⟳ para reintentar.'
      : '⚠️ No pude leer la hoja. Compartila: Archivo → Compartir → “Cualquiera con el link” → Lector. Muestro precios de respaldo.';
  }
  applyConfig();
  renderAll();
}

function applyConfig() {
  const c = catalog.config;
  if (c.COLOR_PRIMARIO) document.documentElement.style.setProperty('--prim', c.COLOR_PRIMARIO);
  if (c.COLOR_SECUNDARIO) document.documentElement.style.setProperty('--sec', c.COLOR_SECUNDARIO);
  if (c.NOMBRE_ESTETICA) $('#nombreEstetica').textContent = c.NOMBRE_ESTETICA;
  document.querySelector('meta[name="theme-color"]').setAttribute('content', c.COLOR_PRIMARIO || '#A50104');
}

/* ---------------- Cálculo ---------------- */
function cfgNum(key, def) { const v = num(catalog.config[key]); return isNaN(v) || v === 0 && catalog.config[key] === undefined ? def : v; }

function itemsDe(cat) {
  return (catalog.byCat[cat] || []).filter(it =>
    it.activo && (it.srv === 'TODOS' || it.srv === state.tab || (state.tab === 'COMBO' && it.srv === 'TODOS')));
}

function tecnicasDe(zona) {
  return (catalog.byCat.TECNICA || []).filter(it => it.activo && (it.srv === zona || it.srv === 'TODOS'));
}

function itemPorKey(k) { return catalog.items.find(i => i.key === k) || null; }

function calc() {
  const esCombo = state.tab === 'COMBO';
  const zone = esCombo ? null : state.tab;
  let tecSub = 0;
  const tecnicas = [];
  if (esCombo) {
    [state.tecnica.MANOS, state.tecnica.PIES].forEach(k => {
      const it = k && itemPorKey(k);
      if (it) { tecnicas.push(it); tecSub += it.precio; }
    });
  } else {
    const k = state.tecnica[zone];
    const it = k && itemPorKey(k);
    if (it) { tecnicas.push(it); tecSub += it.precio; }
  }

  const ret = state.retiro && itemPorKey(state.retiro);
  const maxU = Math.max(1, num(catalog.config.MAX_UNAS) || 10);
  let retPrecio = 0;
  let retQty = 0;
  if (ret) {
    if (ret.unidad === 'uña') {
      retQty = Math.min(Math.max(1, num(state.retiroQty) || 10), maxU);
      retPrecio = ret.precio * retQty;
    } else {
      retPrecio = ret.precio;
    }
  }

  const extras = [];
  let extrasSub = 0;
  zonasExtras().forEach(z => CATS_EXTRA.forEach(cat => {
    Object.entries(extrasDe(cat, z)).forEach(([k, qty]) => {
      const it = itemPorKey(k);
      if (!it || qty <= 0) return;
      const importe = it.unidad === 'uña' ? it.precio * qty : it.precio;
      extras.push({ it, qty, importe, zona: z });
      extrasSub += importe;
    });
  }));

  let comboDesc = 0;
  if (esCombo && tecnicas.length === 2) {
    const pct = num(catalog.config.DESCUENTO_COMBO);
    if (pct > 0 && pct < 100) comboDesc = tecSub * (100 - pct) / 100;
  }

  const base = tecSub - comboDesc + retPrecio + extrasSub;
  const recPct = state.pago === 'tarjeta' ? num(catalog.config.RECARGO_TARJETA) :
                 state.pago === 'transferencia' ? num(catalog.config.RECARGO_TRANSFERENCIA) : 0;
  const recargo = base * recPct / 100;
  const total = base + recargo;

  const lines = [];
  tecnicas.forEach((it, i) => {
    const label = esCombo ? (i === 0 ? '💅 Manos · ' : '🦶 Pies · ') + it.nombre : '💅 ' + it.nombre;
    lines.push({ n: label, p: it.precio });
  });
  if (comboDesc > 0) lines.push({ n: '🎉 Combo −' + (100 - num(catalog.config.DESCUENTO_COMBO)) + '%', p: -comboDesc, cls: 'desc' });
  if (ret) lines.push({ n: (ret.cat === 'RETIRO_NEWSET' ? '🧺 Retiro + nuevo set · ' : '🗑️ Retiro · ') + ret.nombre + (retQty > 0 ? ' — ' + retiroLabel(retQty, maxU) : ''), p: retPrecio });
  extras.forEach(e => {
    const q = e.it.unidad === 'uña' ? ' x' + e.qty : '';
    const zt = esCombo ? (e.zona === 'MANOS' ? 'Manos · ' : 'Pies · ') : '';
    lines.push({ n: (e.it.icono || CAT_EMOJI[e.it.cat] || '') + ' ' + zt + e.it.nombre + q, p: e.importe });
  });
  if (recargo > 0) lines.push({ n: 'Recargo ' + (state.pago === 'tarjeta' ? 'tarjeta' : 'transferencia') + ' +' + recPct + '%', p: recargo, cls: 'rec' });

  const count = tecnicas.length + (ret ? 1 : 0) + extras.length;
  return { tecnicas, ret, retQty, retPrecio, extras, tecSub, comboDesc, extrasSub, base, recPct, recargo, total, count, lines };
}

/* ---------------- Render ---------------- */
function renderAll() {
  renderTabs();
  renderSections();
  renderPago();
  renderBottom();
  saveState();
}

function renderTabs() {
  $$('#tabs .tab').forEach(b => b.classList.toggle('active', b.dataset.tab === state.tab));
}

function cardHTML({ emoji, title, sub, subSel, price, chev = '›', extra = '' }) {
  return `<button class="card ${extra}" data-sec>
    <span class="c-emoji">${emoji}</span>
    <span class="c-main">
      <span class="c-title">${title}</span>
      <span class="c-sub ${subSel ? 'sel' : ''}">${sub}</span>
    </span>
    ${price ? `<span class="c-price">${price}</span>` : ''}
    ${chev ? `<span class="c-chev">${chev}</span>` : ''}
  </button>`;
}

function renderSections() {
  const wrap = $('#secciones');
  const c = calc();
  let html = '';

  if (state.tab === 'COMBO') {
    const pct = 100 - num(catalog.config.DESCUENTO_COMBO);
    const ambos = state.tecnica.MANOS && state.tecnica.PIES;
    html += `<div class="sec-title">COMBO MANOS + PIES</div>`;
    html += cardHTML({
      emoji: '💅', title: 'Técnica Manos',
      sub: state.tecnica.MANOS ? (itemPorKey(state.tecnica.MANOS) || {}).nombre : 'Sin seleccionar',
      subSel: !!state.tecnica.MANOS,
      price: state.tecnica.MANOS ? fmt((itemPorKey(state.tecnica.MANOS) || {}).precio || 0) : ''
    }).replace('data-sec', 'data-sec="tecnicas" data-zona="MANOS"');
    html += cardHTML({
      emoji: '🦶', title: 'Técnica Pies',
      sub: state.tecnica.PIES ? (itemPorKey(state.tecnica.PIES) || {}).nombre : 'Sin seleccionar',
      subSel: !!state.tecnica.PIES,
      price: state.tecnica.PIES ? fmt((itemPorKey(state.tecnica.PIES) || {}).precio || 0) : ''
    }).replace('data-sec', 'data-sec="tecnicas" data-zona="PIES"');
    if (ambos && pct > 0) {
      html += `<div class="card combo-ok" style="cursor:default"><span class="c-emoji">🎉</span><span class="c-main"><span class="c-title">¡Combo activo!</span><span class="c-sub sel">${pct}% de descuento en las técnicas: −${fmt(c.comboDesc)}</span></span></div>`;
    } else if (!ambos) {
      html += `<div class="card info"><span class="c-emoji">💡</span><span class="c-main"><span class="c-sub" style="font-style:normal">Elegí una técnica de manos y una de pies y aplico el ${pct}% de descuento del combo.</span></span></div>`;
    }
  }

  SECTIONS.forEach(sec => {
    if (sec.id === 'tecnicas' && state.tab === 'COMBO') return; // ya renderizado arriba

    if (sec.mode === 'single') {
      const lista = tecnicasDe(state.tab);
      if (!lista.length) return;
      const sel = state.tecnica[state.tab] && itemPorKey(state.tecnica[state.tab]);
      html += `<div class="sec-title">${sec.title}</div>`;
      html += cardHTML({
        emoji: sec.emoji, title: 'Técnica ' + (state.tab === 'PIES' ? 'Pies' : 'Manos'),
        sub: sel ? sel.nombre : 'Sin seleccionar', subSel: !!sel,
        price: sel ? fmt(sel.precio) : ''
      }).replace('data-sec', `data-sec="tecnicas" data-zona="${state.tab}"`);
      return;
    }

    if (sec.mode === 'retiro') {
      const ret = c.ret;
      const maxUR = Math.max(1, num(catalog.config.MAX_UNAS) || 10);
      const modoTxt = ret && c.retQty > 0 ? ' · ' + retiroLabel(c.retQty, maxUR) : '';
      html += `<div class="sec-title">${sec.title}</div>`;
      html += cardHTML({
        emoji: sec.emoji, title: 'Retiro',
        sub: ret ? (ret.cat === 'RETIRO_NEWSET' ? 'Retiro + nuevo set · ' : '') + ret.nombre + modoTxt : 'Sin seleccionar',
        subSel: !!ret, price: ret ? fmt(c.retPrecio) : ''
      }).replace('data-sec', 'data-sec="retiro"');
      return;
    }

    // multi
    const lista = itemsDe(sec.cats[0]);
    if (!lista.length) return;
    const esC = state.tab === 'COMBO';
    const selItems = [];
    zonasExtras().forEach(z => Object.entries(extrasDe(sec.cats[0], z)).forEach(([k, q]) => {
      const it = itemPorKey(k); if (it && q > 0) selItems.push({ it, q, z });
    }));
    const sub = selItems.length
      ? selItems.slice(0, 2).map(x => (esC ? (x.z === 'MANOS' ? 'Manos · ' : 'Pies · ') : '') + x.it.nombre + (x.it.unidad === 'uña' ? ' x' + x.q : '')).join('  ·  ') + (selItems.length > 2 ? `  +${selItems.length - 2}` : '')
      : 'Sin agregar';
    const price = selItems.reduce((s, x) => s + (x.it.unidad === 'uña' ? x.it.precio * x.q : x.it.precio), 0);
    html += `<div class="sec-title">${sec.title}</div>`;
    html += cardHTML({
      emoji: sec.emoji, title: { DISENO: 'Diseños', DECORACION: 'Decoraciones', RECONSTRUCCION: 'Reconstrucciones' }[sec.cats[0]] || sec.title,
      sub, subSel: selItems.length > 0, price: selItems.length ? fmt(price) : ''
    }).replace('data-sec', `data-sec="${sec.id}"`);
  });

  wrap.innerHTML = html;
}

function renderPago() {
  $$('#pago button').forEach(b => b.classList.toggle('active', b.dataset.pago === state.pago));
}

function renderBottom() {
  const c = calc();
  $('#itemsCount').textContent = c.count + (c.count === 1 ? ' item' : ' items');
  $('#totalGrande').textContent = fmt(c.total);
  const box = $('#lineasDesglose');
  if (!c.lines.length) {
    box.innerHTML = `<div class="empty">Todavía no cargaste nada ✨</div>`;
  } else {
    box.innerHTML = c.lines.map(l => `<div class="linea ${l.cls || ''}"><span class="n">${l.n}</span><span class="p">${l.p < 0 ? '−' : ''}${fmt(Math.abs(l.p))}</span></div>`).join('')
      + `<div class="linea total-line"><span class="n">TOTAL</span><span class="p">${fmt(c.total)}</span></div>`;
  }
}

/* ---------------- Bottom sheet ---------------- */
function openSheet(title, bodyHTML, onMount) {
  $('#sheetTitle').textContent = title;
  $('#sheetBody').innerHTML = bodyHTML;
  $('#sheetFoot').classList.add('hidden');
  $('#overlay').classList.remove('hidden');
  $('#sheet').classList.remove('hidden');
  if (onMount) onMount($('#sheetBody'));
}
function closeSheet() {
  $('#overlay').classList.add('hidden');
  $('#sheet').classList.add('hidden');
}

function opcionesHTML(lista, isSel, extraAttrs = '', priceSuffix = '') {
  return lista.map((it, i) => {
    const suf = typeof priceSuffix === 'function' ? priceSuffix(it) : priceSuffix;
    return `
    <div class="opt ${isSel(it) ? 'on' : ''}" data-key="${encodeURIComponent(it.key)}" ${extraAttrs}>
      <span class="check">${isSel(it) ? '✓' : ''}</span>
      <span class="pname"><b>${it.nombre}</b></span>
      <span class="pprice">${fmt(it.precio)}${suf}</span>
    </div>`;
  }).join('');
}

function abrirTecnicas(zona) {
  const lista = tecnicasDe(zona);
  const sel = state.tecnica[zona];
  const html = opcionesHTML(lista, it => it.key === sel);
  openSheet('Técnica ' + (zona === 'PIES' ? 'Pies' : 'Manos'), html, (body) => {
    body.onclick = (e) => {
      const opt = e.target.closest('.opt'); if (!opt) return;
      const k = decodeURIComponent(opt.dataset.key);
      state.tecnica[zona] = (state.tecnica[zona] === k) ? null : k;
      closeSheet(); renderAll();
    };
  });
}

function ctrlInnerRetiro() {
  const ret = state.retiro ? itemPorKey(state.retiro) : null;
  const maxU = Math.max(1, num(catalog.config.MAX_UNAS) || 10);
  if (ret && ret.unidad !== 'uña') {
    return `<div class="group-head">COBRO</div>
      <div class="opt on"><span class="check">✓</span><span class="pname"><b>Precio único</b></span><span class="pprice">${fmt(ret.precio)}</span></div>`;
  }
  const qty = Math.min(Math.max(1, num(state.retiroQty) || 10), maxU);
  return `<div class="group-head">UÑAS A RETIRAR</div>
    <div class="opt ctrl ${ret ? '' : 'off'}">
      <span class="qty" data-q="retiro">
        <button data-d="-1" aria-label="menos">−</button>
        <span class="q">${qty}<small>${ret ? 'uñas · ' + fmt(ret.precio * qty) : 'uñas'}</small></span>
        <button data-d="1" aria-label="más">+</button>
      </span>
      <span class="seg ${qty >= maxU ? 'on' : ''}" data-full="1">FULL</span>
    </div>`;
}

function retiroBodyHTML() {
  const zona = state.tab;
  const pasa = (it) => it.activo && (it.srv === 'TODOS' || it.srv === zona);
  const service = (catalog.byCat.RETIRO_SERVICE || []).filter(pasa);
  const newset = (catalog.byCat.RETIRO_NEWSET || []).filter(pasa);
  const sufUnidad = (it) => it.unidad === 'uña' ? ' /uña' : '';
  const grupo = state.retiroGrupo === 'NEWSET' ? 'NEWSET' : 'SERVICE';
  const lista = grupo === 'NEWSET' ? newset : service;
  let html = `<div class="opt ${!state.retiro ? 'on' : ''}" data-key="">
      <span class="check">${!state.retiro ? '✓' : ''}</span><span class="pname"><b>Sin retiro</b></span>
    </div>`;
  html += `<div class="zona-row">
    <span class="seg ${grupo === 'SERVICE' ? 'on' : ''}" data-grupo="SERVICE">SERVICE (${service.length})</span>
    <span class="seg ${grupo === 'NEWSET' ? 'on' : ''}" data-grupo="NEWSET">NEW SET (${newset.length})</span>
  </div>`;
  html += opcionesHTML(lista, it => it.key === state.retiro, '', sufUnidad);
  html += `<div id="retiroCtrlWrap">${ctrlInnerRetiro()}</div>`;
  html += `<button class="sheet-done" data-cerrar>✔ Listo</button>`;
  return html;
}

function abrirRetiro() {
  // si hay un retiro elegido, el filtro arranca en su grupo (que se vea la selección)
  const sel = state.retiro ? itemPorKey(state.retiro) : null;
  if (sel && sel.cat === 'RETIRO_NEWSET') state.retiroGrupo = 'NEWSET';
  else if (sel && sel.cat === 'RETIRO_SERVICE') state.retiroGrupo = 'SERVICE';

  openSheet('Retiro', retiroBodyHTML(), (body) => {
    body.onclick = (e) => {
      if (e.target.closest('[data-cerrar]')) { closeSheet(); return; }

      const gb = e.target.closest('[data-grupo]');
      if (gb) {
        state.retiroGrupo = gb.dataset.grupo === 'NEWSET' ? 'NEWSET' : 'SERVICE';
        saveState();
        body.innerHTML = retiroBodyHTML();
        return;
      }

      const fb = e.target.closest('[data-full]');
      if (fb) {
        if (!state.retiro) return;
        state.retiroQty = Math.max(1, num(catalog.config.MAX_UNAS) || 10);
        renderAll();
        const wrap = body.querySelector('#retiroCtrlWrap');
        if (wrap) wrap.innerHTML = ctrlInnerRetiro();
        return;
      }

      const qb = e.target.closest('.qty button');
      if (qb) {
        const maxU = Math.max(1, num(catalog.config.MAX_UNAS) || 10);
        state.retiroQty = Math.min(Math.max(1, (num(state.retiroQty) || 10) + num(qb.dataset.d)), maxU);
        renderAll();
        const wrap = body.querySelector('#retiroCtrlWrap');
        if (wrap) wrap.innerHTML = ctrlInnerRetiro();
        return;
      }

      const opt = e.target.closest('.opt[data-key]');
      if (opt) {
        const k = decodeURIComponent(opt.dataset.key);
        state.retiro = k || null;
        renderAll();
        body.querySelectorAll('.opt[data-key]').forEach(o => {
          const on = o.dataset.key === '' ? !state.retiro : decodeURIComponent(o.dataset.key) === state.retiro;
          o.classList.toggle('on', on);
          const chk = o.querySelector('.check'); if (chk) chk.textContent = on ? '✓' : '';
        });
        const wrap = body.querySelector('#retiroCtrlWrap');
        if (wrap) wrap.innerHTML = ctrlInnerRetiro();
      }
    };
  });
}

function extrasRowsHTML(cat) {
  const selMap = extrasDe(cat, zonaExtras());
  const lista = itemsDe(cat);
  const maxU = Math.max(1, num(catalog.config.MAX_UNAS) || 10);
  return lista.map(it => {
    const qty = selMap[it.key] || 0;
    const on = qty > 0;
    const qtyCtl = it.unidad === 'uña' && on
      ? `<span class="qty" data-q="${encodeURIComponent(it.key)}">
           <button data-d="-1" aria-label="menos">−</button>
           <span class="q"><input class="qin" type="text" inputmode="numeric" pattern="[0-9]*" value="${qty}" aria-label="uñas"><small>uñas · ${fmt(it.precio * qty)}</small></span>
           <button data-d="1" aria-label="más">+</button>
         </span>`
      : (on && it.unidad !== 'uña' ? `<span class="pprice">${fmt(it.precio)}</span>` : '');
    return `<div class="opt ${on ? 'on' : ''}" data-key="${encodeURIComponent(it.key)}">
        <span class="check">${on ? '✓' : ''}</span>
        <span class="pname"><b>${it.nombre}</b><br><small style="color:#9a8f91">${fmt(it.precio)}${it.unidad === 'uña' ? ' /uña' : ''}</small></span>
        ${qtyCtl || `<span class="pprice">${fmt(it.precio)}</span>`}
      </div>`;
  }).join('');
}

function zonaHeadHTML(cat) {
  if (state.tab !== 'COMBO') return '';
  const z = zonaExtras();
  return `<div class="zona-row">
    <span class="seg ${z === 'MANOS' ? 'on' : ''}" data-zona="MANOS">MANOS (${contarCat(cat, ['MANOS'])})</span>
    <span class="seg ${z === 'PIES' ? 'on' : ''}" data-zona="PIES">PIES (${contarCat(cat, ['PIES'])})</span>
  </div>`;
}

function pintarListo(cat) {
  const dn = $('#sheetDone'); if (!dn) return;
  const n = contarCat(cat);
  dn.textContent = '✔ Listo' + (n ? ` · ${n}` : '');
}

function abrirExtras(secId) {
  const sec = SECTIONS.find(s => s.id === secId); if (!sec) return;
  const cat = sec.cats[0];
  const maxU = Math.max(1, num(catalog.config.MAX_UNAS) || 10);
  const tit = () => sec.title + (state.tab === 'COMBO' ? ' · ' + (zonaExtras() === 'MANOS' ? 'Manos' : 'Pies') : '');

  openSheet(tit(), zonaHeadHTML(cat) + extrasRowsHTML(cat), (sheetBody) => {
    pintarListo(cat);
    $('#sheetFoot').classList.remove('hidden');
    $('#sheetDone').onclick = () => {
      const n = contarCat(cat);
      const nn = { DISENO: ['diseño', 'diseños'], DECORACION: ['decoración', 'decoraciones'], RECONSTRUCCION: ['reconstrucción', 'reconstrucciones'] }[cat] || ['ítem', 'ítems'];
      closeSheet(); renderAll();
      toast(n ? `✓ Listo · ${n} ${nn[n === 1 ? 0 : 1]}` : '✓ Listo');
    };
    sheetBody.onclick = (e) => {
      const zb = e.target.closest('[data-zona]');
      if (zb) {
        state.extrasZona = zb.dataset.zona === 'PIES' ? 'PIES' : 'MANOS';
        saveState();
        refreshExtrasSheet(sheetBody, cat);
        $('#sheetTitle').textContent = tit();
        return;
      }
      const btn = e.target.closest('.qty button');
      if (btn) {
        e.stopPropagation();
        const wrap = btn.closest('.qty');
        const k = decodeURIComponent(wrap.dataset.q);
        const d = num(btn.dataset.d);
        const sm = extrasDe(cat, zonaExtras());
        const cur = sm[k] || 0;
        const next = Math.min(maxU, Math.max(0, cur + d));
        if (next <= 0) delete sm[k]; else sm[k] = next;
        renderAll(); refreshExtrasSheet(sheetBody, cat);
        return;
      }
      const opt = e.target.closest('.opt'); if (!opt) return;
      const k = decodeURIComponent(opt.dataset.key);
      const sm = extrasDe(cat, zonaExtras());
      const cur = sm[k] || 0;
      if (cur > 0) delete sm[k];
      else if ((itemPorKey(k) || {}).unidad === 'uña') sm[k] = cat === 'DECORACION' ? 1 : (num(catalog.config.MAX_UNAS) || 10);
      else sm[k] = 1;
      renderAll(); refreshExtrasSheet(sheetBody, cat);
    };

    // número directo: tocás la cifra, tipeás las uñas (0 = saca el ítem)
    sheetBody.onchange = (e) => {
      const inp = e.target.closest('.qin'); if (!inp) return;
      const wrap = inp.closest('.qty'); if (!wrap) return;
      const maxU = Math.max(1, num(catalog.config.MAX_UNAS) || 10);
      let v = parseInt(String(inp.value).replace(/\D/g, ''), 10);
      if (isNaN(v)) v = 1;
      v = Math.min(Math.max(0, v), maxU);
      const k = decodeURIComponent(wrap.dataset.q);
      const sm = extrasDe(cat, zonaExtras());
      if (v <= 0) delete sm[k]; else sm[k] = v;
      renderAll(); refreshExtrasSheet(sheetBody, cat);
    };
    sheetBody.onfocusin = (e) => {
      if (e.target.classList && e.target.classList.contains('qin')) { try { e.target.select(); } catch (err) {} }
    };
  });
}

function refreshExtrasSheet(sheetBody, cat) {
  const scroll = sheetBody.scrollTop;
  sheetBody.innerHTML = zonaHeadHTML(cat) + extrasRowsHTML(cat);
  sheetBody.scrollTop = scroll;
  pintarListo(cat);
}

/* ---------------- Texto presupuesto ---------------- */
function presupuestoTexto() {
  const c = calc();
  const nombre = catalog.config.NOMBRE_ESTETICA || 'Presupuesto';
  const zona = state.tab === 'COMBO' ? 'Combo (Manos + Pies)' : state.tab.charAt(0) + state.tab.slice(1).toLowerCase();
  const L = [];
  L.push('*' + nombre + '* — Presupuesto ' + zona);
  L.push('');
  c.lines.filter(l => l.cls !== 'rec').forEach(l => {
    L.push('• ' + l.n + ': ' + (l.p < 0 ? '−' : '') + fmt(Math.abs(l.p)));
  });
  L.push('');
  const pctT = num(catalog.config.RECARGO_TRANSFERENCIA);
  const pctTj = num(catalog.config.RECARGO_TARJETA);
  if (c.base > 0 && pctT > 0) {
    L.push('🔁 *Por transferencia: ' + fmt(c.base * (1 + pctT / 100)) + '*');
    L.push('💵 *Efectivo (mejor precio): ' + fmt(c.base) + '* — con descuento incluido');
  } else {
    L.push('*TOTAL: ' + fmt(c.base) + '*');
  }
  if (state.pago === 'tarjeta' && pctTj > 0 && c.base > 0) {
    L.push('💳 Tarjeta: ' + fmt(c.base * (1 + pctTj / 100)));
  }
  return L.join('\n');
}

/* ---------------- Toast ---------------- */
let toastT = null;
function toast(msg) {
  const old = document.querySelector('.toast'); if (old) old.remove();
  const d = document.createElement('div');
  d.className = 'toast'; d.textContent = msg;
  document.body.appendChild(d);
  clearTimeout(toastT);
  toastT = setTimeout(() => d.remove(), 2600);
}

/* ---------------- Foto con IA ---------------- */
function norm2(s) { return norm(s); }

function buildIAPrompt() {
  const lista = (cat) => (catalog.byCat[cat] || []).filter(i => i.activo).map(i => i.nombre);
  return [
    'Sos un asistente que ayuda a una manicurista a armar un presupuesto. Mirá la foto de uñas.',
    'Devolvé SOLO un array JSON (sin texto extra) con los servicios que ves, usando EXCLUSIVAMENTE estos nombres exactos:',
    'DISENO: ' + lista('DISENO').join(' | '),
    'DECORACION: ' + lista('DECORACION').join(' | '),
    'RECONSTRUCCION: ' + lista('RECONSTRUCCION').join(' | '),
    'TECNICA_MANOS: ' + (catalog.byCat.TECNICA || []).filter(i => i.activo && i.srv !== 'PIES').map(i => i.nombre).join(' | '),
    'TECNICA_PIES: ' + (catalog.byCat.TECNICA || []).filter(i => i.activo && i.srv !== 'MANOS').map(i => i.nombre).join(' | '),
    'Formato: [{"categoria":"DISENO","nombre":"French clásico","cantidad":10}]',
    'Reglas: cantidad = uñas approx. afectadas (1 a 10) solo para DISENO/DECORACION/RECONSTRUCCION; para TECNICA usá "TECNICA" como categoria y "MANOS" o "PIES" en cantidad como texto no — mejor: para técnicas usá categoria "TECNICA_MANOS" o "TECNICA_PIES" y omití cantidad.',
    'Si algo no está en las listas, no lo incluyas. Si no ves nada claro, devolvé [].'
  ].join('\n');
}

function shrinkImage(file, maxDim) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      let { width: w, height: h } = img;
      const scale = Math.min(1, maxDim / Math.max(w, h));
      w = Math.round(w * scale); h = Math.round(h * scale);
      const cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      cv.getContext('2d').drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      resolve(cv.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = (e) => { URL.revokeObjectURL(url); reject(new Error('No pude leer la imagen')); };
    img.src = url;
  });
}

/* ---------- Llamadas a la IA (Interactions API + respaldo clásico) ---------- */
async function postJSON(url, body, headers, timeoutMs) {
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((j.error && j.error.message) || ('Error HTTP ' + r.status));
    return j;
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('La IA tardó demasiado en responder');
    throw e;
  } finally { clearTimeout(to); }
}

function textoInteractions(j) {
  if (j && typeof j.output_text === 'string' && j.output_text.trim()) return j.output_text.trim();
  const steps = (j && j.steps) || [];
  for (let i = steps.length - 1; i >= 0; i--) {
    const content = steps[i] && steps[i].content;
    if (Array.isArray(content)) {
      const t = content.filter(p => p && typeof p.text === 'string' && p.text.trim()).map(p => p.text).join('\n').trim();
      if (t) return t;
    }
  }
  return '';
}

function parseArrJSON(txt) {
  let s = String(txt || '').replace(/```json|```/gi, '').trim();
  try { const a = JSON.parse(s); if (Array.isArray(a)) return a; } catch (e) {}
  const i = s.indexOf('['), k = s.lastIndexOf(']');
  if (i >= 0 && k > i) { try { const a = JSON.parse(s.slice(i, k + 1)); if (Array.isArray(a)) return a; } catch (e) {} }
  throw new Error('No pude interpretar lo que respondió la IA');
}

async function pedirAnalisis(prompt, b64, mime, model, key) {
  let errInter = null;
  try {
    // 1) Interactions API (modelos gemini-4) — la vía oficial nueva
    const j = await postJSON('https://generativelanguage.googleapis.com/v1beta/interactions',
      { model, input: [{ type: 'text', text: prompt }, { type: 'image', data: b64, mime_type: mime }] },
      { 'Content-Type': 'application/json', 'x-goog-api-key': key }, 180000);
    const t = textoInteractions(j);
    if (t) return t;
    throw new Error('La IA no devolvió texto');
  } catch (e) { errInter = e; }
  try {
    // 2) Respaldo automático: generateContent clásico con modelo rápido
    const j2 = await postJSON('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=' + encodeURIComponent(key),
      { contents: [{ role: 'user', parts: [{ text: prompt }, { inlineData: { mimeType: mime, data: b64 } }] }],
        generationConfig: { temperature: 0.1, responseMimeType: 'application/json' } },
      { 'Content-Type': 'application/json' }, 90000);
    const t2 = ((j2.candidates && j2.candidates[0] && j2.candidates[0].content && j2.candidates[0].content.parts) || [])
      .map(p => p.text || '').join('').trim();
    if (t2) return t2;
    throw new Error('Respuesta vacía');
  } catch (e2) {
    throw new Error('IA principal: ' + ((errInter && errInter.message) || 'n/d') + ' · Respaldo: ' + e2.message);
  }
}

async function analizarFoto(file) {
  const key = (localStorage.getItem('cm_ia_key') || '').trim();
  const model = (localStorage.getItem('cm_ia_model') || 'gemini-4-hydrogen').trim();
  const st = $('#fotoEstado'), err = $('#fotoError'), res = $('#fotoResultados'), noEnc = $('#fotoNoEncontrado'), img = $('#fotoPreview');
  err.classList.add('hidden'); res.classList.add('hidden'); noEnc.classList.add('hidden');
  res.innerHTML = ''; st.classList.remove('hidden');
  $('#btnAgregarFoto').classList.add('hidden');
  $('#fotoAcciones').style.display = 'none';

  try {
    if (!key) throw new Error('Falta la clave de IA. Abrí ⚙️ Ajustes y pegá tu clave de Google Gemini.');
    const b64 = (await shrinkImage(file, 896)).split(',')[1];
    const mime = file.type || 'image/jpeg';
    const txt = await pedirAnalisis(buildIAPrompt(), b64, mime, model, key);
    const arr = parseArrJSON(txt);

    st.classList.add('hidden');
    const sugs = [];
    const noEncList = [];
    (Array.isArray(arr) ? arr : []).forEach(s => {
      if (!s || !s.nombre) return;
      let cat = norm(s.categoria || '').toUpperCase();
      if (cat === 'DISENO' || cat === 'DISEÑO') cat = 'DISENO';
      else if (cat.startsWith('DECOR')) cat = 'DECORACION';
      else if (cat.startsWith('RECONSTR')) cat = 'RECONSTRUCCION';
      else if (cat.startsWith('TECNICA')) cat = 'TECNICA_' + ((String(s.categoria || '') + ' ' + String(s.zona || '')).toUpperCase().includes('PIE') ? 'PIES' : 'MANOS');
      else return;

      let it = null;
      if (cat.startsWith('TECNICA')) {
        const zona = cat === 'TECNICA_PIES' ? 'PIES' : 'MANOS';
        it = tecnicasDe(zona).find(x => norm(x.nombre) === norm(s.nombre)) || tecnicasDe(zona).find(x => norm(x.nombre).includes(norm(s.nombre)) || norm(s.nombre).includes(norm(x.nombre)));
      } else {
        it = (catalog.byCat[cat] || []).find(x => norm(x.nombre) === norm(s.nombre))
          || (catalog.byCat[cat] || []).find(x => norm(x.nombre).includes(norm(s.nombre)) || norm(s.nombre).includes(norm(x.nombre)));
      }
      if (it && it.activo) {
        const qty = Math.min(Math.max(1, num(s.cantidad) || 10), num(catalog.config.MAX_UNAS) || 10);
        sugs.push({ it, detCat: cat, cat: it.cat, qty: it.unidad === 'uña' ? qty : 1, on: true });
      } else {
        noEncList.push(s.nombre + (s.categoria ? ' (' + s.categoria + ')' : ''));
      }
    });

    if (!sugs.length && !noEncList.length) {
      err.textContent = 'No reconocí diseños en la foto. Probá con una foto más clara de las uñas 📸';
      err.classList.remove('hidden');
      $('#fotoAcciones').style.display = 'flex';
      return;
    }

    res.innerHTML = sugs.map((s, i) => `
      <button class="chip ${s.on ? 'on' : ''}" data-i="${i}">
        <span class="tick">${s.on ? '✓' : ''}</span>
        <span>${s.it.icono || CAT_EMOJI[s.cat] || ''} ${s.it.nombre}${s.it.unidad === 'uña' ? ' x' + s.qty : ''}</span>
        <span class="c-cat">${s.cat === 'TECNICA' ? 'TÉCNICA' : s.cat.replace('RECONSTRUCCION', 'RECONST.').replace('DECORACION', 'DECO.')}</span>
      </button>`).join('');
    res.classList.remove('hidden');
    res.onclick = (e) => {
      const chip = e.target.closest('.chip'); if (!chip) return;
      const i = num(chip.dataset.i);
      sugs[i].on = !sugs[i].on;
      chip.classList.toggle('on', sugs[i].on);
      chip.querySelector('.tick').textContent = sugs[i].on ? '✓' : '';
      actualizarBtnAgregar(sugs);
    };
    if (noEncList.length) {
      noEnc.textContent = 'No en tu lista: ' + noEncList.join(', ');
      noEnc.classList.remove('hidden');
    }
    window.__sugs = sugs;
    $('#fotoAcciones').style.display = 'flex';
    actualizarBtnAgregar(sugs);
    $('#btnAgregarFoto').classList.remove('hidden');
  } catch (e) {
    st.classList.add('hidden');
    err.textContent = e.message || 'No pude analizar la foto.';
    err.classList.remove('hidden');
    $('#fotoAcciones').style.display = 'flex';
  }
}

function actualizarBtnAgregar(sugs) {
  const n = sugs.filter(s => s.on).length;
  const b = $('#btnAgregarFoto');
  b.textContent = n ? `Agregar (${n})` : 'Agregar';
  b.disabled = !n;
  b.style.opacity = n ? 1 : .5;
}

function agregarSugerencias() {
  const sugs = (window.__sugs || []).filter(s => s.on);
  sugs.forEach(s => {
    if (s.detCat === 'TECNICA_MANOS') state.tecnica.MANOS = s.it.key;
    else if (s.detCat === 'TECNICA_PIES') state.tecnica.PIES = s.it.key;
    else {
      const sm = extrasDe(s.detCat, zonaExtras());
      const prev = sm[s.it.key] || 0;
      sm[s.it.key] = Math.max(prev, s.qty);
    }
  });
  closeFoto();
  renderAll();
  toast(sugs.length + ' ítems agregados ✓');
}

/* La cámara IA se muestra solo si este celular tiene clave cargada:
   quien no configura clave (manicuras) ve solo la calculadora. */
function syncFotoBtn() {
  const b = $('#btnFoto'); if (!b) return;
  b.style.display = ((localStorage.getItem('cm_ia_key') || '').trim()) ? '' : 'none';
}
function openFoto() { $('#modalFoto').classList.remove('hidden'); $('#fotoPreview').classList.add('hidden'); $('#fileFoto').click(); }
function closeFoto() {
  $('#modalFoto').classList.add('hidden');
  window.__sugs = [];
}

/* ---------------- Ajustes ---------------- */
function openAjustes() {
  $('#iaKey').value = localStorage.getItem('cm_ia_key') || '';
  $('#iaModel').value = localStorage.getItem('cm_ia_model') || 'gemini-4-hydrogen';
  $('#ajustesEstado').textContent = catalog.ts
    ? 'Precios: ' + (catalog.source === 'hoja' ? 'leyendo tu hoja en vivo' : 'guardados localmente') + ' · última lectura ' + new Date(catalog.ts).toLocaleString('es-AR')
    : 'Sin precios cargados.';
  $('#modalAjustes').classList.remove('hidden');
}

/* ---------------- Eventos ---------------- */
function bindEvents() {
  $('#tabs').onclick = (e) => {
    const b = e.target.closest('.tab'); if (!b) return;
    state.tab = b.dataset.tab; renderAll();
  };

  $('#secciones').onclick = (e) => {
    const card = e.target.closest('[data-sec]'); if (!card) return;
    const sec = card.dataset.sec;
    if (sec === 'tecnicas') abrirTecnicas(card.dataset.zona || state.tab);
    else if (sec === 'retiro') abrirRetiro();
    else abrirExtras(sec);
  };

  $('#pago').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.pago = b.dataset.pago; renderAll();
  };

  $('#bar').onclick = () => {
    state.panelOpen = !state.panelOpen;
    $('#panel').classList.toggle('hidden', !state.panelOpen);
    $('#bar').classList.toggle('open', state.panelOpen);
  };

  $('#overlay').onclick = closeSheet;

  $('#btnCopiar').onclick = async () => {
    const txt = presupuestoTexto();
    try { await navigator.clipboard.writeText(txt); toast('Presupuesto copiado ✓'); }
    catch (e) {
      const ta = document.createElement('textarea'); ta.value = txt; document.body.appendChild(ta);
      ta.select(); document.execCommand('copy'); ta.remove(); toast('Presupuesto copiado ✓');
    }
  };

  $('#btnNuevo').onclick = () => {
    if (!confirm('¿Empezar un presupuesto nuevo? Se borra todo lo cargado.')) return;
    state.tecnica = { MANOS: null, PIES: null };
    state.retiro = null;
    state.retiroQty = 10;
    state.extras = { MANOS: { DISENO: {}, DECORACION: {}, RECONSTRUCCION: {} }, PIES: { DISENO: {}, DECORACION: {}, RECONSTRUCCION: {} } };
    state.extrasZona = 'MANOS';
    state.pago = 'efectivo';
    renderAll();
    toast('Listo para una nueva clienta ✨');
  };

  $('#btnRefrescar').onclick = () => loadCatalog(true);
  $('#btnAjustes').onclick = openAjustes;
  $('#btnCerrarAjustes').onclick = () => $('#modalAjustes').classList.add('hidden');
  $('#btnGuardarAjustes').onclick = () => {
    localStorage.setItem('cm_ia_key', $('#iaKey').value.trim());
    localStorage.setItem('cm_ia_model', $('#iaModel').value.trim() || 'gemini-4-hydrogen');
    syncFotoBtn();
    $('#modalAjustes').classList.add('hidden');
    toast('Ajustes guardados ✓');
  };
  $('#btnBorrarCache').onclick = () => {
    localStorage.removeItem('cm_snapshot');
    toast('Precios guardados borrados — recargá con ⟳');
    $('#modalAjustes').classList.add('hidden');
  };

  $('#btnFoto').onclick = openFoto;
  syncFotoBtn();
  $('#btnCerrarFoto').onclick = closeFoto;
  $('#btnAgregarFoto').onclick = agregarSugerencias;
  $('#fileFoto').onchange = (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) { closeFoto(); return; }
    $('#fotoPreview').src = URL.createObjectURL(f);
    $('#fotoPreview').classList.remove('hidden');
    analizarFoto(f);
    e.target.value = '';
  };
}

/* ---------------- Init ---------------- */
async function init() {
  loadState();
  bindEvents();
  await loadCatalog(false);
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
init();
