#!/usr/bin/env python3
"""Builds the photo textures Ridgeline Rally uses: public/games/rally/tex/*.webp

Everything comes from Poly Haven (polyhaven.com) and ambientCG (ambientcg.com), both CC0
(public domain, no credit needed, any use). Only the small finished files are committed; run
this again to rebuild or swap one:

    pip install pillow numpy
    python3 tools/rally-photos.py [cache-dir] [sky|ground|trees|grass ...]
"""
import io, json, math, os, random, sys, urllib.request, zipfile
import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'public', 'games', 'rally', 'tex')
CACHE = sys.argv[1] if len(sys.argv) > 1 else '/tmp/rally-photos'
ONLY = set(sys.argv[2:])
os.makedirs(OUT, exist_ok=True); os.makedirs(CACHE, exist_ok=True)

def get(url):
    return urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'asset-fetch/1.0'}), timeout=180).read()
def cached(name, url):
    p = os.path.join(CACHE, name)
    if not os.path.exists(p): open(p, 'wb').write(get(url() if callable(url) else url))
    return p
def ph(asset, kind, res='1k'):  # one map of a Poly Haven asset
    def url():
        m = json.loads(get(f'https://api.polyhaven.com/files/{asset}'))[kind]; m = m.get(res) or m['1k']
        return (m.get('jpg') or m.get('png') or m.get('hdr'))['url']
    return cached(f'{asset}_{kind}_{res}', url)
def acg(asset, part):  # one map of an ambientCG asset
    z = zipfile.ZipFile(cached(f'{asset}.zip', f'https://ambientcg.com/get?file={asset}_1K-JPG.zip'))
    return io.BytesIO(z.read(next(n for n in z.namelist() if part in n)))
def save(im, name, q, **kw):
    p = os.path.join(OUT, name + '.webp'); im.save(p, 'WEBP', quality=q, method=6, **kw)
    if im.mode == 'RGB' and im.size[0] == im.size[1]: m = np.power(np.asarray(im) / 255, 2.2).mean((0, 1)); print(f'    average (linear): {m[0]:.4f}, {m[1]:.4f}, {m[2]:.4f}')
    print(f'{name:12s} {im.size[0]}x{im.size[1]} {os.path.getsize(p) / 1024:6.0f} KB')

# --- skies ----------------------------------------------------------------------------------
# The upper half of a real HDR sky, squeezed into 8 bits as (x / (1 + x)) ^ (1 / 2.2) with x the
# light relative to the sky's own typical brightness; the game undoes it. Prints where the sun is.
def read_hdr(path):
    d = open(path, 'rb').read(); i = d.index(b'\n\n') + 2; j = d.index(b'\n', i); _, h, _, w = d[i:j].split(); h, w = int(h), int(w); p = j + 1
    out = np.zeros((h, w, 4), np.uint8); buf = np.frombuffer(d, np.uint8)
    for y in range(h):
        assert d[p] == 2 and d[p + 1] == 2; p += 4
        for c in range(4):
            x = 0; row = out[y, :, c]
            while x < w:
                n = d[p]
                if n > 128: row[x:x + n - 128] = d[p + 1]; x += n - 128; p += 2
                else: row[x:x + n] = buf[p + 1:p + 1 + n]; x += n; p += n + 1
    return out[..., :3].astype(np.float32) * np.exp2(out[..., 3:].astype(np.float32) - 136)
SKIES = {'day': 'kloofendal_48d_partly_cloudy_puresky', 'morning': 'kloofendal_38d_partly_cloudy_puresky', 'sunset': 'kloppenheim_06_puresky',
         'golden': 'qwantani_late_afternoon_puresky', 'overcast': 'kloofendal_overcast_puresky'}
def skies():
    for name, asset in SKIES.items():
        im = read_hdr(ph(asset, 'hdri', '4k')); h, w, _ = im.shape; up = im[:h // 2]
        lum = up @ np.array([.2126, .7152, .0722], np.float32)
        small = lum[: h // 2 // 8 * 8].reshape(h // 16, 8, w // 8, 8).mean((1, 3)); sy, sx = np.unravel_index(small.argmax(), small.shape)
        x = up / np.exp(np.log(lum[h // 3:] + 1e-4).mean()) * 0.6  # typical = 0.6 over the lowest 30 degrees
        enc = np.power(np.clip(x / (1 + x), 0, 0.985), 1 / 2.2)
        save(Image.fromarray((enc * 255 + 0.5).astype(np.uint8)), 'sky-' + name, 93)
        print(f'    sun: u {(sx + .5) / small.shape[1]:.4f}, elevation {90 - (sy + .5) / small.shape[0] * 90:.1f} deg')

# --- ground and buildings: seamless tiles ----------------------------------------------------
def ground():
    def tile(src, name, q, size=1024, f=lambda im: im): save(f(Image.open(src).convert('RGB').resize((size, size), Image.LANCZOS)), name, q)
    tile(acg('Asphalt031', '_Color'), 'asphalt', 62)
    tile(acg('Asphalt031', '_NormalGL'), 'asphalt-n', 70, 512)
    tile(acg('Grass004', '_Color'), 'grass', 58)
    tile(ph('withered_grass', 'Diffuse'), 'dry', 58)
    tile(ph('brown_mud_dry', 'Diffuse'), 'dirt', 62)
    tile(ph('brown_mud_dry', 'nor_gl'), 'dirt-n', 70, 512)
    tile(ph('rocky_trail', 'Diffuse'), 'gravel', 60)
    tile(ph('rock_face_03', 'Diffuse'), 'rock', 60)
    tile(ph('wood_planks_grey', 'Diffuse'), 'planks', 66, 512)
    tile(ph('corrugated_iron_02', 'Diffuse'), 'roof', 66, 512)

# --- cut-outs ---------------------------------------------------------------------------------
def rgba(asset, diff, alpha):
    c = Image.open(ph(asset, diff, '2k')).convert('RGB'); m = Image.open(ph(asset, alpha, '2k'))
    if m.mode.startswith('I'): m = Image.fromarray((np.asarray(m).astype(np.float32) / 257).clip(0, 255).astype(np.uint8))
    c.putalpha(m.convert('L').resize(c.size)); return c
def cut(im, box):  # crop, keep only the one biggest piece, then trim to it
    c = im.crop(box); q = 4; m = np.asarray(c.getchannel('A').resize((c.width // q, c.height // q), Image.BOX)) > 40; seen = np.zeros(m.shape, int); n = 0; best = (0, 0)
    for y, x in zip(*np.nonzero(m)):
        if seen[y, x]: continue
        n += 1; stack = [(y, x)]; seen[y, x] = n; size = 0
        while stack:
            a, b = stack.pop(); size += 1
            for i in range(max(0, a - 1), min(m.shape[0], a + 2)):
                for j in range(max(0, b - 1), min(m.shape[1], b + 2)):
                    if m[i, j] and not seen[i, j]: seen[i, j] = n; stack.append((i, j))
        best = max(best, (size, n))
    keep = Image.fromarray(((seen == best[1]) * 255).astype(np.uint8)).resize((c.width, c.height), Image.NEAREST).filter(ImageFilter.MaxFilter(9))
    c.putalpha(Image.fromarray((np.asarray(c.getchannel('A')) * (np.asarray(keep) > 0)).astype(np.uint8))); return c.crop(c.getchannel('A').point(lambda v: 255 if v > 100 else 0).getbbox())
def shade(im, k, tint=(1, 1, 1)):
    a = np.asarray(im).astype(np.float32); a[..., :3] *= np.array(tint, np.float32) * k; return Image.fromarray(a.clip(0, 255).astype(np.uint8), 'RGBA')
def stamp(dst, im, x, y, angle, length, base=(0.5, 1.0)):
    """Paste `im` (its own up is 'away from the stem') scaled to `length`, its base at x, y."""
    s = length / im.height; im = im.resize((max(2, round(im.width * s)), max(2, round(length))), Image.LANCZOS)
    pad = int(math.hypot(*im.size)) + 2; big = Image.new('RGBA', (pad * 2, pad * 2)); big.alpha_composite(im, (round(pad - im.width * base[0]), round(pad - im.height * base[1])))
    big = big.rotate(-angle, Image.BICUBIC); X, Y = round(x - pad), round(y - pad)
    cx, cy = max(0, -X), max(0, -Y); big = big.crop((cx, cy, min(big.width, dst.width - X), min(big.height, dst.height - Y)))
    if big.width > 0 and big.height > 0: dst.alpha_composite(big, (max(0, X), max(0, Y)))
def bleed(im):  # spread the edge colours into the clear parts, so edges don't go dark when shrunk
    a = np.asarray(im).astype(np.float32); al = a[..., 3:] / 255; acc = a[..., :3] * al; wt = al.copy(); out = np.where(al > .5, a[..., :3], 0); have = al > .5
    size = im.size; lvl = Image.fromarray(np.concatenate([acc, wt * 255], 2).clip(0, 255).astype(np.uint8), 'RGBA')
    for d in (2, 4, 8, 16, 32, 64, 128, 256):
        s = np.asarray(lvl.resize((max(1, size[0] // d), max(1, size[1] // d)), Image.BOX).resize(size, Image.BILINEAR)).astype(np.float32); w = s[..., 3:] / 255
        c = s[..., :3] / np.maximum(w, 1e-3); ok = (~have) & (w > .02); out = np.where(ok, c, out); have = have | ok
    a[..., :3] = np.where(have, out, a[..., :3]); return Image.fromarray(a.clip(0, 255).astype(np.uint8), 'RGBA')

def trees():
    """tex/trees.webp, 2048 x 1024, eight 512 cells: fir bough, leaf sprays A, B, C | bark, leaves, needles, dry spray"""
    r = random.Random(7); N = 1024
    fir = rgba('fir_tree_01', 'twig_diff', 'twig_alpha')
    twigs = [cut(fir, b) for b in [(629, 805, 1320, 1595), (1298, 905, 1965, 1705), (1335, 66, 1925, 765), (385, 80, 880, 645)]]
    leafsrc = rgba('island_tree_01', 'leaves_diff', 'leaves_alpha')
    boxes = [(30, 40, 300, 830), (330, 30, 700, 810), (1050, 90, 1340, 750), (30, 1280, 380, 1950), (440, 1170, 735, 1920), (860, 1220, 1160, 1940)]
    leaves = [cut(leafsrc, b) for b in boxes]
    green = []  # bring the yellowed leaves back to summer greens
    for im in leaves:
        a = np.asarray(im).astype(np.float32); l = a[..., :3].mean(2, keepdims=True)
        a[..., :3] = a[..., :3] * .3 + l * np.array([.80, 1.12, .42], np.float32) * .78; green.append(Image.fromarray(a.clip(0, 255).astype(np.uint8), 'RGBA'))
    def bough():
        c = Image.new('RGBA', (N, N)); d = ImageDraw.Draw(c)
        for layer in range(2):
            d.line([(512, 1010), (512, 120)], fill=(66, 50, 36, 255), width=16 if layer else 20)
            y = 990
            while y > 90:
                f = (1010 - y) / 920; L = (430 - 250 * f) * (1 if layer else 1.06) * r.uniform(.85, 1.1)
                for sd in (-1, 1): stamp(c, shade(r.choice(twigs), (.62 if not layer else .95) * r.uniform(.85, 1.15)), 512 + sd * 4, y + r.uniform(-16, 16), sd * r.uniform(42, 66), L)
                y -= 66 if layer else 82
            stamp(c, shade(twigs[0], 1.0), 512, 250, r.uniform(-6, 6), 240)
        return c
    def spray(seed, tint=(1, 1, 1)):
        q = random.Random(seed); c = Image.new('RGBA', (N, N)); d = ImageDraw.Draw(c); tips = []
        def grow(x, y, a, L, w, depth):
            px, py = x, y
            for _ in range(5):
                a += q.uniform(-11, 11); nx, ny = px + math.sin(math.radians(a)) * L / 5, py - math.cos(math.radians(a)) * L / 5
                d.line([(px, py), (nx, ny)], fill=(74, 60, 44, 255), width=max(2, int(w))); tips.append((nx, ny, a, depth)); px, py = nx, ny; w *= .9
                if depth < 3 and q.random() < .78: grow(px, py, a + q.choice((-1, 1)) * q.uniform(28, 62), L * q.uniform(.5, .72), w * .7, depth + 1)
        ph1, ph2 = q.uniform(0, 6), q.uniform(0, 6)
        def inside(x, y, m=0):  # a ragged crown shape, clear of the edge of the picture
            dx, dy = x - 512, y - 500; a = math.atan2(dy, dx); return math.hypot(dx, dy * 1.05) < 372 + 48 * math.sin(3 * a + ph1) + 30 * math.sin(7 * a + ph2) + m
        for a in (-58, -30, -6, 20, 50): grow(512, 940, a + q.uniform(-8, 8), q.uniform(470, 640), 12, 0)
        px = np.asarray(c).copy(); yy, xx = np.mgrid[0:N, 0:N]; an = np.arctan2(yy - 500, xx - 512); rr = np.hypot(xx - 512, (yy - 500) * 1.05)
        px[(rr > 372 + 48 * np.sin(3 * an + ph1) + 30 * np.sin(7 * an + ph2)) & (np.abs(xx - 512) > (985 - yy) * .62 + 12)] = 0; c = Image.fromarray(px, 'RGBA')
        spots = [(x + q.uniform(-26, 26), y + q.uniform(-26, 26), a + q.uniform(-80, 80)) for x, y, a, dp in tips for _ in range(3 if dp else 1)]
        q.shuffle(spots); spots = [s for s in spots if inside(s[0], s[1])][:900]
        for i, (x, y, a) in enumerate(spots):
            k = i / len(spots); stamp(c, shade(q.choice(green), (.45 + .62 * k) * q.uniform(.82, 1.16), tuple(t * q.uniform(.93, 1.07) for t in tint)), x, y, a, q.uniform(62, 98))
        return c
    def mass(items, n, size, k):
        c = Image.new('RGBA', (N, N), (28, 34, 18, 255))
        for i in range(n):
            x, y, a, L = r.uniform(0, N), r.uniform(0, N), r.uniform(0, 360), r.uniform(*size); im = shade(r.choice(items), k * (.45 + .6 * i / n) * r.uniform(.8, 1.2))
            for ox in (-N, 0, N):
                for oy in (-N, 0, N):
                    if -L < x + ox < N + L and -L < y + oy < N + L: stamp(c, im, x + ox, y + oy, a, L)
        return c
    bark = Image.open(ph('bark_brown_02', 'Diffuse')).convert('RGB').resize((N, N)); bark = ImageEnhance.Color(bark).enhance(.55).convert('RGBA')
    cells = [bough(), spray(3), spray(11), spray(29, (.92, 1.0, 1.05)), bark, mass(green, 1500, (62, 98), 1), mass(twigs, 420, (150, 280), .9), spray(41, (1.35, .98, .8))]
    sheet = Image.new('RGBA', (2048, 1024))
    for i, c in enumerate(cells): sheet.paste(bleed(c).resize((512, 512), Image.LANCZOS), (i % 4 * 512, i // 4 * 512))
    save(sheet, 'trees', 74, alpha_quality=80, exact=True)

def grass():
    """tex/tufts.webp, 1024 x 512: two tufts of long grass, green above, dry below"""
    sheet = Image.new('RGBA', (1024, 512)); k = 2048 / 560
    clumps = [(112, 408, 278, 488), (133, 492, 279, 548), (12, 480, 108, 548), (320, 480, 444, 548)]
    heads = [(375, 175, 400, 330), (522, 120, 558, 320)]
    for row, diff in enumerate(('Diffuse', 'dry_diff')):
        src = rgba('grass_medium_01', diff, 'Alpha'); im = [cut(src, tuple(int(v * k) for v in b)) for b in clumps]; hd = [cut(src, tuple(int(v * k) for v in b)) for b in heads]
        for col in range(2):
            r = random.Random(5 + col); c = Image.new('RGBA', (1024, 512))
            for i in range(6): stamp(c, shade(r.choice(hd), .62, (1.0, .88, .58)), r.uniform(230, 790), 520, r.uniform(-12, 12), r.uniform(330, 450))
            for i in range(26): f = i / 26; stamp(c, shade(r.choice(im), (.74 + .34 * f) * r.uniform(.9, 1.1)), min(840, max(184, r.gauss(512, 170))), 528, r.uniform(-7, 7), r.uniform(230, 330) * (1.12 - .3 * f))
            sheet.paste(bleed(c).resize((512, 256), Image.LANCZOS), (col * 512, row * 256))
    save(sheet, 'tufts', 72, alpha_quality=80, exact=True)

for name, fn in (('sky', skies), ('ground', ground), ('trees', trees), ('grass', grass)):
    if not ONLY or name in ONLY: fn()
