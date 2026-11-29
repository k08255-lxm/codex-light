"""Recover warm contour colours where the seated subject touches the chair."""

import cv2
import numpy as np


def smooth(a, b, x):
    f = np.clip((x - a) / (b - a), 0, 1)
    return f * f * (3 - 2 * f)


def clear_chair_edge(rgb, alpha, x, y):
    shape = np.uint8(alpha > 0.5)
    distance = cv2.distanceTransform(shape, cv2.DIST_L2, cv2.DIST_MASK_PRECISE)
    outside = cv2.distanceTransform(1 - shape, cv2.DIST_L2, cv2.DIST_MASK_PRECISE)
    signed = cv2.GaussianBlur(distance - outside, (0, 0), 1.4)
    ny, nx = np.gradient(signed)
    norm = np.maximum(np.hypot(nx, ny), 0.01)
    ny, nx = ny / norm, nx / norm
    iy, ix = np.indices(shape.shape, dtype=np.float32)
    photo = rgb.astype(float)
    r, g, b = photo.transpose((2, 0, 1))
    gold = (r > 139) & (g > 67) & (r - g > 25) & (g - b > 26)
    # Interpolate from several samples along the inward normal. Reject the
    # brown nails, pink pads and anything still affected by the upholstery.
    safe = gold & (distance > 5)
    _, labels = cv2.distanceTransformWithLabels(
        (~safe).astype("uint8"), cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL
    )
    nearest = photo[safe][labels - 1]
    support = np.zeros_like(distance)
    total = np.zeros_like(photo)
    for target, tangent, weight in [
        (7, 0, 3),
        (9, -2.8, 2),
        (9, 2.8, 2),
        (12, 0, 1),
        (13, -4, 1),
        (13, 4, 1),
    ]:
        inward = np.maximum(0, target - distance)
        sx = (ix + nx * inward - ny * tangent).astype("float32")
        sy = (iy + ny * inward + nx * tangent).astype("float32")
        sample = cv2.remap(rgb, sx, sy, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        valid = cv2.remap(safe.astype("uint8"), sx, sy, cv2.INTER_NEAREST, borderMode=cv2.BORDER_REPLICATE)
        total += (weight * valid)[:, :, None] * sample.astype(float)
        support += weight * valid
    guide = (total + nearest * 0.7) / (support + 0.7)[:, :, None]
    # Only the outside of the hands, body sides and belly need decontamination.
    left = (1 - smooth(87, 112, x)) * smooth(250, 268, y) * (1 - smooth(400, 407, y))
    right = smooth(281, 310, x) * smooth(205, 227, y) * (1 - smooth(375, 388, y))
    belly = smooth(151, 177, x) * (1 - smooth(309, 330, x)) * smooth(449, 469, y)
    region = np.maximum.reduce((left, right, belly))
    strength = region * (1 - smooth(2, 9.5, distance))
    # Keep the three real fingertip nails even where they meet the silhouette.
    nails = np.zeros_like(strength)
    for cx, cy, rx, ry in [(9, 347, 8, 10), (25, 370, 10, 8), (55, 381, 10, 6.3)]:
        q = np.hypot((x - cx) / rx, (y - cy) / ry)
        nails = np.maximum(
            nails, (1 - smooth(0.77, 1.09, q)) * smooth(74, 108, r) * (1 - smooth(156, 192, r))
        )
    strength *= 1 - nails
    skin = guide * (0.97 + 0.03 * smooth(-0.2, 7.5, distance))[:, :, None]
    corrected = photo * (1 - strength[:, :, None]) + skin * strength[:, :, None]
    # Keep the contact crease between palm and belly visible, but carry the
    # warm penumbra into it in place of the nearly black line from the seat.
    palm_x = 93.2 - np.maximum(0, y - 316) * 0.147
    seam = (1 - smooth(1, 5.5, np.abs(x - palm_x))) * smooth(317, 332, y) * (1 - smooth(367, 383, y))
    seam *= np.clip((135 - corrected[:, :, 0]) / 53, 0, 1)
    warm_floor = np.maximum(corrected, np.array([149, 72, 27]))
    corrected = corrected * (1 - seam[:, :, None]) + warm_floor * seam[:, :, None]
    return np.uint8(np.clip(corrected, 0, 255))
