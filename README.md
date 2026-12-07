# Revision Bible (MVP)

A local-first, Windows-first manuscript revision tool for writers. Built with **Tauri 2 + React + TypeScript**.

Read a draft like a reader, capture revision notes into a "Revision Bible," and export a clean manuscript.

## Features (MVP)
- Open/save local `.md` and `.txt` manuscripts (no cloud, no lock-in).
- **DOCX import:** pull a Word `.docx` manuscript into editable Markdown (headings, emphasis, lists and scene breaks preserved).
- **DOCX export:** send the manuscript back out as a Word `.docx`.
- Editor + Reader views with live word count.
- **Highlight-to-log:** select text in the editor *or reader*, pick a category (Plot Hole / Pacing / Cut / Continuity / Trim), add a one-line note, and save it to the Revision Bible.
- **Revision Bible sidecar:** entries persist next to the manuscript as `<name>.rev.json` (plain JSON, local).
- **Inline bracket parser:** scan for `[FIX: ...]`, `[CUT?]`, `[TRIM]`, `[TODO]`, `[NOTE]` tags and import them as entries.
- **Word-count delta tracker:** set a target word count, see words flagged to cut/trim and the projected final count in real time.
- **Chapter & scene tracker:** automatically detects Markdown headings, `Chapter N`/`Prologue`-style lines and `***`/`---` scene breaks, then shows per-chapter word counts, flagged cuts, projected counts, open/done notes and scene counts. Click a chapter to jump straight to it.
- **Fuzzy anchor relocation + inline highlighting:** notes stay attached to the right passage after edits (exact → whitespace-insensitive → token-overlap fuzzy matching); the Reader highlights every open/done note by category and clicking a highlight reveals its entry.
- **Exports:** Revision Bible as `.csv`, a `.md` checklist, a clean manuscript with bracket tags stripped, and a Word `.docx`.
- **Quality of life:** `Ctrl+O` open, `Ctrl+S` save, `Ctrl+Shift+S` save as, and a warning before closing with unsaved changes.

## Project layout
- `src/` — React UI (editor/reader, Revision Bible panel, fuzzy anchors, chapter tracker, DOCX bridge)
  - `src/anchor.ts` — fuzzy anchor relocation + reader highlight ranges
  - `src/structure.ts` — chapter/scene detection and per-chapter stats
  - `src/docx.ts` — DOCX import/export (mammoth + docx)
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
npm run tauri build          # release exe + installers
npm run build:exe            # release .exe only (faster)
```
The standalone executable is written to `src-tauri/target/release/revision-bible.exe`. A copy is also placed in `release/Revision Bible.exe` for convenience. The NSIS installer is written to `src-tauri/target/release/bundle/nsis/`; a copy is placed in `release/Revision Bible_0.1.0_x64-setup.exe`.

## Notes / scope
- Manuscript formats: `.md`, `.txt` (native) and `.docx` (import/export).
- Revision data is stored in a sidecar `*.rev.json` alongside the manuscript.
- Text anchors store the quoted text + surrounding context + an offset; relocation uses exact, whitespace-insensitive and fuzzy token matching so entries can be re-located after edits (best-effort).
- DOCX import is text-focused: images, comments and complex tables are not round-tripped.

## Next steps (post-MVP)
- Richer DOCX round-tripping (images, comments, styles)
- Track-changes / accept-reject workflow
- Scene-level goals and pacing charts
- macOS / iOS / Android ports (Tauri 2 / platform-native UI as needed)

