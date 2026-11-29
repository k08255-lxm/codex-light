"""Lay out the character at desktop size so poses can be reviewed together."""

import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

work = Path(sys.argv[1])
poses = {
    "Idle": "待机",
    "Work": "工作",
    "Thinking": "思考",
    "Command": "执行命令",
    "Team": "子代理协作",
    "Question": "等你回答",
    "Approval": "等你审批",
    "Low": "低额度",
    "Greet": "托腮卖萌",
    "Wave": "挥爪招手",
    "Cheer": "庆祝",
    "Sleep": "睡觉",
    "Offline": "连接断开",
}
font_file = next(
    (
        p
        for p in [
            Path("C:/Windows/Fonts/msyh.ttc"),
            Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"),
            Path("/System/Library/Fonts/PingFang.ttc"),
        ]
        if p.is_file()
    ),
    None,
)
font = ImageFont.truetype(str(font_file), 17) if font_file else ImageFont.load_default(size=17)
rows = [
    ("Idle", "Work", "Thinking", "Command"),
    ("Team", "Question", "Approval"),
    ("Greet", "Wave", "Cheer"),
    ("Low", "Sleep", "Offline"),
]
for middle in (False, True):
    board = Image.new("RGB", (1008, len(rows)*260), "#f5f3ee")
    draw = ImageDraw.Draw(board)
    for row, group in enumerate(rows):
        for column, pose in enumerate(group):
            frames = sorted((work / "tiles" / pose).glob("*.png"), key=lambda f: int(f.stem))
            index = len(frames) // 2 if middle or pose in ("Greet", "Wave", "Cheer") else 0
            with Image.open(frames[index]) as im:
                figure = im.convert("RGBA").resize((235, 235), Image.Resampling.LANCZOS)
            x = (board.width - 252*len(group))//2 + column*252
            y = row*260
            draw.text((x + 126, y + 17), poses[pose] if font_file else pose, font=font, anchor="mm", fill="#364035")
            board.paste(figure, (x + 9, y + 25), figure)
    board.save(work / ("poses-middle.png" if middle else "poses.png"), optimize=True)
