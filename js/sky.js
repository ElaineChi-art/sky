// 星空畫面：方向感應 + 立體投影繪製星星、星座、行星、月亮、衛星
import { DEG, ZH, PCOLOR, bvColor, dir8, horizon } from './calc.js';
import { look, sunUnit } from './sats.js';
const A = window.Astronomy;

const v3 = (x, y, z) => ({ x, y, z });
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const norm = a => { const l = Math.hypot(a.x, a.y, a.z) || 1; return v3(a.x / l, a.y / l, a.z / l); };
const cross = (a, b) => v3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const sub = (a, b) => v3(a.x - b.x, a.y - b.y, a.z - b.z);
const scale = (a, s) => v3(a.x * s, a.y * s, a.z * s);
// 方位角(從北順時針)、仰角 → 東北天(ENU) 向量
export const enu = (az, alt) => v3(Math.sin(az * DEG) * Math.cos(alt * DEG), Math.cos(az * DEG) * Math.cos(alt * DEG), Math.sin(alt * DEG));
export const azalt = e => ({ az: (Math.atan2(e.x, e.y) / DEG + 360) % 360, alt: Math.asin(Math.max(-1, Math.min(1, e.z))) / DEG });
const radec2v = (ra, dec) => [Math.cos(dec * DEG) * Math.cos(ra * DEG), Math.cos(dec * DEG) * Math.sin(ra * DEG), Math.sin(dec * DEG)];

export class Sky {
  constructor(canvas, app) {
    this.cv = canvas; this.ctx = canvas.getContext('2d'); this.app = app;
    this.view = { az: 180, alt: 35 }; // 手動模式的視線
    this.fov = 95;                    // 垂直視角（度）
    this.mode = 'manual';             // manual | sensor
    this.userOffset = 0;              // 手動微調方位
    this.autoOffset = null;           // iOS 指南針校正量
    this.basis = null;                // 感應器得到的 {R,U,F}
    this.hits = []; this.selected = null; this.showLines = true; this.showMW = true; this.showSats = true;
    this.lastCalc = 0; this.bodies = []; this.sats = [];
    this.pointers = new Map();
    this.resize();
    addEventListener('resize', () => this.resize());
    this.bindTouch();
    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
  }

  setCatalog(cat) {
    const n = cat.stars.length;
    this.stars = cat.stars; this.names = cat.names; this.cons = cat.cons;
    this.sv = new Float32Array(n * 3);
    cat.stars.forEach((s, i) => { const v = radec2v(s[0], s[1]); this.sv.set(v, i * 3); });
    this.lines = [];
    for (const [ab, c] of Object.entries(cat.cons)) {
      for (const seg of c.lines) this.lines.push({ ab, pts: seg.map(p => radec2v(p[0], p[1])) });
      c.lv = radec2v(c.lbl[0], c.lbl[1]);
    }
    this.mw = new Float32Array(cat.mw.length * 4);
    cat.mw.forEach((p, i) => { const v = radec2v(p[0], p[1]); this.mw.set([v[0], v[1], v[2], p[2]], i * 4); });
    this.starColor = cat.stars.map(s => bvColor(s[3]));
    this.byHip = new Map(cat.stars.map((s, i) => [s[4], i]));
  }

  resize() {
    const dpr = Math.min(devicePixelRatio || 1, 3);
    const r = this.cv.getBoundingClientRect();
    this.W = r.width; this.H = r.height; this.dpr = dpr;
    this.cv.width = Math.round(r.width * dpr); this.cv.height = Math.round(r.height * dpr);
  }

  // ---------- 方向感應 ----------
  async enableSensors() {
    try {
      if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
        const p = await DeviceOrientationEvent.requestPermission();
        if (p !== 'granted') return 'denied';
      }
    } catch (e) { return 'denied'; }
    if (!this._onOri) {
      this._onOri = e => this.onOrientation(e, false);
      this._onAbs = e => this.onOrientation(e, true);
      addEventListener('deviceorientation', this._onOri);
      addEventListener('deviceorientationabsolute', this._onAbs);
    }
    this.mode = 'sensor'; this.gotSensor = false;
    return new Promise(res => setTimeout(() => res(this.gotSensor ? 'ok' : 'nodata'), 1500));
  }
  disableSensors() { this.mode = 'manual'; if (this.basis) { const f = this.camForward(); const aa = azalt(f); this.view = { az: aa.az, alt: Math.max(-80, Math.min(85, aa.alt)) }; } }

  onOrientation(e, isAbs) {
    if (e.alpha === null || e.beta === null) return;
    if (this.hasAbs && !isAbs && e.webkitCompassHeading === undefined) return; // Android 以 absolute 為主
    if (isAbs) this.hasAbs = true;
    this.gotSensor = true;
    if (this.mode !== 'sensor') return;
    const a = e.alpha * DEG, b = e.beta * DEG, g = e.gamma * DEG;
    const cA = Math.cos(a), sA = Math.sin(a), cB = Math.cos(b), sB = Math.sin(b), cG = Math.cos(g), sG = Math.sin(g);
    // W3C 旋轉矩陣 R = Rz(α)Rx(β)Ry(γ)；裝置 x 右、y 上、z 朝螢幕外
    let R = v3(cA * cG - sA * sB * sG, cG * sA + cA * sB * sG, -cB * sG);
    let U = v3(-cB * sA, cA * cB, sB);
    let F = v3(-(cG * sA * sB + cA * sG), -(sA * sG - cA * cG * sB), -cB * cG); // 背面相機方向
    // 螢幕旋轉（橫拿）
    const ang = ((screen.orientation && screen.orientation.angle) || window.orientation || 0) * DEG;
    if (ang) { const c = Math.cos(ang), s = Math.sin(ang); const R2 = v3(R.x * c - U.x * s, R.y * c - U.y * s, R.z * c - U.z * s); U = v3(R.x * s + U.x * c, R.y * s + U.y * c, R.z * s + U.z * c); R = R2; }
    // iOS：alpha 起點不固定，用 webkitCompassHeading 推出偏移量
    if (typeof e.webkitCompassHeading === 'number' && !isNaN(e.webkitCompassHeading)) {
      this.compassAcc = e.webkitCompassAccuracy;
      const beta = e.beta;
      let rel = null;
      if (Math.abs(beta) < 35 && Math.abs(e.gamma) < 35) rel = Math.atan2(U.x, U.y) / DEG;          // 平放：手機頂端方向
      else if (beta > 50 && beta < 130 && Math.abs(F.z) < 0.8) rel = Math.atan2(F.x, F.y) / DEG;      // 直立：相機方向
      if (rel !== null) {
        const off = e.webkitCompassHeading - rel;
        if (this.autoOffset === null) this.autoOffset = off;
        else { const d = ((off - this.autoOffset + 540) % 360) - 180; this.autoOffset += Math.abs(d) > 30 ? d : d * 0.12; }
      }
    } else if (isAbs || e.absolute) { this.autoOffset = 0; }
    this.rawBasis = { R, U, F };
  }

  // 套用方位偏移與平滑
  updateBasis() {
    if (this.mode !== 'sensor' || !this.rawBasis) return;
    const o = ((this.autoOffset || 0) + this.userOffset) * DEG, c = Math.cos(o), s = Math.sin(o);
    const rot = v => v3(v.x * c + v.y * s, -v.x * s + v.y * c, v.z);
    const t = { R: rot(this.rawBasis.R), U: rot(this.rawBasis.U), F: rot(this.rawBasis.F) };
    if (!this.basis) this.basis = t;
    else {
      const k = 0.25, mix = (p, q) => v3(p.x + (q.x - p.x) * k, p.y + (q.y - p.y) * k, p.z + (q.z - p.z) * k);
      let F = norm(mix(this.basis.F, t.F)), U = mix(this.basis.U, t.U);
      U = norm(sub(U, scale(F, dot(U, F)))); const R = cross(F, U);
      this.basis = { R, U, F };
    }
  }
  camForward() { return this.mode === 'sensor' && this.basis ? this.basis.F : enu(this.view.az, this.view.alt); }
  getBasis() {
    if (this.mode === 'sensor' && this.basis) return this.basis;
    const { az, alt } = this.view;
    const F = enu(az, alt), R = v3(Math.cos(az * DEG), -Math.sin(az * DEG), 0), U = cross(R, F);
    return { R, U, F };
  }
  lookAt(az, alt) { if (this.mode === 'sensor') return; this.view = { az, alt: Math.max(-30, Math.min(85, alt)) }; }

  // ---------- 觸控 ----------
  bindTouch() {
    const cv = this.cv;
    cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t0: performance.now() }); if (this.pointers.size === 2) { const [p, q] = [...this.pointers.values()]; this.pinch = { d: Math.hypot(p.x - q.x, p.y - q.y), fov: this.fov }; } });
    cv.addEventListener('pointermove', e => {
      const p = this.pointers.get(e.pointerId); if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
      if (this.pointers.size >= 2 && this.pinch) {
        const [a, b] = [...this.pointers.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y);
        this.fov = Math.max(15, Math.min(130, this.pinch.fov * this.pinch.d / d)); return;
      }
      const k = this.fov / this.H;
      if (this.mode === 'sensor') { this.userOffset -= dx * k; this.app.onUserOffset && this.app.onUserOffset(this.userOffset); }
      else { this.view.az = (this.view.az - dx * k + 360) % 360; this.view.alt = Math.max(-30, Math.min(88, this.view.alt + dy * k)); }
    });
    const up = e => {
      const p = this.pointers.get(e.pointerId); this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) this.pinch = null;
      if (p && Math.hypot(e.clientX - p.x0, e.clientY - p.y0) < 9 && performance.now() - p.t0 < 500 && this.pointers.size === 0) {
        const r = this.cv.getBoundingClientRect(); this.tap(e.clientX - r.left, e.clientY - r.top);
      }
    };
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', e => { this.pointers.delete(e.pointerId); this.pinch = null; });
    cv.addEventListener('wheel', e => { e.preventDefault(); this.fov = Math.max(15, Math.min(130, this.fov * (1 + e.deltaY * 0.001))); }, { passive: false });
  }

  tap(x, y) {
    let best = null, bd = 1e9;
    for (const h of this.hits) { const d = Math.hypot(h.x - x, h.y - y) - h.r; if (d < 26 && d < bd) { bd = d; best = h; } }
    if (best) { this.selected = best.key; this.app.showInfo(best.obj); return; }
    // 沒點到東西：告訴他這裡是哪個星座
    const e = this.unproject(x, y);
    if (e) { const c = this.conAt(e); if (c) { this.selected = 'con:' + c; this.app.showInfo({ type: 'con', ab: c }); } }
  }
  unproject(px, py) {
    const B = this.getBasis(); const Fs = this.Fs;
    const X = (px - this.W / 2) / Fs, Y = -(py - this.H / 2) / Fs; // = 2x/(1+z)
    const r2 = X * X + Y * Y; const z = (4 - r2) / (4 + r2); const s = (1 + z) / 2;
    const x = X * s, y = Y * s;
    return norm(v3(B.R.x * x + B.U.x * y + B.F.x * z, B.R.y * x + B.U.y * y + B.F.y * z, B.R.z * x + B.U.z * y + B.F.z * z));
  }
  // ENU 向量 → 赤道座標 → 星座
  enuToRaDec(e) {
    const h = v3(e.y, -e.x, e.z); // HOR: x 北, y 西, z 天頂
    const v = A.RotateVector(this.horToEqj, new A.Vector(h.x, h.y, h.z, this.time));
    const ra = (Math.atan2(v.y, v.x) / DEG + 360) % 360, dec = Math.asin(Math.max(-1, Math.min(1, v.z))) / DEG;
    return { ra, dec };
  }
  conAt(e) { if (!this.horToEqj) return null; const { ra, dec } = this.enuToRaDec(e); try { return A.Constellation(ra / 15, dec).symbol; } catch (er) { return null; } }

  // ---------- 每秒更新天體位置 ----------
  recalc(now) {
    const loc = this.app.loc; if (!loc) return;
    const obs = new A.Observer(loc.lat, loc.lon, loc.h || 0);
    this.time = A.MakeTime(now); this.obs = obs;
    const rot = A.Rotation_EQJ_HOR(this.time, obs);
    this.horToEqj = A.InverseRotation(rot);
    // 用旋轉函式算出 EQJ→ENU 的矩陣
    const col = (x, y, z) => { const h = A.RotateVector(rot, new A.Vector(x, y, z, this.time)); return v3(-h.y, h.x, h.z); };
    this.M = [col(1, 0, 0), col(0, 1, 0), col(0, 0, 1)];
    this.bodies = [];
    for (const b of ['Sun', 'Moon', 'Mercury', 'Venus', 'Mars', 'Jupiter', 'Saturn', 'Uranus', 'Neptune']) {
      const h = horizon(b, now, obs);
      let mag = null, frac = null; try { const il = A.Illumination(b, now); mag = il.mag; frac = il.phase_fraction; } catch (e) { }
      this.bodies.push({ type: 'body', body: b, az: h.az, alt: h.alt, e: enu(h.az, h.alt), mag, frac, distAU: h.dist });
    }
    this.sunAlt = this.bodies[0].alt;
    this.sats = [];
    if (this.showSats && this.app.sats) {
      const su = sunUnit(now);
      for (const s of this.app.sats) {
        const l = look(s, now, loc, su);
        if (l && l.alt > 0) this.sats.push({ type: 'sat', sat: s, ...l, e: enu(l.az, l.alt) });
      }
    }
  }

  loop(ts) {
    requestAnimationFrame(this.loop);
    if (!this.stars || !this.app.loc || document.hidden || !this.active) return;
    const now = this.app.now();
    if (ts - this.lastCalc > 1000 || this.dirty) { this.recalc(now); this.lastCalc = ts; this.dirty = false; }
    if (!this.M) return;
    this.updateBasis();
    this.draw();
  }

  draw() {
    const { ctx, W, H, dpr } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const B = this.getBasis();
    this.B = B;
    const Fs = this.Fs = (H / 2) / (2 * Math.tan(this.fov * DEG / 4));
    const cx = W / 2, cy = H / 2;
    const P = e => { const x = dot(e, B.R), y = dot(e, B.U), z = dot(e, B.F); if (z < -0.6) return null; const s = 2 * Fs / (1 + z); return { x: cx + x * s, y: cy - y * s, z }; };
    this.P = P;
    // 天空背景（依太陽高度）
    const sa = this.sunAlt;
    const cam = this.app.cameraOn;
    ctx.clearRect(0, 0, W, H);
    if (!cam) {
      let top, bot;
      if (sa > 0) { top = '#1d4f8f'; bot = '#5b8fc7'; }
      else if (sa > -6) { top = '#14284f'; bot = '#4a4a6e'; }
      else if (sa > -12) { top = '#0a1330'; bot = '#1c2346'; }
      else if (sa > -18) { top = '#060b1e'; bot = '#0e1430'; }
      else { top = '#03050d'; bot = '#0a0f22'; }
      const g = ctx.createLinearGradient(0, 0, 0, H); g.addColorStop(0, top); g.addColorStop(1, bot);
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    } else { ctx.fillStyle = 'rgba(0,0,10,0.25)'; ctx.fillRect(0, 0, W, H); }
    const day = sa > -4 ? Math.min(1, (sa + 4) / 8) : 0; // 0=夜 1=白天
    this.hits = [];
    const labels = new LabelGrid(W, H, this.app.reserved ? this.app.reserved() : []);
    // 合成矩陣：EQJ → 相機
    const M = this.M;
    const K = [B.R, B.U, B.F].map(r => [dot(r, v3(M[0].x, M[0].y, M[0].z)), dot(r, v3(M[1].x, M[1].y, M[1].z)), dot(r, v3(M[2].x, M[2].y, M[2].z))]);
    const PE = (x0, y0, z0) => { const x = K[0][0] * x0 + K[0][1] * y0 + K[0][2] * z0, y = K[1][0] * x0 + K[1][1] * y0 + K[1][2] * z0, z = K[2][0] * x0 + K[2][1] * y0 + K[2][2] * z0; if (z < -0.6) return null; const s = 2 * Fs / (1 + z); return [cx + x * s, cy - y * s, z]; };
    const zoom = Math.sqrt(95 / this.fov);
    // 銀河
    if (this.showMW && day < 0.5 && !cam) {
      ctx.globalCompositeOperation = 'lighter';
      const sz = Math.max(2.2, 3.2 * zoom * 95 / this.fov * 0.6);
      const mw = this.mw;
      for (let i = 0; i < mw.length; i += 4) {
        const p = PE(mw[i], mw[i + 1], mw[i + 2]); if (!p || p[0] < -5 || p[0] > W + 5 || p[1] < -5 || p[1] > H + 5) continue;
        ctx.fillStyle = `rgba(150,170,230,${0.028 * mw[i + 3] * (1 - day * 2)})`;
        ctx.fillRect(p[0] - sz / 2, p[1] - sz / 2, sz, sz);
      }
      ctx.globalCompositeOperation = 'source-over';
    }
    // 星座連線
    if (this.showLines) {
      ctx.lineWidth = 1.1;
      for (const l of this.lines) {
        const sel = this.selected === 'con:' + l.ab;
        ctx.strokeStyle = sel ? 'rgba(255,214,120,0.9)' : `rgba(110,160,255,${0.42 - day * 0.15})`;
        ctx.lineWidth = sel ? 2 : 1.1;
        ctx.beginPath(); let prev = null;
        for (const v of l.pts) { const p = PE(v[0], v[1], v[2]); if (p && prev && p[2] > -0.2 && prev[2] > -0.2) { ctx.moveTo(prev[0], prev[1]); ctx.lineTo(p[0], p[1]); } prev = p; }
        ctx.stroke();
      }
    }
    // 恆星
    const lim = Math.min(6, (3.8 + (95 - this.fov) / 25) - day * 2.5);
    const st = this.stars, sv = this.sv;
    const named = [];
    for (let i = 0; i < st.length; i++) {
      const m = st[i][2]; if (m > lim) break; // 已依亮度排序
      const p = PE(sv[i * 3], sv[i * 3 + 1], sv[i * 3 + 2]);
      if (!p || p[0] < -10 || p[0] > W + 10 || p[1] < -10 || p[1] > H + 10) continue;
      const zE = M[0].z * sv[i * 3] + M[1].z * sv[i * 3 + 1] + M[2].z * sv[i * 3 + 2];
      const r = Math.max(0.55, Math.min(7, (lim + 0.8 - m) * 0.62 * zoom));
      const a = Math.max(0.25, Math.min(1, (lim + 1 - m) / 3)) * (1 - day * 0.6) * (zE < 0 ? 0.35 : 1);
      ctx.globalAlpha = a; ctx.fillStyle = this.starColor[i];
      if (m < 1.5 && !day) { ctx.globalAlpha = a * 0.25; ctx.beginPath(); ctx.arc(p[0], p[1], r * 2.6, 0, 7); ctx.fill(); ctx.globalAlpha = a; }
      ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, 7); ctx.fill();
      if (m < 4.6) { const hip = st[i][4]; this.hits.push({ x: p[0], y: p[1], r: Math.max(r, 4), key: 'star:' + hip, obj: { type: 'star', i, hip } }); }
      const nm = this.names[st[i][4]];
      if (zE > 0.01 && nm && nm.zh && (m < 1.6 || (nm.note && m < 3.2) || (this.fov < 60 && m < 2.6) || (this.fov < 35 && m < 3.6))) named.push({ x: p[0], y: p[1] + r + 12, t: nm.zh, m });
    }
    ctx.globalAlpha = 1;
    // 地面與地平線
    this.drawGround(P, day, cam);
    // 先替行星、月亮、太陽、太空站的名稱保留位置
    for (const b of this.bodies) { const p = P(b.e); if (p && p.z >= 0) { const r = b.body === 'Sun' || b.body === 'Moon' ? Math.max(11, 0.26 * DEG * Fs * 2 / (1 + p.z)) : 5; b._lp = { x: p.x, y: p.y + r + 16 }; b._lpOk = labels.put(b._lp.x, b._lp.y, 44, 16, true); labels.put(p.x, p.y + 6, r * 2 + 4, r * 2 + 6, true); } else b._lp = null; }
    for (const s of this.sats) if (s.sat.kind === 'station') { const p = P(s.e); s._lpOk = p && p.z >= 0 && labels.put(p.x, p.y + 22, s.sat.name.length * 12, 14, true); }
    // 星座名稱
    ctx.font = '600 13px -apple-system, "PingFang TC", sans-serif'; ctx.textAlign = 'center';
    for (const [ab, c] of Object.entries(this.cons)) {
      if (this.fov > 100 && c.rank > 1) continue;
      const p = PE(c.lv[0], c.lv[1], c.lv[2]); if (!p || p[2] < 0.1) continue;
      if (M[0].z * c.lv[0] + M[1].z * c.lv[1] + M[2].z * c.lv[2] < 0.02) continue;
      if (labels.put(p[0], p[1], c.zh.length * 13 + 6, 16)) {
        ctx.fillStyle = this.selected === 'con:' + ab ? 'rgba(255,214,120,1)' : `rgba(150,185,255,${0.85 - day * 0.3})`;
        ctx.fillText(c.zh, p[0], p[1]);
        this.hits.push({ x: p[0], y: p[1] - 4, r: 10, key: 'con:' + ab, obj: { type: 'con', ab }, low: true });
      }
    }
    // 亮星名稱
    ctx.font = '12px -apple-system, "PingFang TC", sans-serif';
    for (const n of named.sort((a, b) => a.m - b.m)) {
      if (labels.put(n.x, n.y, n.t.length * 12 + 4, 14)) { ctx.fillStyle = 'rgba(235,235,245,0.85)'; ctx.fillText(n.t, n.x, n.y); }
    }
    // 衛星
    for (const s of this.sats) {
      const p = P(s.e); if (!p || p.z < 0) continue;
      const big = s.sat.kind === 'station';
      ctx.fillStyle = s.lit ? (big ? '#7cf2c8' : 'rgba(170,240,210,0.9)') : 'rgba(120,140,150,0.6)';
      ctx.beginPath(); ctx.arc(p.x, p.y, big ? 4.5 : 2.2, 0, 7); ctx.fill();
      if (big) { ctx.strokeStyle = 'rgba(124,242,200,0.6)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(p.x, p.y, 9, 0, 7); ctx.stroke(); ctx.font = '600 12px -apple-system, "PingFang TC", sans-serif'; ctx.fillStyle = '#7cf2c8'; if (s._lpOk) ctx.fillText(s.sat.name, p.x, p.y + 22); }
      this.hits.push({ x: p.x, y: p.y, r: big ? 10 : 5, key: 'sat:' + s.sat.id, obj: { type: 'sat', id: s.sat.id } });
    }
    // 行星、月亮、太陽
    for (const b of this.bodies.slice().reverse()) {
      const p = P(b.e); if (!p || p.z < 0) continue;
      ctx.globalAlpha = b.alt < -0.5 ? 0.4 : 1;
      let r;
      if (b.body === 'Sun') { r = Math.max(11, 0.27 * DEG * Fs * 2 / (1 + p.z)); const g = ctx.createRadialGradient(p.x, p.y, r * 0.5, p.x, p.y, r * 4); g.addColorStop(0, 'rgba(255,220,110,0.55)'); g.addColorStop(1, 'rgba(255,220,110,0)'); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p.x, p.y, r * 4, 0, 7); ctx.fill(); ctx.fillStyle = PCOLOR.Sun; ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 7); ctx.fill(); }
      else if (b.body === 'Moon') { r = Math.max(11, 0.26 * DEG * Fs * 2 / (1 + p.z)); this.drawMoon(p, r, b, P); }
      else { r = b.mag < 0 ? 5.5 : b.mag < 2 ? 4.5 : 3.2; ctx.fillStyle = PCOLOR[b.body]; ctx.shadowColor = PCOLOR[b.body]; ctx.shadowBlur = 10; ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 7); ctx.fill(); ctx.shadowBlur = 0; }
      const sel = this.selected === 'body:' + b.body;
      if (sel) { ctx.strokeStyle = '#ffd678'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(p.x, p.y, r + 7, 0, 7); ctx.stroke(); }
      ctx.font = '700 14px -apple-system, "PingFang TC", sans-serif'; ctx.fillStyle = b.body === 'Sun' ? '#ffe28a' : '#fff0c8';
      if (b._lpOk) ctx.fillText(ZH[b.body], p.x, p.y + r + 16);
      this.hits.push({ x: p.x, y: p.y, r: r + 4, key: 'body:' + b.body, obj: { type: 'body', body: b.body } });
      ctx.globalAlpha = 1;
    }
    // 準星
    ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.arc(cx, cy, 18, 0, 7); ctx.moveTo(cx - 28, cy); ctx.lineTo(cx - 20, cy); ctx.moveTo(cx + 20, cy); ctx.lineTo(cx + 28, cy); ctx.moveTo(cx, cy - 28); ctx.lineTo(cx, cy - 20); ctx.moveTo(cx, cy + 20); ctx.lineTo(cx, cy + 28); ctx.stroke();
    // 準星對到的東西
    let aim = null, ad = 40;
    for (const h of this.hits) { if (h.low) continue; const d = Math.hypot(h.x - cx, h.y - cy); if (d < ad) { ad = d; aim = h; } }
    const f = azalt(B.F);
    this.app.onAim && this.app.onAim({ az: f.az, alt: f.alt, aim: aim && aim.obj, con: this.conAt(B.F), day, sunAlt: sa });
  }

  drawGround(P, day, cam) {
    const { ctx, W, H } = this;
    // 地平線在立體投影下是圓（或直線）：取三點求圓
    const pts = [];
    for (let az = 0; az < 360; az += 2) { const p = P(enu(az, 0)); if (p) pts.push(p); }
    ctx.save();
    const nad = P(v3(0, 0, -1)), zen = P(v3(0, 0, 1));
    const three = [0, 120, 240].map(a => { const B = this.B; const e = enu(a + 13, 0); const x = dot(e, B.R), y = dot(e, B.U), z = dot(e, B.F); const s = 2 * this.Fs / (1 + Math.max(z, -0.9999)); return { x: W / 2 + x * s, y: H / 2 - y * s }; });
    const [a, b, c] = three;
    const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
    ctx.beginPath();
    let ok = false;
    if (Math.abs(d) > 1e-6) {
      const ux = ((a.x ** 2 + a.y ** 2) * (b.y - c.y) + (b.x ** 2 + b.y ** 2) * (c.y - a.y) + (c.x ** 2 + c.y ** 2) * (a.y - b.y)) / d;
      const uy = ((a.x ** 2 + a.y ** 2) * (c.x - b.x) + (b.x ** 2 + b.y ** 2) * (a.x - c.x) + (c.x ** 2 + c.y ** 2) * (b.x - a.x)) / d;
      const r = Math.hypot(a.x - ux, a.y - uy);
      if (r < 1e6) {
        ok = true;
        const groundInside = nad ? Math.hypot(nad.x - ux, nad.y - uy) < r : (zen ? Math.hypot(zen.x - ux, zen.y - uy) > r : false);
        if (groundInside) ctx.arc(ux, uy, r, 0, 7);
        else { ctx.rect(-10, -10, W + 20, H + 20); ctx.arc(ux, uy, r, 0, 7, true); }
        ctx.fillStyle = cam ? 'rgba(10,20,15,0.35)' : (day ? 'rgba(28,40,30,0.92)' : 'rgba(8,16,14,0.93)');
        ctx.fill('evenodd');
        ctx.strokeStyle = 'rgba(120,220,170,0.7)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(ux, uy, r, 0, 7); ctx.stroke();
      }
    }
    if (!ok && pts.length > 1) { ctx.strokeStyle = 'rgba(120,220,170,0.7)'; ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.stroke(); }
    ctx.restore();
    // 方位刻度與文字
    ctx.textAlign = 'center';
    for (let az = 0; az < 360; az += 15) {
      const p = P(enu(az, 0)); if (!p || p.z < 0.05 || p.x < -40 || p.x > W + 40) continue;
      const q = P(enu(az, -1.2));
      if (az % 45 === 0) {
        const main = az % 90 === 0;
        ctx.font = `${main ? 800 : 600} ${main ? 18 : 14}px -apple-system, "PingFang TC", sans-serif`;
        ctx.fillStyle = az === 0 ? '#ff7a7a' : main ? '#bff5dc' : 'rgba(191,245,220,0.8)';
        ctx.fillText(dir8(az), p.x, p.y + (main ? 24 : 21));
      } else if (q) {
        ctx.strokeStyle = 'rgba(120,220,170,0.6)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
        ctx.font = '11px -apple-system, sans-serif'; ctx.fillStyle = 'rgba(160,230,200,0.6)'; ctx.fillText(az + '°', p.x, p.y + 18);
      }
    }
  }

  drawMoon(p, r, b, P) {
    const { ctx } = this;
    const sun = this.bodies[0];
    // 太陽在螢幕上的方向（用球面上朝太陽的切線方向）
    const m = b.e, s = sun.e;
    const t = norm(sub(s, scale(m, dot(s, m))));
    const q = P(norm(v3(m.x + t.x * 0.01, m.y + t.y * 0.01, m.z + t.z * 0.01)));
    const ang = q ? Math.atan2(q.y - p.y, q.x - p.x) : 0;
    const k = b.frac ?? 0.5;
    ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(ang);
    const g = ctx.createRadialGradient(0, 0, r, 0, 0, r * 3); g.addColorStop(0, `rgba(240,240,220,${0.18 * k})`); g.addColorStop(1, 'rgba(240,240,220,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, r * 3, 0, 7); ctx.fill();
    ctx.fillStyle = '#2a2c33'; ctx.beginPath(); ctx.arc(0, 0, r, 0, 7); ctx.fill();
    ctx.fillStyle = PCOLOR.Moon; ctx.beginPath();
    ctx.arc(0, 0, r, -Math.PI / 2, Math.PI / 2, false);
    ctx.ellipse(0, 0, Math.max(0.01, r * Math.abs(1 - 2 * k)), r, 0, Math.PI / 2, -Math.PI / 2, k < 0.5);
    ctx.fill(); ctx.restore();
  }
}

// 簡單的標籤避讓
class LabelGrid {
  constructor(W, H, reserved) { this.boxes = []; this.W = W; this.H = H; this.res = reserved || []; }
  put(x, y, w, h, force) {
    const b = { x0: x - w / 2, x1: x + w / 2, y0: y - h, y1: y + 3 };
    if (b.x1 < 0 || b.x0 > this.W || b.y1 < 0 || b.y0 > this.H) return false;
    for (const o of this.res) if (b.x0 < o.x1 && b.x1 > o.x0 && b.y0 < o.y1 && b.y1 > o.y0) return false;
    if (!force) for (const o of this.boxes) if (b.x0 < o.x1 && b.x1 > o.x0 && b.y0 < o.y1 && b.y1 > o.y0) return false;
    this.boxes.push(b); return true;
  }
}
