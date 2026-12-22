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
    3. 六态共用一个全局缩放系数（不是各自按外接框铺满画布），并按中性色身体
       中心与脚底基线对齐——角色本体尺寸一致，换状态不再忽大忽小、身体也不跳。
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
# 画布四周保留的安全边距（缩放不下墨到边缘，避免丝线/光效贴边）。
MARGIN = 8
# 与背景色的色差阈值：小于它的像素参与灌水；10~TOL 之间做半透明羽化，
# 这样角色边缘的抗锯齿不会留一圈灰边。
TOL = 26
FEATHER = 10
# 去背后残留的零散噪点峰值 alpha 低于它与主体无连接：整块清零，
# 否则它们会把外接框撑大（旧版 idle 就是因为噪点被算进 bbox 而缩得很小）。
NOISE_PEAK_ALPHA = 128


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


def components(cell, opaque, alpha_floor=10):
    """返回 opaque 判定下 4 邻接的连通域像素列表（只统计 alpha > alpha_floor）。"""
    px = cell.load()
    w, h = cell.size
    seen = [[False] * w for _ in range(h)]
    groups = []
    for y in range(h):
        for x in range(w):
            if seen[y][x] or px[x, y][3] <= alpha_floor or not opaque(px[x, y]):
                continue
            q = deque([(x, y)])
            seen[y][x] = True
            pts = []
            while q:
                cx, cy = q.popleft()
                pts.append((cx, cy))
                for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    nx, ny = cx + dx, cy + dy
                    if (
                        0 <= nx < w
                        and 0 <= ny < h
                        and not seen[ny][nx]
                        and px[nx, ny][3] > alpha_floor
                        and opaque(px[nx, ny])
                    ):
                        seen[ny][nx] = True
                        q.append((nx, ny))
            groups.append(pts)
    return groups


def clean_noise(cell):
    """清掉不与主体相连、峰值 alpha 很低的背景噪点。"""
    px = cell.load()
    for pts in components(cell, lambda c: True):
        if max(px[x, y][3] for x, y in pts) < NOISE_PEAK_ALPHA:
            for x, y in pts:
                r, g, b, _ = px[x, y]
                px[x, y] = (r, g, b, 0)


def is_neutral(c):
    """中性色像素（身体白/描边灰）：用来定位身体中心，排除蓝色丝线光效。"""
    r, g, b, a = c
    return a > 128 and max(r, g, b) - min(r, g, b) < 18


def measure(cell):
    """返回 (bbox, anchor_x, baseline_y)。

    - bbox：有效内容（alpha > 10）的外接框；
    - anchor_x：中性色主体（头/身体最大连通域）的中心 x——丝线、茧环、Zzz
      这些装饰往往只向一侧伸展，用总外接框中心会把身体推偏；
    - baseline_y：最大连通域的底边（脚底/茧底），统一落地基线。

    另外把低 alpha 的零散噪点清掉，避免它们污染外接框。
    """
    clean_noise(cell)
    px = cell.load()
    w, h = cell.size
    ink = [
        (x, y)
        for y in range(h)
        for x in range(w)
        if px[x, y][3] > 10
    ]
    if not ink:
        raise RuntimeError("裁剪后是空的")
    xs = [p[0] for p in ink]
    ys = [p[1] for p in ink]
    bbox = (min(xs), min(ys), max(xs), max(ys))

    main = max(components(cell, lambda c: True), key=len)
    baseline_y = max(y for _, y in main)

    neutral = components(cell, is_neutral)
    if neutral:
        body = max(neutral, key=len)
        anchor_x = (min(x for x, _ in body) + max(x for x, _ in body)) / 2
    else:
        anchor_x = (bbox[0] + bbox[2]) / 2
    return bbox, anchor_x, baseline_y


def main():
    img = Image.open(SRC).convert("RGB")
    w, h = img.size
    cw, ch = w // 2, h // 3
    OUT.mkdir(parents=True, exist_ok=True)

    prepared = []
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

        bbox, anchor_x, baseline_y = measure(cell)
        prepared.append((state, cell, bbox, anchor_x, baseline_y))

    # 六态共用同一个缩放系数：角色本身保持同一尺寸，换状态不再忽大忽小。
    # 外接框相对各自基线的最大伸展决定画布能容纳的公共缩放。
    max_left = max(anchor_x - bbox[0] for _, _, bbox, anchor_x, _ in prepared)
    max_right = max(bbox[2] - anchor_x for _, _, bbox, anchor_x, _ in prepared)
    max_top = max(baseline_y - bbox[1] for _, _, bbox, _, baseline_y in prepared)
    max_bottom = max(max(0, bbox[3] - baseline_y) for _, _, bbox, _, baseline_y in prepared)
    scale = min(
        (CANVAS / 2 - MARGIN) / max(max_left, max_right),
        (CANVAS - 2 * MARGIN) / (max_top + max_bottom),
    )
    anchor_dx = CANVAS / 2
    anchor_dy = CANVAS - MARGIN - max_bottom * scale

    for state, cell, (l, t, r, b), anchor_x, baseline_y in prepared:
        art = cell.crop((l, t, r + 1, b + 1))
        size = (
            max(1, round(art.width * scale)),
            max(1, round(art.height * scale)),
        )
        art = art.resize(size, Image.Resampling.LANCZOS)
        dx = round(anchor_dx + (l - anchor_x) * scale)
        dy = round(anchor_dy + (t - baseline_y) * scale)
        canvas = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
        canvas.paste(art, (dx, dy), art)
        path = OUT / f"{state}.png"
        canvas.save(path, optimize=True)
        print(
            f"{state:12s} -> {path.relative_to(ROOT)}  "
            f"内容 {size[0]}x{size[1]} @ ({dx},{dy})  {path.stat().st_size // 1024}KB"
        )


if __name__ == "__main__":
    main()
