"""Pack the nailong keyframes and their bidirectional motion fields for Windows."""

import importlib.util
import json
import sys
from pathlib import Path

import cv2
from PIL import Image

work = Path(sys.argv[1])
scripts = Path(__file__).resolve().parents[1]
root = scripts.parent
clips = json.loads((root / "desktop/Companion/clips.json").read_text(encoding="utf8"))["nailong"]
spec = importlib.util.spec_from_file_location("companion_motion", scripts / "build-companion-motion.py")
motion = importlib.util.module_from_spec(spec)
spec.loader.exec_module(motion)
cv2.setNumThreads(1)
flow = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM)
flow.setFinestScale(0)
art = work / "Art"
(art / "Motion").mkdir(parents=True, exist_ok=True)
for name in dict.fromkeys(clip["sheet"] for clip in clips.values()):
    actions = {pose: clip for pose, clip in clips.items() if clip["sheet"] == name}
    cells = {}
    for pose, clip in actions.items():
        for i in range(len(clip["ms"])):
            index = clip["first"] + i * clip.get("stride", 1)
            if index in cells:
                raise ValueError(f"Duplicate cell {name}/{index}")
            cells[index] = work / "tiles" / pose / f"{i}.png"
    side = 320
    sheet = Image.new("RGBA", (4 * side, (max(cells) // 4 + 1) * side))
    for index, file in cells.items():
        with Image.open(file) as source:
            image = source.convert("RGBA").resize((292, 292), Image.Resampling.LANCZOS)
            sheet.alpha_composite(image, (side * (index % 4) - 4, side * (index // 4) + 34))
    filename = "nailong.png" if name == "reactions" else f"nailong-{name}.png"
    atlas = art / filename
    sheet.save(atlas, optimize=True)
    motion.bake(atlas, list(actions.values()), flow, art / "Motion" / filename)
with Image.open(work / "tiles" / "Idle" / "0.png") as face:
    bounds = face.getchannel("A").getbbox()
    thumbnail = face.crop(bounds)
    thumbnail.thumbnail((240, 210), Image.Resampling.LANCZOS)
    card = Image.new("RGBA", (320, 220))
    card.alpha_composite(thumbnail, ((320 - thumbnail.width) // 2, 216 - thumbnail.height))
    card.save(work / "nailong.webp", quality=92, method=5)

if "--previews" in sys.argv:
    for action in clips:
        frames = []
        for filename in sorted((work / "frames" / action).glob("*.png")):
            with Image.open(filename) as image:
                frames.append(image.convert("RGBA").resize((256, 256), Image.Resampling.LANCZOS))
        times = [round((i + 1) * 1000 / 30) - round(i * 1000 / 30) for i in range(len(frames))]
        frames[0].save(
            work / f"{action}.webp",
            save_all=True,
            append_images=frames[1:],
            duration=times,
            loop=0,
            method=4,
            quality=85,
        )
