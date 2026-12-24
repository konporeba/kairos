---
change_id: design-refresh
title: Design refresh (Daylight)
status: archived
created: 2026-12-24
updated: 2026-12-24
archived_at: 2026-12-24T20:25:22Z
---

## Notes

The owner asked for a full visual and usability redesign of the web and mobile layouts: modern pastel colours, light by day and dark in the evening, and the "highlighted phrase" style of their real-estate-news video (grotesk headline with a mint marker under the key words, mono kickers with a leading rule, pastel pills, dotted-grid glow, white hairline cards, navy ink buttons). No product rule changed: every write path, AI rule and data flow is as before; this change is presentation, navigation and web shortcuts.

### Look

- **Palette "Daylight"** in `src/constants/theme.ts` (light and dark): cool paper / deep ink, teal–mint accent, mint marker, rose danger, amber warning, green success, and pastel Eisenhower quadrants (`q1`–`q4` with `Soft` tints). Colour meaning is fixed: accent = interactive, AI, done; danger = overdue, errors, delete; warning = needs a look; ink = the primary action. Table in `design/identity/README.md`.
- **Type**: Geist and Geist Mono, self-hosted in `public/fonts/` (OFL); `/fonts/*` cached for a year in `public/_headers`.
- **Kit** (`src/components/`): `button` (Button, IconButton), `card`, `pill` (Pill, QuadrantBadge), `icon` (stroke icons on react-native-svg), `marked` (headline marker), `kicker`, `segmented`, `screen-header` (BackButton, ScreenTitle), `section-header` (SectionHeader, EmptyState), `task-group`, `field-group`, `settings-group`, `notice-card`, `progress-ring`, `check-circle`, `backdrop`, `kairos-mark`, `skeleton`.
- **Navigation**: `app-tab-bar` — a floating dock with an "Ask" button on phones, a sidebar on wide screens (≥ 960 px) with "More" links, a search button (⌘K), Account and the sun/moon toggle.
- **Every screen** restyled: Today (greeting with a marked headline, day card with progress ring, plan timeline, cards), Lists (smart tiles, folder groups), Views (calendar, board, matrix), task detail (two columns on wide screens, grouped fields), chat, Account (settings groups, appearance picker), Reports (tinted bars, takeaway cards), weekly review (stepper, figure tiles), week plan (day cards with time pills), projects and goals, habits, meetings, waiting, AI activity, folders, lists, tags, sign-in / lock / AI-tool consent (one gate layout).
- **App icon** redrawn in the palette (mint-to-lavender sun on ink): `design/identity/horizon/icon.svg` and every exported PNG; manifest and splash colours follow.

### Light by day, dark in the evening

- `src/lib/appearance.ts` (pure, tested) and `src/lib/appearance-store.ts`: modes Auto (default: light 07:00–19:00), Light, Dark and Device; the times are editable on Account → Appearance. The sun/moon button flips the scheme until the next scheduled switch. Kept per device in `localStorage` (`kairos-appearance`); not synced.
- `public/index.html` mirrors the rule in a small inline script so the first paint (background and `theme-color`) is already the scheme the app will open in.

### New on the web

- **Command palette** (`src/components/command-palette.tsx`): ⌘K / Ctrl K anywhere, or "/" when not typing. Finds tasks (the existing device search), screens, lists, projects and tags; quick actions (new task, plan 7 days, paste meeting notes, switch theme). Typed text can be **added as a task** — it goes into the capture bar in front, so the preview chips and the save-first path are the usual ones — or **asked of Kairos** (opens chat with the text in the box; the owner still presses Send).
- **Shortcut "n"** puts the cursor in the capture bar of the screen in front (Today when there is none). Signals live in `src/lib/command-bus.ts` (tested).
- **Skeletons** on Today while the device store loads.

### Verification

`npx expo lint`, `npm run typecheck`, `npm test` and `npm run build:web`; screenshots of every screen in light and dark, phone (390 px) and desktop (1280 px), on the local stack with demo data. No database, edge function or sync change, so `test:db` and `test:functions` are unaffected.

### Open (owner)

- Open the deployed build from the iPhone Home Screen in the morning and evening: icon, splash, first paint and the dock in both schemes.
- Swipe actions on task rows were not part of this change.
