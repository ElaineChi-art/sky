# -*- coding: utf-8 -*-
"""GitHub Actions 每 6 小時執行：把沒有開放跨網域、或需要轉成中文的公開資料抓下來存成 data/*.json。
只用 Python 標準函式庫。抓不到的來源保留上一次成功的資料（並保留它原本的日期），絕不編造。"""
import json, re, html, os, time, subprocess, urllib.request, urllib.parse
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data')
UA = {'User-Agent': 'sky-compass-pages/1.0 (+https://elainechi-art.github.io/sky/)'}
NOW = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')

def get(url, timeout=40, tries=3):
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except Exception as e:
            last = e; time.sleep(3 * (i + 1))
    raise last

def load(name):
    try: return json.load(open(os.path.join(ROOT, name)))
    except Exception: return {}

def save(name, obj):
    with open(os.path.join(ROOT, name), 'w') as f:
        json.dump(obj, f, ensure_ascii=False, separators=(',', ':'))

def zh(text):
    """免費機器翻譯（Google 翻譯公開端點）；失敗就回傳 None，畫面上改顯示英文原文。"""
    if not text: return None
    try:
        out = []
        for chunk in re.findall(r'.{1,1500}(?:[.!?]\s|$)', text, re.S) or [text]:
            q = urllib.parse.quote(chunk)
            url = f'https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=zh-TW&dt=t&q={q}'
            try: raw = get(url, tries=1)
            except Exception:  # 部分環境下 Python 連線會被擋（429），改用 curl
                raw = subprocess.run(['curl', '-sS', '-m', '30', '--fail', url], capture_output=True, check=True).stdout
            time.sleep(0.5)
            out.append(''.join(seg[0] for seg in json.loads(raw)[0] if seg and seg[0]))
        return ''.join(out).strip()
    except Exception:
        return None

def strip(s): return re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', ' ', s or ''))).strip()

def iso(rfc):
    try: return parsedate_to_datetime(rfc).astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    except Exception: return None

# ---------- 衛星軌道根數（CelesTrak） ----------
def tle():
    out, seen = [], set()
    for grp in ['stations', 'visual']:
        txt = get(f'https://celestrak.org/NORAD/elements/gp.php?GROUP={grp}&FORMAT=tle').decode()
        L = [l.rstrip() for l in txt.splitlines() if l.strip()]
        for i in range(0, len(L) - 2, 3):
            n, l1, l2 = L[i], L[i + 1], L[i + 2]
            if not (l1.startswith('1 ') and l2.startswith('2 ')): continue
            sid = l1[2:7]
            if grp == 'stations' and sid.strip() not in ('25544', '48274'): continue
            if sid in seen: continue
            seen.add(sid); out.append({'name': n.strip(), 'l1': l1, 'l2': l2})
    if len(out) < 10: raise RuntimeError('too few TLE')
    save('tle.json', {'fetched': NOW, 'source': 'CelesTrak (celestrak.org) GROUP=stations,visual', 'sats': out})
    return len(out)

# ---------- NASA 每日一天文圖 APOD ----------
def apod(prev):
    x = get('https://science.nasa.gov/feed/apod-basic/').decode('utf-8', 'replace')
    it = re.search(r'<item>(.*?)</item>', x, re.S).group(1)
    tag = lambda t: (re.search(rf'<{t}>(.*?)</{t}>', it, re.S) or [None, ''])[1]
    cd = lambda s: re.sub(r'^<!\[CDATA\[|\]\]>$', '', s.strip())
    title = strip(cd(tag('title')))
    link = strip(tag('link'))
    if prev.get('link') == link and prev.get('title_zh'):
        return {**prev, 'stale': False}
    expl = strip(cd(tag('apod:explanation'))).replace('Explanation:', '').strip()
    expl = re.sub(r'Tomorrow.s picture:.*$', '', expl).strip()
    hd = strip(tag('apod:hdurl'))
    m = re.search(r'apod-(\d{4})-([a-z]+)-(\d{1,2})', link)
    months = 'january february march april may june july august september october november december'.split()
    date = f'{m.group(1)}-{months.index(m.group(2)) + 1:02d}-{int(m.group(3)):02d}' if m else (iso(tag('pubDate')) or '')[:10]
    img = hd
    if 'assets.science.nasa.gov/content/dam/' in hd:
        img = hd.replace('/content/dam/', '/dynamicimage/assets/') + '?w=1200&fit=clip'
    media = 'image' if re.search(r'\.(jpe?g|png|gif|webp)', hd, re.I) else 'other'
    return {'date': date, 'title': title, 'title_zh': zh(title), 'explanation': expl, 'explanation_zh': zh(expl),
            'img': img, 'hd': hd, 'media': media, 'link': link, 'credit': strip(cd(tag('apod:credit'))), 'fetched': NOW,
            'source': 'NASA APOD（science.nasa.gov/apod）'}

def rss_items(url, n=6):
    x = get(url).decode('utf-8', 'replace')
    out = []
    for it in re.findall(r'<item>(.*?)</item>', x, re.S)[:n]:
        g = lambda t: (re.search(rf'<{t}[^>]*>(.*?)</{t}>', it, re.S) or [None, ''])[1]
        enc = re.search(r'<enclosure[^>]*url="([^"]+)"', it)
        desc = html.unescape(g('description'))
        img = enc.group(1) if enc else (re.search(r'<img[^>]+src="([^"]+)"', desc) or [None, None])[1]
        out.append({'title': strip(g('title')), 'link': strip(g('link')), 'date': iso(g('pubDate')), 'img': img,
                    'summary': strip(desc)[:400]})
    return out

def hubble():
    items = rss_items('https://esahubble.org/images/potw/feed/', 4)
    for i in items: i['title_zh'] = zh(i['title'])
    return {'items': items, 'fetched': NOW, 'source': 'ESA/Hubble 每月精選影像（esahubble.org）'}

def webb():
    items = rss_items('https://esawebb.org/images/feed/', 25)
    seen, out = set(), []
    for i in items:
        if i['img']:
            i['img'] = i['img'].replace('/archives/images/news/', '/archives/images/screen/')
        key = re.sub(r'[a-z]$', '', i['link'].rstrip('/').split('/')[-1])
        if key in seen: continue
        seen.add(key); out.append(i)
        if len(out) >= 4: break
    for i in out: i['title_zh'] = zh(i['title'])
    return {'items': out, 'fetched': NOW, 'source': 'ESA/Webb 影像（esawebb.org）'}

def epic():
    arr = json.loads(get('https://epic.gsfc.nasa.gov/api/natural'))
    out = []
    for a in arr:
        d = a['date']  # 'YYYY-MM-DD HH:MM:SS' UTC
        y, mo, da = d[:4], d[5:7], d[8:10]
        out.append({'date': d.replace(' ', 'T') + 'Z', 'lat': a['centroid_coordinates']['lat'], 'lon': a['centroid_coordinates']['lon'],
                    'img': f"https://epic.gsfc.nasa.gov/archive/natural/{y}/{mo}/{da}/jpg/{a['image']}.jpg",
                    'thumb': f"https://epic.gsfc.nasa.gov/archive/natural/{y}/{mo}/{da}/thumbs/{a['image']}.jpg"})
    if not out: raise RuntimeError('EPIC empty')
    return {'items': out, 'fetched': NOW, 'source': 'NASA EPIC（DSCOVR 衛星，epic.gsfc.nasa.gov）'}

def gibs():
    x = get('https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/1.0.0/WMTSCapabilities.xml', timeout=90).decode('utf-8', 'replace')
    want = ['VIIRS_NOAA20_CorrectedReflectance_TrueColor', 'VIIRS_NOAA21_CorrectedReflectance_TrueColor',
            'MODIS_Aqua_CorrectedReflectance_TrueColor', 'MODIS_Terra_CorrectedReflectance_TrueColor',
            'VIIRS_SNPP_CorrectedReflectance_TrueColor', 'VIIRS_NOAA20_DayNightBand', 'VIIRS_NOAA21_DayNightBand']
    out = {}
    for blk in re.findall(r'<Layer>(.*?)</Layer>', x, re.S):
        i = re.search(r'<ows:Identifier>(.*?)</ows:Identifier>', blk)
        if not i or i.group(1) not in want: continue
        d = re.search(r'<Default>(.*?)</Default>', blk)
        tms = re.search(r'<TileMatrixSet>(.*?)</TileMatrixSet>', blk)
        fmt = re.search(r'<Format>image/(\w+)</Format>', blk)
        out[i.group(1)] = {'latest': d.group(1) if d else None, 'tms': tms.group(1) if tms else None, 'ext': 'png' if fmt and fmt.group(1) == 'png' else 'jpg'}
    if not out: raise RuntimeError('GIBS parse failed')
    return {'layers': out, 'fetched': NOW, 'source': 'NASA GIBS / Worldview'}

def sdo():
    out = {}
    for k in ['0171', '0193', '0304', 'HMIIC']:
        url = f'https://sdo.gsfc.nasa.gov/assets/img/latest/latest_1024_{k}.jpg'
        req = urllib.request.Request(url, headers=UA, method='HEAD')
        with urllib.request.urlopen(req, timeout=30) as r:
            out[k] = iso(r.headers.get('Last-Modified'))
    return {'updated': out, 'fetched': NOW, 'source': 'NASA SDO（sdo.gsfc.nasa.gov）'}

def main():
    os.makedirs(ROOT, exist_ok=True)
    log = {}
    try: log['tle'] = tle()
    except Exception as e: log['tle'] = f'ERR {e}'
    space = load('space.json')
    for key, fn in [('apod', lambda: apod(space.get('apod') or {})), ('hubble', hubble), ('webb', webb), ('epic', epic), ('gibs', gibs), ('sdo', sdo)]:
        try:
            space[key] = fn(); log[key] = 'ok'
        except Exception as e:
            log[key] = f'ERR {type(e).__name__}: {e}'
            if key in space: space[key]['stale'] = True   # 保留上一次的真實資料，畫面會標示「上次更新」
    space['updated'] = NOW
    save('space.json', space)
    print(json.dumps(log, ensure_ascii=False, indent=1))

if __name__ == '__main__':
    main()
