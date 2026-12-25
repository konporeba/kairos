# Kairos identity

**Chosen direction: C · Horizon** (owner's pick, 2026-12-13) — a sun rising over the line of the day: plan in the morning, execute through the day. Redrawn in the Daylight palette on 2026-12-24: a mint-to-lavender sun on deep ink.

Alternatives kept for reference: `moment/` (clock ring stopping at one point) and `monogram/` (K resolving into a check). Compare all three in `directions.html`.

## Palette: Daylight (design refresh, 2026-12-24)

Pastel and modern: cool paper and deep ink, a teal/mint accent, and a mint marker stroke under the key phrase of a headline. Light by day and dark in the evening by default (Account → Appearance).

| Token | Light | Dark | Used for |
| --- | --- | --- | --- |
| background | `#F4F5FA` | `#0C1020` | The page |
| backgroundElement | `#FFFFFF` | `#151A2C` | Cards, sheets, inputs |
| backgroundSelected | `#ECEEF6` | `#1E2439` | Hover, selected rows, tracks |
| border | `#E2E5EF` | `#262D45` | Hairlines |
| text | `#151A2D` | `#EDF0F8` | Body text |
| textSecondary | `#5A6177` | `#A6AEC4` | Meta lines |
| ink | `#151A2D` | `#EDF0F8` | Primary buttons (navy by day, paper at night) |
| accent | `#0F766E` | `#5EE0C8` | Interactive, AI, done |
| marker | `#A8F0DE` | `#1F5A52` | The highlight stroke under a headline phrase |
| danger | `#BE2F49` | `#FF8FA3` | Overdue, errors, delete |
| warning | `#9A5B0A` | `#F5C470` | Needs a look (stuck, at risk, postpones) |
| success | `#13795B` | `#6FE3B5` | On track, OK |
| q1 · q2 · q3 · q4 | rose · lavender · amber · slate | | Eisenhower quadrants, each with a `Soft` tint |

Type: Geist (UI and headlines) and Geist Mono (kickers, chips, numbers), self-hosted in `public/fonts/`.

Source of truth in code: `src/constants/theme.ts`. The launch page (`public/index.html`) paints the scheme the app will open in from the stored appearance setting; the manifest and `app.json` splash use ink `#151A2D`.

## Icon files

Source: `horizon/icon.svg` (opaque background, mark optically centred so iOS's rounded-square mask never clips it). Exported PNGs:

- `public/apple-touch-icon.png` — Apple touch icon (Home Screen), 180 px. iOS keeps the icon it saw when the app was added: a new design shows after the icon is removed and added again.
- `public/icon-512.png` — manifest, `purpose: any`
- `public/icon-maskable-512.png` — manifest, `purpose: maskable` (mark scaled to 78% for the safe zone)
- `assets/images/icon.png` — 1024 px app icon; `assets/images/splash-icon.png` — transparent mark
- `assets/images/android-icon-*.png` — adaptive icon layers (native build, deferred)

Favicon (browser tab), from `horizon/favicon.svg`: the same mark on a rounded ink tile, redrawn on a 32-unit grid so it stays legible at 16 px (2026-12-25).

- `public/favicon.svg` — a copy of `horizon/favicon.svg`; what Chrome, Edge and Firefox show
- `public/favicon.ico` — 16, 32 and 48 px PNG entries, for Safari and anything that asks for `/favicon.ico`. Because the file exists, `expo export` neither generates one from `web.favicon` nor adds its own icon link.
- `assets/images/favicon.png` — 192 px, `app.json` → `web.favicon` (the dev server's favicon)

Re-export after editing an SVG by rasterising each size from it (e.g. with `sharp`); keep the maskable variant's padding, and render the favicon's sizes from `horizon/favicon.svg`, not by shrinking the app icon.
