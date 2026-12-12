// 星空羅盤 主程式
import * as C from './calc.js';
import { Sky, enu, azalt } from './sky.js';
import { parseTLE, look, passes } from './sats.js';
import { STORIES, PLANET_INFO } from './stories.js';

const A = window.Astronomy;
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const TAIPEI = { lat: 25.0330, lon: 121.5654, h: 10, name: '台北（預設）', src: 'default' };

const app = window.APP = {
  loc: null, gpsLoc: null, offsetMin: 0, cameraOn: false, sats: [], tle: null, space: null, weather: null,
  now() { return new Date(Date.now() + this.offsetMin * 60e3); },
};

// ---------------- 小工具 ----------------
async function getJSON(url, { timeout = 15000, bust = false } = {}) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const u = bust ? url + (url.includes('?') ? '&' : '?') + 't=' + Date.now() : url;
    const r = await fetch(u, { signal: ctl.signal, cache: bust ? 'no-store' : 'default' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}
let toastT;
function toast(msg, ms = 2600) {
  let el = $('.toast'); if (!el) { el = document.createElement('div'); el.className = 'toast'; $('#app').appendChild(el); }
  el.textContent = msg; el.style.display = 'block'; clearTimeout(toastT); toastT = setTimeout(() => el.style.display = 'none', ms);
}
const store = { get(k, d) { try { return JSON.parse(localStorage.getItem('sky_' + k)) ?? d; } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem('sky_' + k, JSON.stringify(v)); } catch (e) { } } };

// ---------------- 分頁 ----------------
function showView(id) {
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === id));
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.v === id));
  sky.active = id === 'v-sky';
  if (id === 'v-sky') { sky.resize(); sky.dirty = true; }
  if (id === 'v-tonight') renderTonight();
  if (id === 'v-place') initMap();
  if (id === 'v-img') renderImagery();
  closeSheet();
}
document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => showView(t.dataset.v)));

// ---------------- 地點 ----------------
async function setLocation(loc, { quiet = false } = {}) {
  app.loc = loc;
  store.set('loc', loc);
  $('#locName').textContent = loc.name || `${loc.lat.toFixed(2)}, ${loc.lon.toFixed(2)}`;
  if (loc.tz) C.setTZ(loc.tz); else C.setTZ(loc.src === 'gps' || loc.src === 'default' && Math.abs(loc.lon - 121.5) < 3 ? undefined : approxTZ(loc.lon));
  if (sky) sky.dirty = true;
  updateTimeText();
  tonightCache = null;
  loadWeather(loc).then(() => { if ($('#v-tonight').classList.contains('active')) renderTonight(); });
  if (!loc.name || loc.needName) reverseName(loc);
  if ($('#v-tonight').classList.contains('active')) renderTonight();
  if ($('#v-img').classList.contains('active')) renderImagery();
}
function approxTZ(lon) { const h = Math.round(lon / 15); return h === 0 ? 'UTC' : `Etc/GMT${h > 0 ? '-' : '+'}${Math.abs(h)}`; }

function locateMe(force) {
  return new Promise(res => {
    if (!navigator.geolocation) { res(null); return; }
    navigator.geolocation.getCurrentPosition(p => {
      const loc = { lat: p.coords.latitude, lon: p.coords.longitude, h: p.coords.altitude || 0, src: 'gps', name: '我的位置', needName: true };
      app.gpsLoc = loc; res(loc);
    }, err => { res(null); }, { enableHighAccuracy: false, timeout: 12000, maximumAge: force ? 0 : 600000 });
  });
}
async function reverseName(loc) {
  try {
    const j = await getJSON(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${loc.lat}&lon=${loc.lon}&zoom=12&accept-language=zh-TW`, { timeout: 8000 });
    const a = j.address || {};
    const nm = a.city_district || a.suburb || a.town || a.village || a.city || a.county || a.state || j.name;
    const city = a.city || a.county || a.state || '';
    if (nm && app.loc === loc) {
      loc.name = (loc.src === 'gps' ? '' : '') + (city && city !== nm ? `${city}${nm}` : nm);
      loc.needName = false;
      $('#locName').textContent = loc.name; store.set('loc', loc);
      if ($('#v-tonight').classList.contains('active')) $('#tnWhere').innerHTML = whereText();
    }
  } catch (e) { /* 沒有名字就顯示座標 */ }
}

// 天氣（雲量）＋時區：Open-Meteo
async function loadWeather(loc) {
  try {
    const j = await getJSON(`https://api.open-meteo.com/v1/forecast?latitude=${loc.lat.toFixed(3)}&longitude=${loc.lon.toFixed(3)}&hourly=cloud_cover&timezone=auto&forecast_days=3`, { timeout: 10000 });
    if (app.loc !== loc) return;
    loc.tz = j.timezone; C.setTZ(j.timezone);
    const off = j.utc_offset_seconds * 1000;
    app.weather = { loc, times: j.hourly.time.map(s => new Date(Date.parse(s + 'Z') - off)), cloud: j.hourly.cloud_cover, fetched: new Date() };
    updateTimeText();
  } catch (e) { app.weather = { loc, error: true }; }
}

// ---------------- 星空畫面 ----------------
const sky = new Sky($('#sky'), app);
sky.active = true;
app.onAim = (() => {
  let last = 0;
  return a => {
    const t = performance.now(); if (t - last < 120) return; last = t;
    $('#roDir').textContent = C.azText(a.az);
    $('#roAlt').textContent = a.alt < -1 ? `往下 ${Math.round(-a.alt)}°` : `仰角 ${Math.round(a.alt)}°`;
    const con = a.con && catalog && catalog.cons[a.con];
    $('#roSub').textContent = a.alt < -2 ? '你正對著地面，把手機往上抬' : `${C.fists(a.alt)}${con ? `・這一區是${con.zh}` : ''}`;
    $('#roAim').textContent = a.aim ? `瞄準：${objName(a.aim)} ›` : ''; app.lastAim = a.aim;
    const hint = $('#skyHint');
    if (a.sunAlt > -4) hint.textContent = a.sunAlt > 0 ? '現在是白天，星星被陽光蓋住了；畫面上是它們實際所在的位置。可按右上角時間看今晚。' : '天色正在變化，亮星和行星會先出現。';
    else hint.textContent = '';
    if (guideTarget) updateGuide(a);
  };
})();
// 星空上方的介面區塊（標籤要避開）
let resCache = { t: 0, v: [] };
app.reserved = () => {
  if (performance.now() - resCache.t < 400) return resCache.v;
  const out = []; resCache = { t: performance.now(), v: out };
  for (const sel of ['.sky-top .pill', '#readout', '#guide:not(.hidden)', '.sky-ctrl', '#btnSensor']) document.querySelectorAll(sel).forEach(el => { const r = el.getBoundingClientRect(); if (r.width) out.push({ x0: r.left - 4, x1: r.right + 4, y0: r.top - 2, y1: r.bottom + 2 }); });
  return out;
};
$('#roAim').addEventListener('click', () => { if (app.lastAim) app.showInfo(app.lastAim); });
app.onUserOffset = off => { $('#sensorText').textContent = `方向感應中（已手動微調 ${off > 0 ? '+' : ''}${Math.round(off)}°）`; };

function objName(o) {
  if (o.type === 'body') return C.ZH[o.body];
  if (o.type === 'star') { const s = catalog.stars[o.i]; const n = catalog.names[s[4]]; return n && n.zh ? n.zh : n && n.en ? n.en : `${(catalog.cons[n?.c] || {}).zh || ''}一顆 ${s[2].toFixed(1)} 等星`; }
  if (o.type === 'sat') { const s = app.sats.find(x => x.id === o.id); return s ? s.name : '人造衛星'; }
  if (o.type === 'con') return catalog.cons[o.ab].zh;
  return '';
}

// 方向感應按鈕
$('#btnSensor').addEventListener('click', async () => {
  if (sky.mode === 'sensor') {
    sky.disableSensors(); setSensorUI(false); return;
  }
  const r = await sky.enableSensors();
  if (r === 'ok') { setSensorUI(true); toast('把手機舉起來對準天空；如果方向偏了，拿手機在空中畫幾次「8」字校正', 4200); }
  else if (r === 'denied') { sky.mode = 'manual'; setSensorUI(false); toast('沒有取得方向感應權限。請在 Safari 重新開啟後按「允許」，或直接用手指拖曳星空。', 5000); }
  else { sky.mode = 'manual'; setSensorUI(false); toast('這台裝置沒有方向感應器，改用手指拖曳就能轉動星空', 4000); }
});
function setSensorUI(on) {
  $('#btnSensor').classList.toggle('on', on);
  $('#sensorText').textContent = on ? '方向感應中（點此改用手指拖曳）' : '對準天空：啟用方向感應';
}

// 相機
$('#btnCam').addEventListener('click', async () => {
  const v = $('#cam');
  if (app.cameraOn) { app.cameraOn = false; v.classList.remove('on'); (v.srcObject?.getTracks() || []).forEach(t => t.stop()); v.srcObject = null; $('#btnCam').classList.remove('on'); sky.fov = 95; return; }
  try {
    const st = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    v.srcObject = st; v.classList.add('on'); app.cameraOn = true; $('#btnCam').classList.add('on'); sky.fov = 66;
    if (sky.mode !== 'sensor') $('#btnSensor').click();
    toast('相機模式：視角是估計值，可用兩指縮放讓星點對準實景', 4000);
  } catch (e) { toast('無法開啟相機（可能沒有給權限）', 3500); }
});

// 時間
$('#timePill').addEventListener('click', () => {
  openSheet(`<h3>調整時間</h3><div class="sub">想看今晚 9 點的天空？拖曳就能預覽。</div>
  <div class="time-ctl"><div style="font-size:22px;font-weight:800;margin:6px 0" id="tVal"></div>
  <input type="range" id="tRange" min="-720" max="1440" step="10" value="${app.offsetMin}">
  <div class="chips"><button class="chip" data-o="0">現在</button><button class="chip" data-at="20">今晚 8 點</button><button class="chip" data-at="22">今晚 10 點</button><button class="chip" data-at="28">凌晨 4 點</button></div></div>`);
  const upd = () => { $('#tVal').textContent = C.whenText(app.now(), new Date()) + (app.offsetMin ? '' : '（現在）'); updateTimeText(); sky.dirty = true; };
  $('#tRange').addEventListener('input', e => { app.offsetMin = +e.target.value; upd(); });
  document.querySelectorAll('.time-ctl .chip').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.o !== undefined) app.offsetMin = 0;
    else { const h = +b.dataset.at; const now = new Date(); const parts = new Intl.DateTimeFormat('en-US', { timeZone: C.getTZ(), hour: 'numeric', minute: 'numeric', hour12: false }).formatToParts(now); const H = +parts.find(p => p.type === 'hour').value % 24, M = +parts.find(p => p.type === 'minute').value; app.offsetMin = Math.round(((h * 60) - (H * 60 + M)) / 10) * 10; }
    $('#tRange').value = app.offsetMin; upd();
  }));
  upd();
});
function updateTimeText() {
  const t = app.now();
  $('#timeText').textContent = app.offsetMin ? C.whenText(t, new Date()) : `現在 ${C.hm(t)}`;
  $('#timePill').classList.toggle('on', !!app.offsetMin);
}
setInterval(updateTimeText, 30000);

// 圖層
$('#btnLayers').addEventListener('click', () => {
  const T = (k, label) => `<div class="toggle" data-k="${k}"><span>${label}</span><span class="sw ${sky[k] ? 'on' : ''}"></span></div>`;
  openSheet(`<h3>顯示設定</h3><div>${T('showLines', '星座連線')}${T('showMW', '銀河')}${T('showSats', '人造衛星')}</div>
    <p class="tip">兩指縮放可以放大看更暗的星；手動模式下用手指拖曳轉動天空。</p>`);
  document.querySelectorAll('.toggle').forEach(el => el.addEventListener('click', () => { const k = el.dataset.k; sky[k] = !sky[k]; el.querySelector('.sw').classList.toggle('on', sky[k]); sky.dirty = true; }));
});

// 找星星
$('#btnFind').addEventListener('click', () => {
  const now = app.now(); const obs = C.observer(app.loc);
  const items = [];
  for (const b of ['Moon', 'Venus', 'Jupiter', 'Mars', 'Saturn', 'Mercury', 'Sun']) { const h = C.horizon(b, now, obs); items.push({ o: { type: 'body', body: b }, name: C.ZH[b], h, color: C.PCOLOR[b] }); }
  const iss = app.sats.find(s => s.id === 25544);
  if (iss) { const l = look(iss, now, app.loc); if (l) items.push({ o: { type: 'sat', id: 25544 }, name: iss.name, h: l, color: '#7cf2c8' }); }
  for (const hip of [32349, 91262, 97649, 102098, 27989, 24436, 11767, 69673, 65474, 80763, 21421, 37826, 24608, 37279, 49669, 113368]) {
    const i = sky.byHip.get(hip); if (i === undefined) continue; const s = catalog.stars[i];
    items.push({ o: { type: 'star', i, hip }, name: catalog.names[hip].zh, h: C.starHorizon(s[0] / 15, s[1], now, obs), color: C.bvColor(s[3]) });
  }
  for (const ab of ['Ori', 'UMa', 'Cas', 'Sco', 'Cyg', 'Leo', 'Tau', 'Gem', 'Sgr', 'Lyr', 'Aql', 'Peg', 'CMa']) {
    const c = catalog.cons[ab]; items.push({ o: { type: 'con', ab }, name: c.zh, h: C.starHorizon(c.lbl[0] / 15, c.lbl[1], now, obs), color: '#6ea0ff' });
  }
  const up = items.filter(x => x.h.alt > 0.5), down = items.filter(x => x.h.alt <= 0.5);
  const li = x => `<button data-i="${items.indexOf(x)}"><span class="dotc" style="background:${x.color}"></span>${esc(x.name)}<span class="r">${x.h.alt > 0.5 ? `${C.azText(x.h.az)}・仰角 ${Math.round(x.h.alt)}°` : '在地平線下'}</span></button>`;
  openSheet(`<h3>帶我找</h3><div class="sub">選一個目標，畫面上方會告訴你往哪轉、要抬高幾度；對準後會顯示「找到了」。</div>
    <div class="findlist">${up.map(li).join('')}</div>${down.length ? `<div class="muted" style="margin-top:12px">現在在地平線下</div><div class="findlist">${down.map(li).join('')}</div>` : ''}`);
  document.querySelectorAll('.findlist button').forEach(b => b.addEventListener('click', () => { startGuide(items[+b.dataset.i].o); }));
});

// 導引
let guideTarget = null;
function targetAzAlt(o) {
  const now = app.now(), obs = C.observer(app.loc);
  if (o.type === 'body') return C.horizon(o.body, now, obs);
  if (o.type === 'star') { const s = catalog.stars[o.i]; return C.starHorizon(s[0] / 15, s[1], now, obs); }
  if (o.type === 'con') { const c = catalog.cons[o.ab]; return C.starHorizon(c.lbl[0] / 15, c.lbl[1], now, obs); }
  if (o.type === 'sat') { const s = app.sats.find(x => x.id === o.id); return s ? look(s, now, app.loc) : null; }
}
function startGuide(o) {
  closeSheet();
  guideTarget = o;
  sky.selected = o.type === 'body' ? 'body:' + o.body : o.type === 'con' ? 'con:' + o.ab : o.type === 'star' ? 'star:' + o.hip : 'sat:' + o.id;
  const h = targetAzAlt(o);
  if (sky.mode !== 'sensor' && h) sky.lookAt(h.az, Math.max(h.alt, 5));
  $('#guide').classList.remove('hidden');
}
function updateGuide(a) {
  const h = targetAzAlt(guideTarget); if (!h) return;
  const name = objName(guideTarget);
  if (h.alt < 0) { $('#guideText').textContent = `${name}現在在地平線下，看不到`; return; }
  let daz = ((h.az - a.az + 540) % 360) - 180; const dalt = h.alt - a.alt;
  if (Math.abs(daz) < 6 && Math.abs(dalt) < 6) { $('#guideText').textContent = `找到了！${name}就在準星附近`; return; }
  const p = [];
  if (Math.abs(daz) >= 6) p.push(`往${daz > 0 ? '右' : '左'}轉 ${Math.round(Math.abs(daz))}°`);
  if (Math.abs(dalt) >= 6) p.push(`往${dalt > 0 ? '上抬' : '下降'} ${Math.round(Math.abs(dalt))}°`);
  $('#guideText').textContent = `找${name}：${p.join('、')}`;
}
$('#guideClose').addEventListener('click', () => { guideTarget = null; sky.selected = null; $('#guide').classList.add('hidden'); });

// ---------------- 資訊卡 ----------------
function openSheet(html) { $('#sheetBody').innerHTML = html; $('#sheet').classList.add('on'); $('#scrim').classList.add('on'); $('#sheet').setAttribute('aria-hidden', 'false'); $('#sheetBody').scrollTop = 0; }
function closeSheet() { $('#sheet').classList.remove('on'); $('#scrim').classList.remove('on'); $('#sheet').setAttribute('aria-hidden', 'true'); }
$('#sheetX').addEventListener('click', closeSheet); $('#scrim').addEventListener('click', closeSheet);
(() => { let y0 = null; const sh = $('#sheet'); sh.addEventListener('touchstart', e => { if ($('#sheetBody').scrollTop <= 0) y0 = e.touches[0].clientY; }, { passive: true }); sh.addEventListener('touchend', e => { if (y0 !== null && e.changedTouches[0].clientY - y0 > 80) closeSheet(); y0 = null; }); })();

const kv = rows => `<div class="kv">${rows.filter(Boolean).map(([k, v]) => `<div class="k">${k}</div><div class="v">${v}</div>`).join('')}</div>`;
const posText = h => h.alt > 0 ? `${C.azText(h.az)}・仰角 ${Math.round(h.alt)}°（${C.fists(h.alt)}）` : `${C.azText(h.az)}・在地平線下，現在看不到`;
const findBtn = o => `<div class="acts"><button class="btn primary" id="findIt" data-o='${esc(JSON.stringify(o))}'>帶我找它</button></div>`;

app.showInfo = o => {
  const now = app.now(), obs = C.observer(app.loc);
  let html = '';
  if (o.type === 'body') {
    const b = o.body, info = C.bodyInfo(b, now, obs), rs = C.nextRiseSet(b, obs, now);
    const distKm = info.dist * A.KM_PER_AU;
    const lightMin = info.dist * 499.005 / 60;
    const con = info.con && catalog.cons[info.con];
    const rows = [
      ['現在位置', posText(info)],
      b !== 'Sun' && ['亮度', `${C.magText(info.mag)}<span class="muted">（數字越小越亮；肉眼極限約 6 等）</span>`],
      ['距離', `${C.fmtKm(distKm)}${b !== 'Moon' ? `<span class="muted">（光要走 ${lightMin < 1 ? Math.round(lightMin * 60) + ' 秒' : lightMin.toFixed(1) + ' 分鐘'}）</span>` : ''}`],
      con && b !== 'Sun' && ['在哪個星座', con.zh],
      ['下次升起', C.whenText(rs.rise, now)], ['下次落下', C.whenText(rs.set, now)],
    ];
    if (b === 'Moon') { const m = C.moonInfo(obs, now); rows.splice(1, 0, ['月相', `${m.name}・亮面 ${Math.round(m.frac * 100)}%・月齡 ${m.age.toFixed(1)} 天`]); rows.push(['接下來', m.next.slice(0, 2).map(x => `${C.QNAME[x.q]} ${C.mdw(x.date)}`).join('、')]); }
    if (['Venus', 'Mercury'].includes(b)) rows.push(['被照亮的比例', `${Math.round(info.phase * 100)}%（用望遠鏡看會像月亮一樣有盈虧）`]);
    html = `<h3>${C.ZH[b]}</h3><div class="sub">${b === 'Sun' ? '恆星' : b === 'Moon' ? '地球的衛星' : '行星'}</div><div class="story">${esc(PLANET_INFO[b])}</div>${kv(rows)}${b !== 'Sun' ? findBtn(o) : ''}`;
  } else if (o.type === 'star') {
    const s = catalog.stars[o.i], n = catalog.names[s[4]] || {};
    const h = C.starHorizon(s[0] / 15, s[1], now, obs), rs = C.starRiseSet(s[0], s[1], obs, now);
    const con = catalog.cons[n.c || (() => { try { return A.Constellation(s[0] / 15, s[1]).symbol; } catch (e) { return ''; } })()];
    const title = n.zh || n.en || `${con ? con.zh : ''}的一顆星`;
    const year = new Date().getFullYear();
    const rows = [
      ['現在位置', posText(h)],
      ['亮度', `${s[2].toFixed(2)} 等<span class="muted">（數字越小越亮）</span>`],
      ['顏色', C.bvText(s[3])],
      ['距離', s[5] ? `約 ${C.fmtLy(s[5])}${s[5] < year ? `<br><span class="muted">你現在看到的光，大約是西元 ${s[5] < 1 ? year : Math.round(year - s[5])} 年左右出發的</span>` : ''}` : '<span class="muted">距離測量誤差太大，不標示</span>'],
      con && ['所屬星座', con.zh],
      rs.always ? ['升落', '在這個緯度永遠不會落下（拱極星）'] : rs.never ? ['升落', '在這個緯度永遠不會升起'] : ['下次升起／落下', `${C.whenText(rs.rise, now)}／${C.whenText(rs.set, now)}`],
      n.en && ['英文名', esc(n.en) + (n.d ? `（${esc(n.d)} ${con ? esc(con.la) : ''}）` : '')],
    ];
    html = `<h3>${esc(title)}</h3><div class="sub">${n.alt ? `中國星名：${esc(n.alt)}・` : ''}恆星</div>${n.note ? `<div class="story">${esc(n.note)}</div>` : ''}${kv(rows)}${findBtn(o)}`;
  } else if (o.type === 'con') {
    const c = catalog.cons[o.ab], st = STORIES[o.ab];
    const h = C.starHorizon(c.lbl[0] / 15, c.lbl[1], now, obs);
    const bright = catalog.stars.filter(s => (catalog.names[s[4]] || {}).c === o.ab && (catalog.names[s[4]] || {}).zh).slice(0, 4).map(s => catalog.names[s[4]].zh);
    const bm = C.bestMonth(c.lbl[0], app.loc.lon);
    html = `<h3>${esc(c.zh)}</h3><div class="sub">${esc(c.la)}・全天 88 星座之一</div>
      ${st ? `<div class="story">${esc(st.s)}</div><p class="tip"><b>怎麼認：</b>${esc(st.tip)}</p>` : `<p class="tip">這是一個比較暗、不容易辨認的星座。</p>`}
      ${kv([['現在位置', posText(h)], ['最佳觀賞', `${bm} 月前後的晚上 9 點左右，會出現在${app.loc.lat >= 0 ? (c.lbl[1] > app.loc.lat ? '北方' : '南方') : (c.lbl[1] > app.loc.lat ? '北方' : '南方')}天空最高處`], bright.length && ['亮星', bright.join('、')]])}${findBtn(o)}`;
    sky.selected = 'con:' + o.ab;
  } else if (o.type === 'sat') {
    const s = app.sats.find(x => x.id === o.id); if (!s) return;
    const l = look(s, now, app.loc);
    const nx = passes(s, app.loc, now, new Date(now.getTime() + 2 * 864e5), { max: 6 }).find(p => p.visible);
    html = `<h3>${esc(s.name)}</h3><div class="sub">${s.kind === 'rb' ? '火箭殘骸（發射後留在軌道上的火箭上節）' : '人造衛星'}${s.name !== s.raw ? `・${esc(s.raw)}` : ''}</div>
      ${s.id === 25544 ? '<div class="story">國際太空站：人類在太空中長期有人居住的實驗室，每約 90 分鐘繞地球一圈。晚上看起來像一顆不閃爍、快速移動的亮星。</div>' : ''}
      ${kv([['現在位置', l ? posText(l) : '—'], l && ['高度', `${Math.round(l.height)} 公里`], l && ['速度', `每秒 ${l.speed.toFixed(1)} 公里`], l && ['陽光', l.lit ? '正被陽光照亮（天色暗時肉眼可能看得到）' : '在地球的影子裡，看不到'],
        ['下次肉眼可見', nx ? `${C.whenText(nx.visStart || nx.start, now)} 從${C.dir8(nx.visStartAz ?? nx.startAz)}方出現，最高仰角 ${Math.round(nx.maxAlt)}°` : '未來 2 天沒有適合肉眼觀看的通過'],
        ['軌道資料日期', C.ymd(s.epoch)]])}${findBtn(o)}`;
  }
  openSheet(html);
  const f = $('#findIt'); if (f) f.addEventListener('click', () => startGuide(JSON.parse(f.dataset.o)));
};

// ---------------- 今晚 ----------------
let tonightCache = null, brightPassJob = 0;
function whereText() {
  const l = app.loc; return `${esc(l.name || '')} <span class="muted">${l.lat.toFixed(3)}°, ${l.lon.toFixed(3)}°${C.getTZ() ? '' : ''}</span>`;
}
function renderTonight(force) {
  if (!app.loc || !catalog) return;
  $('#tnWhere').innerHTML = whereText();
  const now = new Date();
  const obs = C.observer(app.loc);
  const win = C.tonightWindow(obs, now);
  const sun = C.sunTimes(obs, win ? win.start : now);
  const moon = C.moonInfo(obs, now);
  const mrs = C.nextRiseSet('Moon', obs, win ? new Date(win.start.getTime() - 6 * 3600e3) : now);
  const pl = C.planetsTonight(obs, win);
  const sh = C.showersSoon(obs, now);
  const ev = C.upcomingEvents(obs, now).slice(0, 6);
  const parts = [];
  // 天黑與雲量
  parts.push(`<div class="card"><h2>天色${win && win.nowIsNight ? '<span class="badge">現在是晚上</span>' : ''}</h2>
    <div class="grid2">
      <div class="stat"><div class="k">日落</div><div class="v">${C.hm(sun.set)}</div><div class="s">${sun.set ? C.relDay(sun.set, now) : ''}</div></div>
      <div class="stat"><div class="k">天全黑（天文暗夜）</div><div class="v">${C.hm(sun.astroDusk)}</div><div class="s">適合看暗星和銀河</div></div>
      <div class="stat"><div class="k">天開始亮</div><div class="v">${C.hm(sun.astroDawn)}</div><div class="s">${sun.astroDawn ? C.relDay(sun.astroDawn, now) : ''}</div></div>
      <div class="stat"><div class="k">日出</div><div class="v">${C.hm(sun.rise)}</div><div class="s">${sun.rise ? C.relDay(sun.rise, now) : ''}</div></div>
    </div>
    ${cloudHTML(win, now)}
  </div>`);
  // 月亮
  parts.push(`<div class="card"><h2>月亮</h2><div class="row"><canvas class="moonc" width="120" height="120" style="width:60px;height:60px"></canvas>
    <div class="main"><div class="t1">${moon.name}・亮面 ${Math.round(moon.frac * 100)}%</div>
    <div class="t2">月齡 ${moon.age.toFixed(1)} 天・升起 ${C.whenText(mrs.rise, now)}・落下 ${C.whenText(mrs.set, now)}</div>
    <div class="t2">${moon.frac > 0.6 ? '月光很亮，暗星和銀河會比較難看到。' : moon.frac < 0.25 ? '月光微弱，是看星星的好時機。' : ''}</div></div></div>
    <div class="t2 muted" style="margin-top:6px">${moon.next.map(x => `${C.QNAME[x.q]} ${C.mdw(x.date)}`).join('・')}</div></div>`);
  // 行星
  parts.push(`<div class="card"><h2>今晚看得到的行星</h2>${pl.length ? pl.map(p => `<div class="row"><div class="ic" style="background:${C.PCOLOR[p.body]}">${C.ZH[p.body][0]}</div>
     <div class="main"><div class="t1">${C.ZH[p.body]} ${p.naked ? '<span class="badge">肉眼可見</span>' : '<span class="badge dim">需要望遠鏡</span>'}</div>
     <div class="t2">${C.hm(p.first)}–${C.hm(p.last)} 可見；最高在 ${C.hm(p.best.date)}，${C.azText(p.best.az)}、仰角 ${Math.round(p.best.alt)}°<br>亮度 ${C.magText(p.mag)}${p.con && catalog.cons[p.con] ? `・在${catalog.cons[p.con].zh}` : ''}</div></div>
     <button class="go" data-find='{"type":"body","body":"${p.body}"}'>找它</button></div>`).join('') : '<p>今晚沒有行星升到夠高的位置（仰角 8° 以上）。</p>'}
     <div class="src">「可見時段」指天黑後（太陽低於地平線 6°）行星仰角高於 8° 的時間。</div></div>`);
  // 太空站
  parts.push(`<div class="card" id="issCard"><h2>國際太空站飛過<span class="tag">未來 3 天</span></h2><div id="issBody"><p class="muted">計算中…</p></div></div>`);
  parts.push(`<div class="card" id="satCard"><h2>今晚明亮的衛星<span class="tag">肉眼可見的通過</span></h2><div id="satBody"><p class="muted">計算中…</p></div></div>`);
  // 流星雨
  parts.push(`<div class="card"><h2>流星雨</h2>${sh.length ? sh.map(s => `<div class="row"><div class="main"><div class="t1">${s.n} ${s.active ? '<span class="badge">活躍中</span>' : `<span class="badge dim">${Math.ceil(s.days)} 天後</span>`}</div>
    <div class="t2">極大期約 ${C.md(s.peak)}（每年可能差一天）・理想狀況每小時約 ${s.zhr} 顆<br>${s.best ? `輻射點在 ${C.hm(s.best.date)} 左右最高（${C.azText(s.best.az)}、仰角 ${Math.round(s.best.alt)}°）` : '在這裡輻射點不會升起'}・極大期月光 ${Math.round(s.moon * 100)}%${s.moon > 0.6 ? '（月光干擾大）' : ''}</div></div></div>`).join('') : '<p>未來 45 天沒有主要流星雨。</p>'}
    <div class="src">流星雨日期與每小時數量（ZHR）取自國際流星組織（IMO）的年度常態值；實際看到的數量通常少很多，光害越少越多。</div></div>`);
  // 天象
  parts.push(`<div class="card"><h2>接下來的天象</h2>${ev.length ? ev.map(e => `<div class="row"><div class="main"><div class="t1">${e.title} <span class="muted">${C.ymd(e.date)} ${C.hm(e.date)}</span></div><div class="t2">${e.desc}</div></div></div>`).join('') : '<p>一年內沒有找到。</p>'}</div>`);
  // 太陽活動
  parts.push(`<div class="card"><h2>太陽活動<span class="tag">NOAA</span></h2><div id="xray"><p class="muted">讀取中…</p></div></div>`);
  parts.push(`<div class="src" style="text-align:center;margin:4px 0 10px">所有位置與時間都在你的手機上計算（astronomy-engine、satellite.js）。時間為當地時間${C.getTZ() ? `（${C.getTZ()}）` : ''}。</div>`);
  $('#tnBody').innerHTML = parts.join('');
  document.querySelectorAll('#tnBody [data-find]').forEach(b => b.addEventListener('click', () => { showView('v-sky'); startGuide(JSON.parse(b.dataset.find)); }));
  const mc = $('.moonc'); if (mc) drawMoonIcon(mc, moon);
  bindCloudTips();
  setTimeout(() => { renderISS(now); renderBrightSats(win, now); }, 30);
  loadXray();
}
function cloudHTML(win, now) {
  const w = app.weather;
  if (!w || w.loc !== app.loc) return '<p class="muted" style="margin-top:10px">雲量預報讀取中…</p>';
  if (w.error) return '<p class="err" style="margin-top:10px">雲量預報暫時抓不到。</p>';
  const start = win ? win.start.getTime() - 2 * 3600e3 : now.getTime();
  const end = win ? win.end.getTime() + 3600e3 : now.getTime() + 12 * 3600e3;
  const idx = w.times.map((t, i) => i).filter(i => w.times[i].getTime() >= start - 1 && w.times[i].getTime() <= end);
  if (!idx.length) return '';
  const nightIdx = idx.filter(i => win && w.times[i] >= win.start && w.times[i] <= win.end);
  const avg = nightIdx.length ? Math.round(nightIdx.reduce((a, i) => a + w.cloud[i], 0) / nightIdx.length) : null;
  const best = nightIdx.length ? nightIdx.reduce((a, i) => w.cloud[i] < w.cloud[a] ? i : a, nightIdx[0]) : null;
  const verdict = avg === null ? '' : avg < 25 ? '天空大致晴朗，適合觀星' : avg < 60 ? '部分有雲，可以找雲縫' : '雲很多，可能不太看得到';
  return `<div style="margin-top:14px;font-size:15px;font-weight:700">今晚雲量${avg !== null ? ` 平均 ${avg}%・${verdict}` : ''}</div>
    ${best !== null ? `<div class="t2 muted">雲最少的時候：${C.hm(w.times[best])}（${w.cloud[best]}%）</div>` : ''}
    <div class="cloud" role="img" aria-label="每小時雲量長條圖">${idx.map(i => `<div class="b ${nightIdx.includes(i) ? 'night' : ''}" style="height:${Math.max(3, w.cloud[i])}%" data-tip="${C.hm(w.times[i])} 雲量 ${w.cloud[i]}%"></div>`).join('')}</div>
    <div class="cloud-x">${idx.map((i, k) => `<span>${k % 3 === 0 ? C.hm(w.times[i]).slice(0, 2) : ''}</span>`).join('')}</div>
    <div class="src">長條越高雲越多（0–100%），較亮的長條是天黑後的時段。點長條看數字。來源：Open-Meteo 天氣預報。</div>`;
}
function bindCloudTips() {
  const box = $('.cloud'); if (!box) return;
  box.addEventListener('click', e => {
    const b = e.target.closest('.b'); box.querySelectorAll('.cloud-tip').forEach(x => x.remove()); if (!b) return;
    const t = document.createElement('div'); t.className = 'cloud-tip'; t.textContent = b.dataset.tip;
    t.style.left = (b.offsetLeft + b.offsetWidth / 2) + 'px'; box.appendChild(t);
  });
}
function drawMoonIcon(cv, m) {
  const ctx = cv.getContext('2d'), r = 54, k = m.frac; ctx.translate(60, 60);
  ctx.fillStyle = '#2a2c33'; ctx.beginPath(); ctx.arc(0, 0, r, 0, 7); ctx.fill();
  // 北半球：漸盈時右邊亮；南半球相反
  if (m.phaseAngle > 180 !== (app.loc.lat < 0)) ctx.scale(-1, 1);
  ctx.fillStyle = '#f4f1e4'; ctx.beginPath(); ctx.arc(0, 0, r, -Math.PI / 2, Math.PI / 2, false);
  ctx.ellipse(0, 0, Math.max(0.01, r * Math.abs(1 - 2 * k)), r, 0, Math.PI / 2, -Math.PI / 2, k < 0.5); ctx.fill();
}
function passRow(p, now, showName) {
  const vs = p.visStart || p.start, ve = p.visEnd || p.end;
  return `<div class="row"><div class="main"><div class="t1">${showName ? esc(p.sat.name) + (p.sat.kind === 'rb' ? '<span class="muted">（火箭殘骸）</span>' : '') + '　' : ''}${C.whenText(vs, now)} ${p.visible ? '<span class="badge">肉眼可見</span>' : '<span class="badge dim">天色太亮或在地影中</span>'}</div>
    <div class="t2">從${C.dir8(p.visStartAz ?? p.startAz)}方出現 → 最高 ${Math.round(p.maxAlt)}°（${C.dir8(p.maxAz)}方，${C.hm(p.max)}）→ ${C.dir8(p.visEndAz ?? p.endAz)}方消失 ${C.hm(ve)}・約 ${Math.max(1, Math.round((ve - vs) / 60e3))} 分鐘</div></div>
    <button class="go" data-sat="${p.sat.id}">找它</button></div>`;
}
function bindSatBtns(el) { el.querySelectorAll('[data-sat]').forEach(b => b.addEventListener('click', () => { const id = +b.dataset.sat; showView('v-sky'); startGuide({ type: 'sat', id }); })); }
function tleNote() {
  if (!app.tle) return '';
  const age = (Date.now() - Date.parse(app.tle.fetched)) / 864e5;
  return `<div class="src">軌道資料：CelesTrak，雲端於 ${C.mdhm(new Date(app.tle.fetched))} 更新${age > 3 ? '（資料偏舊，預測誤差可能變大）' : ''}。通過時間在手機上用 SGP4 計算。</div>`;
}
function renderISS(now) {
  const el = $('#issBody'); if (!el) return;
  const iss = app.sats.find(s => s.id === 25544);
  if (!iss) { el.innerHTML = '<p class="err">衛星軌道資料暫時抓不到。</p>'; return; }
  const ps = passes(iss, app.loc, now, new Date(now.getTime() + 3 * 864e5));
  const vis = ps.filter(p => p.visible);
  el.innerHTML = (vis.length ? vis.map(p => passRow(p, now)).join('') : `<p>未來 3 天沒有適合肉眼觀看的通過（太空站經過時天色太亮，或剛好在地球影子裡）。共有 ${ps.length} 次經過但看不到。</p>`) + tleNote();
  bindSatBtns(el);
}
function renderBrightSats(win, now) {
  const el = $('#satBody'); if (!el) return;
  if (!win) { el.innerHTML = '<p>這裡今晚沒有天黑的時段。</p>'; return; }
  const job = ++brightPassJob;
  const list = app.sats.filter(s => s.id !== 25544);
  const found = []; let i = 0;
  const start = new Date(Math.max(win.start.getTime(), now.getTime())), end = win.end;
  if (start >= end) { el.innerHTML = '<p>今晚的天黑時段已經結束。</p>'; return; }
  const step = () => {
    if (job !== brightPassJob) return;
    const t0 = performance.now();
    while (i < list.length && performance.now() - t0 < 30) {
      for (const p of passes(list[i], app.loc, start, end, { step: 30e3, minAlt: 25 })) if (p.visible) found.push(p);
      i++;
    }
    if (i < list.length) { el.innerHTML = `<p class="muted">計算中…（${i}/${list.length}）</p>`; setTimeout(step, 0); return; }
    found.sort((a, b) => b.maxAlt - a.maxAlt);
    const top = found.slice(0, 6).sort((a, b) => (a.visStart || a.start) - (b.visStart || b.start));
    el.innerHTML = (top.length ? top.map(p => passRow(p, now, true)).join('') : '<p>今晚沒有找到仰角夠高、又被陽光照亮的明亮衛星通過。</p>')
      + `<div class="src">從 CelesTrak「最亮衛星」名單（${list.length} 顆）中，挑出天黑後被陽光照亮、仰角超過 25° 的通過，依高度排前 6 名。衛星名稱為國際編目原名。</div>`;
    bindSatBtns(el);
  };
  step();
}
async function loadXray() {
  const el = $('#xray'); if (!el) return;
  try {
    const j = await getJSON('https://services.swpc.noaa.gov/json/goes/primary/xrays-6-hour.json', { timeout: 10000 });
    const L = j.filter(d => d.energy === '0.1-0.8nm' && d.flux > 0); const last = L[L.length - 1];
    const cls = f => { for (const [c, b] of [['X', 1e-4], ['M', 1e-5], ['C', 1e-6], ['B', 1e-7], ['A', 1e-8]]) if (f >= b) return c + (f / b).toFixed(1); return 'A0.0'; };
    const c = cls(last.flux); const txt = { A: '非常平靜', B: '平靜', C: '有小型閃焰', M: '有中型閃焰，可能影響短波通訊', X: '有大型閃焰' }[c[0]];
    const mx = L.reduce((a, d) => d.flux > a.flux ? d : a, L[0]);
    el.innerHTML = `<p style="color:var(--tx)"><b style="font-size:20px">${c}</b>　${txt}</p><p>過去 6 小時最強：${cls(mx.flux)}（${C.hm(new Date(mx.time_tag))}）</p>
      <div class="src">GOES 衛星 X 射線強度，${C.mdhm(new Date(last.time_tag))} 測得。來源：NOAA 太空天氣預報中心（SWPC）。</div>`;
  } catch (e) { el.innerHTML = '<p class="err">太陽活動資料暫時抓不到。</p>'; }
}

// ---------------- 地點（地圖） ----------------
let map, marker, picked = null;
function initMap() {
  if (map) { setTimeout(() => map.invalidateSize(), 50); return; }
  map = L.map('map', { zoomControl: false, attributionControl: true }).setView([app.loc.lat, app.loc.lon], 7);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '© OpenStreetMap 貢獻者' }).addTo(map);
  map.attributionControl.setPrefix('');
  map.on('click', e => pickPlace({ lat: e.latlng.lat, lon: e.latlng.lng, name: null }, false));
  renderRecent();
  setTimeout(() => map.invalidateSize(), 80);
}
async function pickPlace(p, fly = true) {
  picked = { lat: p.lat, lon: p.lon, h: 0, name: p.name, src: 'pick' };
  if (marker) marker.setLatLng([p.lat, p.lon]); else marker = L.marker([p.lat, p.lon]).addTo(map);
  if (fly) map.setView([p.lat, p.lon], Math.max(map.getZoom(), 9));
  $('#pcName').textContent = p.name || '讀取地名中…';
  $('#pcSub').textContent = `${p.lat.toFixed(4)}°, ${p.lon.toFixed(4)}°`;
  $('#pcSky').disabled = $('#pcTonight').disabled = false;
  $('#results').classList.add('hidden');
  if (!p.name) {
    const me = picked;
    try {
      const j = await getJSON(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${p.lat}&lon=${p.lon}&zoom=14&accept-language=zh-TW`, { timeout: 8000 });
      const a = j.address || {};
      const nm = [a.city || a.county || a.state, a.city_district || a.suburb || a.town || a.village || a.hamlet || a.peak].filter(Boolean);
      me.name = j.name && !nm.includes(j.name) && j.name.length < 20 ? (nm[0] ? nm[0] + ' ' : '') + j.name : nm.join('') || j.display_name?.split(',')[0] || null;
    } catch (e) { }
    if (picked === me) $('#pcName').textContent = me.name || '（未知地名）';
    if (!me.name) me.name = `${p.lat.toFixed(2)}°, ${p.lon.toFixed(2)}°`;
  }
}
async function search() {
  const q = $('#q').value.trim(); if (!q) return;
  const box = $('#results'); box.classList.remove('hidden'); box.innerHTML = '<button disabled>搜尋中…</button>';
  let res = [];
  try {
    const j = await getJSON(`https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(q)}&limit=8&accept-language=zh-TW`, { timeout: 9000 });
    res = j.map(r => ({ lat: +r.lat, lon: +r.lon, name: r.name || r.display_name.split(',')[0], full: r.display_name }));
  } catch (e) {
    try { // 備援：Photon（也是 OpenStreetMap 資料）
      const j = await getJSON(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=8`, { timeout: 9000 });
      res = j.features.map(f => ({ lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0], name: f.properties.name, full: [f.properties.name, f.properties.city, f.properties.state, f.properties.country].filter(Boolean).join('，') }));
    } catch (e2) { box.innerHTML = '<button disabled>搜尋服務暫時抓不到，請直接在地圖上點選</button>'; return; }
  }
  if (!res.length) { box.innerHTML = '<button disabled>找不到這個地點，換個關鍵字試試</button>'; return; }
  box.innerHTML = res.map((r, i) => `<button data-i="${i}">${esc(r.name)}<small>${esc(r.full)}</small></button>`).join('');
  box.querySelectorAll('button[data-i]').forEach(b => b.addEventListener('click', () => { const r = res[+b.dataset.i]; $('#q').blur(); pickPlace(r); }));
}
$('#qGo').addEventListener('click', search);
$('#q').addEventListener('keydown', e => { if (e.key === 'Enter') search(); });
function usePicked(view) {
  if (!picked) return;
  const loc = { ...picked, name: picked.name || `${picked.lat.toFixed(2)}°, ${picked.lon.toFixed(2)}°` };
  const rec = store.get('recent', []).filter(r => Math.abs(r.lat - loc.lat) > 1e-3 || Math.abs(r.lon - loc.lon) > 1e-3);
  rec.unshift({ lat: loc.lat, lon: loc.lon, name: loc.name }); store.set('recent', rec.slice(0, 6));
  setLocation(loc); renderRecent(); showView(view);
  toast(`已切換到：${loc.name}`);
}
$('#pcSky').addEventListener('click', () => usePicked('v-sky'));
$('#pcTonight').addEventListener('click', () => usePicked('v-tonight'));
$('#pcMe').addEventListener('click', async () => {
  toast('定位中…');
  const l = await locateMe(true);
  if (l) { setLocation(l); if (map) { map.setView([l.lat, l.lon], 9); pickPlace({ lat: l.lat, lon: l.lon, name: '我的位置' }, true); } toast('已回到你的位置'); }
  else toast('無法取得定位。請到「設定 › 隱私權 › 定位服務」允許 Safari 使用定位。', 5000);
});
$('#locPill').addEventListener('click', () => showView('v-place'));
function renderRecent() {
  const rec = store.get('recent', []);
  $('#recent').innerHTML = rec.map((r, i) => `<button class="chip" data-i="${i}">${esc(r.name)}</button>`).join('');
  $('#recent').querySelectorAll('button').forEach(b => b.addEventListener('click', () => pickPlace(rec[+b.dataset.i])));
}

// ---------------- 今天拍到的畫面 ----------------
let gibsMap = null, gibsLayer = null, gibsState = { layer: 'VIIRS_NOAA20_CorrectedReflectance_TrueColor', back: 1 };
const GIBS_NAMES = { VIIRS_NOAA20_CorrectedReflectance_TrueColor: 'NOAA-20 衛星', VIIRS_NOAA21_CorrectedReflectance_TrueColor: 'NOAA-21 衛星', MODIS_Aqua_CorrectedReflectance_TrueColor: 'Aqua 衛星', VIIRS_NOAA20_DayNightBand: '夜間燈光（NOAA-20）' };
const isoDay = d => d.toISOString().slice(0, 10);
function renderImagery() {
  if (!app.loc) return;
  const sp = app.space || {};
  const ago = iso => iso ? C.mdhm(new Date(iso)) : '—';
  const parts = [];
  // GIBS
  parts.push(`<div class="card"><h2>衛星看這裡<span class="tag">NASA GIBS</span></h2>
    <div class="chips" id="gibsDays"></div><div class="chips" id="gibsLayers"></div>
    <div id="gibsMap"></div><div class="imgcap" id="gibsCap"></div>
    <div class="src">真實色彩衛星影像，衛星每天大約下午（夜間燈光為半夜）經過一次，所以「今天」的影像可能還沒拍完而出現空白。日期為世界標準時間（UTC）。來源：NASA Worldview / GIBS。</div></div>`);
  // EPIC
  parts.push(`<div class="card"><h2>從 150 萬公里外看地球<span class="tag">NASA EPIC</span></h2><div id="epicBody"><p class="muted">讀取中…</p></div></div>`);
  // SDO
  const sdoT = (sp.sdo && sp.sdo.updated) || {};
  const SD = [['0171', '171 Å 極紫外光：日冕裡的磁力線圈環'], ['0193', '193 Å 極紫外光：日冕與「冕洞」（暗區）'], ['0304', '304 Å 極紫外光：色球層與日珥'], ['HMIIC', '可見光：太陽表面與太陽黑子']];
  parts.push(`<div class="card"><h2>太陽現在的樣子<span class="tag">NASA SDO</span></h2><div class="sdo">${SD.map(([k, t]) => `<figure><img loading="lazy" alt="${t}" src="https://sdo.gsfc.nasa.gov/assets/img/latest/latest_512_${k}.jpg" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'err',textContent:'暫時抓不到'}))"><figcaption>${t}</figcaption></figure>`).join('')}</div>
    <div class="src">太陽動力學觀測衛星（SDO）最新影像，官方約每 15 分鐘更新；影像下緣印有拍攝時間（UTC）。${sdoT['0193'] ? `雲端最近一次確認更新：${ago(sdoT['0193'])}。` : ''}</div></div>`);
  // APOD
  const a = sp.apod;
  parts.push(`<div class="card"><h2>每日一天文圖<span class="tag">NASA APOD</span></h2>${a ? `
    ${a.media === 'image' ? `<a href="${esc(a.hd)}" target="_blank" rel="noopener"><div class="imgbox"><img loading="lazy" src="${esc(a.img)}" alt="${esc(a.title)}" onerror="this.parentNode.innerHTML='<p class=err>圖片暫時抓不到</p>'"></div></a>` : `<p><a class="more" href="${esc(a.link)}" target="_blank" rel="noopener">今天是影片或互動內容，點這裡到 NASA 網站觀看</a></p>`}
    <div style="font-size:18px;font-weight:800;margin-top:10px">${esc(a.title_zh || a.title)}</div><div class="muted">${esc(a.title)}・${esc(a.date)}</div>
    <div class="expl" id="apodTxt">${esc(a.explanation_zh || a.explanation)}</div>
    ${a.explanation_zh ? '<button class="more" id="apodOrig">看英文原文</button>' : ''}
    <div class="src">${a.explanation_zh ? '中文為機器翻譯，可能有不精確之處。' : ''}影像來源：${esc(a.credit)}。<a href="${esc(a.link)}" target="_blank" rel="noopener">NASA APOD 原頁面</a>${a.stale ? '（最近一次更新失敗，顯示的是上一次抓到的內容）' : ''}</div>` : '<p class="err">暫時抓不到。</p>'}</div>`);
  // 哈伯、韋伯
  for (const [k, title] of [['webb', '韋伯太空望遠鏡最新影像'], ['hubble', '哈伯太空望遠鏡精選']]) {
    const d = sp[k];
    parts.push(`<div class="card"><h2>${title}</h2>${d && d.items && d.items.length ? `<div class="gal">${d.items.map(i => `<a href="${esc(i.link)}" target="_blank" rel="noopener"><img loading="lazy" src="${esc(i.img)}" alt="${esc(i.title)}" onerror="this.style.visibility='hidden'"><div class="gt">${esc(i.title_zh || i.title)}</div><div class="gd">${i.date ? '發布於 ' + C.ymd(new Date(i.date)) : ''}</div></a>`).join('')}</div>
      <div class="src">${esc(d.source)}；標題為機器翻譯，點圖片看官方說明。雲端於 ${ago(d.fetched)} 檢查${d.stale ? '（最近一次更新失敗，顯示上一次的內容）' : ''}。</div>` : '<p class="err">暫時抓不到。</p>'}</div>`);
  }
  parts.push(`<div class="src" style="text-align:center;margin:4px 0 10px">${sp.updated ? `雲端資料最後更新：${ago(sp.updated)}・` : ''}下拉可重新整理</div>`);
  $('#imgBody').innerHTML = parts.join('');
  const ob = $('#apodOrig'); if (ob) ob.addEventListener('click', () => { const t = $('#apodTxt'); const orig = ob.textContent.includes('英文'); t.textContent = orig ? a.explanation : a.explanation_zh; ob.textContent = orig ? '看中文翻譯' : '看英文原文'; });
  if (gibsMap) { gibsMap.remove(); gibsMap = null; }
  setupGibs();
  loadEpic();
}
function setupGibs() {
  const sp = app.space || {};
  const layers = (sp.gibs && sp.gibs.layers) || {};
  const avail = Object.keys(GIBS_NAMES).filter(k => !layers[k] || !layers[k].latest || (Date.now() - Date.parse(layers[k].latest)) < 5 * 864e5);
  if (!avail.includes(gibsState.layer)) gibsState.layer = avail[0];
  const days = [0, 1, 2].map(b => new Date(Date.now() - b * 864e5));
  $('#gibsDays').innerHTML = days.map((d, b) => `<button class="chip ${gibsState.back === b ? 'on' : ''}" data-b="${b}">${['今天', '昨天', '前天'][b]} ${isoDay(d).slice(5).replace('-', '/')}</button>`).join('');
  $('#gibsLayers').innerHTML = avail.map(k => `<button class="chip ${gibsState.layer === k ? 'on' : ''}" data-l="${k}">${GIBS_NAMES[k]}</button>`).join('');
  $('#gibsDays').querySelectorAll('button').forEach(b => b.addEventListener('click', () => { gibsState.back = +b.dataset.b; setupGibs(); }));
  $('#gibsLayers').querySelectorAll('button').forEach(b => b.addEventListener('click', () => { gibsState.layer = b.dataset.l; setupGibs(); }));
  const date = isoDay(days[gibsState.back]);
  const meta = layers[gibsState.layer] || {};
  const tms = meta.tms || (gibsState.layer.includes('DayNight') ? 'GoogleMapsCompatible_Level7' : 'GoogleMapsCompatible_Level9');
  const maxZ = +tms.match(/Level(\d+)/)[1];
  const url = `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${gibsState.layer}/default/${date}/${tms}/{z}/{y}/{x}.${meta.ext || (gibsState.layer.includes('DayNight') ? 'png' : 'jpg')}`;
  if (!gibsMap) {
    gibsMap = L.map('gibsMap', { zoomControl: false, attributionControl: false, maxZoom: maxZ + 2 }).setView([app.loc.lat, app.loc.lon], Math.min(6, maxZ));
    L.marker([app.loc.lat, app.loc.lon], { icon: L.divIcon({ className: 'loc-pin', html: '<span></span>', iconSize: [34, 34], iconAnchor: [17, 17] }), interactive: false, keyboard: false }).addTo(gibsMap);
  }
  if (gibsLayer) gibsMap.removeLayer(gibsLayer);
  let ok = 0, bad = 0, empty = 0;
  const night = gibsState.layer.includes('DayNight');
  // 真實色彩圖塊如果整張是黑的，代表那天衛星還沒拍到這一區
  const isEmpty = img => { try { const c = document.createElement('canvas'); c.width = c.height = 16; const x = c.getContext('2d'); x.drawImage(img, 0, 0, 16, 16); const d = x.getImageData(0, 0, 16, 16).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i] + d[i + 1] + d[i + 2]; return s / (d.length / 4) < 12; } catch (e) { return false; } };
  gibsLayer = L.tileLayer(url, { maxNativeZoom: maxZ, maxZoom: maxZ + 2, bounds: [[-85, -180], [85, 180]], crossOrigin: 'anonymous' })
    .on('tileload', e => { ok++; if (!night && isEmpty(e.tile)) empty++; capt(); }).on('tileerror', () => { bad++; capt(); }).addTo(gibsMap);
  const capt = () => {
    const base = `${GIBS_NAMES[gibsState.layer]}・${date}（UTC）拍攝・紅圈是 ${esc(app.loc.name || '目前地點')}${meta.latest ? `・此圖層最新可用日期 ${meta.latest}` : ''}`;
    if (ok === 0 && bad > 2) $('#gibsCap').innerHTML = `<span class="err">${date} 的這個圖層暫時抓不到（可能還沒處理完），請改選前一天。</span>`;
    else if (ok > 3 && empty / ok > 0.6) $('#gibsCap').innerHTML = `<span class="err">${date} 衛星還沒拍到（或還沒處理完）這一區，畫面是黑的；請改選前一天。</span><br>${base}`;
    else $('#gibsCap').innerHTML = base;
  };
  capt();
  setTimeout(() => gibsMap && gibsMap.invalidateSize(), 60);
}
async function loadEpic() {
  const el = $('#epicBody'); if (!el) return;
  let items = null, src = '';
  try { const j = await getJSON('https://epic.gsfc.nasa.gov/api/natural', { timeout: 10000 }); items = j.map(a => { const d = a.date; return { date: d.replace(' ', 'T') + 'Z', lon: a.centroid_coordinates.lon, img: `https://epic.gsfc.nasa.gov/archive/natural/${d.slice(0, 4)}/${d.slice(5, 7)}/${d.slice(8, 10)}/jpg/${a.image}.jpg` }; }); src = '即時'; }
  catch (e) { items = app.space && app.space.epic && app.space.epic.items; src = '雲端快取'; }
  if (!items || !items.length) { el.innerHTML = '<p class="err">暫時抓不到。</p>'; return; }
  // 挑「正面朝向你這個經度」的那一張
  const dl = x => Math.abs(((x - app.loc.lon + 540) % 360) - 180);
  const best = items.reduce((a, b) => dl(b.lon) < dl(a.lon) ? b : a, items[0]);
  el.innerHTML = `<div class="imgbox"><img loading="lazy" src="${best.img}" alt="EPIC 地球全景" onerror="this.parentNode.innerHTML='<p class=err>圖片暫時抓不到</p>'"></div>
    <div class="imgcap">拍攝時間：${C.ymd(new Date(best.date))} ${C.hm(new Date(best.date))}（你的時區）・這一張的中心在經度 ${best.lon.toFixed(0)}°，是當天最接近你所在經度的一張</div>
    <div class="src">DSCOVR 衛星上的 EPIC 相機，在地球與太陽之間約 150 萬公里處拍攝被陽光照亮的整面地球。NASA 通常延遲 1–2 天公開。來源：epic.gsfc.nasa.gov（${src}）。</div>`;
}

// ---------------- 下拉更新 ----------------
function pullToRefresh(view, fn) {
  const ptr = view.querySelector('.ptr'); let y0 = null, dy = 0, busy = false;
  view.addEventListener('touchstart', e => { if (view.scrollTop <= 0 && !busy) { y0 = e.touches[0].clientY; dy = 0; } }, { passive: true });
  view.addEventListener('touchmove', e => { if (y0 === null) return; dy = e.touches[0].clientY - y0; if (dy > 0) { ptr.style.transition = 'none'; ptr.style.height = Math.min(70, dy * 0.5) + 'px'; ptr.querySelector('span').textContent = dy > 120 ? '放開即可更新' : '下拉更新'; } }, { passive: true });
  view.addEventListener('touchend', async () => {
    if (y0 === null) return; y0 = null; ptr.style.transition = '';
    if (dy > 120) { busy = true; ptr.classList.add('loading'); ptr.style.height = '48px'; ptr.querySelector('span').textContent = '更新中…'; try { await fn(); } finally { busy = false; ptr.classList.remove('loading'); ptr.style.height = '0'; } }
    else ptr.style.height = '0';
  });
}
async function refreshAll(withGps = true) {
  const jobs = [loadData(true)];
  if (withGps && app.loc && app.loc.src === 'gps') jobs.push(locateMe(true).then(l => { if (l && app.loc.src === 'gps') { l.name = app.loc.name; l.needName = Math.hypot(l.lat - app.loc.lat, l.lon - app.loc.lon) > 0.05; setLocation(l); } }));
  else if (app.loc) jobs.push(loadWeather(app.loc));
  await Promise.allSettled(jobs);
  lastRefresh = Date.now();
  if ($('#v-tonight').classList.contains('active')) renderTonight();
  if ($('#v-img').classList.contains('active')) renderImagery();
  toast('已更新');
}
pullToRefresh($('#v-tonight'), refreshAll);
pullToRefresh($('#v-img'), refreshAll);
let lastRefresh = Date.now();
document.addEventListener('visibilitychange', () => { if (!document.hidden) { sky.dirty = true; updateTimeText(); if (Date.now() - lastRefresh > 15 * 60e3) refreshAll(); } });

// ---------------- 資料 ----------------
let catalog = null;
async function loadData(bust) {
  const [tle, space] = await Promise.allSettled([getJSON('data/tle.json', { bust }), getJSON('data/space.json', { bust })]);
  if (tle.status === 'fulfilled') { app.tle = tle.value; }
  // 雲端快取太舊（超過 3 天）就直接向 CelesTrak 抓
  if (!app.tle || Date.now() - Date.parse(app.tle.fetched) > 3 * 864e5) {
    try {
      const r = await fetch('https://celestrak.org/NORAD/elements/gp.php?GROUP=visual&FORMAT=tle'); const t = await r.text();
      const r2 = await fetch('https://celestrak.org/NORAD/elements/gp.php?CATNR=25544&FORMAT=tle'); const t2 = await r2.text();
      const L = (t2 + '\n' + t).split(/\r?\n/).filter(x => x.trim()); const sats = [];
      for (let i = 0; i + 2 < L.length + 1; i += 3) if (L[i + 1]?.startsWith('1 ')) sats.push({ name: L[i], l1: L[i + 1], l2: L[i + 2] });
      if (sats.length > 10) app.tle = { fetched: new Date().toISOString(), sats };
    } catch (e) { }
  }
  if (app.tle) app.sats = parseTLE(app.tle.sats);
  if (space.status === 'fulfilled') app.space = space.value;
}

async function boot() {
  try { catalog = await getJSON('data/catalog.json'); sky.setCatalog(catalog); }
  catch (e) { $('#roDir').textContent = '星表載入失敗，請下拉或重新開啟'; }
  const saved = store.get('loc', null);
  await setLocation(saved && saved.lat !== undefined ? saved : TAIPEI);
  loadData(false).then(() => { sky.dirty = true; });
  const l = await locateMe(false);
  if (l) {
    const sameish = saved && saved.src === 'gps' && Math.hypot(saved.lat - l.lat, saved.lon - l.lon) < 0.05;
    if (!saved || saved.src !== 'pick') { if (sameish) { l.name = saved.name; l.needName = false; } setLocation(l); }
  } else if (!saved) {
    toast('沒有取得定位，先顯示台北的天空。可到「地點」分頁選擇任何地方。', 5000);
  }
  const q = new URLSearchParams(location.search).get('tab'); if (q) showView('v-' + q);
}
boot();

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');

// 測試用掛鉤（不影響使用）
app.__lookAt = (az, alt) => { sky.lookAt(az, alt); sky.dirty = true; };
app.__hits = () => sky.hits.map(h => ({ x: h.x, y: h.y, key: h.key, obj: h.obj }));
