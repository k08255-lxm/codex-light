"""Front-facing foot sculpt in the coordinate system of the seated reference."""

import cv2
import numpy as np

# The lateral claws turn out from the forward-facing pair on each foot.
CLAWS = [
    (65.3, 436.8, 7.0, 7.0, -39),
    (86.7, 417.4, 11.1, 8.2, -15),
    (117.0, 416.6, 9.5, 6.9, 14),
    (352.8, 397.9, 9.3, 6.8, -23),
    (379.5, 394.3, 10.2, 7.5, 8),
    (400.5, 405.5, 6.8, 6.8, 36),
]


def smooth(low, high, x):
    t = np.clip((x - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def axes(x, y, toe):
    cx, cy, rx, ry, ang = toe
    dx, dy = x - cx, y - cy
    ca, sa = np.cos(np.deg2rad(ang)), np.sin(np.deg2rad(ang))
    return (ca * dx + sa * dy) / rx, (-sa * dx + ca * dy) / ry


def footprint(u, v):
    # Slightly broader at the bed, round on top, soft flat contact underneath.
    return (u / (1 + 0.11 * v)) ** 2 + np.where(v > 0, (v / 0.73) ** 4, v * v)


def sculpt_relief(x, y):
    relief = 0
    for toe in CLAWS:
        u, v = axes(x, y, toe)
        relief += 4.3 * max(0, 1 - float(footprint(u, v))) ** 0.65
    return relief


def repair_feet(rgb, alpha, xx, yy):
    img = rgb.astype(float)
    coverage = alpha.astype(float)
    for is_left in (True, False):
        foot = CLAWS[:3] if is_left else CLAWS[3:]
        # Rebuild the skin under the photographed, partially occluded toes.
        weight = np.zeros_like(coverage)
        for cx, cy, rx, ry, ang in foot:
            distance = np.hypot((xx - cx) / (rx + 5), (yy - cy) / (ry + 4))
            weight = np.maximum(weight, 1 - smooth(0.85, 1.46, distance))
        cx, cy = (106, 413) if is_left else (375, 392)
        weight = np.maximum(
            weight, (1 - smooth(26, 39, np.abs(xx - cx))) * (1 - smooth(8, 17, np.abs(yy - cy)))
        )
        low = smooth(cy - 6, cy + 21, yy)
        warm = np.stack([253 - 23 * low, 173 - 45 * low, 79 - 22 * low], axis=2)
        radial = 0.91 + 0.09 * np.sqrt(np.clip(1 - ((xx - cx) / 66) ** 2, 0, 1))
        warm *= radial[:, :, None]
        img = img * (1 - weight[:, :, None]) + warm * weight[:, :, None]
    distance = cv2.distanceTransform(np.uint8(coverage > 0.5), cv2.DIST_L2, 5)
    # This narrow section originally met the dark chair. Sample inward along
    # the curved skin, including the little bridge between the two outer toes.
    edge = (
        (1 - smooth(0.5, 6.2, distance))
        * (1 - smooth(80, 94, xx))
        * smooth(400, 410, yy)
        * (1 - smooth(475, 488, yy))
    )
    inner = np.roll(np.roll(img, -2, axis=0), -8, axis=1) * [0.97, 0.955, 0.95]
    img = img * (1 - edge[:, :, None]) + inner * edge[:, :, None]
    # The rear/lower right arc is missing from the photo. Give the whole
    # arc one continuous sole surface, with no source/cushion pixels at the edge.
    blend = smooth(481, 502, yy) * smooth(303, 332, xx)
    blend = np.maximum(blend, smooth(478, 499, yy) * smooth(372, 389, xx))
    fall = smooth(480, 520, yy)
    roundness = np.sqrt(np.clip(1 - ((xx - 367) / 65) ** 2, 0, 1))
    sole = np.stack([217 - 34 * fall, 111 - 35 * fall, 53 - 17 * fall], axis=2)
    rim = smooth(0, 15, distance)
    sole *= (0.89 + 0.08 * roundness + 0.03 * rim)[:, :, None]
    img = img * (1 - blend[:, :, None]) + sole * blend[:, :, None]
    # Subpixel coverage maintains the same shape on light and dark desktops.
    for toe in CLAWS:
        u, v = axes(xx, yy, toe)
        inside = footprint(u, v)
        aa = np.zeros_like(coverage)
        for dx, dy in ((-0.3, -0.3), (0.3, -0.3), (-0.3, 0.3), (0.3, 0.3)):
            q, r = axes(xx + dx, yy + dy, toe)
            aa += np.clip((1 - footprint(q, r)) * 3.8 + 0.5, 0, 1) / 4
        z = np.sqrt(np.clip(1 - inside, 0, 1))
        light = np.clip(0.49 * z - 0.31 * u - 0.40 * v + 0.25, 0, 1)
        highlight = np.exp(-(((u + 0.29) / 0.57) ** 2) - ((v + 0.55) / 0.33) ** 2)
        color = np.stack(
            [
                102 + 58 * light + 16 * highlight,
                58 + 42 * light + 11 * highlight,
                32 + 29 * light + 8 * highlight,
            ],
            axis=2,
        )
        contact = np.roll(cv2.GaussianBlur(aa, (0, 0), 1.2), 1, axis=0)
        img *= 1 - 0.11 * contact[:, :, None]
        img = img * (1 - aa[:, :, None]) + color * aa[:, :, None]
        coverage = np.maximum(coverage, aa)
    return np.uint8(np.clip(img, 0, 255)), coverage
