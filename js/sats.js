// 人造衛星：用 satellite.js（SGP4）在手機上計算位置與通過時間
const S = window.satellite;
const A = window.Astronomy;
const R_EARTH = 6371;

export const SAT_ZH = { 25544: '國際太空站 ISS', 48274: '中國天宮太空站', 20580: '哈伯太空望遠鏡' };

export function parseTLE(list) {
  const out = [];
  for (const t of list) {
    try {
      const rec = S.twoline2satrec(t.l1, t.l2);
      if (rec.error) continue;
      const id = +t.l1.substring(2, 7);
      let name = SAT_ZH[id] || t.name.trim();
      let kind = SAT_ZH[id] ? 'station' : 'sat';
      if (/R\/B|ROCKET|DEB/i.test(t.name)) { kind = 'rb'; }
      out.push({ id, name, raw: t.name.trim(), rec, kind, epoch: epochDate(rec) });
    } catch (e) { }
  }
  return out;
}
function epochDate(rec) {
  const y = rec.epochyr < 57 ? 2000 + rec.epochyr : 1900 + rec.epochyr;
  return new Date(Date.UTC(y, 0, 1) + (rec.epochdays - 1) * 864e5);
}

const gd = loc => ({ longitude: loc.lon * Math.PI / 180, latitude: loc.lat * Math.PI / 180, height: (loc.h || 0) / 1000 });

// 某一時刻的方位、仰角、距離、是否被太陽照到
export function look(sat, date, loc, sunVec) {
  const pv = S.propagate(sat.rec, date);
  if (!pv || !pv.position) return null;
  const gmst = S.gstime(date);
  const ecf = S.eciToEcf(pv.position, gmst);
  const la = S.ecfToLookAngles(gd(loc), ecf);
  const p = pv.position;
  const sv = sunVec || sunUnit(date);
  const s = p.x * sv.x + p.y * sv.y + p.z * sv.z;
  const perp2 = (p.x * p.x + p.y * p.y + p.z * p.z) - s * s;
  const lit = !(s < 0 && perp2 < R_EARTH * R_EARTH);
  const geo = S.eciToGeodetic(p, gmst);
  const v = pv.velocity;
  return { az: la.azimuth * 180 / Math.PI, alt: la.elevation * 180 / Math.PI, range: la.rangeSat, lit,
    height: geo.height, speed: Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z) };
}
export function sunUnit(date) {
  const v = A.GeoVector(A.Body.Sun, date, true);
  const L = Math.hypot(v.x, v.y, v.z);
  return { x: v.x / L, y: v.y / L, z: v.z / L };
}

// 找通過（仰角 > minAlt）
export function passes(sat, loc, start, end, opts = {}) {
  const step = opts.step || 20e3, minAlt = opts.minAlt ?? 10;
  const obs = new A.Observer(loc.lat, loc.lon, loc.h || 0);
  const out = [];
  let cur = null;
  let sunCache = { t: 0 };
  for (let t = start.getTime(); t <= end.getTime(); t += step) {
    const d = new Date(t);
    if (t - sunCache.t > 600e3) sunCache = { t, v: sunUnit(d) };
    const l = look(sat, d, loc, sunCache.v);
    if (!l) { if (sat.rec.error) break; continue; }
    if (l.alt > minAlt) {
      if (!cur) cur = { sat, start: d, startAz: l.az, max: d, maxAlt: l.alt, maxAz: l.az, visSteps: 0, steps: 0 };
      cur.end = d; cur.endAz = l.az; cur.steps++;
      if (l.alt > cur.maxAlt) { cur.max = d; cur.maxAlt = l.alt; cur.maxAz = l.az; }
      // 肉眼可見：衛星被照亮、而觀測者這邊天色夠暗
      if (l.lit) {
        const sa = A.Horizon(d, obs, ...raDecSun(d, obs), 'normal').altitude;
        if (sa < -6) { cur.visSteps++; if (!cur.visStart) { cur.visStart = d; cur.visStartAz = l.az; cur.visStartAlt = l.alt; } cur.visEnd = d; cur.visEndAz = l.az; }
      }
    } else if (cur) {
      cur.visible = cur.visSteps > 0;
      out.push(cur); cur = null;
      if (opts.max && out.length >= opts.max) break;
    }
  }
  if (cur) { cur.visible = cur.visSteps > 0; out.push(cur); }
  return out;
}
const sunEqCache = new Map();
function raDecSun(d, obs) {
  const k = Math.floor(d.getTime() / 300e3);
  let v = sunEqCache.get(k);
  if (!v) { const e = A.Equator(A.Body.Sun, d, obs, true, true); v = [e.ra, e.dec]; sunEqCache.set(k, v); if (sunEqCache.size > 5000) sunEqCache.clear(); }
  return v;
}
