<div align="center">

# TraceLens AI

**Browser-Based PCB Reverse Engineering, Copper Trace Extraction & KiCad Schematic Reconstruction Workbench**

[![React](https://img.shields.io/badge/React-19.0-149ECA?style=for-the-badge&logo=react&logoColor=white)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-7.0-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite-8.3-646CFF?style=for-the-badge&logo=vite&logoColor=white)](https://vite.dev/)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-v4-06B6D4?style=for-the-badge&logo=tailwindcss&logoColor=white)](https://tailwindcss.com/)
[![Express](https://img.shields.io/badge/Express-4.21-000000?style=for-the-badge&logo=express&logoColor=white)](https://expressjs.com/)
[![KiCad](https://img.shields.io/badge/KiCad_Export-.kicad__sch-314CB0?style=for-the-badge&logo=kicad&logoColor=white)](https://www.kicad.org/)
[![Gemini Vision](https://img.shields.io/badge/Gemini-Multimodal_Vision-8E75B2?style=for-the-badge&logo=googlegemini&logoColor=white)](https://ai.google.dev/)

*Align dual-sided PCB photography with 4-point fiducial homography, detect silicon & passive footprints using Computer Vision + Multimodal AI, extract orthogonal copper traces and plated through-hole vias, and export ready-to-open KiCad 8 schematics.*

</div>

---

## Screenshots

<div align="center">

![TraceLens AI — Top Layer AI Component Detection & Fiducial Homography](docs/hero-top-layer.png)

*Main Workbench — Top-layer PCB inspection with 4-point fiducial alignment (`RMS 0.00 px`), AI-assisted component & pad recognition, and cross-layer net overlays.*

</div>

| Bottom (Mirrored) Copper Traces | Dual-Layer X-Ray Blend | KiCad Orthogonal Schematic View |
| :---: | :---: | :---: |
| ![Bottom Mirrored Trace Extraction](docs/view-bottom-mirrored.png) | ![X-Ray Blend Dual-Layer Alignment](docs/view-xray-blend.png) | ![Auto-Routed KiCad Schematic View](docs/view-schematic.png) |

<details open>
<summary><strong>Built-in Preset Hardware Launcher</strong> — One-click demo boards with Top/Bottom photography &amp; pre-traced netlists</summary>

<div align="center">

![TraceLens AI Preset Hardware Launcher](docs/launcher-presets.png)

*Includes **Bietronik LED Clip Indicator** (`367×786`) and **UniSA Multi-Sensor Interface** (`3510×2160` with 42 parts, 21 nets, 63 wires &amp; 105 vias pre-loaded).*

</div>

</details>

---

## Key Capabilities

- **4-Point Fiducial Homography & X-Ray Blend** — Calibrate Top and mirrored Bottom PCB photos with projective homography (`3×3` matrix + RMS error feedback) and interactive opacity blending.
- **CV-Anchored AI Vision Identification** — Combines client-side pad/courtyard computer vision (`prismCore`) with numbered contact sheets sent to Gemini Multimodal Vision (or an OpenAI-compatible VLM fallback) to identify ICs, transistors, diodes, resistors, capacitors, sensors, and headers.
- **Orthogonal Copper Trace & Via Extraction** — Automated copper/soldermask ridge tracing outputs clean Manhattan + 45° segments, syncs plated through-hole pins (`via_th_*`) across Top and Bottom layers, and supports manual point-to-point wire routing (`X` to drop via & flip layer).
- **Interactive Part, Pin & Wire Editing** — Resize bounding boxes, drag labels and individual pins, add/place missing pins directly onto pads, remove extra pins, edit wire track widths & net assignments, and toggle per-net, per-part, and per-via visibility.
- **Block Marquee Selection** — Drag a selection box or `Shift+Click` across parts, traces, and vias to batch-assign nets, adjust trace widths, or resize vias.
- **KiCad 8 Export & Reversible Netlist JSON v2** — Export `.kicad_sch` schematics (powered by `elkjs`, `schematic-symbols`, and `kicadts`), BOM `.csv`, and full-fidelity Netlist JSON v2 preserving exact component boxes, pin positions, label offsets, vias, and trace geometry.

---

## Project Structure

```text
tracelens-ai/
├── docs/                                # README screenshots & documentation assets
│   ├── hero-top-layer.png               # Main workbench showcase (Top layer + AI overlays)
│   ├── view-bottom-mirrored.png         # Mirrored Bottom copper trace overlay
│   ├── view-xray-blend.png              # Dual-layer X-Ray alignment blend
│   ├── view-schematic.png               # Auto-routed KiCad schematic viewport
│   └── launcher-presets.png             # Preset & custom photo launcher modal
├── public/
│   └── presets/                         # Built-in Top/Bottom PCB presets & pre-traced netlist
│       ├── bietronik-led-top.png
│       ├── bietronik-led-bottom.png
│       ├── unisa-sensor-top.jpeg
│       ├── unisa-sensor-bottom.jpeg
│       └── unisa-sensor-netlist.json
├── src/
│   ├── components/
│   │   ├── TopToolbar.tsx               # View switcher, theme toggle, JSON/BOM/KiCad export & import
│   │   ├── LeftSidebar.tsx              # Alignment sliders, fiducial homography, visibility & net list
│   │   ├── PcbCanvasViewport.tsx        # High-DPI HTML5 Canvas engine (zoom/pan, hit-test, routing)
│   │   ├── RightInspector.tsx           # AI Vision inspector, logs, block/part/pin/via/wire editors
│   │   ├── SchematicViewport.tsx        # Interactive SVG KiCad-style schematic sheet viewer
│   │   └── WelcomeModal.tsx             # Preset board launcher & custom Top/Bottom photo uploader
│   ├── types/
│   │   └── pcb.ts                       # Canonical TypeScript data models for board, pins, traces & nets
│   ├── utils/
│   │   ├── prismCore/                   # Modular CV image processing & copper tracing engine
│   │   │   ├── colorProfile.ts          # Dynamic soldermask / copper / pad hue profiling
│   │   │   ├── geometry.ts              # Homography solver, polyline snapping & orthogonal cleanup
│   │   │   ├── padsAndHoles.ts          # Through-hole / SMD pad detection & clustering
│   │   │   ├── proposalsAndVision.ts    # Component courtyard proposal generator
│   │   │   └── traceEngine.ts           # Copper skeletonization, graph stitching & net propagation
│   │   ├── vision.ts                    # Public CV facade (alignment, framing, contact sheets, snapping)
│   │   ├── componentGeometry.ts         # Pin layout, trace/via net reconciliation & THT via sync
│   │   ├── schematicLayoutEngine.ts     # ELKjs orthogonal schematic placement & netlist routing
│   │   └── kicadExporter.ts             # KiCad 8 (.kicad_sch), Netlist JSON v2 & BOM CSV tools
│   ├── App.tsx                          # Top-level workbench state, undo/redo history & AI orchestration
│   ├── index.css                        # Tailwind CSS v4 entry & theme tokens
│   └── main.tsx                         # React 19 application mount
├── server.ts                            # Express server + Vite middleware + Gemini/OpenAI API proxy
├── index.html                           # Root HTML entry & theme initialization
├── metadata.json                        # App identity & server-side Gemini capability declaration
├── package.json                         # Dependencies and npm scripts
├── tsconfig.json                        # TypeScript compiler configuration
├── vite.config.ts                       # Vite bundler + Tailwind v4 plugin configuration
└── .env.example                         # Environment variable template
```

---

## Apps System Architecture

```mermaid
flowchart LR
    subgraph Client["Browser Workbench (React 19 + Canvas + SVG)"]
        WM["WelcomeModal / Presets"] --> STATE["App State & Undo/Redo Store"]
        CV["prismCore CV Engine<br/>(Homography, Pad & Copper Trace Graph)"] --> STATE
        CANVAS["PcbCanvasViewport<br/>(Top / Bottom / X-Ray Canvas)"] <--> STATE
        INSP["LeftSidebar & RightInspector<br/>(Parts, Pins, Traces, Vias, Nets)"] <--> STATE
        STATE --> SCHEM["schematicLayoutEngine (ELKjs)<br/>& SchematicViewport (SVG)"]
        STATE --> EXP["kicadExporter<br/>(.kicad_sch / Netlist v2 / BOM CSV)"]
    end

    subgraph Server["Express Backend Proxy (server.ts)"]
        API["/api/ai/* Endpoints<br/>(detect-components, identify-proposals,<br/>identify-region, audit-netlist)"]
        GEMINI["Primary: @google/genai<br/>(Gemini Multimodal Vision)"]
        FALLBACK["Fallback: OpenAI-Compatible<br/>Vision API (AI_BASE_URL)"]
    end

    CV -- "Framed Ruler View +<br/>180deg Contact Sheets" --> API
    STATE -- "ERC Netlist Audit" --> API
    API --> GEMINI
    GEMINI -. "On quota / error" .-> FALLBACK
```

### Processing Pipeline

1. **Spatial Calibration** — Top and Bottom PCB photos are anchored in canonical Top coordinates; 4-point projective homography aligns the mirrored Bottom copper layer onto Top pads (`RMS` error reported in pixels).
2. **CV + AI Hybrid Recognition** — `prismCore` detects pads, silkscreen courtyards, and copper ridges locally, then composes coordinate-ruled frames and `180°`-upright contact sheets sent through `/api/ai/*` so Vision AI identifies designators and pinouts without exposing keys in the browser.
3. **Cross-Layer Net Reconciliation** — Extracted traces, manual wires, co-located vias, and plated through-hole component pins (`syncThroughHolePinVias` + `reconcilePinNetsFromTracesAndVias`) stay synchronized across Top and Bottom layers.
4. **Orthogonal Schematic & KiCad 8 Export** — `schematicLayoutEngine` maps categories/pinouts onto standard schematic symbols (`schematic-symbols`), computes orthogonal placement and routing via `elkjs`, and exports valid KiCad 8 `.kicad_sch` files via `kicadts`.

---

## Tech Stack

| Layer | Technology | Role |
| :--- | :--- | :--- |
| **Frontend UI** | React 19, TypeScript 7, Tailwind CSS v4, Lucide Icons, Motion | Multi-panel CAD inspector, light/dark themes, keyboard-driven tool rail |
| **Build Tooling** | Vite 8, `@tailwindcss/vite`, `tsx` | Fast bundling, ESM TypeScript execution, unified dev/prod server |
| **Computer Vision** | Custom `prismCore` engine, `image-js` | Soldermask hue profiling, pad clustering, skeletonized trace extraction |
| **Schematic Engine** | `elkjs`, `schematic-symbols`, `kicadts` | Orthogonal graph layout, standard EDA symbols, KiCad `.kicad_sch` serialization |
| **Backend Proxy** | Express 4, `@google/genai`, OpenAI-compatible REST fallback | Server-side `/api/ai/*` proxy for component detection, region ID & netlist ERC |

---

## How to Build

### 1. Prerequisites

- **Node.js** `>= 20.x` (tested on Node 22)
- **npm** (or `bun` with `bun.lock`)
- A **Gemini API Key** (`GEMINI_API_KEY`) or an OpenAI-compatible Vision endpoint (`AI_BASE_URL`, `AI_SECRET`, `AI_MODEL`) for AI Scan & Netlist Audit.

### 2. Install & Configure

```bash
# Clone the repository
git clone <your-repo-url>
cd tracelens-ai

# Install dependencies
npm install

# Create local environment file
cp .env.example .env
```

Update `.env`:

```env
GEMINI_API_KEY="your-gemini-api-key"

# Optional OpenAI-compatible Vision fallback
AI_BASE_URL=""
AI_SECRET=""
AI_MODEL=""

APP_URL="http://localhost:3000"
```

### 3. Run Development Server

```bash
npm run dev
```

The Express + Vite middleware workstation serves on **`http://localhost:3000`**.

### 4. Lint & Production Build

```bash
# TypeScript type-check
npm run lint

# Build production bundle into dist/
npm run build
```

---

## How to Deploy

TraceLens AI runs as a unified Node/Express full-stack service serving both the `/api/ai/*` backend proxy and the compiled `dist/` static bundle on `PORT` (default `3000`).

### Node.js / VPS / Bare-Metal

```bash
npm ci
npm run build
NODE_ENV=production PORT=3000 GEMINI_API_KEY="your-key" npm start
```

### Container / Cloud Run

1. Install dependencies and build `dist/` during image build (`npm ci && npm run build`).
2. Start the server with `NODE_ENV=production npm start` listening on `0.0.0.0:$PORT`.
3. Provide `GEMINI_API_KEY` (and optional `AI_BASE_URL`, `AI_SECRET`, `AI_MODEL`, `APP_URL`) via runtime environment secrets.

### Git Repository Hygiene (`public/assets/aistudio/`)

Temporary AI Studio user uploads in `public/assets/aistudio/` are ignored in `.gitignore`. If they were ever tracked by your remote repository, untrack them without deleting local files before pushing:

```bash
git rm -r --cached public/assets/aistudio
git add .gitignore docs public/presets README.md
git commit -m "chore: ignore aistudio assets and update docs"
git push
```
