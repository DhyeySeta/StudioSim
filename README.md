![StudioSim](assets/banner.svg)

[![CI](https://github.com/DhyeySeta/StudioSim/actions/workflows/ci.yml/badge.svg)](https://github.com/DhyeySeta/StudioSim/actions/workflows/ci.yml)
![React](https://img.shields.io/badge/React-19-1c1917)
![TypeScript](https://img.shields.io/badge/TypeScript-5.6-1c1917)
![Vite](https://img.shields.io/badge/Vite-7-1c1917)
![License](https://img.shields.io/badge/License-MIT-b45309)

# StudioSim — Virtual Shoot & Podcast Studio

**Plan the shoot before you roll.** StudioSim lets you build a virtual film /
podcast set in the browser — place cast, cameras, lights, microphones,
backdrops and props on a 2D floor plan, and see exactly what each camera
frames, how the light falls, and how the room will sound — *before* renting
a single piece of gear or stepping on set.

> Software Engineering course project (Chapter 1) · Unitedworld Institute of
> Technology, Karnavati University
> **Author: Dhyey V. Seta (ku2407u1042)** · B.Tech CSE (Cybersecurity)

## Why

Shoots fail on set for reasons that were knowable in advance: the lens is too
tight for the room, the key light is too weak at that distance, the podcast
room echoes. StudioSim turns those surprises into numbers you can check at
your desk, using real gear specifications and the same physics formulas used
on real sets.

## Features (FR-01 – FR-05)

| ID | Feature | What it does |
|----|---------|--------------|
| FR-01 | Build the virtual set | Room 2–30 m (height 2–6 m); drag cast, cameras, lights, mics, backdrops and props on a 2D canvas. Blue cones = camera field of view, warm cones = light fall. Objects stay inside the boundary automatically. |
| FR-02 | Rearrange fearlessly | Undo history with labelled steps, autosave every 30 seconds, duplicate / rename sets, templates, one-click Class Demo Set, global search (Ctrl/⌘+K). |
| FR-03 | Light it before you rig it | Real lights (Aputure LS 300d II / 120d II, amaran 200x S, Godox SL60W, Nanlite Forza 60B II) with published lux, CRI/TLCI and colour temperature. Dimmer 0–100% drives real lux on subject via the inverse-square law, exposure stops and preview brightness. |
| FR-04 | Know your frame before you rent the lens | Real camera bodies and attachable lenses; focal length, aperture, ISO and shutter are live, with field-of-view and depth-of-field readouts (e.g. Canon EOS R5: 73.7° at 24 mm vs 23.9° at 85 mm). |
| FR-05 | Walk on set with a plan in hand | Call sheets, shot lists, gear list with India buy/rent prices and a rent-vs-buy budget chart, project report export (print / PDF), and a built-in 16-slide class presentation with speaker notes and remote mode. |

### Also included

- **Microphones that behave like the real thing** — Shure SM7B, Rode NT1 /
  NT-USB+, Sennheiser MKH 416, Rode Wireless GO II, DJI Mic 2, Zoom H6, with
  polar pattern, sensitivity and max SPL. Gain, aim and distance drive a live
  dBFS meter, clipping warning and echo score.
- **Podcast acoustics** — RT60 reverberation time via the Sabine formula
  (RT60 = 0.161 · V / A), with an echo score for the room.
- **Navigation** — Home, Studio, Templates, Features, Project, About Us,
  Contact Us (working form), Help/FAQ, plus a footer.
- **Gear comparison** side by side, 9 lighting recipes with one-click apply,
  keyboard shortcuts, reviewer share codes and role-based access.

## Tech stack

- **React 19** + **TypeScript** — the whole application lives in `src/App.tsx`
- **Vite 7** — dev server and production build
- **Tailwind CSS 4** — styling (`src/theme.css`, editorial studio-notebook design)
- **TanStack Query** — data layer hooks
- **localStorage** — this local/GitHub version stores saved sets, reviews,
  users, share codes and catalog items in the browser (`src/api.ts`), so it
  runs fully offline with no backend and no account.

## Run it

### Option A — no install (fastest, works offline)

A ready-made build is included in `dist/`:

- **Windows:** double-click `START-WINDOWS.bat`
- **macOS:** double-click `START-MAC.command`

This serves the site at <http://localhost:8000> using Python (preinstalled on
macOS; on Windows install Python from python.org if prompted). Press Ctrl+C
to stop. You can also open `dist/index.html` directly in most browsers.

### Option B — from source (Node.js 18+)

```bash
npm install
npm run dev      # development server at http://localhost:5173
npm run build    # production build into dist/
npm run preview  # preview the production build
```

## Project structure

```
StudioSim-Local/
├── index.html            # entry page
├── package.json          # dependencies and scripts
├── vite.config.ts        # Vite + React + Tailwind config
├── tsconfig.json
├── src/
│   ├── main.tsx          # React entry point
│   ├── App.tsx           # the entire StudioSim application
│   ├── api.ts            # localStorage data layer (offline persistence)
│   └── theme.css         # design system
├── dist/                 # ready-to-run production build
├── START-WINDOWS.bat     # one-click local server (Windows)
└── START-MAC.command     # one-click local server (macOS)
```

## Documentation

- [Architecture](docs/ARCHITECTURE.md) — data flow and key formulas
- [Requirements](docs/REQUIREMENTS.md) — FR/NFR traceability
- [Demo script](docs/DEMO.md) — 5-minute class demonstration
- [Contributing](CONTRIBUTING.md)

## Notes

- Saved data lives in your browser's localStorage on that computer — clearing
  browser site data removes saved sets.
- Gear specifications are researched from manufacturers' published specs;
  India buy/rent prices are editable in the app and feed the budget chart.
- Future scope (labelled in the app): real-time multi-user collaboration,
  3D set walkthrough, and cloud sync.

## Author

**Dhyey V. Seta** — ku2407u1042 · B.Tech Computer Science Engineering
(Cybersecurity), Unitedworld Institute of Technology, Karnavati University.
Instagram: [@dhyey6333](https://www.instagram.com/dhyey6333)

## License

MIT — free to use for learning and demos.
