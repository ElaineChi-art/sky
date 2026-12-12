# -*- coding: utf-8 -*-
"""一次性產生 data/catalog.json（星表＋星座連線＋中文名＋銀河點雲）。
來源：
  d3-celestial 0.7.35 data（BSD-3-Clause, Olaf Frohn）：stars.6.json / constellations*.json / starnames.json / mw.json
  Hipparcos 新歸算 I/311/hip2（van Leeuwen 2007，CDS VizieR）：視差 → 距離
用法：python3 build_catalog.py <d3-celestial/data 目錄> <hip2.tsv> <mw_points.json> <輸出 catalog.json>
需要 opencc-python-reimplemented（簡轉繁）。"""
import json, sys
from opencc import OpenCC
cc = OpenCC('s2twp')
D, HIP2, MW, OUT = sys.argv[1:5]

stars = json.load(open(f'{D}/stars.6.json'))['features']
cons = json.load(open(f'{D}/constellations.json'))['features']
lines = json.load(open(f'{D}/constellations.lines.json'))['features']
names = json.load(open(f'{D}/starnames.json'))

plx = {}
for ln in open(HIP2):
    p = ln.split('\t')
    if len(p) == 3 and p[0].strip().isdigit():
        try: plx[int(p[0])] = (float(p[1]), float(p[2]))
        except ValueError: pass

def ra(x): return round(x + 360 if x < 0 else x, 4)

# 常見俗名（台灣慣用），優先於傳統星官名
POPULAR = {
 'Sirius': '天狼星', 'Canopus': '老人星', 'Arcturus': '大角星', 'Rigil Kentaurus': '南門二',
 'Vega': '織女星', 'Altair': '牛郎星', 'Polaris': '北極星', 'Capella': '五車二', 'Rigel': '參宿七',
 'Betelgeuse': '參宿四', 'Procyon': '南河三', 'Aldebaran': '畢宿五', 'Antares': '心宿二',
 'Spica': '角宿一', 'Fomalhaut': '北落師門', 'Deneb': '天津四', 'Regulus': '軒轅十四',
 'Dubhe': '天樞', 'Merak': '天璇', 'Phecda': '天璣', 'Megrez': '天權', 'Alioth': '玉衡',
 'Mizar': '開陽', 'Alkaid': '搖光', 'Kaus Australis': '箕宿三', 'Alcyone': '昴宿六',
}
# 北斗七星／俗稱補充說明
NOTE = {
 'Dubhe': '北斗七星之一（斗口）', 'Merak': '北斗七星之一（斗口）', 'Phecda': '北斗七星之一',
 'Megrez': '北斗七星之一', 'Alioth': '北斗七星之一（斗柄）', 'Mizar': '北斗七星之一（斗柄）',
 'Alkaid': '北斗七星之一（斗柄末端）', 'Polaris': '幾乎不動，永遠在正北方；仰角約等於你所在的緯度',
 'Vega': '中國傳統的「織女一」，與牛郎星隔著銀河相望', 'Altair': '中國傳統的「河鼓二」，七夕故事的牛郎',
 'Betelgeuse': '紅超巨星，獵戶的右肩', 'Rigel': '藍白色超巨星，獵戶的左腳',
 'Sirius': '夜空中最亮的恆星', 'Alcyone': '昴宿星團（七姊妹星團）中最亮的一顆',
 'Antares': '紅超巨星，天蠍的心臟，名字意思是「火星的對手」',
}

star_out, name_out = [], {}
for f in sorted(stars, key=lambda f: f['properties']['mag']):
    hip = int(f['id']); mag = float(f['properties']['mag'])
    if mag > 6.0: continue
    lon, lat = f['geometry']['coordinates']
    try: bv = round(float(f['properties']['bv']), 2)
    except (TypeError, ValueError): bv = 0.6
    dist = 0
    if hip in plx:
        p, e = plx[hip]
        if p > 0 and e > 0 and p / e >= 5: dist = round(3261.56 / p, 1)   # 光年，視差誤差 <20% 才給
    star_out.append([ra(lon), round(lat, 4), round(mag, 2), bv, hip, dist])
    n = names.get(str(hip))
    if n:
        en = n.get('name') or ''
        zh = cc.convert(n.get('zh') or '').replace('萁宿', '箕宿')
        pop = POPULAR.get(en)
        if pop and zh and pop != zh: zhs = f'{pop}'; alt = zh
        else: zhs = pop or zh; alt = ''
        if zhs or en or n.get('desig'):
            name_out[hip] = {k: v for k, v in {'zh': zhs, 'alt': alt, 'en': en, 'c': n.get('c', ''),
                             'd': n.get('desig', ''), 'note': NOTE.get(en, '')}.items() if v}

TW = {'Aqr': '水瓶座', 'Sgr': '射手座', 'Vol': '飛魚座', 'Cha': '蝘蜓座'}
cons_out = {}
for c in cons:
    p = c['properties']; ab = c['id']
    if ab in cons_out: continue
    lon, lat = c['geometry']['coordinates']
    cons_out[ab] = {'zh': TW.get(ab, cc.convert(p['zh'])), 'en': p['en'], 'la': p['name'], 'rank': int(p['rank']),
                    'lbl': [ra(lon), round(lat, 2)], 'lines': []}
for l in lines:
    ab = l['id']
    if ab in cons_out:
        for seg in l['geometry']['coordinates']:
            cons_out[ab]['lines'].append([[ra(x), round(y, 3)] for x, y in seg])

mw = json.load(open(MW))
json.dump({'stars': star_out, 'names': name_out, 'cons': cons_out, 'mw': mw,
           'src': 'd3-celestial (BSD-3, Olaf Frohn) + Hipparcos I/311 (CDS VizieR)'},
          open(OUT, 'w'), ensure_ascii=False, separators=(',', ':'))
print('stars', len(star_out), 'names', len(name_out), 'cons', len(cons_out), 'mw', len(mw),
      'with dist', sum(1 for s in star_out if s[5]))
