import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { readFile, readTextFile, writeFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { CATEGORIES, Category, RevisionEntry, RevisionLog, emptyLog } from "./types";
import {
  categoryForTag,
  countWords,
  escapeCsv,
  makeAnchor,
  makeId,
  parseBrackets,
  stripBrackets,
} from "./utils";
import { buildHighlights, relocateAnchor, relocateEntries } from "./anchor";
import { chapterForOffset, chapterIndexForOffset, parseStructure, totalScenes } from "./structure";
import { exportDocx, importDocx } from "./docx";

type ViewMode = "editor" | "reader";
type Filter = "all" | Category | "open" | "done";

function sidecarPathFor(manuscriptPath: string): string {
  return manuscriptPath.replace(/(\.[^.\\/]+)?$/, ".rev.json");
}

function defaultManuscriptName(path: string | null): string {
  if (!path) return "untitled";
  const parts = path.split(/[/\\]/);
  return parts[parts.length - 1] || "untitled";
}

function baseName(path: string | null, fallback: string): string {
  const name = path ? defaultManuscriptName(path) : fallback;
  return name.replace(/\.[^.]+$/, "") || "manuscript";
}

function categoryClass(category: Category): string {
  return `cat-${category.toLowerCase().replace(/[^a-z]/g, "")}`;
}

function charOffset(container: Node, node: Node, offset: number): number {
  const range = document.createRange();
  range.selectNodeContents(container);
  try {
    range.setEnd(node, offset);
  } catch {
    return 0;
  }
  return range.toString().length;
}

function downloadText(filename: string, content: string, mime = "text/plain;charset=utf-8") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function App() {
  const [manuscriptPath, setManuscriptPath] = useState<string | null>(null);
  const [untitledName, setUntitledName] = useState("untitled.md");
  const [text, setText] = useState<string>("");
  const [view, setView] = useState<ViewMode>("editor");
  const [showHighlights, setShowHighlights] = useState(true);
  const [log, setLog] = useState<RevisionLog>(emptyLog());
  const [dirty, setDirty] = useState(false);
  const [logDirty, setLogDirty] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string>(
    "Ready. Open a .md, .txt or .docx manuscript to begin.",
  );

  // selection -> add-entry form
  const [selection, setSelection] = useState<{ start: number; end: number; quote: string } | null>(null);
  const [newCategory, setNewCategory] = useState<Category>("Pacing");
  const [newNote, setNewNote] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [chapterFilter, setChapterFilter] = useState<number | "all">("all");
  const [activeEntryId, setActiveEntryId] = useState<string | null>(null);
  const [showCloseConfirm, setShowCloseConfirm] = useState(false);

  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const readerRef = useRef<HTMLDivElement | null>(null);
  const entryRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const dirtyRef = useRef({ dirty: false, logDirty: false });

  const manuscriptName = manuscriptPath ? defaultManuscriptName(manuscriptPath) : untitledName;

  const wordCount = useMemo(() => countWords(text), [text]);
  const flaggedCutWords = useMemo(() => {
    // Sum words of entries marked Cut/Trim that are open (a rough projection)
    return log.entries
      .filter((e) => (e.category === "Cut" || e.category === "Trim") && e.status === "open")
      .reduce((sum, e) => sum + countWords(e.anchor.quote), 0);
  }, [log.entries]);
  const projected = Math.max(0, wordCount - flaggedCutWords);

  const structure = useMemo(() => parseStructure(text), [text]);
  const ranges = useMemo(() => relocateEntries(text, log.entries), [text, log.entries]);
  const highlights = useMemo(() => buildHighlights(log.entries, ranges), [log.entries, ranges]);

  const chapterStats = useMemo(() => {
    return structure.chapters.map((chapter) => {
      let cutWords = 0;
      let openCount = 0;
      let doneCount = 0;
      for (const entry of log.entries) {
        const offset = ranges.get(entry.id)?.start ?? entry.anchor.offset;
        if (chapterIndexForOffset(structure, offset) !== chapter.index) continue;
        if (entry.status === "open") openCount += 1;
        else doneCount += 1;
        if ((entry.category === "Cut" || entry.category === "Trim") && entry.status === "open") {
          cutWords += countWords(entry.anchor.quote);
        }
      }
      return {
        chapter,
        cutWords,
        projected: Math.max(0, chapter.wordCount - cutWords),
        openCount,
        doneCount,
      };
    });
  }, [structure, log.entries, ranges]);

  useEffect(() => {
    document.title = `${manuscriptName} - Revision Bible`;
  }, [manuscriptName]);

  // Keep the chapter filter valid as the manuscript changes.
  useEffect(() => {
    if (chapterFilter !== "all" && chapterFilter >= structure.chapters.length) {
      setChapterFilter("all");
    }
  }, [chapterFilter, structure.chapters.length]);

  // Keep the latest dirty flags available to the (registered once) close handler.
  useEffect(() => {
    dirtyRef.current = { dirty, logDirty };
  }, [dirty, logDirty]);

  // Keyboard shortcuts: Ctrl+O open, Ctrl+S save, Ctrl+Shift+S save as, Esc cancels dialogs.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setShowCloseConfirm(false);
        return;
      }
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key === "s") {
        event.preventDefault();
        if (event.shiftKey) void handleSaveAs();
        else void handleSave();
      } else if (key === "o") {
        event.preventDefault();
        void handleOpen();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  // Intercept native window close so unsaved work isn't lost. The confirmation
  // is rendered in-app: opening a native dialog from a close handler can deadlock.
  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    getCurrentWindow()
      .onCloseRequested((event) => {
        const state = dirtyRef.current;
        if (!state.dirty && !state.logDirty) return; // helper destroys the window
        event.preventDefault();
        setShowCloseConfirm(true);
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {
        /* not running inside Tauri */
      });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  async function handleOpen() {
    try {
      const selected = await open({
        multiple: false,
        filters: [{ name: "Manuscript", extensions: ["md", "txt"] }],
      });
      if (!selected || Array.isArray(selected)) return;
      const content = await readTextFile(selected);
      setText(content);
      setManuscriptPath(selected);
      setUntitledName(defaultManuscriptName(selected));
      setDirty(false);
      setSelection(null);
      setActiveEntryId(null);
      setChapterFilter("all");
      // load sidecar if present
      const sidecar = sidecarPathFor(selected);
      try {
        const raw = await readTextFile(sidecar);
        const parsed = JSON.parse(raw) as RevisionLog;
        if (parsed && parsed.version === 1 && Array.isArray(parsed.entries)) {
          setLog({ ...emptyLog(), ...parsed, manuscriptPath: selected });
          setLogDirty(false);
          setStatusMsg(
            `Opened ${defaultManuscriptName(selected)} (+ ${parsed.entries.length} revision entries).`,
          );
          return;
        }
      } catch {
        // no sidecar, start fresh
      }
      setLog({ ...emptyLog(), manuscriptPath: selected });
      setLogDirty(false);
      setStatusMsg(`Opened ${defaultManuscriptName(selected)}.`);
    } catch (err) {
      setStatusMsg(`Open failed: ${String(err)}`);
    }
  }

  async function handleImportDocx() {
    try {
      const selected = await open({
        multiple: false,
        filters: [{ name: "Word document", extensions: ["docx"] }],
      });
      if (!selected || Array.isArray(selected)) return;
      setStatusMsg("Importing DOCX…");
      const bytes = await readFile(selected);
      const result = await importDocx(bytes);
      setText(result.text);
      setManuscriptPath(null);
      setUntitledName(defaultManuscriptName(selected).replace(/\.docx$/i, "") + ".md");
      setDirty(true);
      setSelection(null);
      setActiveEntryId(null);
      setChapterFilter("all");
      setLog({ ...emptyLog(), manuscriptPath: null });
      setLogDirty(false);
      const warningNote =
        result.warnings.length > 0
          ? ` (${result.warnings.length} formatting warning${result.warnings.length === 1 ? "" : "s"})`
          : "";
      setStatusMsg(
        `Imported ${defaultManuscriptName(selected)}${warningNote}. Save as .md/.txt or export back to DOCX.`,
      );
    } catch (err) {
      setStatusMsg(`DOCX import failed: ${String(err)}`);
    }
  }

  async function handleSave(): Promise<boolean> {
    try {
      let path = manuscriptPath;
      if (!path) {
        const picked = await save({
          defaultPath: untitledName,
          filters: [{ name: "Manuscript", extensions: ["md", "txt"] }],
        });
        if (!picked) return false;
        path = picked;
        setManuscriptPath(path);
        setUntitledName(defaultManuscriptName(path));
      }
      await writeTextFile(path, text);
      const sidecar = sidecarPathFor(path);
      const nextLog: RevisionLog = { ...log, manuscriptPath: path };
      await writeTextFile(sidecar, JSON.stringify(nextLog, null, 2));
      setLog(nextLog);
      setDirty(false);
      setLogDirty(false);
      setStatusMsg(`Saved manuscript and revision log.`);
      return true;
    } catch (err) {
      setStatusMsg(`Save failed: ${String(err)}`);
      return false;
    }
  }

  async function handleSaveAs() {
    try {
      const picked = await save({
        defaultPath: manuscriptPath ? defaultManuscriptName(manuscriptPath) : untitledName,
        filters: [{ name: "Manuscript", extensions: ["md", "txt"] }],
      });
      if (!picked) return;
      await writeTextFile(picked, text);
      const sidecar = sidecarPathFor(picked);
      const nextLog: RevisionLog = { ...log, manuscriptPath: picked };
      await writeTextFile(sidecar, JSON.stringify(nextLog, null, 2));
      setManuscriptPath(picked);
      setUntitledName(defaultManuscriptName(picked));
      setLog(nextLog);
      setDirty(false);
      setLogDirty(false);
      setStatusMsg(`Saved as ${defaultManuscriptName(picked)}.`);
    } catch (err) {
      setStatusMsg(`Save As failed: ${String(err)}`);
    }
  }

  async function closeWindowNow() {
    setShowCloseConfirm(false);
    try {
      await getCurrentWindow().destroy();
    } catch {
      window.close();
    }
  }

  async function saveAndClose() {
    const saved = await handleSave();
    if (saved) await closeWindowNow();
  }

  async function handleExportDocx() {
    try {
      if (!text.trim()) {
        setStatusMsg("Nothing to export yet.");
        return;
      }
      const base = baseName(manuscriptPath, untitledName);
      const picked = await save({
        defaultPath: `${base}.docx`,
        filters: [{ name: "Word document", extensions: ["docx"] }],
      });
      if (!picked) return;
      setStatusMsg("Building DOCX…");
      const blob = await exportDocx(text, base);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      await writeFile(picked, bytes);
      setStatusMsg(`Exported ${defaultManuscriptName(picked)}.`);
    } catch (err) {
      setStatusMsg(`DOCX export failed: ${String(err)}`);
    }
  }

  function captureSelection() {
    const el = editorRef.current;
    if (!el) return;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    if (end <= start) {
      setSelection(null);
      setStatusMsg("Select some text first, then add it to the Revision Bible.");
      return;
    }
    const quote = text.slice(start, end);
    setSelection({ start, end, quote });
    setStatusMsg(`Selected ${countWords(quote)} words. Choose a category and add a note.`);
  }

  function captureReaderSelection() {
    const container = readerRef.current;
    if (!container) return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
    const range = sel.getRangeAt(0);
    if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) return;
    const start = charOffset(container, range.startContainer, range.startOffset);
    const end = charOffset(container, range.endContainer, range.endOffset);
    if (end <= start) return;
    const quote = text.slice(start, end);
    if (!quote.trim()) return;
    setSelection({ start, end, quote });
    setStatusMsg(`Selected ${countWords(quote)} words. Choose a category and add a note.`);
  }

  function addEntryFromSelection() {
    if (!selection) {
      setStatusMsg("No selection. Highlight text in the editor or reader first.");
      return;
    }
    const entry: RevisionEntry = {
      id: makeId(),
      category: newCategory,
      note: newNote.trim(),
      status: "open",
      anchor: makeAnchor(text, selection.start, selection.end),
      source: "manual",
      createdAt: new Date().toISOString(),
    };
    setLog((prev) => ({ ...prev, entries: [entry, ...prev.entries] }));
    setLogDirty(true);
    setNewNote("");
    setSelection(null);
    setActiveEntryId(entry.id);
    setStatusMsg(`Added ${entry.category} entry to Revision Bible.`);
  }

  function toggleEntry(id: string) {
    setLog((prev) => ({
      ...prev,
      entries: prev.entries.map((e) =>
        e.id === id ? { ...e, status: e.status === "open" ? "done" : "open" } : e,
      ),
    }));
    setLogDirty(true);
  }

  function deleteEntry(id: string) {
    setLog((prev) => ({ ...prev, entries: prev.entries.filter((e) => e.id !== id) }));
    setLogDirty(true);
    if (activeEntryId === id) setActiveEntryId(null);
  }

  function jumpToEntry(entry: RevisionEntry) {
    const el = editorRef.current;
    if (!el) return;
    setView("editor");
    setActiveEntryId(entry.id);
    const range = relocateAnchor(text, entry.anchor);
    const idx = range ? range.start : Math.min(entry.anchor.offset, Math.max(0, text.length - 1));
    const end = range ? range.end : Math.min(text.length, idx + (entry.anchor.quote?.length || 0));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(idx, end);
      const beforeText = text.slice(0, idx);
      const line = beforeText.split("\n").length;
      el.scrollTop = Math.max(0, (line - 5) * 24);
    });
  }

  function jumpToChapter(offset: number) {
    const el = editorRef.current;
    if (!el) return;
    setView("editor");
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(offset, offset);
      const line = text.slice(0, offset).split("\n").length;
      el.scrollTop = Math.max(0, (line - 3) * 24);
    });
  }

  function focusEntry(id: string) {
    setActiveEntryId(id);
    const tryScroll = () => {
      const el = entryRefs.current[id];
      if (!el) return false;
      el.scrollIntoView({ block: "nearest", behavior: "smooth" });
      return true;
    };
    if (tryScroll()) return;
    setFilter("all");
    setChapterFilter("all");
    window.setTimeout(tryScroll, 60);
  }

  function scanBrackets() {
    const found = parseBrackets(text);
    if (found.length === 0) {
      setStatusMsg("No [FIX: ...] / [CUT?] / [TRIM]/[TODO]/[NOTE] brackets found.");
      return;
    }
    const existing = new Set(
      log.entries
        .filter((e) => e.source === "bracket")
        .map((e) => `${e.anchor.offset}|${e.anchor.quote}`),
    );
    const newEntries: RevisionEntry[] = [];
    for (const b of found) {
      const key = `${b.offset}|${b.quote}`;
      if (existing.has(key)) continue;
      newEntries.push({
        id: makeId(),
        category: categoryForTag(b.tag),
        note: b.note || b.tag,
        status: "open",
        anchor: { quote: b.quote, before: b.before, after: b.after, offset: b.offset },
        source: "bracket",
        createdAt: new Date().toISOString(),
      });
    }
    if (newEntries.length === 0) {
      setStatusMsg(`Found ${found.length} bracket tag(s), but all were already imported.`);
      return;
    }
    setLog((prev) => ({ ...prev, entries: [...newEntries, ...prev.entries] }));
    setLogDirty(true);
    setStatusMsg(`Imported ${newEntries.length} bracket tag(s) into the Revision Bible.`);
  }

  function exportCsv() {
    const header = ["id", "category", "status", "note", "quote", "offset", "source", "createdAt"];
    const rows = log.entries.map((e) =>
      [e.id, e.category, e.status, e.note, e.anchor.quote, String(e.anchor.offset), e.source, e.createdAt]
        .map(escapeCsv)
        .join(","),
    );
    const csv = [header.join(","), ...rows].join("\n");
    downloadText(`${manuscriptName}.revision-bible.csv`, csv, "text/csv;charset=utf-8");
    setStatusMsg("Exported Revision Bible as CSV.");
  }

  function exportMarkdown() {
    const lines: string[] = [];
    lines.push(`# Revision Bible`);
    lines.push("");
    lines.push(`- Manuscript: ${manuscriptName}`);
    lines.push(`- Target word count: ${log.targetWordCount}`);
    lines.push(`- Current word count: ${wordCount}`);
    lines.push(`- Projected (after flagged cuts): ${projected}`);
    lines.push("");
    for (const cat of CATEGORIES) {
      const items = log.entries.filter((e) => e.category === cat);
      if (items.length === 0) continue;
      lines.push(`## ${cat}`);
      lines.push("");
      for (const e of items) {
        const box = e.status === "done" ? "x" : " ";
        const note = e.note ? ` — ${e.note}` : "";
        const quote = e.anchor.quote ? `\n  > ${e.anchor.quote.replace(/\n/g, " ")}` : "";
        lines.push(`- [${box}] ${note.trim() || "(no note)"}${quote}`);
      }
      lines.push("");
    }
    downloadText(`${manuscriptName}.revision-bible.md`, lines.join("\n"));
    setStatusMsg("Exported Revision Bible as Markdown checklist.");
  }

  function exportCleanManuscript() {
    const cleaned = stripBrackets(text);
    downloadText(`${baseName(manuscriptPath, untitledName)}.clean.md`, cleaned);
    setStatusMsg("Exported clean manuscript (bracket tags stripped).");
  }

  function updateTarget(value: string) {
    const n = Number(value.replace(/,/g, ""));
    setLog((prev) => ({ ...prev, targetWordCount: Number.isFinite(n) && n >= 0 ? n : 0 }));
    setLogDirty(true);
  }

  const filteredEntries = log.entries.filter((e) => {
    if (filter === "open" || filter === "done") {
      if (e.status !== filter) return false;
    } else if (filter !== "all") {
      if (e.category !== filter) return false;
    }
    if (chapterFilter !== "all") {
      const offset = ranges.get(e.id)?.start ?? e.anchor.offset;
      if (chapterIndexForOffset(structure, offset) !== chapterFilter) return false;
    }
    return true;
  });

  const dirtyMark = dirty || logDirty ? " *" : "";
  const selectionChapter = selection ? chapterForOffset(structure, selection.start) : null;

  function renderReaderBody(): ReactNode {
    if (!text) {
      return <div className="empty">Open a manuscript to read it here.</div>;
    }
    if (!showHighlights || highlights.length === 0) {
      return <pre className="reader-text">{text}</pre>;
    }
    const nodes: ReactNode[] = [];
    let cursor = 0;
    highlights.forEach((highlight, index) => {
      if (highlight.start > cursor) {
        nodes.push(<span key={`text-${index}`}>{text.slice(cursor, highlight.start)}</span>);
      }
      nodes.push(
        <mark
          key={`mark-${highlight.entryId}-${index}`}
          className={`hl ${categoryClass(highlight.category)}${
            activeEntryId === highlight.entryId ? " active" : ""
          }`}
          title={highlight.note ? `${highlight.category}: ${highlight.note}` : highlight.category}
          onClick={() => focusEntry(highlight.entryId)}
        >
          {text.slice(highlight.start, highlight.end)}
        </mark>,
      );
      cursor = highlight.end;
    });
    if (cursor < text.length) {
      nodes.push(<span key="text-tail">{text.slice(cursor)}</span>);
    }
    return <pre className="reader-text">{nodes}</pre>;
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">RB</span>
          <div>
            <div className="brand-title">Revision Bible</div>
            <div className="brand-sub">Read like a reader. Revise like a pro.</div>
          </div>
        </div>
        <div className="top-actions">
          <button onClick={handleOpen}>Open</button>
          <button onClick={handleImportDocx}>Import DOCX</button>
          <button onClick={handleSave} className="primary">Save{dirtyMark}</button>
          <button onClick={handleSaveAs}>Save As</button>
          <div className="divider" />
          <button onClick={() => setView("editor")} className={view === "editor" ? "active" : ""}>
            Editor
          </button>
          <button onClick={() => setView("reader")} className={view === "reader" ? "active" : ""}>
            Reader
          </button>
        </div>
      </header>

      <div className="workspace">
        <main className="manuscript-pane">
          <div className="pane-header">
            <div className="pane-title">
              {manuscriptName}
              <span className="muted">{manuscriptPath ? ` — ${manuscriptPath}` : " — unsaved"}</span>
            </div>
            <div className="pane-meta">
              <span>
                <strong>{wordCount.toLocaleString()}</strong> words
              </span>
              {view === "reader" && (
                <label className="toggle" title="Show revision highlights in the reader">
                  <input
                    type="checkbox"
                    checked={showHighlights}
                    onChange={(e) => setShowHighlights(e.target.checked)}
                  />
                  Highlights
                </label>
              )}
            </div>
          </div>

          {view === "editor" ? (
            <textarea
              ref={editorRef}
              className="editor"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setDirty(true);
              }}
              onSelect={captureSelection}
              placeholder="Open a .md, .txt or .docx manuscript, or start typing here..."
              spellCheck={false}
            />
          ) : (
            <div className="reader" ref={readerRef} onMouseUp={captureReaderSelection}>
              {renderReaderBody()}
              <p className="muted small">
                Tip: highlight text here or in the Editor to add a Revision Bible entry. Click a
                highlight to find its entry.
              </p>
            </div>
          )}

          <div className="composer">
            <div className="composer-title">Add to Revision Bible</div>
            <div className="composer-row">
              <label>
                Category
                <select value={newCategory} onChange={(e) => setNewCategory(e.target.value as Category)}>
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grow">
                Note
                <input
                  type="text"
                  value={newNote}
                  onChange={(e) => setNewNote(e.target.value)}
                  placeholder="One-line note (what to fix / why)"
                  onKeyDown={(e) => {
                    if (e.key === "Enter") addEntryFromSelection();
                  }}
                />
              </label>
              <button className="primary" onClick={addEntryFromSelection}>
                Add entry
              </button>
            </div>
            <div className="composer-selection muted small">
              {selection ? (
                <>
                  {selectionChapter ? `${selectionChapter.title}: ` : ""}“
                  {selection.quote.length > 120 ? selection.quote.slice(0, 120) + "…" : selection.quote}”
                </>
              ) : (
                <>Select text in the editor or reader to anchor an entry.</>
              )}
            </div>
          </div>
        </main>

        <aside className="bible-pane">
          <div className="pane-header">
            <div className="pane-title">Revision Bible</div>
            <div className="pane-meta">
              <span>{log.entries.length} entries</span>
            </div>
          </div>

          <div className="stats">
            <label className="stat">
              <span className="stat-label">Target words</span>
              <input
                type="number"
                min={0}
                value={log.targetWordCount}
                onChange={(e) => updateTarget(e.target.value)}
              />
            </label>
            <div className="stat">
              <span className="stat-label">Current</span>
              <span className="stat-value">{wordCount.toLocaleString()}</span>
            </div>
            <div className="stat">
              <span className="stat-label">Flagged to cut</span>
              <span className="stat-value cut">-{flaggedCutWords.toLocaleString()}</span>
            </div>
            <div className="stat">
              <span className="stat-label">Projected</span>
              <span className={`stat-value ${projected <= log.targetWordCount ? "ok" : "over"}`}>
                {projected.toLocaleString()}
              </span>
            </div>
          </div>
          <div className="delta-bar">
            <div className="delta-label muted small">
              {projected <= log.targetWordCount
                ? `${(log.targetWordCount - projected).toLocaleString()} words under target (after cuts)`
                : `${(projected - log.targetWordCount).toLocaleString()} words over target`}
            </div>
          </div>

          <details className="chapter-tracker">
            <summary>
              <span>Chapter &amp; scene tracker</span>
              <span className="muted small">
                {structure.hasChapters
                  ? `${structure.chapters.length} chapters`
                  : "no headings detected"}{" "}
                · {totalScenes(structure)} scenes
              </span>
            </summary>
            <div className="chapter-list">
              {chapterStats.map(({ chapter, cutWords, projected: chapterProjected, openCount, doneCount }) => (
                <button
                  key={chapter.index}
                  type="button"
                  className={`chapter-row${chapterFilter === chapter.index ? " active" : ""}`}
                  onClick={() => jumpToChapter(chapter.start)}
                >
                  <span className="chapter-title">{chapter.title}</span>
                  <span className="chapter-words muted small">
                    {chapter.wordCount.toLocaleString()}w
                    {cutWords > 0 ? ` · -${cutWords.toLocaleString()}` : ""}
                    {openCount > 0 ? ` · ${openCount} open` : ""}
                    {doneCount > 0 ? ` · ${doneCount} done` : ""}
                  </span>
                  <span className="chapter-projected small">
                    {chapterProjected.toLocaleString()}w after cuts · {chapter.sceneCount} scene
                    {chapter.sceneCount === 1 ? "" : "s"}
                  </span>
                </button>
              ))}
            </div>
          </details>

          <div className="bible-tools">
            <button
              onClick={scanBrackets}
              title="Scan manuscript for [FIX: ...], [CUT?], [TRIM], [TODO], [NOTE] tags"
            >
              Scan brackets
            </button>
            <button onClick={exportCsv}>Export CSV</button>
            <button onClick={exportMarkdown}>Export checklist</button>
            <button onClick={exportCleanManuscript}>Export clean</button>
            <button onClick={handleExportDocx}>Export DOCX</button>
          </div>

          <div className="filter-row">
            <label>
              Show
              <select value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
                <option value="all">All</option>
                <option value="open">Open</option>
                <option value="done">Done</option>
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Chapter
              <select
                value={chapterFilter}
                onChange={(e) =>
                  setChapterFilter(e.target.value === "all" ? "all" : Number(e.target.value))
                }
              >
                <option value="all">All chapters</option>
                {structure.chapters.map((c) => (
                  <option key={c.index} value={c.index}>
                    {c.title}
                  </option>
                ))}
              </select>
            </label>
            <span className="muted small">{filteredEntries.length} shown</span>
          </div>

          <div className="entry-list">
            {filteredEntries.length === 0 ? (
              <div className="empty small">
                No entries yet. Select text and add one, or scan for [FIX]/[CUT] brackets.
              </div>
            ) : (
              filteredEntries.map((e) => {
                const chapter = chapterForOffset(structure, ranges.get(e.id)?.start ?? e.anchor.offset);
                const isActive = activeEntryId === e.id;
                return (
                  <div
                    key={e.id}
                    id={`entry-${e.id}`}
                    ref={(el) => {
                      entryRefs.current[e.id] = el;
                    }}
                    className={`entry ${e.status === "done" ? "done" : ""}${isActive ? " active" : ""}`}
                    onClick={() => setActiveEntryId(e.id)}
                  >
                    <div className="entry-top">
                      <span className={`badge ${categoryClass(e.category)}`}>{e.category}</span>
                      {chapter && <span className="entry-chapter muted small">{chapter.title}</span>}
                      <span className="entry-source muted">{e.source}</span>
                      <div className="entry-actions">
                        <button className="link" onClick={() => jumpToEntry(e)} title="Jump to anchor">
                          Jump
                        </button>
                        <button className="link" onClick={() => toggleEntry(e.id)}>
                          {e.status === "open" ? "Done" : "Reopen"}
                        </button>
                        <button className="link danger" onClick={() => deleteEntry(e.id)}>
                          Delete
                        </button>
                      </div>
                    </div>
                    {e.note && <div className="entry-note">{e.note}</div>}
                    {e.anchor.quote && (
                      <div className="entry-quote">
                        “
                        {e.anchor.quote.length > 140
                          ? e.anchor.quote.slice(0, 140) + "…"
                          : e.anchor.quote}
                        ”
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </aside>
      </div>

      <footer className="statusbar">
        <span>{statusMsg}</span>
        <span className="muted">
          {structure.hasChapters
            ? `${structure.chapters.length} chapters · ${totalScenes(structure)} scenes · `
            : ""}
          {dirty || logDirty ? "Unsaved changes" : "Saved"}
        </span>
      </footer>

      {showCloseConfirm && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setShowCloseConfirm(false);
          }}
        >
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="close-title">
            <h2 id="close-title">Unsaved changes</h2>
            <p>You have unsaved manuscript or Revision Bible changes.</p>
            <p className="muted small">Save before closing, or close without saving.</p>
            <div className="modal-actions">
              <button onClick={() => setShowCloseConfirm(false)}>Cancel</button>
              <button className="danger-solid" onClick={() => void closeWindowNow()}>
                Close without saving
              </button>
              <button className="primary" onClick={() => void saveAndClose()}>
                Save &amp; close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
