"""Fetches the CC0 sources of 3D Build's desk and prepares every picture it uses.

    python scripts/build3d-desk/textures.py <work folder>

Needs numpy, scipy, Pillow and the fonts that ship with Windows. Run scene.py afterwards.
"""

import hashlib
import json
import sys
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont
from scipy import ndimage

DESK = Path(__file__).resolve().parents[2] / "apps/web/src/components/build3d/desk"
SOURCES = Path(sys.argv[1]).resolve() / "sources"
MADE = Path(sys.argv[1]).resolve() / "textures"
rng = np.random.default_rng(7)

CREAM = (240, 214, 170)
BOOKS = [  # cloth, ink, title, author, font, size, stripes
    ((139, 52, 44), CREAM, "GOOD HINGES", "M. Vale", "georgiab.ttf", 58, (40, 965)),
    ((206, 152, 58), (52, 40, 30), "Small Machines", "I. Okoro", "constanb.ttf", 60, (30, 975)),
    ((222, 214, 196), (44, 52, 60), "THE QUIET WORKSHOP", "L. Brandt", "georgiab.ttf", 44, (52, 955)),
    ((32, 52, 82), (226, 206, 160), "ATLAS OF JOINTS", "R. Sato", "georgiab.ttf", 58, (36, 970)),
]


def fetch_sources():
    for file in json.loads((DESK / "sources.json").read_text())["files"]:
        path = SOURCES / file["path"]
        if not path.exists():
            request = urllib.request.Request(file["url"], headers={"User-Agent": "asset-fetch/1.0"})
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(urllib.request.urlopen(request).read())
        if hashlib.sha256(path.read_bytes()).hexdigest() != file["sha256"]:
            raise ValueError(f"{path} differs from the recorded source")


def to_linear(pixels):
    return np.where(pixels <= 0.04045, pixels / 12.92, ((pixels + 0.055) / 1.055) ** 2.4)


def to_srgb(light):
    return np.where(light <= 0.0031308, light * 12.92, 1.055 * light ** (1 / 2.4) - 0.055)


def as_image(pixels):
    return Image.fromarray(pixels.clip(0, 255).astype(np.uint8))


def save(picture, name, size=None):
    if size and picture.width > size:
        picture = picture.resize((size, round(picture.height * size / picture.width)), Image.LANCZOS)
    picture.save(MADE / f"{name}.png")


def model_texture(asset, name):
    return Image.open(SOURCES / asset / "textures" / f"{asset}_{name}_1k.jpg").convert("RGB")


def oak():
    folder = SOURCES / "oak_veneer_05"
    # Lighter and greyer than the veneer, so the desk stays behind a colourful model.
    light = to_linear(np.asarray(Image.open(folder / "Diffuse.jpg").convert("RGB")) / 255)
    save(as_image(to_srgb((light * [1.45, 1.68, 1.92]).clip(0, 1)) * 255 + 0.5), "oak")
    save(Image.open(folder / "nor_gl.jpg").convert("RGB"), "oak_normal", 1024)
    save(Image.open(folder / "Rough.jpg").convert("RGB"), "oak_rough", 1024)


def props():
    for asset, name, size in (
        ("potted_plant_02", "leaves_nor_gl", 512),
        ("potted_plant_02", "leaves_rough", 512),
        ("potted_plant_02", "pot_diff", 512),
        ("potted_plant_02", "pot_nor_gl", 512),
        ("potted_plant_02", "pot_rough", 512),
        ("desk_lamp_arm_01", "nor_gl", 512),
        ("desk_lamp_arm_01", "arm", 512),
        ("stationery_supplies", "diff", 1024),
        ("stationery_supplies", "nor_gl", 512),
        ("stationery_supplies", "arm", 512),
    ):
        save(model_texture(asset, name), f"{asset}_{name}", size)

    # The leaves sit on black, which bleeds in as dark rims when the picture shrinks: grow them outwards.
    leaves = np.asarray(model_texture("potted_plant_02", "leaves_diff")).astype(np.float32)
    regions, count = ndimage.label(leaves.max(-1) < 34)
    sizes = ndimage.sum(regions > 0, regions, range(1, count + 1))
    empty = ndimage.binary_dilation(np.isin(regions, 1 + np.nonzero(sizes > 400)[0]), iterations=3)
    rows, columns = ndimage.distance_transform_edt(empty, return_distances=False, return_indices=True)
    grown = ndimage.gaussian_filter(leaves[rows, columns], (2.2, 2.2, 0))
    save(as_image(np.where(empty[..., None], grown, leaves)), "potted_plant_02_leaves_diff")

    # The red lamp becomes dark green.
    hue, sat, val = np.moveaxis(
        np.asarray(model_texture("desk_lamp_arm_01", "diff").convert("HSV")).astype(np.float32), -1, 0
    )
    red = np.clip((sat - 90) / 70, 0, 1) * ((hue < 35) | (hue > 240))
    green = np.stack([hue + (112 - hue) * red, sat * (1 - 0.48 * red), val * (1 - 0.54 * red)], -1)
    lamp = Image.fromarray(green.clip(0, 255).astype(np.uint8), "HSV").convert("RGB")
    save(lamp, "desk_lamp_arm_01_diff", 512)


def font(name, size):
    return ImageFont.truetype(f"C:/Windows/Fonts/{name}", size)


def cloth(width, height, color):
    """Fine woven book cloth: two thread directions plus a slow drift in colour."""
    warp, weft = rng.normal(0, 1, (height, width)), rng.normal(0, 1, (height, width))
    warp = (warp + np.roll(warp, 1, 0) + np.roll(warp, 2, 0)) / 1.7
    weft = (weft + np.roll(weft, 1, 1) + np.roll(weft, 2, 1)) / 1.7
    drift = as_image(rng.normal(128, 40, (max(2, height // 60), max(2, width // 60))))
    drift = np.asarray(drift.resize((width, height), Image.BICUBIC), np.float32) / 128 - 1
    return as_image(np.array(color) * (1 + 0.025 * (warp + weft) + 0.05 * drift)[..., None])


def spine(color, ink, title, author, face, size, stripes):
    picture = cloth(1024, 112, color)
    draw = ImageDraw.Draw(picture)
    draw.text((512, 55), title, font=font(face, size), fill=ink, anchor="mm")
    for x in stripes:
        draw.rectangle([x, 0, x + 5, 112], fill=ink)
        draw.rectangle([x + 13, 0, x + 15, 112], fill=ink)
    draw.text((905, 56), author, font=font(face, int(size * 0.46)), fill=ink, anchor="mm")
    return picture


def books():
    """One atlas: four spines, 112 px each, above the top book's cover."""
    atlas = Image.new("RGB", (1024, 1152))
    for row, book in enumerate(BOOKS):
        atlas.paste(spine(*book), (0, row * 112))
    cover = cloth(1024, 704, BOOKS[0][0])
    draw = ImageDraw.Draw(cover)
    draw.rectangle([46, 40, 978, 664], outline=CREAM, width=3)
    draw.rectangle([58, 52, 966, 652], outline=CREAM, width=1)
    # A butterfly hinge drawn flat: two leaves, five knuckles and screws.
    cx, cy = 660, 352
    for side in (-1, 1):
        left, right = sorted((cx + side * 16, cx + side * 176))
        draw.rounded_rectangle([left, cy - 150, right, cy + 150], 26, outline=CREAM, width=6)
        for row in (-1, 0, 1):
            x, y = cx + side * (104 if row else 66), cy + row * 92
            draw.ellipse([x - 17, y - 17, x + 17, y + 17], outline=CREAM, width=5)
            draw.line([x - 10, y - 10, x + 10, y + 10], fill=CREAM, width=4)
    for knuckle in range(5):
        top = cy - 150 + knuckle * 61
        fill = CREAM if knuckle % 2 == 0 else None
        draw.rounded_rectangle([cx - 15, top, cx + 15, top + 54], 8, fill=fill, outline=CREAM, width=5)
    draw.text((262, 256), "GOOD", font=font("georgiab.ttf", 76), fill=CREAM, anchor="mm")
    draw.text((262, 342), "HINGES", font=font("georgiab.ttf", 76), fill=CREAM, anchor="mm")
    draw.line([162, 402, 362, 402], fill=CREAM, width=3)
    draw.text((262, 440), "M. Vale", font=font("georgiai.ttf", 38), fill=CREAM, anchor="mm")
    atlas.paste(cover, (0, 448))
    save(atlas, "books")

    lines = 232 + rng.normal(0, 9, (128, 1)) - 26 * (rng.random((128, 1)) > 0.8)
    save(as_image(np.repeat(lines, 64, 1)[..., None] * [1, 0.965, 0.9]), "pages")


def glaze():
    picture = Image.new("RGB", (512, 512), (86, 122, 150))
    draw = ImageDraw.Draw(picture)
    for _ in range(900):
        x, y, r = rng.random() * 512, rng.random() * 512, rng.gamma(1.3, 0.55) + 0.3
        color = (46, 60, 72) if rng.random() < 0.72 else (132, 160, 180)
        for dx in (-512, 0, 512):
            for dy in (-512, 0, 512):
                draw.ellipse([x + dx - r, y + dy - r, x + dx + r, y + dy + r], fill=color)
    save(picture.filter(ImageFilter.GaussianBlur(0.7)), "glaze", 256)


def read_hdr(name):
    data = (SOURCES / name / f"{name}.hdr").read_bytes()
    start = data.index(b"\n\n") + 2
    end = data.index(b"\n", start)
    height, width = (int(data[start:end].split()[i]) for i in (1, 3))
    raw, at = np.frombuffer(data, np.uint8), end + 1
    rgbe = np.zeros((height, width, 4), np.uint8)
    for y in range(height):
        at += 4
        for channel in range(4):
            x = 0
            while x < width:
                count, at = int(raw[at]), at + 1
                if count > 128:
                    count -= 128
                    rgbe[y, x : x + count, channel] = raw[at]
                    at += 1
                else:
                    rgbe[y, x : x + count, channel] = raw[at : at + count]
                    at += count
                x += count
    return rgbe[..., :3] * np.exp2(rgbe[..., 3:].astype(np.float32) - 136)


def lens_blur(light, radius, wraps=False):
    """Blurs with a disc, so highlights turn into discs as they do in a photo."""
    height, width = light.shape[:2]
    edge = 0 if wraps else radius * 2
    padded = np.pad(light, ((radius * 2,) * 2, (edge,) * 2, (0, 0)), "edge")
    y, x = np.mgrid[-radius - 1 : radius + 2, -radius - 1 : radius + 2]
    disc = (radius + 0.5 - np.hypot(x, y)).clip(0, 1) * (1 + 0.35 * (np.hypot(x, y) / radius) ** 2)
    kernel = np.zeros(padded.shape[:2])
    kernel[: len(disc), : len(disc)] = disc / disc.sum()
    kernel = np.fft.rfft2(np.roll(kernel, (-radius - 1, -radius - 1), (0, 1)))
    blurred = [np.fft.irfft2(np.fft.rfft2(padded[..., c]) * kernel, padded.shape[:2]) for c in range(3)]
    return np.stack(blurred, -1)[radius * 2 : radius * 2 + height, edge : edge + width]


def develop(light, exposure, saturation=1.0):
    light = light * exposure
    grey = light.mean(-1, keepdims=True)
    light = (grey + (light - grey) * saturation).clip(0, None)
    light = light * (1 + light / 16) / (1 + light * 0.72)
    return as_image(light.clip(0, 1) ** (1 / 2.2) * 255)


def window_view(panorama, name, yaw, exposure):
    """What the window looks out on: a slightly blurred 78 degree crop of a panorama."""
    sky = read_hdr(panorama)
    rows, columns = sky.shape[:2]
    width, height, pitch = 1536, 900, np.radians(-1.5)
    focal = width / 2 / np.tan(np.radians(39))
    x, y = np.meshgrid(np.arange(width) - width / 2 + 0.5, height / 2 - np.arange(height) - 0.5)
    ray = np.stack([x, y, np.full_like(x, focal)], -1)
    ray /= np.linalg.norm(ray, axis=-1, keepdims=True)
    up = ray[..., 1] * np.cos(pitch) + ray[..., 2] * np.sin(pitch)
    ahead = ray[..., 2] * np.cos(pitch) - ray[..., 1] * np.sin(pitch)
    longitude = np.arctan2(ray[..., 0], ahead) + np.radians(yaw)
    row = ((0.5 - np.arcsin(up.clip(-1, 1)) / np.pi) * rows).astype(int).clip(0, rows - 1)
    column = ((longitude / (2 * np.pi) + 0.5) * columns).astype(int) % columns
    middle = np.median(sky)
    picture = develop(lens_blur(sky[row, column].clip(0, 60 * middle), 6), exposure / middle)
    save(picture, name)
    picture.save(DESK / f"{name}.webp", quality=78, method=6)


def room():
    """The blurred, nearly neutral room around the desk."""
    light = read_hdr("lythwood_lounge")
    light = light.reshape(512, 2, 1024, 2, 3).mean((1, 3))
    middle = np.median(light)
    light = light.clip(0, 40 * middle)
    light = light * [1.02, 1.0, 0.98] * light.mean() / light.mean((0, 1))
    picture = develop(lens_blur(light, 9, wraps=True), 0.34 / middle, 0.55)
    save(picture, "room")
    picture.save(DESK / "room.webp", quality=80, method=6)


MADE.mkdir(parents=True, exist_ok=True)
fetch_sources()
oak()
props()
books()
glaze()
window_view("sunny_vondelpark", "view-park", 95, 0.42)
window_view("snowy_park_01", "view-snow", 172, 1.05)
room()
