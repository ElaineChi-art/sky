// 天文計算（全部在手機上算，用 astronomy-engine）
const A = window.Astronomy;
export const DEG = Math.PI / 180;

export const BODIES = ['Sun', 'Moon', 'Mercury', 'Venus', 'Mars', 'Jupiter', 'Saturn', 'Uranus', 'Neptune'];
export const ZH = { Sun: '太陽', Moon: '月亮', Mercury: '水星', Venus: '金星', Mars: '火星', Jupiter: '木星', Saturn: '土星', Uranus: '天王星', Neptune: '海王星' };
export const PCOLOR = { Sun: '#ffd34d', Moon: '#f4f1e4', Mercury: '#c9b8a6', Venus: '#fff3c4', Mars: '#ff8a5c', Jupiter: '#f3d9a8', Saturn: '#e8d28c', Uranus: '#9fe3e6', Neptune: '#7d9cff' };

export const observer = loc => new A.Observer(loc.lat, loc.lon, loc.h || 0);

// 方位
const DIR8 = ['北', '東北', '東', '東南', '南', '西南', '西', '西北'];
const DIR16 = ['北', '北北東', '東北', '東北東', '東', '東南東', '東南', '南南東', '南', '南南西', '西南', '西南西', '西', '西北西', '西北', '北北西'];
export const dir8 = az => DIR8[Math.floor(((az % 360) + 360 + 22.5) % 360 / 45)];
export const dir16 = az => DIR16[Math.floor(((az % 360) + 360 + 11.25) % 360 / 22.5)];
export const azText = az => `${dir8(az)} ${Math.round(((az % 360) + 360) % 360)}°`;
export function fists(alt) {
  if (alt < -0.5) return '在地平線下';
  if (alt < 3) return '貼近地平線';
  const f = Math.round(alt / 10 * 2) / 2;
  if (alt > 85) return '幾乎在頭頂正上方';
  return `約 ${f < 1 ? '半' : f} 個拳頭高`;
}
export const altText = alt => `仰角 ${Math.round(alt)}°`;

// 時間格式（依地點時區）
let TZ = undefined;
export function setTZ(tz) { TZ = tz || undefined; }
export function getTZ() { return TZ; }
const fmtCache = {};
function fmt(opts) {
  const k = (TZ || '') + JSON.stringify(opts);
  if (!fmtCache[k]) fmtCache[k] = new Intl.DateTimeFormat('zh-TW', { timeZone: TZ, hour12: false, ...opts });
  return fmtCache[k];
}
export const hm = d => d ? fmt({ hour: '2-digit', minute: '2-digit' }).format(d) : '—';
export const md = d => fmt({ month: 'numeric', day: 'numeric' }).format(d);
export const mdw = d => fmt({ month: 'numeric', day: 'numeric', weekday: 'short' }).format(d);
export const ymd = d => fmt({ year: 'numeric', month: 'numeric', day: 'numeric' }).format(d);
export const mdhm = d => d ? `${md(d)} ${hm(d)}` : '—';
// 當地日期鍵（用來判斷「今天/明天」）
export const dayKey = d => fmt({ year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
export function relDay(d, now) {
  const a = dayKey(d), b = dayKey(now), c = dayKey(new Date(now.getTime() + 864e5)), y = dayKey(new Date(now.getTime() - 864e5));
  if (a === b) return '今天';
  if (a === c) return '明天';
  if (a === y) return '昨天';
  return mdw(d);
}
export const whenText = (d, now) => d ? `${relDay(d, now)} ${hm(d)}` : '—';

// 天體地平座標
export function horizon(body, date, obs) {
  const eq = A.Equator(body, date, obs, true, true);
  const h = A.Horizon(date, obs, eq.ra, eq.dec, 'normal');
  return { az: h.azimuth, alt: h.altitude, ra: eq.ra, dec: eq.dec, dist: eq.dist };
}
export function bodyInfo(body, date, obs) {
  const h = horizon(body, date, obs);
  let mag = null, phase = null;
  try { const il = A.Illumination(body, date); mag = il.mag; phase = il.phase_fraction; } catch (e) { }
  const eqj = A.Equator(body, date, obs, false, true);
  let con = null; try { con = A.Constellation(eqj.ra, eqj.dec).symbol; } catch (e) { }
  return { body, ...h, mag, phase, con };
}

export function riseSet(body, obs, date) {
  // 從當天（地點時區）00:00 前後找升起、落下、中天
  const start = A.MakeTime(new Date(date.getTime() - 12 * 3600e3));
  const r = A.SearchRiseSet(body, obs, +1, start, 2);
  const s = A.SearchRiseSet(body, obs, -1, start, 2);
  let t = null; try { t = A.SearchHourAngle(body, obs, 0, start, +1); } catch (e) { }
  return { rise: r && r.date, set: s && s.date, transit: t && t.time.date, transitAlt: t && t.hor.altitude };
}
// 下一次升起／落下（從 date 起算）
export function nextRiseSet(body, obs, date) {
  const t = A.MakeTime(date);
  const r = A.SearchRiseSet(body, obs, +1, t, 1.5);
  const s = A.SearchRiseSet(body, obs, -1, t, 1.5);
  return { rise: r && r.date, set: s && s.date };
}

// 星表是 J2000 座標，要先做歲差換成當日座標，再轉地平座標（否則差約 0.3°）
export function starHorizon(raH, decD, date, obs) {
  const t = A.MakeTime(date), r = raH * 15 * DEG, d = decD * DEG;
  const v = A.RotateVector(A.Rotation_EQJ_EQD(t), new A.Vector(Math.cos(d) * Math.cos(r), Math.cos(d) * Math.sin(r), Math.sin(d), t));
  const ra = (Math.atan2(v.y, v.x) / DEG / 15 + 24) % 24, dec = Math.asin(v.z) / DEG;
  const h = A.Horizon(t, obs, ra, dec, 'normal');
  return { az: h.azimuth, alt: h.altitude };
}
export function starRiseSet(raDeg, decDeg, obs, date) {
  try {
    A.DefineStar(A.Body.Star1, raDeg / 15, decDeg, 1000);
    const t = A.MakeTime(date);
    const r = A.SearchRiseSet(A.Body.Star1, obs, +1, t, 1.1);
    const s = A.SearchRiseSet(A.Body.Star1, obs, -1, t, 1.1);
    // 拱極星 / 永不升起
    const lat = obs.latitude;
    if (!r && !s) {
      if (decDeg > 90 - Math.abs(lat) && lat > 0 || decDeg < -(90 - Math.abs(lat)) && lat < 0) return { always: true };
      return { never: true };
    }
    return { rise: r && r.date, set: s && s.date };
  } catch (e) { return {}; }
}

// 太陽與曙暮光：以「今晚」為準——先找日落與天黑，再從日落之後找天亮與日出
export function sunTimes(obs, ref) {
  const start = A.MakeTime(new Date(ref.getTime() - 4 * 3600e3));
  const alt = (dir, a, t0) => { const x = A.SearchAltitude(A.Body.Sun, obs, dir, t0, 2, a); return x && x.date; };
  const ss = A.SearchRiseSet(A.Body.Sun, obs, -1, start, 2);
  const after = ss ? ss : start;
  const rs = A.SearchRiseSet(A.Body.Sun, obs, +1, after, 2);
  return { set: ss && ss.date, civilDusk: alt(-1, -6, start), nautDusk: alt(-1, -12, start), astroDusk: alt(-1, -18, start),
    astroDawn: alt(+1, -18, after), civilDawn: alt(+1, -6, after), rise: rs && rs.date };
}
export const sunAlt = (obs, date) => horizon(A.Body.Sun, date, obs).alt;

// 「今晚」的時段：太陽在 -6° 以下的連續時段（現在若是晚上，就是現在這一段）
export function tonightWindow(obs, now) {
  const sa = sunAlt(obs, now);
  const t0 = A.MakeTime(now);
  if (sa < -6) {
    const prev = A.SearchAltitude(A.Body.Sun, obs, -1, t0.AddDays(-1), 1, -6);
    const next = A.SearchAltitude(A.Body.Sun, obs, +1, t0, 1, -6);
    return { start: prev ? prev.date : now, end: next ? next.date : new Date(now.getTime() + 12 * 3600e3), nowIsNight: true };
  }
  const dusk = A.SearchAltitude(A.Body.Sun, obs, -1, t0, 1, -6);
  if (!dusk) return null; // 極晝
  const dawn = A.SearchAltitude(A.Body.Sun, obs, +1, dusk, 1, -6);
  return { start: dusk.date, end: dawn ? dawn.date : new Date(dusk.date.getTime() + 12 * 3600e3), nowIsNight: false };
}

// 今晚行星：在夜晚時段內最高的位置與可見時段
export function planetsTonight(obs, win) {
  const out = [];
  if (!win) return out;
  for (const b of ['Mercury', 'Venus', 'Mars', 'Jupiter', 'Saturn', 'Uranus', 'Neptune']) {
    let best = null, first = null, last = null;
    for (let t = win.start.getTime(); t <= win.end.getTime(); t += 10 * 60e3) {
      const d = new Date(t);
      const h = horizon(b, d, obs);
      if (h.alt > 8) {
        if (!first) first = d;
        last = d;
        if (!best || h.alt > best.alt) best = { ...h, date: d };
      }
    }
    if (best) {
      const info = bodyInfo(b, best.date, obs);
      out.push({ body: b, best, first, last, mag: info.mag, con: info.con, naked: info.mag !== null && info.mag < 5.5 });
    }
  }
  out.sort((a, b) => a.mag - b.mag);
  return out;
}

// 月相
export function moonInfo(obs, date) {
  const ph = A.MoonPhase(date); // 0 新月, 90 上弦, 180 滿月, 270 下弦
  const il = A.Illumination(A.Body.Moon, date);
  const names = [[0, '新月'], [22.5, '眉月'], [67.5, '上弦月'], [112.5, '盈凸月'], [157.5, '滿月'], [202.5, '虧凸月'], [247.5, '下弦月'], [292.5, '殘月'], [337.5, '新月']];
  let name = '新月'; for (const [a, n] of names) if (ph >= a) name = n;
  const age = ph / 360 * 29.530588;
  const next = [];
  let mq = A.SearchMoonQuarter(date);
  for (let i = 0; i < 4; i++) { next.push({ q: mq.quarter, date: mq.time.date }); mq = A.NextMoonQuarter(mq); }
  return { phaseAngle: ph, name, frac: il.phase_fraction, age, next, distKm: A.GeoVector(A.Body.Moon, date, true).Length() * A.KM_PER_AU };
}
export const QNAME = ['新月', '上弦月', '滿月', '下弦月'];

// 流星雨（國際流星組織 IMO 年度表的常態值；極大日期每年可能前後差一天）
export const SHOWERS = [
  { n: '象限儀座流星雨', m: 1, d: 3, zhr: 110, ra: 230, dec: 49, from: [12, 28], to: [1, 12] },
  { n: '天琴座流星雨', m: 4, d: 22, zhr: 18, ra: 271, dec: 34, from: [4, 14], to: [4, 30] },
  { n: '寶瓶座η流星雨', m: 5, d: 6, zhr: 50, ra: 338, dec: -1, from: [4, 19], to: [5, 28] },
  { n: '南寶瓶座δ流星雨', m: 7, d: 30, zhr: 25, ra: 340, dec: -16, from: [7, 12], to: [8, 23] },
  { n: '英仙座流星雨', m: 8, d: 12, zhr: 100, ra: 48, dec: 58, from: [7, 17], to: [8, 24] },
  { n: '天龍座流星雨', m: 10, d: 8, zhr: 10, ra: 262, dec: 54, from: [10, 6], to: [10, 10] },
  { n: '獵戶座流星雨', m: 10, d: 21, zhr: 20, ra: 95, dec: 16, from: [10, 2], to: [11, 7] },
  { n: '獅子座流星雨', m: 11, d: 17, zhr: 15, ra: 152, dec: 22, from: [11, 6], to: [11, 30] },
  { n: '雙子座流星雨', m: 12, d: 14, zhr: 150, ra: 112, dec: 33, from: [12, 4], to: [12, 20] },
  { n: '小熊座流星雨', m: 12, d: 22, zhr: 10, ra: 217, dec: 76, from: [12, 17], to: [12, 26] },
];
export function showersSoon(obs, now, days = 45) {
  const out = [];
  const y = now.getUTCFullYear();
  for (const s of SHOWERS) {
    for (const yy of [y - 1, y, y + 1]) {
      const peak = new Date(Date.UTC(yy, s.m - 1, s.d, 12));
      const fy = s.from[0] > s.m ? yy - 1 : yy, ty = s.to[0] < s.m ? yy + 1 : yy;
      const from = new Date(Date.UTC(fy, s.from[0] - 1, s.from[1])), to = new Date(Date.UTC(ty, s.to[0] - 1, s.to[1], 23));
      const dd = (peak - now) / 864e5;
      const active = now >= from && now <= to;
      if (active || (dd > 0 && dd < days)) {
        // 極大夜輻射點最高的時刻
        let best = null;
        for (let t = peak.getTime() - 14 * 3600e3; t < peak.getTime() + 14 * 3600e3; t += 20 * 60e3) {
          const d = new Date(t);
          if (sunAlt(obs, d) > -12) continue;
          const h = starHorizon(s.ra / 15, s.dec, d, obs);
          if (!best || h.alt > best.alt) best = { ...h, date: d };
        }
        const moon = A.Illumination(A.Body.Moon, peak).phase_fraction;
        out.push({ ...s, peak, from, to, active, days: dd, best, moon });
      }
    }
  }
  out.sort((a, b) => a.peak - b.peak);
  return out;
}

// 未來的天象事件
export function upcomingEvents(obs, now) {
  const ev = [];
  const t = A.MakeTime(now);
  const lim = now.getTime() + 400 * 864e5;
  try {
    let le = A.SearchLunarEclipse(t);
    for (let i = 0; i < 10 && le.peak.date.getTime() < lim; i++) {
      const kind = { penumbral: '半影月食', partial: '月偏食', total: '月全食' }[le.kind];
      const moonAlt = horizon(A.Body.Moon, le.peak.date, obs).alt;
      if (le.kind !== 'penumbral') ev.push({ date: le.peak.date, title: kind, desc: moonAlt > 0 ? `食甚時月亮在${azText(horizon(A.Body.Moon, le.peak.date, obs).az)}、仰角 ${Math.round(moonAlt)}°，這裡看得到` : '食甚時月亮在地平線下，這裡看不到（地球另一邊看得到）', vis: moonAlt > 0 });
      le = A.NextLunarEclipse(le.peak);
    }
  } catch (e) { }
  try {
    let se = A.SearchLocalSolarEclipse(t, obs);
    for (let i = 0; i < 4 && se.peak.time.date.getTime() < lim; i++) {
      const kind = { partial: '日偏食', annular: '日環食', total: '日全食' }[se.kind];
      if (se.peak.altitude > 0) ev.push({ date: se.peak.time.date, title: kind, desc: `在這個地點可以看到，太陽約被遮住 ${Math.round(se.obscuration * 100)}%。務必使用合格的日食眼鏡。`, vis: true });
      se = A.NextLocalSolarEclipse(se.peak.time, obs);
    }
  } catch (e) { }
  for (const b of ['Mars', 'Jupiter', 'Saturn']) {
    try {
      const op = A.SearchRelativeLongitude(b, 0, t);
      if (op.date.getTime() < lim) ev.push({ date: op.date, title: `${ZH[b]}衝`, desc: `${ZH[b]}和太陽分別在地球兩側，整晚可見、是一年中最亮最好看的時候。`, vis: true });
    } catch (e) { }
  }
  for (const b of ['Venus', 'Mercury']) {
    try {
      let el = A.SearchMaxElongation(b, t);
      for (let i = 0; i < 3 && el.time.date.getTime() < lim; i++) {
        if (b === 'Venus' || i < 2) ev.push({ date: el.time.date, title: `${ZH[b]}${el.visibility === 'evening' ? '東大距' : '西大距'}`, desc: `${ZH[b]}離太陽最遠（${Math.round(el.elongation)}°），${el.visibility === 'evening' ? '傍晚在西方天空' : '清晨在東方天空'}最容易看到。`, vis: true });
        el = A.SearchMaxElongation(b, el.time.AddDays(10));
        if (b === 'Venus') break;
      }
    } catch (e) { }
  }
  ev.sort((a, b) => a.date - b.date);
  return ev;
}

// 恆星顏色（B−V 色指數 → 顏色與溫度描述）
export function bvColor(bv) {
  if (bv < -0.1) return '#9db4ff';
  if (bv < 0.15) return '#cad8ff';
  if (bv < 0.45) return '#f4f5ff';
  if (bv < 0.7) return '#fff4e3';
  if (bv < 1.1) return '#ffe0b5';
  if (bv < 1.5) return '#ffc58a';
  return '#ff9f6a';
}
export function bvText(bv) {
  if (bv < 0) return '藍白色，表面溫度很高（超過 1 萬度）';
  if (bv < 0.3) return '白色，表面溫度約 7,500–10,000 度';
  if (bv < 0.6) return '黃白色，比太陽稍熱';
  if (bv < 0.8) return '黃色，跟太陽差不多（約 5,500 度）';
  if (bv < 1.3) return '橙色，比太陽冷一些';
  return '紅橙色，表面溫度較低（約 3,500 度以下）';
}

// 最佳觀賞月份：晚上 9 點左右經過正南（中天）的月份
export function bestMonth(raDeg, lon) {
  let best = 1, bd = 1e9;
  for (let m = 1; m <= 12; m++) {
    const d = new Date(Date.UTC(2026, m - 1, 15, 21) - lon / 15 * 3600e3);
    const lst = (A.SiderealTime(d) * 15 + lon + 720) % 360;
    const diff = Math.abs(((lst - raDeg + 540) % 360) - 180);
    if (diff < bd) { bd = diff; best = m; }
  }
  return best;
}

export const fmtKm = km => km >= 1e8 ? `${(km / 1e8).toFixed(2)} 億公里` : km >= 1e4 ? `${Math.round(km / 1e4).toLocaleString('zh-TW')} 萬公里` : `${Math.round(km).toLocaleString('zh-TW')} 公里`;
export const fmtLy = ly => ly < 100 ? `${ly.toFixed(1)} 光年` : `${Math.round(ly).toLocaleString('zh-TW')} 光年`;
export const magText = m => m === null || m === undefined ? '—' : `${m.toFixed(1)} 等`;
