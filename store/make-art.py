"""Build the Microsoft Store artwork from the existing SiteSurveyor mark.

Box art: the logo on a light plate, since its near-white fills are cut outs and
would read as holes on a dark Store theme. Poster art: the same mark with a
tagline, in the palette the logo already uses.
"""

from PIL import Image, ImageDraw, ImageFont

RED = (206, 63, 62)
GOLD = (255, 194, 81)
CYAN = (114, 214, 222)
INK = (46, 42, 40)
MUTED = (111, 106, 102)
RULE = (230, 225, 220)
PLATE = (255, 255, 255)

BOLD = 'C:/Windows/Fonts/segoeuib.ttf'
REGULAR = 'C:/Windows/Fonts/segoeui.ttf'

logo = Image.open('apps/web/public/logo.png').convert('RGBA')


def plate(size: int) -> Image.Image:
    """The mark centred on a light plate with a small breathing margin."""
    canvas = Image.new('RGBA', (size, size), PLATE + (255,))
    margin = int(size * 0.07)
    art = logo.resize((size - 2 * margin, size - 2 * margin), Image.LANCZOS)
    canvas.alpha_composite(art, (margin, margin))
    return canvas.convert('RGB')


def gradient(width: int, height: int) -> Image.Image:
    bar = Image.new('RGB', (width, height))
    draw = ImageDraw.Draw(bar)
    for x in range(width):
        t = x / max(width - 1, 1)
        colour = tuple(int(CYAN[i] + (GOLD[i] - CYAN[i]) * t) for i in range(3))
        draw.line([(x, 0), (x, height)], fill=colour)
    return bar


def centred(draw: ImageDraw.ImageDraw, text: str, font, y: int, colour, width: int) -> None:
    w = draw.textlength(text, font=font)
    draw.text(((width - w) / 2, y), text, font=font, fill=colour)


def poster(width: int, height: int) -> Image.Image:
    canvas = Image.new('RGB', (width, height), PLATE)
    canvas.paste(gradient(width, 16), (0, 0))
    canvas.paste(gradient(width, 16), (0, height - 16))

    art_width = int(width * 0.76)
    art = logo.resize((art_width, art_width), Image.LANCZOS)
    canvas.paste(art, ((width - art_width) // 2, int(height * 0.10)), art)

    draw = ImageDraw.Draw(canvas)

    def fitted(text: str, path: str, size: int, limit: float):
        """Largest font at or below `size` that keeps `text` inside `limit`."""
        while size > 10:
            font = ImageFont.truetype(path, size)
            if draw.textlength(text, font=font) <= limit:
                return font
            size -= 2
        return ImageFont.truetype(path, size)

    limit = width * 0.86
    headline = 'Every tool a surveyor needs'
    line_one = 'Surveying project management: clients, teams, schedules'
    line_two = 'Satellite mapping, elevation data and Python analysis'

    tagline = fitted(headline, BOLD, int(width * 0.046), limit)
    body = fitted(line_one, REGULAR, int(width * 0.027), limit)
    footer = ImageFont.truetype(REGULAR, int(width * 0.024))

    centred(draw, headline, tagline, int(height * 0.632), INK, width)
    centred(draw, line_one, body, int(height * 0.700), MUTED, width)
    centred(draw, line_two, body, int(height * 0.740), MUTED, width)

    rule_width = int(width * 0.28)
    rule_y = int(height * 0.845)
    draw.line(
        [((width - rule_width) // 2, rule_y), ((width + rule_width) // 2, rule_y)],
        fill=RULE,
        width=3,
    )
    centred(draw, 'sitesurveyor.tech', footer, int(height * 0.885), RED, width)
    return canvas


box_2160 = plate(2160)
box_2160.save('store/box-art-2160x2160.png', optimize=True)
plate(1080).save('store/box-art-1080x1080.png', optimize=True)

art_1440 = poster(1440, 2160)
art_1440.save('store/poster-art-1440x2160.png', optimize=True)
art_1440.resize((720, 1080), Image.LANCZOS).save('store/poster-art-720x1080.png', optimize=True)

for name in (
    'box-art-2160x2160',
    'box-art-1080x1080',
    'poster-art-1440x2160',
    'poster-art-720x1080',
):
    path = f'store/{name}.png'
    with Image.open(path) as im:
        print(f'{name}: {im.size[0]}x{im.size[1]} ({im.mode})')
