"""Bake the motion between the existing drawings, including each loop's closing pair.

Run with Python, numpy, Pillow and opencv-python after editing the atlases or clip
layout. Neither optical flow estimation nor these packages are needed by the app.
"""
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image


COMPANION = Path(__file__).resolve().parents[1] / "desktop" / "Companion"
MAP_SIZE = 80
FLOW_RANGE = 0.4  # full encoded vector range in normalized image coordinates


def luminance(rgba):
    alpha = rgba[:, :, 3:4].astype(np.float32) / 255
    rgb = np.rint(rgba[:, :, :3] * alpha + 64 * (1 - alpha)).astype(np.uint8)
    return cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)


def encode_flow(flow, first, second):
    field = flow.calc(first, second, None)
    field = cv2.resize(field, (MAP_SIZE, MAP_SIZE), interpolation=cv2.INTER_AREA)
    encoded = np.rint(128 + field * (255 / (first.shape[0] * FLOW_RANGE)))
    pixels = np.zeros((MAP_SIZE, MAP_SIZE, 3), np.uint8)
    pixels[:, :, :2] = np.clip(encoded, 0, 255).astype(np.uint8)
    return pixels


def bake(sheet, clips, flow, output):
    with Image.open(sheet) as source:
        rgba = np.asarray(source.convert("RGBA"))
    side = rgba.shape[1] // 4
    rows = rgba.shape[0] // side
    vectors = np.zeros((rows * MAP_SIZE, 4 * 2 * MAP_SIZE, 3), np.uint8)
    for clip in clips:
        indices = [clip["first"] + i * clip.get("stride", 1) for i in range(len(clip["ms"]))]
        if len(indices)==1:
            continue  # A held pose can reuse an existing drawing without replacing its motion field.
        keys = []
        for index in indices:
            x, y = index % 4 * side, index // 4 * side
            keys.append(luminance(rgba[y:y + side, x:x + side]))
        for i, index in enumerate(indices):
            next_key = (i + 1) % len(keys)
            a, b = keys[i], keys[next_key]
            x, y = index % 4 * 2 * MAP_SIZE, index // 4 * MAP_SIZE
            vectors[y:y + MAP_SIZE, x:x + 2 * MAP_SIZE] = np.hstack((
                encode_flow(flow, a, b), encode_flow(flow, b, a),
            ))
    Image.fromarray(vectors).save(output, optimize=True)


if __name__ == "__main__":
    cv2.setNumThreads(1)
    flow = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM)
    flow.setFinestScale(0)
    clips = json.loads((COMPANION / "clips.json").read_text(encoding="utf-8"))
    art = COMPANION / "Art"
    motion = art / "Motion"
    motion.mkdir(exist_ok=True)
    for character, actions in clips.items():
        poses = list(actions.values())
        for sheet in dict.fromkeys(clip["sheet"] for clip in poses):
            name = character if sheet == "reactions" else f"{character}-{sheet}"
            bake(art / f"{name}.png", [c for c in poses if c["sheet"] == sheet],
                 flow, motion / f"{name}.png")
