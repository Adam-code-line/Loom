"""把鲁姆的概念设定图裁成各状态素材（虚拟形象方案 P0）。

用法（仓库根目录）：
    python scripts/build_mascot_assets.py

源图：generated-images/mascot/Pixel_art_sprite_sheet__light__2026-11-23T12-01-40.png
（用户指定的"更好看"那张，2 列 × 3 行，顺序见 CELLS）
输出：public/mascot/<state>.png（透明底、正方形、256×256）

为什么需要脚本而不是手工切图：
    1. 源图右下角有 "AI生成 WORKBUDDY" 水印，落在 sleeping 格里，必须掩掉；
    2. 背景是均匀浅灰，用"从边界灌水"的连通域去背，只删掉和背景连成一片的
       区域——蚕身体的浅灰阴影被深色描边包着，不会被误删（按颜色阈值逐点删
       则会在身体上挖洞）；
    3. 每格自动裁到角色的外接矩形再居中放进正方形画布，六张姿态大小一致。
       重新生成概念图后，改 SRC 与 CELLS 即可复现。
"""

from collections import deque
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "generated-images/mascot/Pixel_art_sprite_sheet__light__2026-11-23T12-01-40.png"
OUT = ROOT / "public/mascot"

# 状态 → (列, 行)。源图 2 列 × 3 行，按行优先：
#   第一行：趴着、想事；第二行：吐丝、结茧；第三行：断了、睡觉。
CELLS = {
    "idle": (0, 0),
    "thinking": (1, 0),
    "weaving": (0, 1),
    "celebrating": (1, 1),
    "error": (0, 2),
    "sleeping": (1, 2),
}

CANVAS = 256
# 与背景色的色差阈值：小于它的像素参与灌水；10~TOL 之间做半透明羽化，
# 这样角色边缘的抗锯齿不会留一圈灰边。
TOL = 26
FEATHER = 10


def color_dist(a, b):
    return max(abs(a[0] - b[0]), abs(a[1] - b[1]), abs(a[2] - b[2]))


def cut_cell(img, col, row, bg_tol=TOL):
    """切出一格，返回去掉背景的 RGBA 图（尺寸仍是 cw × ch）。"""
    w, h = img.size
    cw, ch = w // 2, h // 3
    cell = img.crop((col * cw, row * ch, (col + 1) * cw, (row + 1) * ch)).convert("RGBA")
    px = cell.load()
    bg = px[2, 2][:3]

    seen = bytearray(cw * ch)
    q = deque()
    for x in range(cw):
        q.append((x, 0))
        q.append((x, ch - 1))
    for y in range(ch):
        q.append((0, y))
        q.append((cw - 1, y))

    while q:
        x, y = q.popleft()
        idx = y * cw + x
        if seen[idx]:
            continue
        seen[idx] = 1
        r, g, b, _ = px[x, y]
        if color_dist((r, g, b), bg) > bg_tol:
            continue
        d = color_dist((r, g, b), bg)
        # 越接近背景越透明；边缘留一点羽化。
        alpha = 0 if d <= FEATHER else int((d - FEATHER) / (bg_tol - FEATHER) * 255)
        px[x, y] = (r, g, b, min(alpha, 255))
        if x > 0:
            q.append((x - 1, y))
        if x < cw - 1:
            q.append((x + 1, y))
        if y > 0:
            q.append((x, y - 1))
        if y < ch - 1:
            q.append((x, y + 1))

    # 没被灌水淹到的像素保持不透明（包括被描边包住的浅灰体节阴影）。
    for y in range(ch):
        for x in range(cw):
            if not seen[y * cw + x]:
                r, g, b, _ = px[x, y]
                px[x, y] = (r, g, b, 255)

    return cell


def main():
    img = Image.open(SRC).convert("RGB")
    w, h = img.size
    cw, ch = w // 2, h // 3
    OUT.mkdir(parents=True, exist_ok=True)

    for state, (col, row) in CELLS.items():
        cell = cut_cell(img, col, row)
        px = cell.load()

        # 水印在整张图的右下角，只落在 sleeping 格里：把那块强制抹成透明。
        # 用格子相对坐标，避免和蚕茧右下角的蓝色丝光重叠。
        if state == "sleeping":
            for y in range(int(ch * 0.78), ch):
                for x in range(int(cw * 0.72), cw):
                    r, g, b, _ = px[x, y]
                    px[x, y] = (r, g, b, 0)

        bbox = cell.getbbox()
        if not bbox:
            raise RuntimeError(f"{state} 裁剪后是空的")
        # 留 6px 呼吸位，避免贴边裁掉发光的丝线。
        l, t, r, b = bbox
        l, t = max(0, l - 6), max(0, t - 6)
        r, b = min(cw, r + 6), min(ch, b + 6)
        art = cell.crop((l, t, r, b))

        scale = min((CANVAS - 16) / art.width, (CANVAS - 16) / art.height)
        size = (max(1, int(art.width * scale)), max(1, int(art.height * scale)))
        art = art.resize(size, Image.Resampling.LANCZOS)
        canvas = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
        canvas.paste(art, ((CANVAS - size[0]) // 2, (CANVAS - size[1]) // 2), art)
        path = OUT / f"{state}.png"
        canvas.save(path, optimize=True)
        print(f"{state:12s} -> {path.relative_to(ROOT)}  {size[0]}x{size[1]}  {path.stat().st_size // 1024}KB")


if __name__ == "__main__":
    main()
