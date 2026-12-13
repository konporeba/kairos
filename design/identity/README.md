# Kairos identity

**Chosen direction: C · Horizon** (owner's pick, 2026-12-13) — a sun rising over the line of the day: plan in the morning, execute through the day. Warm, human, optimistic.

Alternatives kept for reference: `moment/` (clock ring stopping at one point) and `monogram/` (K resolving into a check). Compare all three in `directions.html`.

## Palette

| Token | Dark | Light |
| --- | --- | --- |
| background | `#1D1A17` | `#FAF6F1` |
| backgroundElement | `#2A2521` | `#FFFFFF` |
| text | `#F6EDE3` | `#1D1A17` |
| textSecondary | `#B5A797` | `#6E6258` |
| accent | `#FF6B4A` | `#D4472A` |

Source of truth in code: `src/constants/theme.ts`. The launch background (`public/index.html`, `public/manifest.json`, `app.json` splash) uses dark `background`.

## Icon files

Source: `horizon/icon.svg` (opaque background, mark optically centred so iOS's rounded-square mask never clips it). Exported PNGs:

- `public/icon-180.png` — Apple touch icon (Home Screen)
- `public/icon-512.png` — manifest, `purpose: any`
- `public/icon-maskable-512.png` — manifest, `purpose: maskable` (mark scaled to 78% for the safe zone)
- `public/favicon.png`, `assets/images/favicon.png` — 192 px favicon
- `assets/images/icon.png` — 1024 px app icon; `assets/images/splash-icon.png` — transparent mark
- `assets/images/android-icon-*.png` — adaptive icon layers (native build, deferred)

Re-export after editing the SVG by rasterising each size from `horizon/icon.svg` (e.g. with `sharp`); keep the maskable variant's padding.
