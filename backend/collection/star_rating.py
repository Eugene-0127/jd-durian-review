"""从评价旁边的星级图片读取星数。

京东用 5 格图片表示星级：亮的格子为红色，空格为灰色。按两种方式取得星数，依次尝试：
1. 已知图片文件名（快，无需下载）；
2. 统计图片每一格中红色像素的数量（适用于未收录的图片）。
"""

import io
import os
from urllib.parse import urlparse

# 京东评价卡片上已见过的星级图片文件名，及其对应的星数。
KNOWN_IMAGES = {
    "17fa37516a580e1e.png": 1,
    "7021b7b91e5b4ff3.png": 2,
    "904af42830e12750.png": 3,
    "eba279fffaf5a4dd.png": 4,
    "d9d3747bae39b392.png": 5,
}
SLOTS = 5
MIN_RED_PIXELS = 50


def rating_from_url(url):
    name = os.path.basename(urlparse(url or "").path)
    return KNOWN_IMAGES.get(name)


def _is_red(pixel):
    r, g, b, a = pixel
    return a > 128 and r > 150 and g < 120 and b < 120


def rating_from_image(data):
    """返回星级图片中亮格的数量；无法读取时返回 None。"""
    try:
        from PIL import Image
    except ImportError:
        return None
    try:
        image = Image.open(io.BytesIO(data)).convert("RGBA")
    except OSError:
        return None
    width, height = image.size
    pixels = image.load()
    filled = 0
    for slot in range(SLOTS):
        x0, x1 = width * slot // SLOTS, width * (slot + 1) // SLOTS
        red = sum(1 for x in range(x0, x1) for y in range(height) if _is_red(pixels[x, y]))
        if red >= MIN_RED_PIXELS:
            filled += 1
    return filled or None
