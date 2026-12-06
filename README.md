# Revision Bible (MVP)

A local-first, Windows-first manuscript revision tool for writers. Built with **Tauri 2 + React + TypeScript**.

Read a draft like a reader, capture revision notes into a "Revision Bible," and export a clean manuscript.

## Features (MVP)
- Open/save local `.md` and `.txt` manuscripts (no cloud, no lock-in).
- Editor + Reader views with live word count.
- **Highlight-to-log:** select text in the editor, pick a category (Plot Hole / Pacing / Cut / Continuity / Trim), add a one-line note, and save it to the Revision Bible.
- **Revision Bible sidecar:** entries persist next to the manuscript as `<name>.rev.json` (plain JSON, local).
- **Inline bracket parser:** scan for `[FIX: ...]`, `[CUT?]`, `[TRIM]`, `[TODO]`, `[NOTE]` tags and import them as entries.
- **Word-count delta tracker:** set a target word count, see words flagged to cut/trim and the projected final count in real time.
- **Exports:** Revision Bible as `.csv` or a `.md` checklist, and a "clean" manuscript with bracket tags stripped.

## Project layout
- `src/` — React UI (editor/reader, Revision Bible panel)
- `src-tauri/` — Tauri (Rust) shell and native capabilities

## Prerequisites
- [Node.js](https://nodejs.org/) (LTS) + npm
- [Rust](https://rustup.rs/) (stable)
- Windows: Microsoft Visual Studio C++ Build Tools + WebView2 (see Tauri prerequisites: https://tauri.app/start/prerequisites/)

## Run (development)
```bash
npm install
npm run tauri dev
```

## Build (Windows)
```bash
npm install
npm run tauri build
```

## Notes / scope
- Manuscript formats: `.md` and `.txt` only (DOCX is a post-MVP addition).
- Revision data is stored in a sidecar `*.rev.json` alongside the manuscript.
- Text anchors store the quoted text + surrounding context + an offset so entries can be re-located after edits (best-effort).

## Next steps (post-MVP)
- DOCX import/export
- Richer anchor re-location (fuzzy match) and inline highlighting
- Scene/chapter-aware cut tracking
- macOS / iOS / Android ports (Tauri 2 / platform-native UI as needed)
