"""Parse downloaded Fuji X Weekly recipe pages into FilmLab catalog JSON.

Usage: python3 -I parse.py <pages_dir> <index_v.json> <index_iv.json> <out.json> <report.txt>
Pages are untrusted input: only plain "Key: Value" lines are read, every value
is mapped through fixed tables, anything unexpected makes the recipe rejected.
"""
import html, json, os, re, sys

pages_dir, idx_v, idx_iv, out_path, report_path = sys.argv[1:6]

SIMS = {
    'provia': 1, 'standard': 1, 'velvia': 2, 'vivid': 2, 'astia': 3, 'soft': 3,
    'pro neg. hi': 4, 'pro neg hi': 4, 'pro neg. std': 5, 'pro neg std': 5, 'pro negative standard': 5, 'pro negative high': 4,
    'monochrome': 6, 'monochrome+ye': 7, 'monochrome+y': 7, 'monochrome+r': 8, 'monochrome+g': 9,
    'sepia': 10, 'classic chrome': 11, 'acros': 12, 'acros+ye': 13, 'acros+y': 13, 'acros+r': 14, 'acros+g': 15,
    'eterna': 16, 'eterna cinema': 16, 'classic negative': 17, 'classic neg.': 17, 'classic neg': 17,
    'eterna bleach bypass': 18, 'bleach bypass': 18, 'nostalgic neg.': 19, 'nostalgic negative': 19, 'nostalgic neg': 19,
    'reala ace': 20,
}
MONO = {6, 7, 8, 9, 10, 12, 13, 14, 15}
WB = {
    'auto': 0x0002, 'auto white priority': 0x8020, 'white priority': 0x8020, 'auto ambience priority': 0x8021, 'ambience priority': 0x8021,
    'daylight': 0x0004, 'fine': 0x0004, 'shade': 0x8006, 'fluorescent 1': 0x8001, 'fluorescent 2': 0x8002, 'fluorescent 3': 0x8003,
    'incandescent': 0x0006, 'underwater': 0x0008,
}
STRENGTH = {'off': 'off', 'weak': 'weak', 'strong': 'strong'}

def num(s):
    s = s.strip().replace('−', '-').replace('–', '-').replace(',', '.')
    m = re.fullmatch(r'([+-]?\d+(?:\.\d+)?)', s)
    if not m:
        raise ValueError(f'number? {s!r}')
    return float(m.group(1))

def text_of(path):
    s = open(path, encoding='utf-8', errors='replace').read()
    m = re.search(r'<div class="entry-content[^"]*">(.*?)<footer', s, re.S)
    b = m.group(1) if m else ''
    b = re.sub(r'<br\s*/?>', '\n', b)
    b = re.sub(r'</(p|div|li|h\d)>', '\n', b)
    t = html.unescape(re.sub(r'<[^>]+>', '', b)).replace('\xa0', ' ').replace('Ambiance', 'Ambience').replace('ambiance', 'ambience')
    return t

KEYS = {
    'film simulation': 'sim', 'dynamic range': 'dr', 'd-range priority': 'drp', 'grain effect': 'grain', 'grain': 'grain',
    'color chrome effect': 'cc', 'color chrome fx blue': 'ccb', 'white balance': 'wb', 'highlight': 'hl', 'highlights': 'hl',
    'shadow': 'sh', 'shadows': 'sh', 'color': 'color', 'saturation': 'color', 'sharpness': 'sharp', 'sharpening': 'sharp',
    'high iso nr': 'nr', 'noise reduction': 'nr', 'clarity': 'clarity', 'iso': 'iso', 'exposure compensation': 'ev',
    'monochromatic color': 'mono', 'toning': 'mono', 'smooth skin effect': 'skin', 'tone curve': 'curve',
}

def settings_block(t):
    lines = [l.strip() for l in t.split('\n')]
    start = None
    for i, l in enumerate(lines):
        if re.match(r'(?i)^(film simulation:|(classic chrome|classic negative|reala ace|nostalgic neg|eterna|acros|velvia|provia|astia|pro neg|monochrome|sepia)[^:]*$)', l) and any(
                re.match(r'(?i)^(dynamic range|d-range priority|grain effect)', x) for x in lines[i + 1:i + 4] if x):
            start = i
            break
    if start is None:
        return None
    kv = {}
    first = lines[start]
    if not first.lower().startswith('film simulation:'):
        kv['sim'] = first
    for l in lines[start:start + 45]:
        if not l:
            continue
        m = re.match(r'^([A-Za-z][A-Za-z .-]+?):\s*(.*)$', l)
        if not m:
            if kv and len(kv) > 4:
                break
            continue
        k = KEYS.get(m.group(1).strip().lower())
        if k and k not in kv:
            kv[k] = m.group(2).strip()
        # unknown keys (e.g. "Image Quality: Normal") are skipped, not a reason to stop
    return kv

def parse_wb(v):
    v = v.strip()
    temp = None
    m = re.match(r'(?i)^(\d{4,5})\s*k\b', v)
    if m:
        temp = int(m.group(1)); mode = 0x8007
        rest = v[m.end():]
    else:
        name = re.split(r',', v, maxsplit=1)[0].strip().lower()
        num_in_paren = re.search(r'fluorescent.*\((\d)\)', name)
        if num_in_paren:
            name = 'fluorescent ' + num_in_paren.group(1)
        name = re.sub(r'\s*\(.*\)\s*$', '', name).strip()  # drop explanations in brackets
        name = {'awb': 'auto', 'cloudy/shade': 'shade', 'cloudy': 'shade'}.get(name, name)
        if name not in WB:
            raise ValueError(f'wb {v!r}')
        mode = WB[name]
        rest = v[len(re.split(r',', v, maxsplit=1)[0]):]
    r = re.search(r'([+-−]?\d+)\s*red', rest, re.I)
    b = re.search(r'([+-−]?\d+)\s*blue', rest, re.I)
    rs = int(num(r.group(1))) if r else 0
    bs = int(num(b.group(1))) if b else 0
    if temp is not None and not (2500 <= temp <= 10000):
        raise ValueError(f'temp {temp}')
    if not (-9 <= rs <= 9 and -9 <= bs <= 9):
        raise ValueError(f'shift {rs},{bs}')
    return mode, temp, rs, bs

def half(x, lo, hi):
    if x * 2 != int(x * 2) or not (lo <= x <= hi):
        raise ValueError(f'tone {x}')
    return int(x) if x == int(x) else x

def for_v(v):
    """'strong (x-trans iv), weak (x-trans v)' / 'strong - weak for x-trans v' -> value for X-Trans V"""
    if not v:
        return v
    m = re.search(r'(?i)(off|weak|strong)\s*(?:\(x-trans v\)|for x-trans v\b)', v)
    if m:
        return m.group(1)
    v = re.sub(r'(?i)\s+or\s+n/a$', '', v)
    v = re.sub(r'(?i)^off\s*/\s*n/?a$', 'Off', v)
    return v

REQUIRED = ('wb', 'hl', 'sh', 'grain', 'cc', 'nr', 'sharp')

def build(kv):
    kv = {k: for_v(v) for k, v in kv.items()}
    # Never fill important settings with defaults: if the page didn't state
    # them, the block was probably read incompletely -> reject the recipe.
    tones_by_camera = bool(re.search(r'(?i)dr-p|d-range priority', (kv.get('dr') or '') + (kv.get('drp') or '')))
    is_mono = bool(re.search(r'(?i)acros|monochrome|sepia', kv.get('sim', '')))
    # B&W recipes often state no white balance (it barely matters): Auto is fine there
    need = [k for k in REQUIRED if not (tones_by_camera and k in ('hl', 'sh')) and not (is_mono and k == 'wb')]
    missing = [k for k in need if not kv.get(k)]
    if missing:
        raise ValueError(f'missing {missing}')
    # 'DR-P Strong' / 'D-Range Priority (DR-P) Auto' written in the Dynamic Range line
    m = re.search(r'(?i)(?:dr-p|d-range priority)\D*?(auto|weak|strong)', kv.get('dr') or '')
    if m:
        kv['drp'] = m.group(1)
    rec = {}
    sim = re.sub(r'/.*$', '', kv.get('sim', '')).strip().lower().rstrip('.')
    sim = re.sub(r'\s*\(.*\)$', '', sim).replace(' + ', '+').replace('+ ', '+').replace(' +', '+')
    sim = sim.replace('yellow', 'ye').replace('red', 'r').replace('green', 'g') if ('acros' in sim or 'monochrome' in sim) else sim
    sim = sim.replace(' ye', '+ye').replace(' r', '+r').replace(' g', '+g') if ('acros' in sim or 'monochrome' in sim) and '+' not in sim and ' ' in sim else sim
    if sim not in SIMS and sim + '.' not in SIMS:
        raise ValueError(f'sim {kv.get("sim")!r}')
    rec['filmSimulation'] = SIMS.get(sim, SIMS.get(sim + '.'))
    mono = rec['filmSimulation'] in MONO

    drp = kv.get('drp')
    rec['dRangePriority'] = 'off'
    if drp and drp.strip().lower() not in ('off', 'n/a'):
        md = re.search(r'(?i)\b(auto|weak|strong)\b', drp)
        d = md.group(1).lower() if md else drp.strip().lower()
        if d not in ('auto', 'weak', 'strong'):
            raise ValueError(f'drp {drp!r}')
        rec['dRangePriority'] = d
    dr = (kv.get('dr') or '').strip().upper().replace(' ', '')
    if rec['dRangePriority'] != 'off':
        rec['dynamicRange'] = 'auto'
    elif dr in ('DR100', 'DR200', 'DR400'):
        rec['dynamicRange'] = int(dr[2:])
    elif dr in ('DR-AUTO', 'AUTO', 'DRAUTO'):
        rec['dynamicRange'] = 'auto'
    else:
        raise ValueError(f'dr {kv.get("dr")!r}')

    g = (kv.get('grain') or 'Off').lower().replace(' ', '').replace('/', ',')
    if g == 'off':
        rec['grain'], rec['grainSize'] = 'off', 'small'
    else:
        m = re.fullmatch(r'(weak|strong),?(small|large)?', g)
        if not m:
            raise ValueError(f'grain {kv.get("grain")!r}')
        rec['grain'] = m.group(1)
        rec['grainSize'] = m.group(2) or 'small'
    for k, f in (('cc', 'colorChrome'), ('ccb', 'colorChromeBlue')):
        v = (kv.get(k) or 'Off').strip().lower()
        if v not in STRENGTH:
            raise ValueError(f'{k} {v!r}')
        rec[f] = STRENGTH[v]

    mode, temp, rs, bs = parse_wb(kv.get('wb') or 'Auto')
    rec['whiteBalance'], rec['wbShiftR'], rec['wbShiftB'] = mode, rs, bs
    if temp is not None and temp % 10:
        raise ValueError(f'temp {temp} not in 10 K steps')
    rec['wbColorTemp'] = temp or 5500

    tones = rec['dRangePriority'] != 'off'
    rec['highlight'] = 0 if tones and kv.get('hl', 'N/A').upper() in ('N/A', '') else half(num(kv.get('hl', '0')), -2, 4)
    rec['shadow'] = 0 if tones and kv.get('sh', 'N/A').upper() in ('N/A', '') else half(num(kv.get('sh', '0')), -2, 4)
    if not mono and not kv.get('color'):
        raise ValueError('missing color')
    c = kv.get('color', 'N/A' if mono else '0')
    rec['color'] = 0 if (mono or c.upper() == 'N/A') else int(num(c))
    if not -4 <= rec['color'] <= 4:
        raise ValueError('color')
    rec['sharpness'] = int(num(kv.get('sharp', '0')))
    rec['noiseReduction'] = int(num(kv.get('nr', '0')))
    rec['clarity'] = int(num(kv.get('clarity', '0')))
    if not (-4 <= rec['sharpness'] <= 4 and -4 <= rec['noiseReduction'] <= 4 and -5 <= rec['clarity'] <= 5):
        raise ValueError('sharp/nr/clarity range')
    rec['exposure'] = 0
    tips = {}
    for k in ('ev', 'iso', 'mono'):
        if kv.get(k):
            tips[k] = kv[k][:80]
    return rec, tips

def vibes(name, r):
    n = name.lower()
    v = set()
    sim = r['filmSimulation']
    if sim in MONO:
        v.add('bw')
    if r['wbShiftR'] >= 2 or r['wbShiftB'] <= -4 or (r['whiteBalance'] == 0x8007 and r['wbColorTemp'] >= 6300):
        v.add('warm')
    if r['wbShiftB'] >= 2 or r['wbShiftR'] <= -2 or (r['whiteBalance'] == 0x8007 and r['wbColorTemp'] <= 4800):
        v.add('cool')
    if r['highlight'] + r['shadow'] <= -2 or r['clarity'] <= -3:
        v.add('soft')
    if r['highlight'] + r['shadow'] >= 2 or r['clarity'] >= 3 or (r['color'] >= 4 and r['shadow'] >= 0):
        v.add('punchy')
    if r['color'] <= -2 and sim not in MONO:
        v.add('muted')
    if r['grain'] == 'strong':
        v.add('grainy')
    if re.search(r'expired|vintage|retro|old|19\d\d|\b[5-9]0s\b|kodachrome|nostalg|faded|aged|analog|classic', n) or sim in (17, 19):
        v.add('vintage')
    if sim in (16, 18) or re.search(r'vision|cinestill|cine|movie|film noir|eterna|bleach', n):
        v.add('cinematic')
    if re.search(r'night|tungsten|800t|cinestill|dark|moody|neon', n) or r['whiteBalance'] == 0x0006:
        v.add('night')
    if sim in (3, 4, 5) or re.search(r'portra|portrait|160|skin|pro 400', n):
        v.add('portrait')
    if sim in (1, 2) or re.search(r'velvia|ektachrome|slide|chrome|provia|kodachrome|landscape', n):
        v.add('slide')
    if re.search(r'summer|sun|gold|beach|golden', n):
        v.add('summer')
    return sorted(v)

def main():
    index = {}
    for gen, p in (('V', idx_v), ('IV', idx_iv)):
        for x in json.load(open(p)):
            if x['group'] is None:
                index.setdefault(x['url'], (gen, x['name']))
    ok, report, seen_names = [], [], set()
    # X-Trans V pages first, so a recipe that exists for both keeps its V version
    for fn in sorted(os.listdir(pages_dir), key=lambda f: (not f.startswith('v__'), f)):
        gen_prefix, slug = fn.split('__', 1)
        url = 'https://fujixweekly.com/' + slug[:-5].replace('_', '/', 3) + '/'
        gen, name = index.get(url, ('V' if gen_prefix == 'v' else 'IV', slug))
        name = re.sub(r'\s+', ' ', name).strip()
        try:
            kv = settings_block(text_of(os.path.join(pages_dir, fn)))
            if not kv:
                raise ValueError('no settings block (maybe app-only recipe)')
            rec, tips = build(kv)
        except Exception as e:  # noqa: BLE001 - report and skip
            report.append(f'SKIP [{gen}] {name}: {e}')
            continue
        key = re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')
        if key in seen_names:  # same name in V and IV: keep the first (V comes first in sort? no -> handled below)
            report.append(f'DUP  [{gen}] {name}')
            continue
        seen_names.add(key)
        ok.append({'key': 'fxw-' + key, 'name': name, 'sensor': gen, 'url': url, 'recipe': rec, 'tips': tips, 'vibes': vibes(name, rec)})
    json.dump(ok, open(out_path, 'w'), ensure_ascii=False, indent=0)
    open(report_path, 'w').write('\n'.join(report))
    print(f'ok {len(ok)}, skipped/dup {len(report)}')

main()
