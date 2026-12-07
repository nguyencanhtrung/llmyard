"""Build the llmyard logo kit (direction A: junction "y").

Usage: python3 -I build_yard_kit.py <font_dir> <out_dir>
font_dir holds roboto-mono-latin-{400,700}-normal.woff (npm: @fontsource/roboto-mono)
"""
import json, os, sys
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

font_dir, out = sys.argv[1], sys.argv[2]
os.makedirs(os.path.join(out, "svg"), exist_ok=True)
F = {w: TTFont(os.path.join(font_dir, f"roboto-mono-latin-{w}-normal.woff")) for w in ("400", "700")}
UPM, ADV, XH, DESC, CAPH = 2048, 1229, 1082, -420, 1456

# theme = colours of the artwork itself; "light" artwork sits on light grounds
THEME = {
    "light": {"text": "#1A1A1A", "trunk": "#1A1A1A", "left": "#1A1A1A", "mid": "#3F3F3F", "right": "#7F7F7F",
              "tile": "#F2F2F2"},
    "dark":  {"text": "#FFFFFF", "trunk": "#FFFFFF", "left": "#FFFFFF", "mid": "#D8D8D8", "right": "#888888",
              "tile": "#1A1A1A"},
}


def svg(w, h, body, label="llmyard"):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{w:g}" height="{h:g}" viewBox="0 0 {w:g} {h:g}" '
            f'role="img" aria-label="{label}"><title>{label}</title>{body}</svg>\n')


def write(name, content):
    with open(os.path.join(out, "svg", name), "w") as fh:
        fh.write(content)


# ---------- mark: junction on a tile (64 grid) ----------
def junction_64(c):
    """Trunk from the bottom forks into three tracks, each ending in a stop."""
    return ('<g fill="none" stroke-width="5" stroke-linecap="round">'
            f'<path d="M32 38C32 30 46 29 46 20" stroke="{c["right"]}"/>'
            f'<path d="M32 38V20" stroke="{c["mid"]}"/>'
            f'<path d="M32 38C32 30 18 29 18 20" stroke="{c["left"]}"/>'
            f'<path d="M32 54V38" stroke="{c["trunk"]}"/></g>'
            f'<circle cx="18" cy="15" r="4.5" fill="{c["left"]}"/>'
            f'<circle cx="32" cy="15" r="4.5" fill="{c["mid"]}"/>'
            f'<circle cx="46" cy="15" r="4.5" fill="{c["right"]}"/>')


def mark_body(tile_theme, size=64):
    # the tile is dark -> artwork uses the "dark" (light-coloured) inks, and vice versa
    art = THEME["dark"] if tile_theme == "dark" else THEME["light"]
    body = f'<rect width="64" height="64" rx="14" fill="{THEME[tile_theme]["tile"]}"/>' + junction_64(art)
    return body if size == 64 else f'<g transform="scale({size/64:.5f})">{body}</g>'


write("llmyard-mark.svg", svg(64, 64, mark_body("dark")))
write("llmyard-mark-light.svg", svg(64, 64, mark_body("light")))

# glyph only, follows text colour
g = ('<g fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round">'
     '<path d="M32 36C32 27 52 26 52 15" stroke-opacity="0.4"/>'
     '<path d="M32 36V15" stroke-opacity="0.65"/>'
     '<path d="M32 36C32 27 12 26 12 15"/>'
     '<path d="M32 58V36"/></g>'
     '<circle cx="12" cy="9" r="6" fill="currentColor"/>'
     '<circle cx="32" cy="9" r="6" fill="currentColor" fill-opacity="0.65"/>'
     '<circle cx="52" cy="9" r="6" fill="currentColor" fill-opacity="0.4"/>')
write("llmyard-glyph.svg", svg(64, 64, g))

# favicon: two tracks only (a plain "y"), heavier strokes, reads at 16 px
fav = ('<rect width="64" height="64" rx="14" fill="#1A1A1A"/>'
       '<g fill="none" stroke-width="8" stroke-linecap="round">'
       '<path d="M32 38C32 29 46 28 46 21" stroke="#888888"/>'
       '<path d="M32 38C32 29 18 28 18 21" stroke="#FFFFFF"/>'
       '<path d="M32 54V38" stroke="#FFFFFF"/></g>'
       '<circle cx="18" cy="16" r="7" fill="#FFFFFF"/><circle cx="46" cy="16" r="7" fill="#888888"/>')
write("favicon.svg", svg(64, 64, fav))

# ---------- wordmark: llm(400) + junction-y + ard(700) ----------
FS = 100
sc = FS / UPM
adv = ADV * sc
track = -0.03 * FS
base = CAPH * sc + 4
H = base + 555 * sc * 0.8


def glyph(weight, ch, x, base_y, col):
    f = F[weight]
    gs = f.getGlyphSet()
    pen = SVGPathPen(gs)
    gs[f.getBestCmap()[ord(ch)]].draw(TransformPen(pen, (sc, 0, 0, -sc, x, base_y)))
    return f'<path d="{pen.getCommands()}" fill="{col}"/>'


def y_junction(x, base_y, c):
    cx = x + adv / 2
    top = base_y - XH * sc + 9
    fork = base_y - 6
    bot = base_y - DESC * sc - 6
    sw, spread = 12.5, 0.27 * adv

    def arm(dx, col):
        return (f'<path d="M{cx:.2f} {fork:.2f}C{cx:.2f} {fork-20:.2f} {cx+dx:.2f} {top+24:.2f} {cx+dx:.2f} {top:.2f}" '
                f'stroke="{col}" stroke-width="{sw}"/>')
    return ('<g fill="none" stroke-linecap="round">' + arm(spread, c["right"])
            + f'<path d="M{cx:.2f} {bot:.2f}V{fork:.2f}" stroke="{c["trunk"]}" stroke-width="{sw}"/>'
            + arm(-spread, c["left"]) + '</g>'
            + f'<circle cx="{cx-spread:.2f}" cy="{top:.2f}" r="9" fill="{c["left"]}"/>'
            + f'<circle cx="{cx+spread:.2f}" cy="{top:.2f}" r="9" fill="{c["right"]}"/>')


def wordmark(theme, x0=0.0, y0=0.0):
    c = THEME[theme]
    parts, x = [], x0
    for ch, w in [("l", "400"), ("l", "400"), ("m", "400"), ("y", "700"), ("a", "700"), ("r", "700"), ("d", "700")]:
        parts.append(y_junction(x, y0 + base, c) if ch == "y" else glyph(w, ch, x, y0 + base, c["text"]))
        x += adv + track
    return "".join(parts), x - track - x0


wl, WW = wordmark("light")
wd, _ = wordmark("dark")
write("llmyard-wordmark.svg", svg(round(WW, 2), round(H, 2), wl))
write("llmyard-wordmark-reversed.svg", svg(round(WW, 2), round(H, 2), wd))

MS = round(H)
GAP = MS * 0.28


def lockup(theme):
    tile = "dark" if theme == "light" else "light"
    wm, _ = wordmark(theme, x0=MS + GAP, y0=(MS - H) / 2)
    return mark_body(tile, MS) + wm


LW = round(MS + GAP + WW, 2)
write("llmyard-lockup.svg", svg(LW, MS, lockup("light")))
write("llmyard-lockup-reversed.svg", svg(LW, MS, lockup("dark")))

# stacked lockup (mark above wordmark) for square spaces, e.g. social avatars / splash
SM = 160
SH = SM + 36 + H
SW = max(WW, SM)
stack_l = f'<g transform="translate({(SW-SM)/2:.2f} 0)">{mark_body("dark", SM)}</g>' + wordmark("light", (SW - WW) / 2, SM + 36)[0]
stack_d = f'<g transform="translate({(SW-SM)/2:.2f} 0)">{mark_body("light", SM)}</g>' + wordmark("dark", (SW - WW) / 2, SM + 36)[0]
write("llmyard-lockup-stacked.svg", svg(round(SW, 2), round(SH, 2), stack_l))
write("llmyard-lockup-stacked-reversed.svg", svg(round(SW, 2), round(SH, 2), stack_d))

tokens = {
    "name": "llmyard",
    "direction": "A — junction y",
    "family": "llmtop (donut o) · llmyard (junction y): Roboto Mono wordmark, 'llm' 400 + tool name 700, one letter replaced by a symbol, monochrome tile",
    "fonts": {"wordmark": "Roboto Mono", "weights": {"llm": 400, "yard": 700}, "letterSpacingEm": -0.03, "ui": "Montserrat"},
    "colors": {
        "ink": "#1A1A1A", "paper": "#F2F2F2", "white": "#FFFFFF", "black": "#000000",
        "tileDark": "#1A1A1A", "tileLight": "#F2F2F2",
        "junctionOnDark": {"trunk": "#FFFFFF", "left": "#FFFFFF", "mid": "#D8D8D8", "right": "#888888"},
        "junctionOnLight": {"trunk": "#1A1A1A", "left": "#1A1A1A", "mid": "#3F3F3F", "right": "#7F7F7F"},
    },
    "mark": {"grid": 64, "cornerRadius": 14, "stroke": 5, "stopRadius": 4.5,
             "meaning": "one yard.yaml (trunk) routes rules, state and wiki to many repositories and worktrees (tracks)"},
    "favicon": {"tracks": 2, "stroke": 8, "stopRadius": 7},
    "clearSpace": "0.25 × mark height on every side",
    "minSize": {"mark": "32px (use favicon.svg below 32px)", "wordmark": "90px wide", "lockup": "130px wide"},
}
with open(os.path.join(out, "brand.json"), "w") as fh:
    json.dump(tokens, fh, indent=2)
print("ok", LW, MS, round(WW, 1), round(H, 1), round(SW, 1), round(SH, 1))
