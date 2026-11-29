"""Calibrate the seated corrective from the separate nap reference."""

import json
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image
from seated_feet import repair_feet, sculpt_relief
from skin_edge import clear_chair_edge

here = Path(__file__).resolve().parent
img = np.array(Image.open(here / "references" / "seated.png").convert("RGB"))
h, w = img.shape[:2]
# The reference is cropped across the outside of the soles. Extend those small
# margins with the adjacent photographed pad, keeping the full source interior.
outline = np.array(
    [
        (141, 24),
        (163, 26),
        (185, 35),
        (208, 47),
        (230, 67),
        (249, 90),
        (268, 113),
        (281, 138),
        (293, 174),
        (304, 203),
        (316, 218),
        (337, 230),
        (353, 242),
        (369, 259),
        (379, 276),
        (386, 293),
        (386, 325),
        (378, 335),
        (364, 337),
        (377, 357),
        (383, 380),
        (386, 392),
        (386, 505),
        (372, 515),
        (337, 515),
        (316, 506),
        (294, 498),
        (265, 490),
        (238, 487),
        (210, 487),
        (186, 490),
        (165, 502),
        (156, 515),
        (101, 515),
        (83, 502),
        (69, 480),
        (61, 452),
        (59, 438),
        (65, 421),
        (78, 408),
        (83, 392),
        (85, 376),
        (74, 385),
        (57, 390),
        (39, 384),
        (22, 377),
        (9, 365),
        (0, 352),
        (0, 338),
        (13, 321),
        (34, 309),
        (54, 300),
        (65, 295),
        (68, 281),
        (68, 265),
        (59, 247),
        (50, 234),
        (39, 207),
        (26, 188),
        (19, 167),
        (15, 145),
        (16, 118),
        (22, 95),
        (35, 73),
        (56, 51),
        (85, 35),
        (112, 27),
    ]
)
guess = np.zeros((h, w), np.uint8)
cv2.fillPoly(guess, [outline], 1)
mask = np.full_like(guess, cv2.GC_BGD)
mask[cv2.dilate(guess, np.ones((23, 23), np.uint8)) > 0] = cv2.GC_PR_BGD
mask[guess > 0] = cv2.GC_PR_FGD
mask[cv2.erode(guess, np.ones((21, 21), np.uint8)) > 0] = cv2.GC_FGD
cv2.setRNGSeed(17)
cv2.grabCut(
    img, mask, None, np.zeros((1, 65), np.float64), np.zeros((1, 65), np.float64), 5, cv2.GC_INIT_WITH_MASK
)
mask = np.uint8((mask == cv2.GC_FGD) | (mask == cv2.GC_PR_FGD))
contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
mask[:] = 0
cv2.drawContours(mask, [max(contours, key=cv2.contourArea)], 0, 1, -1)
left, right, foot = 12, 50, 28
rgb = cv2.copyMakeBorder(img, 0, foot, left, right, cv2.BORDER_REFLECT_101)
yy, xx = np.mgrid[: h + foot, -left : w + right]
alpha = np.zeros(yy.shape, np.uint8)
alpha[:h, left : left + w] = mask


def curve(p0, *segments):
    pts = [np.array(p0, dtype=float)]
    for c1, c2, end in segments:
        start = pts[-1]
        for t in np.linspace(0, 1, 25)[1:]:
            pts.append(
                (1 - t) ** 3 * start
                + 3 * (1 - t) ** 2 * t * np.array(c1)
                + 3 * (1 - t) * t * t * np.array(c2)
                + t**3 * np.array(end)
            )
    return np.array(pts)


# Hand trace the warm-on-warm boundaries against the upholstery. Both toes
# and the lower right paw extend across the original image boundary.
low = curve(
    (274, 177),
    ((292, 194), (317, 217), (338, 231)),
    ((363, 248), (384, 272), (387, 296)),
    ((389, 317), (382, 331), (370, 333)),
    ((365, 335), (362, 334), (359, 333)),
    ((366, 348), (373, 369), (374, 391)),
    ((387, 389), (399, 397), (408, 413)),
    ((416, 428), (420, 446), (419, 463)),
    ((418, 484), (406, 504), (386, 513)),
    ((369, 520), (349, 517), (330, 509)),
    ((311, 504), (294, 489), (274, 485)),
    ((253, 486), (220, 488), (203, 484)),
    ((192, 482), (177, 498), (165, 500)),
    ((161, 507), (157, 514), (154, 517)),
    ((142, 530), (116, 532), (96, 515)),
    ((74, 499), (59, 470), (61, 447)),
    ((62, 436), (73, 425), (83, 418)),
    ((84, 414), (83, 411), (83, 408)),
    ((82, 403), (83, 392), (84, 373)),
    ((80, 384), (69, 390), (58, 389)),
    ((40, 388), (22, 377), (9, 366)),
    ((4, 359), (1, 351), (1, 346)),
    ((2, 337), (11, 331), (18, 324)),
    ((31, 312), (47, 307), (51, 300)),
    ((55, 289), (60, 273), (58, 263)),
    ((89, 242), (184, 207), (274, 177)),
)
coverage = np.zeros((4 * alpha.shape[0], 4 * alpha.shape[1]), np.uint8)
cv2.fillPoly(coverage, [np.round((low + [left, 0]) * 4 + 1.5).astype("int32")], 255)
precise = cv2.resize(coverage, (alpha.shape[1], alpha.shape[0]), interpolation=cv2.INTER_AREA) / 255
alpha = alpha.astype("float32")
alpha[yy >= 285] = precise[yy >= 285]
alpha[(xx >= w) & (yy < 285)] = precise[(xx >= w) & (yy < 285)]
shoulder = (xx > 299) & (yy >= 225) & (yy < 285)
alpha[shoulder] = precise[shoulder]


def opposite_sole(x, y):
    sx = np.clip(110 - (x - 371) * 0.94 + 0.075 * (y - 455), 61, 154)
    sy = np.clip(468 + (y - 455) * 0.85, 413, 514)
    # Stay on the toe as the rounded sole narrows near its ends.
    sx = max(sx, 64 + max(0, sy - 463) * 0.52)
    x0, y0 = int(sx), int(sy)
    dx, dy = sx - x0, sy - y0
    return (1 - dy) * ((1 - dx) * img[y0, x0] + dx * img[y0, x0 + 1]) + dy * (
        (1 - dx) * img[y0 + 1, x0] + dx * img[y0 + 1, x0 + 1]
    )


for y, x in zip(*np.where((alpha != 0) & (xx >= w))):
    ox = xx[y, x]
    if y < 350:
        rgb[y, x] = img[y, min(w - 1, round(386 - (ox - 386) * 0.45))]
        continue
    start = img[min(y, h - 1), w - 1].astype(float)
    delta = start - opposite_sole(w - 1, y)
    rgb[y, x] = np.clip(opposite_sole(ox, y) + delta * np.exp(-(ox - w + 1) / 7), 0, 255)
for y, x in zip(*np.where((alpha != 0) & (yy >= h))):
    ox = xx[y, x]
    if ox < 230:
        sx = round(np.clip(124 + (ox - 124) * 0.56, 99, 151))
        rgb[y, x] = img[514, sx]
    else:
        rgb[y, x] = img[510, round(np.clip(363 + (ox - 363) * 0.3, 347, 379))]
rgb, alpha = repair_feet(rgb, alpha, xx, yy)
rgb = clear_chair_edge(rgb, alpha, xx, yy)
# Bleed the character's own edge colour before resampling the transparent
# texture. This prevents a line of upholstery leaking back into the feet.
valid = alpha > 0.84
_, indices = cv2.distanceTransformWithLabels(
    (~valid).astype("uint8"), cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL
)
rgb[~valid] = rgb[valid][indices[~valid] - 1]
rgba = np.dstack(
    (rgb, np.uint8(np.clip(cv2.GaussianBlur(alpha.astype("float32"), (0, 0), 0.56) * 255, 0, 255)))
)
t = np.float32([[0.765, 0, 265 - (205 + left) * 0.765], [0, 0.765, 474 - 528 * 0.765]])
stage = cv2.warpAffine(rgba, t, (500, 500), flags=cv2.INTER_CUBIC)
out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
Image.fromarray(stage).save(out / "SeatedReference.png")
opacity = stage[:, :, 3]
binary = np.uint8(opacity > 125)
dist = cv2.distanceTransform(binary, cv2.DIST_L2, cv2.DIST_MASK_PRECISE)
smooth_mask = np.uint8(cv2.resize(opacity, None, fx=3, fy=3, interpolation=cv2.INTER_CUBIC) > 6)
# Give the filtered silhouette a small bleed margin. Geometry ending at the
# half-alpha contour would cut a stair-step into the two outward-facing toes.
smooth_mask = cv2.dilate(smooth_mask, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9)))
contours, _ = cv2.findContours(smooth_mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
cont = (cv2.approxPolyDP(max(contours, key=cv2.contourArea), 0.58, True).reshape(-1, 2) - 1) / 3
samples = []
for a, b in zip(cont, np.roll(cont, -1, axis=0)):
    for i in range(max(1, int(np.ceil(np.linalg.norm(a - b) / 3)))):
        samples.append(tuple(a + (b - a) * i / max(1, int(np.ceil(np.linalg.norm(a - b) / 3)))))
samples.extend((x, y) for y in range(2, 500, 4) for x in range(2, 500, 4) if dist[y, x] > 2.4)
samples.extend((x, y) for y in range(363, 419, 2) for x in range(145, 435, 2) if dist[y, x] > 1.8)
points = np.unique(np.round(samples, 3), axis=0)
tri = cv2.Subdiv2D((0, 0, 500, 500))
tri.insert(points.astype("float32"))
keys = {tuple(p): i for i, p in enumerate(points)}
allowed = cv2.dilate(np.uint8(opacity > 0), np.ones((5, 5), np.uint8))
faces = []
for f in tri.getTriangleList().reshape(-1, 3, 2):
    try:
        ids = [keys[tuple(np.round(q.astype(float), 3))] for q in f]
    except KeyError:
        continue
    positions = np.round([f.mean(0), *((f[i] + f[(i + 1) % 3]) / 2 for i in range(3))]).astype(int)
    if not all(allowed[y, x] for x, y in positions):
        continue
    a, b, c = f
    if (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 0:
        ids.reverse()
    faces.append(ids)
from collections import Counter

edges = Counter(tuple(sorted((f[i], f[(i + 1) % 3]))) for f in faces for i in range(3))
rim = {p for e, n in edges.items() if n == 1 for p in e}
color = stage[:, :, :3].copy()
valid = opacity > 14
_, labs = cv2.distanceTransformWithLabels(
    (~valid).astype("uint8"), cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL
)
near = color[valid][labs - 1]
color[~valid] = near[~valid]
skin = (
    (binary > 0)
    & (cv2.erode(binary, np.ones((9, 9), np.uint8)) == 0)
    & (color[:, :, 0] > 211)
    & (color[:, :, 1] > 122)
    & (color[:, :, 2] < color[:, :, 1])
)
_, mapping = cv2.distanceTransformWithLabels(
    (~skin).astype("uint8"), cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL
)
back = cv2.GaussianBlur(color[skin][mapping - 1], (0, 0), 9)
x0, y0, rw, rh = cv2.boundingRect(np.uint8(opacity > 0))
x0 -= 4
y0 -= 4
rw += 8
rh += 8
two_sides = [np.dstack((rgb, opacity))[y0 : y0 + rh, x0 : x0 + rw] for rgb in (color, back)]
tex = np.hstack(two_sides)
Image.fromarray(tex).save(out / "Sitting.png", optimize=True)
verts = []
uv = []
breath = []
nod = []
n = len(points)
for side in (0, 1):
    for i, (x, y) in enumerate(points):
        d = 0 if i in rim else max(0, float(dist[round(y), round(x)]) - 0.6)
        thick = 0.78 * np.sqrt(min(96, d) * (192 - min(96, d)))
        source_x = (x - 265) / 0.765 + 205
        source_y = (y - 474) / 0.765 + 528
        relief = sculpt_relief(source_x, source_y) if side == 0 and 380 < source_y < 449 else 0
        z = (-12 + 0.045 * (x - 255) + (thick + relief if side == 0 else -thick)) / 110
        verts.extend([round((x + 0.5 - 250) / 110, 6), round((475 - y - 0.5) / 110, 6), round(z, 6)])
        uv.extend([round((side + (x + 0.5 - x0) / rw) / 2, 6), round(1 - (y + 0.5 - y0) / rh, 6)])
        chest = np.exp(-(((x - 261) / 104) ** 2 + ((y - 319) / 91) ** 2))
        supported = np.clip((461 - y) / 65, 0, 1)
        breath.extend(
            [
                round((x - 259) * 0.008 * chest * supported / 110, 6),
                round(0.019 * chest * supported, 6),
                round(0.021 * chest * supported, 6),
            ]
        )
        head = np.clip((325 - y) / 93, 0, 1) * supported
        # A tiny bow about the supported cheek, never a turn of the whole image.
        nod.extend(
            [round(-(237 - y) * 0.034 * head / 110, 6), round(-(x - 202) * 0.025 * head / 110, 6), 0]
        )
indices = [a for f in faces for a in f] + [a + n for f in faces for a in reversed(f)]
for f in faces:
    for i in range(3):
        a, b = f[i], f[(i + 1) % 3]
        if edges[tuple(sorted((a, b)))] == 1:
            indices.extend((b, a, a + n, b, a + n, b + n))
(out / "Sitting.json").write_text(
    json.dumps(
        {"position": verts, "uv": uv, "index": indices, "breath": breath, "nod": nod}, separators=(",", ":")
    ),
    encoding="utf8",
)
