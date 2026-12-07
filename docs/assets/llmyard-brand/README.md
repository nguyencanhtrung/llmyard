# llmyard — logo kit (Direction A: junction "y")

llmyard is a file-first, multi-project AI coding harness: one `yard.yaml` routes rules, state and wiki to many repositories and Git worktrees.
In the logo, the "y" of the wordmark is drawn as a rail junction: one trunk (the Yard) splitting into tracks (projects, worktrees), each ending in a stop.

It belongs to the same family as **llmtop** (donut "o"). Shared rules: Roboto Mono wordmark, "llm" Regular + tool name Bold, exactly one letter replaced by a symbol, rounded `#1A1A1A` tile, monochrome only.

All artwork is monochrome. Text in the SVGs is converted to outlines, so no font has to be installed to display it.

## Files

| File | Use |
|---|---|
| `svg/llmyard-lockup.svg` | Main logo: mark + wordmark, for **light** backgrounds |
| `svg/llmyard-lockup-reversed.svg` | Main logo for **dark** backgrounds |
| `svg/llmyard-lockup-stacked.svg` / `-reversed.svg` | Mark above wordmark, for square spaces (splash, About screen, avatars with name) |
| `svg/llmyard-wordmark.svg` / `-reversed.svg` | Wordmark only |
| `svg/llmyard-mark.svg` | App icon / avatar, dark tile (default) |
| `svg/llmyard-mark-light.svg` | App icon on a light tile |
| `svg/llmyard-glyph.svg` | Junction only, single colour via `currentColor` (inline in UI, inherits text colour) |
| `svg/favicon.svg` | Simplified 2-track junction for 16–32 px |
| `favicon.ico` | 16/32/48 px |
| `png/favicon-{16,32,48}.png` | Raster favicons |
| `png/apple-touch-icon.png` | 180×180 |
| `png/llmyard-mark-{192,512,1024}.png` | PWA manifest, desktop/mobile app icons, store listings |
| `png/llmyard-lockup@2x.png`, `png/llmyard-lockup-reversed@2x.png`, `png/llmyard-wordmark@2x.png` | Raster logos where SVG is not accepted |
| `png/llmyard-social-1280x640.png` | GitHub social preview (Settings → Social preview) and Open Graph image |
| `brand.json` | Colours, fonts, geometry and usage rules as data |
| `source/build_yard_kit.py` | Regenerates every SVG (needs Roboto Mono .woff from `@fontsource/roboto-mono`) |

## Rules

- **Colours:** monochrome only. Ink `#1A1A1A`, paper `#F2F2F2`, white `#FFFFFF`, black `#000000`.
  Junction on a dark tile: trunk and left track `#FFFFFF`, middle `#D8D8D8`, right `#888888`.
  Junction on a light tile: trunk and left track `#1A1A1A`, middle `#3F3F3F`, right `#7F7F7F`.
- **Typography:** wordmark is Roboto Mono, "llm" Regular 400 + "ard" Bold 700, letter-spacing −0.03em. The "y" is always the junction glyph, never a typed y. Surrounding UI text uses Montserrat (400/700).
- **Clear space:** at least 0.25 × the mark's height on every side.
- **Minimum size:** lockup 130 px wide; wordmark 90 px wide; below 32 px use `favicon.svg` (2 tracks) instead of `llmyard-mark.svg` (3 tracks).
- **Do not:** recolour the tracks, add gradients, glows or shadows, rotate or stretch the logo, re-type the wordmark in another font, add colour accents.

## Integration snippets

**GitHub README header (switches with the reader's theme)**
```html
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/svg/llmyard-lockup-reversed.svg">
    <img alt="llmyard" src="docs/brand/svg/llmyard-lockup.svg" width="380">
  </picture>
</p>
```

**HTML `<head>`**
```html
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/site.webmanifest">
<meta name="theme-color" content="#1A1A1A">
<meta property="og:image" content="/llmyard-social-1280x640.png">
```

**site.webmanifest**
```json
{
  "name": "llmyard",
  "short_name": "llmyard",
  "icons": [
    { "src": "/llmyard-mark-192.png", "sizes": "192x192", "type": "image/png" },
    { "src": "/llmyard-mark-512.png", "sizes": "512x512", "type": "image/png" }
  ],
  "theme_color": "#1A1A1A",
  "background_color": "#F2F2F2",
  "display": "standalone"
}
```

**Inline glyph that follows text colour**
```html
<span style="color:#1A1A1A; display:inline-flex; width:1em; height:1em">
  <!-- paste the contents of svg/llmyard-glyph.svg here -->
</span>
```

**Desktop / mobile app icons later:** start from `png/llmyard-mark-1024.png` (or `svg/llmyard-mark.svg`) and let the platform tool generate the sizes, e.g. `npx @tauri-apps/cli icon docs/brand/png/llmyard-mark-1024.png`, Electron Builder `build/icon.png`, or Xcode / Android Studio asset generators. The tile already has rounded corners; for platforms that apply their own mask (iOS, Android adaptive icons), use the junction on a full-bleed `#1A1A1A` square instead of the rounded tile.

## Prompt for a coding agent (Codex, Claude Code, …)

> Add the llmyard logo kit to this repository.
> 1. Copy the kit folder to `docs/brand/` unchanged, keeping `README.md`, `brand.json` and `source/`.
> 2. Put the `<picture>` header from `docs/brand/README.md` at the very top of the repository `README.md`, above the title line, and keep the existing title text.
> 3. If the project has a web front end: copy `favicon.ico`, `svg/favicon.svg`, `png/apple-touch-icon.png`, `png/llmyard-mark-192.png`, `png/llmyard-mark-512.png` and `png/llmyard-social-1280x640.png` into its public/static folder, and add the `<head>` tags and `site.webmanifest` from the README.
> 4. Use `svg/llmyard-lockup.svg` on light themes and `svg/llmyard-lockup-reversed.svg` on dark; use `svg/llmyard-glyph.svg` inline where the logo should inherit text colour.
> 5. Expose `brand.json` colours as design tokens (CSS variables or the theme file) instead of hard-coding hex values.
> 6. Follow the Rules section: monochrome only, no recolouring, never re-type the wordmark. Do not edit the SVG files.
> 7. Do not add the kit to the npm package: `package.json` `files` already limits the tarball to `dist/`, `README.md` and `LICENSE`. So that the logo also shows on the npm page, write the `<picture>` URLs as absolute `https://raw.githubusercontent.com/nguyencanhtrung/llmyard/main/docs/brand/svg/...` links rather than relative paths.
