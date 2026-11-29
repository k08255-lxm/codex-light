"""Fit closed volumes to the supplied 500 px neutral view and bake its visible appearance."""

import json
import sys
from collections import Counter
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

here = Path(__file__).resolve().parent
out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
raw = np.asarray(Image.open(here / "references" / "neutral.png").convert("RGBA"))
rgb = raw[:, :, :3].copy()
H, W = raw.shape[:2]
subject = np.uint8(
    (raw[:, :, 3] > 125) & ((rgb.max(2).astype(int) - rgb.min(2) > 7) | (raw[:, :, 3] > 200))
)
contours, _ = cv2.findContours(subject, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
subject[:] = 0
cv2.drawContours(subject, [max(contours, key=cv2.contourArea)], 0, 1, -1)


def polygon(points):
    mask = np.zeros((H, W), np.uint8)
    cv2.fillPoly(mask, [np.int32(points)], 1)
    return mask


head = subject * polygon(
    [
        (138, 0),
        (405, 0),
        (405, 139),
        (389, 143),
        (389, 171),
        (385, 185),
        (377, 198),
        (367, 209),
        (350, 221),
        (331, 231),
        (311, 238),
        (284, 244),
        (259, 246),
        (237, 244),
        (216, 237),
        (201, 230),
        (187, 221),
        (181, 212),
        (178, 201),
        (169, 185),
        (170, 160),
        (151, 150),
    ]
)
left = subject * polygon(
    [
        (55, 150),
        (169, 150),
        (171, 172),
        (167, 190),
        (177, 209),
        (188, 222),
        (199, 229),
        (200, 241),
        (192, 255),
        (179, 269),
        (170, 278),
        (165, 286),
        (77, 284),
    ]
)
right = subject * polygon(
    [
        (390, 125),
        (480, 125),
        (484, 257),
        (378, 280),
        (373, 266),
        (361, 251),
        (351, 242),
        (344, 232),
        (350, 222),
        (364, 208),
        (380, 192),
        (394, 177),
    ]
)
left &= 1 - head
right &= 1 - head


def closest_colors(valid):
    valid = valid.astype(bool)
    _, labels = cv2.distanceTransformWithLabels(
        (~valid).astype("uint8"), cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL
    )
    return rgb[valid][labels - 1]


def texture(name, shape, visible):
    valid = (visible > 0) & (raw[:, :, 3] >= 220)
    front = closest_colors(valid)
    hidden = ~valid
    front[hidden] = cv2.GaussianBlur(front, (0, 0), 4)[hidden]
    fine = valid & (raw[:, :, 3] > 246)
    front[fine] = rgb[fine]
    # Two UV islands. The far side contains only the sampled skin rim.
    rim = (shape > 0) & (cv2.erode(shape, np.ones((7, 7), np.uint8)) == 0) & valid
    rim &= (
        (rgb[:, :, 0] > 218)
        & (rgb[:, :, 1] > 129)
        & (rgb[:, :, 0].astype(int) > rgb[:, :, 2].astype(int) + 44)
    )
    back = cv2.GaussianBlur(closest_colors(rim), (0, 0), 12)
    d = cv2.distanceTransform(shape, cv2.DIST_L2, 5)
    fac = np.clip(d[:, :, None] / 4, 0, 1)
    back = np.uint8((1 - fac) * front + fac * back)
    x, y, w, h = cv2.boundingRect(shape)
    rect = (x - 3, y - 3, w + 6, h + 6)
    x, y, w, h = rect
    tex = np.concatenate([front[y : y + h, x : x + w], back[y : y + h, x : x + w]], axis=1)
    Image.fromarray(tex).save(out / (name + ".png"), optimize=True)
    if name == "Character":
        donor = np.asarray(Image.open(here / "references" / "greeting.png").convert("RGB"))
        happy = front.copy()
        # Transfer just the photographed expression onto the neutral head's UVs.
        # Local skin gradients come from the neutral reference on either side.
        for src, dst, original in [
            ((224, 74, 301, 136), (208, 96, 266, 138), (209, 96, 262, 139)),
            ((366, 55, 426, 110), (315, 90, 360, 127), (318, 86, 359, 133)),
            ((333, 119, 381, 150), (279, 154, 314, 175), (285, 152, 310, 179)),
        ]:
            x0, y0, x1, y1 = src
            a, b, c, d = dst
            oa, ob, oc, od = original
            erase = np.zeros((H, W), np.uint8)
            cv2.ellipse(
                erase,
                ((oa + oc) // 2, (ob + od) // 2),
                ((oc - oa) // 2 + 2, (od - ob) // 2 + 2),
                0,
                0,
                360,
                255,
                -1,
            )
            base = cv2.inpaint(happy, erase, 5, cv2.INPAINT_TELEA)
            tile = donor[y0:y1, x0:x1].astype(float)
            th, tw = tile.shape[:2]
            yy, xx = np.mgrid[:th, :tw]
            border = np.minimum(np.minimum(xx, tw - 1 - xx), np.minimum(yy, th - 1 - yy))
            edge = border < 3
            # Subtract a fitted local skin plane so green irises and the soft
            # smile survive without a rectangular change in yellow around them.
            A = np.stack((np.ones_like(xx), xx, yy), axis=-1)
            coeff = np.linalg.lstsq(A[edge], tile[edge], rcond=None)[0]
            delta = (tile - A @ coeff) * np.minimum(1, border / 5.0)[:, :, None]
            delta = cv2.resize(delta, (c - a, d - b), interpolation=cv2.INTER_AREA)
            base[b:d, a:c] = np.uint8(np.clip(base[b:d, a:c].astype(float) + delta, 0, 255))
            happy = base
        happytex = np.concatenate([happy[y : y + h, x : x + w], back[y : y + h, x : x + w]], axis=1)
        Image.fromarray(happytex).save(out / "Expression.png", optimize=True)
        lids = front.copy()
        Y, X = np.mgrid[:H, :W]
        for cx, cy, rx, ry, slope in [(235, 117, 25, 21, -0.10), (338, 110, 19, 21, 0.07)]:
            erase = np.zeros((H, W), np.uint8)
            cv2.ellipse(erase, (cx, cy), (rx + 4, ry + 4), 0, 0, 360, 255, -1)
            lids = cv2.inpaint(lids, erase, 5, cv2.INPAINT_TELEA)
            u = (X - cx) / (rx * 0.88)
            arc = np.maximum(0, 1 - u * u)
            crease = cy + 3 + 4.5 * arc + slope * (X - cx)
            ink = np.exp(-(((Y - crease) / 1.01) ** 2)) * np.minimum(1, arc * 3) * 0.85
            lids = np.uint8(
                np.clip(lids * (1 - ink[:, :, None]) + np.array([91, 52, 24]) * ink[:, :, None], 0, 255)
            )
        Image.fromarray(
            np.concatenate([lids[y : y + h, x : x + w], back[y : y + h, x : x + w]], axis=1)
        ).save(out / "Eyelids.png", optimize=True)
        tired = front.copy()
        focused = front.copy()
        for x0, y0, x1, y1 in [(208, 93, 265, 141), (315, 83, 360, 135)]:
            eye = front[y0:y1, x0:x1].astype(float)
            rr, gg, bb = eye.transpose((2, 0, 1))
            eye_mask = np.uint8((bb > 135) | ((gg > rr * 1.10) & (rr < 190)) | (rr < 131)) * 255
            contours, _ = cv2.findContours(eye_mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            eye_mask[:] = 0
            cv2.drawContours(eye_mask, [max(contours, key=cv2.contourArea)], 0, 255, -1)
            iris_mask = (
                np.uint8((((gg > rr * 1.08) & (bb < 150)) | ((rr < 86) & (gg < 105))) & (eye_mask > 0))
                * 255
            )
            outlines, _ = cv2.findContours(iris_mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            iris_mask[:] = 0
            cv2.drawContours(iris_mask, [max(outlines, key=cv2.contourArea)], 0, 255, -1)
            iy, ix = np.indices(eye_mask.shape)
            edge_dist = cv2.distanceTransform(np.uint8(eye_mask > 0), cv2.DIST_L2, 5)
            sclera = 236 + 13 * np.minimum(1, edge_dist / 5) - 7 * (1 - iy / eye_mask.shape[0])
            surround = np.stack([sclera, sclera, sclera - 3], axis=2)
            edge = np.clip(edge_dist / 1.4, 0, 1)[:, :, None]
            surface = eye * (1 - edge) + surround * edge
            transform = cv2.getRotationMatrix2D((eye_mask.shape[1] / 2, eye_mask.shape[0] / 2), 0, 0.93)
            transform[:, 2] += [-2.4, 5.8]
            texture = cv2.warpAffine(
                eye, transform, (eye_mask.shape[1], eye_mask.shape[0]), borderMode=cv2.BORDER_REPLICATE
            )
            alpha = (cv2.warpAffine(iris_mask, transform, (eye_mask.shape[1], eye_mask.shape[0])) / 255)[
                :, :, None
            ] * edge
            focused[y0:y1, x0:x1] = np.uint8(np.clip(surface * (1 - alpha) + texture * alpha, 0, 255))
            mask = np.zeros((H, W), np.uint8)
            mask[y0:y1, x0:x1] = eye_mask
            tired = cv2.inpaint(tired, cv2.dilate(mask, np.ones((7, 7), np.uint8)), 5, cv2.INPAINT_TELEA)
            # Let the lid fall across the existing round iris. Shrinking the
            # entire eye would turn a tired expression into two tiny ovals.
            height, width = eye_mask.shape
            u = (ix - width * 0.5) / (width * 0.5)
            lid = height * (0.44 + 0.079 * (1 - u * u)) + 0.95 * u
            edge = cv2.GaussianBlur(eye_mask, (0, 0), 0.65) / 255
            alpha = (np.clip(iy - lid + 0.5, 0, 1) * edge)[:, :, None]
            target = tired[y0:y1, x0:x1].astype(float)
            target = target * (1 - alpha) + focused[y0:y1, x0:x1] * alpha
            ink = (
                0.57
                * np.exp(-(((iy - lid) / 0.85) ** 2))
                * edge
                * np.minimum(1, np.maximum(0, 1 - u * u) * 3)
            )[:, :, None]
            tired[y0:y1, x0:x1] = np.clip(target * (1 - ink) + np.array([112, 63, 29]) * ink, 0, 255)
        mask = np.zeros((H, W), np.uint8)
        cv2.ellipse(mask, (297, 166), (12, 13), 0, 0, 360, 255, -1)
        tired = cv2.inpaint(tired, mask, 6, cv2.INPAINT_TELEA)
        u = (X - 297) / 10.5
        arc = np.maximum(0, 1 - u * u)
        ink = 0.80 * np.exp(-(((Y - (168 - 3.1 * arc)) / 1.12) ** 2)) * np.minimum(1, arc * 4)
        tired = np.uint8(
            np.clip(tired * (1 - ink[:, :, None]) + np.array([91, 49, 22]) * ink[:, :, None], 0, 255)
        )
        Image.fromarray(
            np.concatenate([tired[y : y + h, x : x + w], back[y : y + h, x : x + w]], axis=1)
        ).save(out / "Tired.png", optimize=True)
        Image.fromarray(
            np.concatenate([focused[y : y + h, x : x + w], back[y : y + h, x : x + w]], axis=1)
        ).save(out / "Focused.png", optimize=True)
        joy = cv2.inpaint(front, mask, 6, cv2.INPAINT_TELEA)
        u = (X - 297) / 15.2
        arc = np.maximum(0, 1 - u * u)
        top = 164 - 2.4 * u * u
        bottom = top + 10.7 * arc
        alpha = np.clip(np.minimum(Y - top, bottom - Y) + 0.5, 0, 1) * np.minimum(1, arc * 6)
        blush = np.exp(-(((X - 298) / 8.0) ** 2) - ((Y - 173) / 2.5) ** 2)
        mouth = np.stack([80 + 65 * blush, 38 + 39 * blush, 23 + 29 * blush], axis=-1)
        joy = np.uint8(np.clip(joy * (1 - alpha[:, :, None]) + mouth * alpha[:, :, None], 0, 255))
        Image.fromarray(
            np.concatenate([joy[y : y + h, x : x + w], back[y : y + h, x : x + w]], axis=1)
        ).save(out / "Cheer.png", optimize=True)
    return rect


def volume(name, shape, visible):
    rect = texture(name, shape, visible)
    dist = cv2.distanceTransform(shape, cv2.DIST_L2, cv2.DIST_MASK_PRECISE)
    contours, _ = cv2.findContours(shape, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    contour = max(contours, key=cv2.contourArea)
    boundary = cv2.approxPolyDP(contour, 0.42, True).reshape(-1, 2).astype(float)
    points = []
    for a, b in zip(boundary, np.roll(boundary, -1, axis=0)):
        steps = max(1, int(np.ceil(np.linalg.norm(a - b) / 3)))
        points.extend(a + (b - a) * (i / steps) for i in range(steps))
    for y in range(rect[1], rect[1] + rect[3], 3):
        for x in range(rect[0], rect[0] + rect[2], 3):
            if dist[y, x] > 2.4:
                points.append((x, y))
    if name == "Character":
        for y in range(86, 180):
            for x in range(208, 360):
                if (
                    (208 < x < 266 and 91 < y < 142)
                    or (315 < x < 361 and 84 < y < 137)
                    or (284 < x < 310 and 148 < y < 180)
                ) and (x + y) % 2 == 0:
                    points.append((x, y))
    points = np.unique(np.around(np.array(points), 3), axis=0)
    lookup = {tuple(q): i for i, q in enumerate(points)}
    tri = cv2.Subdiv2D((0, 0, W, H))
    tri.insert(points.astype("float32"))
    triangles = []
    allowed = cv2.dilate(shape, np.ones((3, 3), np.uint8))
    for f in tri.getTriangleList().reshape(-1, 3, 2):
        try:
            inds = [lookup[tuple(np.around(p.astype(float), 3))] for p in f]
        except KeyError:
            continue
        samples = (
            np.array(
                [(1 - k) * f[i] + k * f[(i + 1) % 3] for i in range(3) for k in (0.25, 0.5, 0.75)]
                + [f.mean(0)]
            )
            .round()
            .astype(int)
        )
        if not all(allowed[y, x] for x, y in samples):
            continue
        if (
            164 < f[:, 1].mean() < 185
            and 154 < f[:, 0].mean() < 181
            and not all(shape[y, x] for x, y in samples)
        ):
            continue
        # At the fingertips the source has a gap as narrow as one pixel. An
        # unconstrained Delaunay edge must never sew a finger to the cheek.
        fi = f.round().astype(int)
        weights = armInfluence[fi[:, 1], fi[:, 0], :]
        if np.ptp(weights, axis=0).max() > 0.45:
            continue
        a, b, c = f
        if (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 0:
            inds.reverse()
        triangles.append(inds)
    edges = Counter(tuple(sorted((f[i], f[(i + 1) % 3]))) for f in triangles for i in range(3))
    rims = {p for edge, num in edges.items() if num == 1 for p in edge}
    n = len(points)
    z = []
    uv = []
    vertices = []
    skin = []
    for i, (x, y) in enumerate(points):
        d = 0 if i in rims else max(0, float(dist[round(y), round(x)]) - 0.66)
        limbL, limbR = armInfluence[round(y), round(x)]
        limb = min(1, limbL + limbR)
        skull = 1 - ease(197, 262, y)
        r = 100 - 61 * limb
        scale = 0.79 + 0.15 * skull
        mid = (-10 + 26 * skull + (x - 261) * 0.045) * (1 - limb) + (35 + (238 - y) * 0.29) * limb
        thick = np.sqrt(max(0, min(d, r) * (2 * r - min(d, r)))) * scale
        z.append((mid + thick, mid - thick))
        w = np.zeros(10)
        # Follow the visible jaw rather than cutting the head with a horizontal
        # weight band. The chin stays with the skull and the throat bends below it.
        jaw = np.interp(x, [170,178,189,202,219,239,259,282,307,331,351,367,379,388],
                        [190,203,222,231,239,244,246,244,239,231,220,207,192,170])
        head = 1 - ease(jaw-2, jaw+15, y)
        neck = 1 - ease(jaw+6, jaw+37, y)
        body = 1 - ease(257, 414, y)
        w[:4] = [(1 - body) * (1 - neck), body * (1 - neck), neck * (1 - head), neck * head]
        w *= 1 - limb
        for coeff, i0, line in [(limbL, 4, axes[0]), (limbR, 7, axes[1])]:
            if coeff <= 1e-6:
                continue
            xy = np.array((x, y))
            segs = np.diff(line, axis=0)
            lengths = np.linalg.norm(segs, axis=1)
            proj = np.clip(((xy - line[:-1]) * segs).sum(axis=1) / (lengths**2), 0, 1)
            ix = np.argmin(((line[:-1] + segs * proj[:, None] - xy) ** 2).sum(axis=1))
            along = lengths[:ix].sum() + proj[ix] * lengths[ix]
            lower = ease(52, 88, along)
            hand = ease(87, 114, along)
            w[i0 : i0 + 3] += coeff * np.array((1 - lower, lower * (1 - hand), lower * hand))
        pick = np.argsort(-w)[:4]
        w = w[pick] / sum(w[pick])
        skin.append([pick.tolist(), np.round(w, 6).tolist()])
    for side in (0, 1):
        for (x, y), depth in zip(points, z):
            vertices.extend(
                [
                    round((x + 0.5 - 250) / 110, 6),
                    round((475 - y - 0.5) / 110, 6),
                    round(depth[side] / 110, 6),
                ]
            )
            uv.extend(
                [
                    round((side + (x + 0.5 - rect[0]) / rect[2]) / 2, 6),
                    round(1 - (y + 0.5 - rect[1]) / rect[3], 6),
                ]
            )
    inds = [i for f in triangles for i in f] + [i + n for f in triangles for i in reversed(f)]
    for f in triangles:
        for i in range(3):
            a, b = f[i], f[(i + 1) % 3]
            if edges[tuple(sorted((a, b)))] == 1:
                inds.extend((b, a, a + n, b, a + n, b + n))
    (out / (name + ".json")).write_text(
        json.dumps(
            {
                "position": vertices,
                "uv": uv,
                "index": inds,
                "joints": [j for sel, w in skin for j in sel] * 2,
                "weights": [a for sel, w in skin for a in w] * 2,
                "textureRect": rect,
            },
            separators=(",", ":"),
        ),
        encoding="utf8",
    )
    print(name, len(points), len(inds) // 3, flush=True)


def ease(a, b, x):
    t = max(0, min(1, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


axes = [
    np.array(p, dtype=float)
    for p in [
        [(200, 244), (177, 241), (151, 238), (133, 226), (129, 211), (140, 191), (156, 174)],
        [(349, 227), (375, 228), (404, 223), (427, 205), (430, 192), (422, 172), (408, 151)],
    ]
]
# Diffuse the attachment weights on the connected silhouette only. Two parts
# separated by clear air (a fingertip next to the head) cannot influence each other.
kernel = np.float32([[0, 1, 0], [1, 4, 1], [0, 1, 0]]) / 8
domain = subject.astype("float32")
mass = np.maximum(cv2.filter2D(domain, -1, kernel), 1e-5)
fields = []
for mask in [left, right]:
    h = mask.astype("float32")
    for _ in range(430):
        h = cv2.filter2D(h * domain, -1, kernel) / mass
    fields.append(h)
armInfluence = np.stack(fields, axis=2)
volume("Character", subject, subject)
# The raised forepaws in the reference cannot unfold into a relaxed wrist
# without dragging shoulder texels along with them. Keep the approved raised
# pose and make a continuous head/torso surface for the articulated arms.
yy, xx = np.indices(subject.shape)
levels = [191, 210, 232, 255, 278, 305, 475]
left_wall = np.interp(yy, levels, [214, 201, 187, 179, 176, 163, 145])
right_wall = np.interp(yy, levels, [338, 351, 364, 373, 378, 389, 397])
body = np.uint8((yy >= 191) & (xx >= left_wall) & (xx <= right_wall))
core = np.uint8((head != 0) | ((body != 0) & (subject != 0)))
visible = core * np.uint8((head != 0) | ((left == 0) & (right == 0)))
armInfluence.fill(0)
volume("Core", core, visible)
