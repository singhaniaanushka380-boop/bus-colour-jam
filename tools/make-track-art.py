#!/usr/bin/env python3
"""Draws the ground art (public/assets/ground_track_<n>.webp) of ring variants 1..4 from their geometry.
Variant 0 keeps the hand-made ground_track.webp; its trees, grass tufts, flowers and rock are cut out of it and re-used.
usage: node tools/track-geo.mjs /tmp/track-geo.json && python3 tools/make-track-art.py /tmp/track-geo.json public/assets"""
import json, sys, math, random
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

geo = json.load(open(sys.argv[1])); out_dir = sys.argv[2]
src = Image.open(f'{out_dir}/ground_track.webp').convert('RGB')
W, H = src.size
AX, AZ, BX, BZ, QBOT = 65.375, 65, 614.75, 1015.5, -4.85
S = 2  # supersampling

# ---- sprites (bounding boxes in the hand-made art)
TREES = [(0, 0, 130, 100), (1108, 0, 1230, 100), (0, 860, 150, 1005), (1100, 795, 1230, 945)]
GRASS = [(185, 12, 258, 72), (312, 255, 392, 322), (845, 258, 922, 322), (40, 510, 122, 578), (10, 735, 112, 822), (1112, 518, 1194, 582), (928, 893, 1010, 958)]
FLOWERS = [(860, 62, 915, 108), (20, 435, 72, 478), (1152, 442, 1208, 488), (78, 672, 134, 720), (1108, 688, 1162, 735), (263, 995, 320, 1040), (1000, 988, 1055, 1035)]
ROCKS = [(1062, 932, 1146, 992)]

a = np.asarray(src).astype(float) / 255
r, g, b = a[..., 0], a[..., 1], a[..., 2]
mx = a.max(-1); mn = a.min(-1); sat = (mx - mn) / (mx + 1e-6)
green = (g > r + 0.05) & (g > b + 0.05)
lum = 0.3 * r + 0.6 * g + 0.1 * b
shade = (lum - lum[green].mean())


def themed_sprites(ground, boost=1.0):
    """the original art with only the green re-coloured (flower petals / rock stay as drawn)"""
    o = a.copy(); gc = np.array(ground)
    gm = np.clip(gc[None, None, :] + shade[..., None] * 0.7 * boost, 0, 1)
    o[green] = gm[green]
    return Image.fromarray((o * 255).astype('uint8'))


def cut(img, box, feather=6):
    x0, y0, x1, y1 = box
    c = img.crop(box).convert('RGBA')
    m = Image.new('L', c.size, 0)
    ImageDraw.Draw(m).rounded_rectangle((feather // 2, feather // 2, c.size[0] - feather // 2, c.size[1] - feather // 2), radius=min(c.size) // 2 - 1, fill=255)
    c.putalpha(m.filter(ImageFilter.GaussianBlur(feather / 2)))
    return c


def px(p, cs):  # world (x, z) -> art pixel
    return (BX + p[0] / cs * AX, BZ + (p[1] - QBOT) / cs * AZ)


STAGES = {  # variant index -> look
    1: dict(name='sunset', ground=(0.96, 0.66, 0.48), tube=(1.0, 0.95, 0.82), hi=(1, 1, 1)),
    2: dict(name='snow', ground=(0.84, 0.92, 0.98), tube=(0.62, 0.78, 0.94), hi=(0.88, 0.95, 1.0)),
    3: dict(name='night', ground=(0.13, 0.15, 0.36), tube=(0.30, 0.86, 1.0), hi=(0.75, 0.97, 1.0)),
    4: dict(name='desert', ground=(0.93, 0.79, 0.52), tube=(0.99, 0.96, 0.88), hi=(1, 1, 1)),
}
rng = np.random.default_rng(7)

for vi, st in STAGES.items():
    G = geo[vi]; cs = G['cs']; LW = G['LW']
    gc = tuple(int(c * 255) for c in st['ground'])
    # soft cloudy ground, like the original but low contrast
    noise = rng.random((H // 16 + 2, W // 16 + 2)).astype('float32')
    noise = np.asarray(Image.fromarray((noise * 255).astype('uint8')).resize((W, H), Image.BICUBIC).filter(ImageFilter.GaussianBlur(18))).astype(float) / 255
    base = np.clip(np.array(st['ground'])[None, None, :] + ((noise - 0.5) * 0.07)[..., None], 0, 1)
    img = Image.fromarray((base * 255).astype('uint8')).resize((W * S, H * S), Image.BICUBIC).convert('RGBA')

    # lane + ring track points in pixels (keep decorations off the passengers' way)
    lane_pts = []
    for tr in G['lanes']:
        for t in tr: lane_pts += [px(p, cs) for p in t]
    for t in G['ring']: lane_pts += [px(p, cs) for p in t]
    rail_pts = [px(p, cs) for q in G['rails'] for p in q]
    allp = np.array(lane_pts + rail_pts)
    # the exit neck at the bottom (between its two walls) stays clear as well
    free = lambda x, y, rad: np.min(np.hypot(allp[:, 0] - x, allp[:, 1] - y)) > rad and not (abs(x - BX) < 120 + rad * 0.6 and y > 600)

    # ---- tubes (white rails): shadow, body, highlight
    def draw_rails(layer, width, col, dx=0, dy=0, blur=0):
        L = Image.new('RGBA', img.size, (0, 0, 0, 0)); d = ImageDraw.Draw(L)
        for q in G['rails']:
            pts = [(px(p, cs)[0] * S + dx * S, px(p, cs)[1] * S + dy * S) for p in q]
            r = width * S / 2
            for a_, b_ in zip(pts, pts[1:]): d.line([a_, b_], fill=col, width=int(width * S))
            last = None
            for p in pts:  # round joints, but not at every tiny step
                if last is None or math.hypot(p[0] - last[0], p[1] - last[1]) > r * 0.8:
                    d.ellipse([p[0] - r, p[1] - r, p[0] + r, p[1] + r], fill=col); last = p
            for p in (pts[0], pts[-1]): d.ellipse([p[0] - r, p[1] - r, p[0] + r, p[1] + r], fill=col)
        if blur: L = L.filter(ImageFilter.GaussianBlur(blur * S))
        layer.alpha_composite(L)
    sh = tuple(int(c * 255 * 0.62) for c in st['ground']) + (150,)
    draw_rails(img, 36, sh, 0, 5, 5)
    draw_rails(img, 30, tuple(int(c * 255 * 0.86) for c in st['tube']) + (255,))      # rim (slightly darker)
    draw_rails(img, 25, tuple(int(c * 255) for c in st['tube']) + (255,))              # body
    draw_rails(img, 9, tuple(int(c * 255) for c in st['hi']) + (255,), -3, -3, 1.2)  # highlight

    img = img.resize((W, H), Image.LANCZOS)
    # ---- decorations, only on free ground
    sp_ground = themed_sprites(st['ground'], 1.6 if st['name'] != 'night' else 2.4)
    sprites = [cut(sp_ground, bx) for bx in TREES + GRASS + ROCKS] + [cut(src_flower, bx) for src_flower in [sp_ground] for bx in FLOWERS]
    kinds = [('tree', cut(sp_ground, bx)) for bx in TREES] + [('grass', cut(sp_ground, bx)) for bx in GRASS] + [('rock', cut(sp_ground, bx)) for bx in ROCKS] + [('flower', cut(sp_ground, bx)) for bx in FLOWERS]
    placed = []
    want = {'tree': 7, 'grass': 12, 'rock': 2, 'flower': 12}
    tries = 0
    order = []
    for k in ('tree', 'rock', 'grass', 'flower'):
        order += [k] * want[k]
    for k in order:
        pool = [s for kk, s in kinds if kk == k]
        for _ in range(60):
            s = random.Random(vi * 1000 + tries).choice(pool); tries += 1
            w, h = s.size
            x = random.Random(tries * 7).randint(0, W - w); y = random.Random(tries * 13).randint(0, H - h - 20)
            cx, cy = x + w / 2, y + h / 2
            rad = max(w, h) / 2 + (30 if k == 'tree' else 22)
            if not free(cx, cy, rad): continue
            if any(math.hypot(cx - px_, cy - py_) < (rad + pr) * 0.9 for px_, py_, pr in placed): continue
            img.paste(s, (x, y), s); placed.append((cx, cy, rad)); break
    path = f'{out_dir}/ground_track_{vi}.webp'
    img.convert('RGB').save(path, 'WEBP', quality=84, method=6)
    print(vi, st['name'], path, 'decorations', len(placed))
