#!/usr/bin/env python3
"""Makes symbols.c: what stands on Linux where macOS has SF Symbols, until Codevisor has drawn all of its own.

    python3 packages/blood/ui/linux/symbols.py FOLDER

FOLDER holds the pinned package of Lucide, see `PACKAGE`. Each symbol answers to the name of the SF Symbol it stands for,
and is as wide as that one at 13 points. They stay strokes, so they take every weight.
"""
import base64
import hashlib
import io
import math
import re
import sys
import tarfile
import xml.etree.ElementTree as xml
from pathlib import Path

OUT = Path(__file__).resolve().parent / "symbols.c"
PACKAGE = "lucide-static-1.96.0.tgz"
URL = "https://registry.npmjs.org/lucide-static/-/lucide-static-1.96.0.tgz"
SHA512 = "xjj8LLed8VFbH0iG45D7SCUkA/kZbGWP0vCwsufIeZE2TaGMJ4b8yKMY6dguauvTaNpliK1ofjAfiIuHY0USzQ=="
POINTS = 13.0
# Half a stroke at Regular, in point sizes, as icons.c draws it.
HALF = 0.05

# The SF Symbol, its width at 13 points, and what draws it: a Lucide icon, or a list of layers. A layer is how it is
# drawn, the icon, and which of its parts. "S" is a stroke, "F" a filled shape and "K" a stroke cut out of what is
# there.
SYMBOLS = {
    "archivebox": (16, "archive"),
    "arrow.clockwise": (14, "rotate-cw"),
    "arrow.counterclockwise": (14, "rotate-ccw"),
    "arrow.down": (13, "arrow-down"),
    "arrow.down.to.line": (13, "arrow-down-to-line"),
    "arrow.triangle.branch": (15, "git-branch"),
    "arrow.turn.down.left": (15, "corner-down-left"),
    "arrow.up": (13, "arrow-up"),
    "arrow.up.right": (12, "arrow-up-right"),
    "arrow.up.right.square": (15, "square-arrow-out-up-right"),
    "arrow.uturn.backward": (15, "undo-2"),
    "bell": (15, "bell"),
    "bold": (11, "bold"),
    "bolt.circle": (15, [("S", "circle", None), ("S", "M13 7l-4 6h6l-4 5", None)]),
    "book": (18, "book-open"),
    "bubble.left": (17, "message-square"),
    "bubble.middle.bottom": (17, "message-circle"),
    "button.horizontal": (18, "rectangle-horizontal"),
    "calendar": (16, "calendar"),
    "character.cursor.ibeam": (16, "text-cursor-input"),
    "chart.xyaxis.line": (17, "chart-line"),
    "checkmark": (14, "check"),
    "checkmark.circle.fill": (15, [("F", "circle", None), ("K", "circle-check", [1])]),
    "checkmark.shield": (14, "shield-check"),
    "chevron.backward": (9, "chevron-left"),
    "chevron.left": (9, "chevron-left"),
    "chevron.down": (13, "chevron-down"),
    "chevron.up": (13, "chevron-up"),
    "chevron.forward": (9, "chevron-right"),
    "chevron.right": (9, "chevron-right"),
    "chevron.left.forwardslash.chevron.right": (20, "code-xml"),
    "chevron.up.chevron.down": (10, "chevrons-up-down"),
    "circle": (15, "circle"),
    "circle.fill": (15, [("F", "circle", None)]),
    "circle.lefthalf.filled": (15, [("S", "circle", None), ("F", "M12 3a9 9 0 0 0 0 18z", None)]),
    "circle.square": (15, [("S", "circle", None), ("S", "M9 9h6v6h-6z", None)]),
    "clock": (15, "clock"),
    "command": (15, "command"),
    "cpu": (16, "cpu"),
    "desktopcomputer": (19, "monitor"),
    "display": (19, "monitor"),
    "doc": (14, "file"),
    "doc.fill": (14, [("F", "file", [0])]),
    "doc.on.doc": (16, "files"),
    "doc.text": (14, "file-text"),
    "ellipsis": (14, [("F", "ellipsis", None)]),
    "exclamationmark.bubble": (17, "message-square-warning"),
    "exclamationmark.circle": (15, "circle-alert"),
    "exclamationmark.triangle": (17, "triangle-alert"),
    "exclamationmark.triangle.fill": (17, [("F", "triangle-alert", [0]), ("K", "triangle-alert", [1, 2])]),
    "eye": (20, "eye"),
    "eye.slash": (20, "eye-off"),
    "filemenu.and.selection": (18, "square-menu"),
    "folder": (18, "folder"),
    "folder.fill": (18, [("F", "folder", None)]),
    "folder.badge.plus": (19, "folder-plus"),
    "gauge.with.dots.needle.50percent": (15, "gauge"),
    "gauge.with.dots.needle.67percent": (15, "gauge"),
    "gearshape": (16, "settings"),
    "hand.raised": (16, "hand"),
    "info.circle": (15, "info"),
    "info.circle.fill": (15, [("F", "circle", None), ("K", "info", [1, 2])]),
    "italic": (10, "italic"),
    "key": (14, "key-round"),
    "keyboard": (19, "keyboard"),
    "laptopcomputer": (20, "laptop"),
    "link": (16, "link"),
    "list.bullet": (16, "list"),
    "list.bullet.indent": (18, "list-tree"),
    "list.bullet.rectangle": (18, "logs"),
    "list.triangle": (16, "list-collapse"),
    "lock": (13, "lock"),
    "lock.open": (15, "lock-open"),
    "macmini": (18, "server"),
    "macwindow": (18, "app-window"),
    "magnifyingglass": (16, "search"),
    "menubar.rectangle": (18, "panel-top"),
    "minus": (14, "minus"),
    "minus.circle": (15, "circle-minus"),
    "minus.circle.fill": (15, [("F", "circle", None), ("K", "circle-minus", [1])]),
    "note.text": (16, "notebook-text"),
    "paintpalette": (18, "palette"),
    "paperclip": (14, "paperclip"),
    "pencil": (14, "pencil"),
    "person.bubble": (17, "contact"),
    "person.crop.circle": (15, "circle-user-round"),
    "person.crop.circle.fill": (15, [("F", "circle", None), ("K", "circle-user-round", [0, 1])]),
    "person.fill": (14, [("F", "user-round", [0]), ("F", "M20 21a8 8 0 0 0-16 0z", None)]),
    "photo": (18, "image"),
    "photo.on.rectangle": (19, "images"),
    "pin": (13, "pin"),
    "pin.fill": (13, [("F", "pin", None)]),
    "pin.slash": (15, "pin-off"),
    "play": (12, "play"),
    "play.fill": (12, [("F", "play", None)]),
    "play.rectangle": (18, "square-play"),
    "plus": (14, "plus"),
    "plus.circle": (15, "circle-plus"),
    "plus.circle.fill": (15, [("F", "circle", None), ("K", "circle-plus", [1, 2])]),
    "plus.forwardslash.minus": (16, "diff"),
    "plus.magnifyingglass": (16, "zoom-in"),
    "plus.square.on.square": (17, "copy-plus"),
    "plusminus": (11, "diff"),
    "plusminus.circle": (15, [("S", "circle", None), ("S", "M12 7v6M9 10h6M9 16h6", None)]),
    "point.topleft.down.to.point.bottomright.curvepath": (15, "route"),
    "puzzlepiece": (19, "puzzle"),
    "questionmark.bubble": (17, "message-circle-question-mark"),
    "rectangle.3.group": (19, "layout-dashboard"),
    "rectangle.on.rectangle": (17, "copy"),
    "rectangle.slash": (17, "square-slash"),
    "rectangle.split.2x1": (17, "columns-2"),
    "rectangle.split.2x2": (17, "grid-2x2"),
    "rectangle.split.3x1": (17, "columns-3"),
    "rectangle.stack": (16, "gallery-vertical-end"),
    "safari": (15, "compass"),
    "scroll": (17, "scroll-text"),
    "selection.pin.in.out": (14, "square-dashed-mouse-pointer"),
    "server.rack": (17, "server"),
    "shippingbox": (16, "package"),
    "sidebar.left": (17, "panel-left"),
    "sidebar.right": (17, "panel-right"),
    "slider.horizontal.3": (16, "sliders-horizontal"),
    "sparkles": (16, "sparkles"),
    "speaker.fill": (12, [("F", "volume", None)]),
    "speaker.wave.2": (18, "volume-2"),
    "speaker.wave.3.fill": (19, [("F", "volume-2", [0]), ("S", "volume-2", [1, 2])]),
    "speedometer": (15, "gauge"),
    "square": (15, "square"),
    "square.and.arrow.up": (14, "share"),
    "square.and.pencil": (16, "square-pen"),
    "square.grid.2x2": (15, "layout-grid"),
    "square.on.square": (17, "copy"),
    "square.on.square.dashed": (17, "copy"),
    "square.stack.3d.up": (16, "layers"),
    "star": (16, "star"),
    "star.square.on.square": (17, "square-star"),
    "stop": (14, "square"),
    "stop.circle": (15, "circle-stop"),
    "stop.fill": (13, [("F", "square", None)]),
    "strikethrough": (14, "strikethrough"),
    "switch.2": (16, "toggle-left"),
    "tag": (16, "tag"),
    "terminal": (17, "square-terminal"),
    "text.alignleft": (16, "text-align-start"),
    "text.bubble": (17, "message-square-text"),
    "text.bubble.fill": (17, [("F", "message-square-text", [0]), ("K", "message-square-text", [1, 2, 3])]),
    "textformat": (17, "type"),
    "textformat.123": (17, "hash"),
    "trash": (14, "trash-2"),
    "tray": (18, "inbox"),
    "tray.and.arrow.up": (16, "upload"),
    "underline": (12, "underline"),
    "waveform": (15, "audio-lines"),
    "wrench": (16, "wrench"),
    "wrench.and.screwdriver": (17, "drafting-compass"),
    "xmark": (13, "x"),
    "xmark.circle.fill": (15, [("F", "circle", None), ("K", "circle-x", [1, 2])]),
    "antenna.radiowaves.left.and.right": (18, "radio-tower"),
    "arrow.down.circle": (15, "circle-arrow-down"),
    "arrow.down.right.and.arrow.up.left": (15, "minimize-2"),
    "arrow.right.to.line": (15, "arrow-right-to-line"),
    "arrow.up.and.down.text.horizontal": (17, "unfold-vertical"),
    "arrow.up.left.and.arrow.down.right": (15, "maximize-2"),
    "bolt": (12, "zap"),
    "curlybraces": (16, "braces"),
    "globe": (15, "globe"),
    "highlighter": (16, "highlighter"),
    "list.number": (16, "list-ordered"),
    "pause.fill": (12, [("F", "pause", None)]),
    "rectangle.compress.vertical": (17, "fold-vertical"),
    "return": (15, "corner-down-left"),
    "speaker.slash.fill": (18, [("F", "volume-x", [0]), ("S", "volume-x", [1, 2])]),
    "speaker.wave.2.fill": (18, [("F", "volume-2", [0]), ("S", "volume-2", [1, 2])]),
    "textformat.size": (18, "a-large-small"),
}


def package(folder: Path) -> dict[str, str]:
    """The files of the package by their path in it."""
    file = folder / PACKAGE
    if not file.is_file():
        sys.exit(f"symbols: {file} is missing. It comes from {URL}")
    data = file.read_bytes()
    if base64.b64encode(hashlib.sha512(data).digest()).decode() != SHA512:
        sys.exit(f"symbols: {file} isn't the pinned version")
    with tarfile.open(fileobj=io.BytesIO(data)) as tar:
        return {m.name.removeprefix("package/"): tar.extractfile(m).read().decode() for m in tar if m.isfile() and m.name.endswith(".svg")}


def arc(x0, y0, rx, ry, turn, large, sweep, x, y):
    """An elliptical arc as cubic curves, as appendix B.2.4 of SVG 2 describes it."""
    if (x0, y0) == (x, y):
        return []
    if not rx or not ry:
        return [("L", [x, y])]
    rx, ry, phi = abs(rx), abs(ry), math.radians(turn)
    cos, sin = math.cos(phi), math.sin(phi)
    dx, dy = (x0 - x) / 2, (y0 - y) / 2
    a, b = cos * dx + sin * dy, cos * dy - sin * dx
    grow = math.sqrt((a / rx) ** 2 + (b / ry) ** 2)
    if grow > 1:
        rx, ry = rx * grow, ry * grow
    under = (rx * b) ** 2 + (ry * a) ** 2
    f = math.sqrt(max(0.0, ((rx * ry) ** 2 - under) / under)) * (-1 if large == sweep else 1)
    cx, cy = f * rx * b / ry, -f * ry * a / rx
    start = math.atan2((b - cy) / ry, (a - cx) / rx)
    span = math.atan2((-b - cy) / ry, (-a - cx) / rx) - start
    if sweep and span < 0:
        span += math.tau
    if not sweep and span > 0:
        span -= math.tau
    mx, my = cos * cx - sin * cy + (x0 + x) / 2, sin * cx + cos * cy + (y0 + y) / 2
    n = max(1, math.ceil(abs(span) / (math.pi / 2) - 1e-9))
    step = span / n
    k = 4 / 3 * math.tan(step / 4)

    def at(px, py):
        return [mx + cos * rx * px - sin * ry * py, my + sin * rx * px + cos * ry * py]

    out = []
    for i in range(n):
        p, q = start + i * step, start + (i + 1) * step
        out.append(("C", at(math.cos(p) - k * math.sin(p), math.sin(p) + k * math.cos(p))
                    + at(math.cos(q) + k * math.sin(q), math.sin(q) - k * math.cos(q)) + at(math.cos(q), math.sin(q))))
    out[-1][1][4:] = [x, y]
    return out


class Reader:
    """Numbers and flags of a path, which may stand without anything between them."""
    def __init__(self, text: str):
        self.text, self.at = text, 0

    def skip(self):
        while self.at < len(self.text) and self.text[self.at] in " ,\n\t":
            self.at += 1

    def command(self):
        self.skip()
        if self.at < len(self.text) and self.text[self.at].isalpha():
            self.at += 1
            return self.text[self.at - 1]
        return None

    def number(self) -> float:
        self.skip()
        m = re.compile(r"[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?").match(self.text, self.at)
        self.at = m.end()
        return float(m[0])

    def flag(self) -> bool:
        self.skip()
        self.at += 1
        assert self.text[self.at - 1] in "01"
        return self.text[self.at - 1] == "1"


def path(d: str) -> list[tuple[str, list[float]]]:
    """The path with nothing but M, L, C and Z in whole coordinates."""
    r, out = Reader(d), []
    x = y = sx = sy = 0.0
    bend = None  # the last control point, and whether it was of a cubic curve
    now = None
    while True:
        r.skip()
        if r.at >= len(r.text):
            return out
        new = r.command()
        now = new or {"M": "L", "m": "l"}.get(now, now)
        ox, oy = (x, y) if now.islower() else (0.0, 0.0)
        kind, was, bend = now.upper(), bend, None
        if kind == "Z":
            out.append(("Z", []))
            x, y = sx, sy
        elif kind in "ML":
            x, y = ox + r.number(), oy + r.number()
            out.append((kind, [x, y]))
            if kind == "M":
                sx, sy = x, y
        elif kind in "HV":
            if kind == "H":
                x = ox + r.number()
            else:
                y = oy + r.number()
            out.append(("L", [x, y]))
        elif kind in "CS":
            if kind == "C":
                a, b = ox + r.number(), oy + r.number()
            else:
                a, b = (2 * x - was[0], 2 * y - was[1]) if was and was[2] else (x, y)
            c, e = ox + r.number(), oy + r.number()
            x, y = ox + r.number(), oy + r.number()
            out.append(("C", [a, b, c, e, x, y]))
            bend = (c, e, True)
        elif kind in "QT":
            if kind == "Q":
                a, b = ox + r.number(), oy + r.number()
            else:
                a, b = (2 * x - was[0], 2 * y - was[1]) if was and not was[2] else (x, y)
            p, q = ox + r.number(), oy + r.number()
            out.append(("C", [x + (a - x) * 2 / 3, y + (b - y) * 2 / 3, p + (a - p) * 2 / 3, q + (b - q) * 2 / 3, p, q]))
            x, y = p, q
            bend = (a, b, False)
        else:
            assert kind == "A", kind
            rx, ry, turn, large, sweep = r.number(), r.number(), r.number(), r.flag(), r.flag()
            p, q = ox + r.number(), oy + r.number()
            out += arc(x, y, rx, ry, turn, large, sweep, p, q)
            x, y = p, q


def number(value: float) -> str:
    text = f"{value:.3f}".rstrip("0").rstrip(".").replace("-0.", "-.")
    return "0" if text in ("0", "-0") else text.removeprefix("0")


def ellipse(cx, cy, rx, ry):
    return path(f"M{cx - rx} {cy}a{rx} {ry} 0 1 0 {2 * rx} 0a{rx} {ry} 0 1 0 {-2 * rx} 0z")


def shape(e) -> list[tuple[str, list[float]]]:
    """One part of an icon as a path."""
    kind = e.tag.rpartition("}")[2]

    def n(name, other=0.0):
        return float(e.get(name, other))
    if kind == "path":
        return path(e.get("d"))
    if kind == "circle":
        return ellipse(n("cx"), n("cy"), n("r"), n("r"))
    if kind == "ellipse":
        return ellipse(n("cx"), n("cy"), n("rx"), n("ry"))
    if kind == "line":
        return [("M", [n("x1"), n("y1")]), ("L", [n("x2"), n("y2")])]
    if kind == "rect":
        x, y, w, h = n("x"), n("y"), n("width"), n("height")
        r = min(n("rx", e.get("ry", 0)), w / 2, h / 2)
        if not r:
            return path(f"M{x} {y}h{w}v{h}h{-w}z")
        return path(f"M{x + r} {y}h{w - 2 * r}a{r} {r} 0 0 1 {r} {r}v{h - 2 * r}a{r} {r} 0 0 1 {-r} {r}"
                    f"h{2 * r - w}a{r} {r} 0 0 1 {-r} {-r}v{2 * r - h}a{r} {r} 0 0 1 {r} {-r}z")
    assert kind in ("polyline", "polygon"), kind
    points = [float(v) for v in e.get("points").replace(",", " ").split()]
    out = [("L" if i else "M", points[i:i + 2]) for i in range(0, len(points), 2)]
    return out + ([("Z", [])] if kind == "polygon" else [])


def bounds(shapes) -> tuple[float, float, float, float]:
    """The box around the middles of the strokes."""
    xs, ys = [], []
    for commands in shapes:
        now = [0.0, 0.0]
        for kind, p in commands:
            for i in range(1, 17) if kind == "C" else ():
                t = i / 16
                a, b, c, d = (1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3
                xs.append(a * now[0] + b * p[0] + c * p[2] + d * p[4])
                ys.append(a * now[1] + b * p[1] + c * p[3] + d * p[5])
            if p:
                now = p[-2:]
                xs.append(now[0])
                ys.append(now[1])
    return min(xs), min(ys), max(xs), max(ys)


def main():
    files = package(Path(sys.argv[1]))
    entries = []
    for name, (width, drawing) in sorted(SYMBOLS.items()):
        layers = []
        for how, icon, parts in [("S", drawing, None)] if isinstance(drawing, str) else drawing:
            if icon[0] == "M":
                layers.append((how, path(icon)))
                continue
            shapes = [shape(e) for e in xml.fromstring(files[f"icons/{icon}.svg"])]
            layers.append((how, [c for i, s in enumerate(shapes) if parts is None or i in parts for c in s]))
        left, top, right, bottom = bounds([s for _, s in layers])
        # The ink with its strokes is a point narrower than the symbol, and never taller than a control has room for.
        room = (width - 1) / POINTS - 2 * HALF
        scale = min(room / max(right - left, 1e-6), (1.16 - 2 * HALF) / max(bottom - top, 1e-6))
        middle = (left + right) / 2, (top + bottom) / 2
        commands = "".join(how + "".join(c for c, _ in s) for how, s in layers)
        points = ",".join(number((v - middle[i % 2]) * scale) for _, s in layers for _, p in s for i, v in enumerate(p))
        entries.append(f'    {{ "{name}", "{commands}",\n      (const float[]){{ {points} }} }},\n')
    OUT.write_text(
        "// Made by symbols.py from Lucide, see THIRD_PARTY_NOTICES.md. Don't edit.\n"
        '#include "symbols.h"\n\nconst UiSymbol ui_symbols[] = {\n' + "".join(entries)
        + "};\nconst size_t ui_symbol_count = sizeof ui_symbols / sizeof ui_symbols[0];\n")


main()
