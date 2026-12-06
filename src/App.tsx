import { useEffect, useMemo, useRef, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { CATEGORIES, Category, RevisionEntry, RevisionLog, emptyLog } from "./types";
import { categoryForTag, countWords, escapeCsv, makeAnchor, makeId, parseBrackets, stripBrackets } from "./utils";

type ViewMode = "editor" | "reader";

function sidecarPathFor(manuscriptPath: string): string {
  return manuscriptPath.replace(/(\.[^.\\\/]+)?$/, ".rev.json");
}

function defaultManuscriptName(path: string | null): string {
  if (!path) return "untitled";
  const parts = path.split(/[/\\]/);
  return parts[parts.length - 1] || "untitled";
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
  const [text, setText] = useState<string>("");
  const [view, setView] = useState<ViewMode>("editor");
  const [log, setLog] = useState<RevisionLog>(emptyLog());
  const [dirty, setDirty] = useState(false);
  const [logDirty, setLogDirty] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string>("Ready. Open a .md or .txt manuscript to begin.");

  // selection -> add-entry form
  const [selection, setSelection] = useState<{ start: number; end: number; quote: string } | null>(null);
  const [newCategory, setNewCategory] = useState<Category>("Pacing");
  const [newNote, setNewNote] = useState("");
  const [filter, setFilter] = useState<"all" | Category | "open" | "done">("all");

  const editorRef = useRef<HTMLTextAreaElement | null>(null);

  const wordCount = useMemo(() => countWords(text), [text]);
  const flaggedCutWords = useMemo(() => {
    // Sum words of entries marked Cut/Trim that are open (a rough projection)
    return log.entries
      .filter((e) => (e.category === "Cut" || e.category === "Trim") && e.status === "open")
      .reduce((sum, e) => sum + countWords(e.anchor.quote), 0);
  }, [log.entries]);
  const projected = Math.max(0, wordCount - flaggedCutWords);

  useEffect(() => {
    document.title = `${defaultManuscriptName(manuscriptPath)} - Revision Bible`;
  }, [manuscriptPath]);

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
      setDirty(false);
      setSelection(null);
      // load sidecar if present
      const sidecar = sidecarPathFor(selected);
      try {
        const raw = await readTextFile(sidecar);
        const parsed = JSON.parse(raw) as RevisionLog;
        if (parsed && parsed.version === 1 && Array.isArray(parsed.entries)) {
          setLog({ ...emptyLog(), ...parsed, manuscriptPath: selected });
          setLogDirty(false);
          setStatusMsg(`Opened ${defaultManuscriptName(selected)} (+ revision log).`);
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

  async function handleSave() {
    try {
      let path = manuscriptPath;
      if (!path) {
        const picked = await save({
          defaultPath: "manuscript.md",
          filters: [{ name: "Manuscript", extensions: ["md", "txt"] }],
        });
        if (!picked) return;
        path = picked;
        setManuscriptPath(path);
      }
      await writeTextFile(path, text);
      const sidecar = sidecarPathFor(path);
      const nextLog: RevisionLog = { ...log, manuscriptPath: path };
      await writeTextFile(sidecar, JSON.stringify(nextLog, null, 2));
      setLog(nextLog);
      setDirty(false);
      setLogDirty(false);
      setStatusMsg(`Saved manuscript and revision log.`);
    } catch (err) {
      setStatusMsg(`Save failed: ${String(err)}`);
    }
  }

  async function handleSaveAs() {
    try {
      const picked = await save({
        defaultPath: defaultManuscriptName(manuscriptPath) || "manuscript.md",
        filters: [{ name: "Manuscript", extensions: ["md", "txt"] }],
      });
      if (!picked) return;
      await writeTextFile(picked, text);
      const sidecar = sidecarPathFor(picked);
      const nextLog: RevisionLog = { ...log, manuscriptPath: picked };
      await writeTextFile(sidecar, JSON.stringify(nextLog, null, 2));
      setManuscriptPath(picked);
      setLog(nextLog);
      setDirty(false);
      setLogDirty(false);
      setStatusMsg(`Saved as ${defaultManuscriptName(picked)}.`);
    } catch (err) {
      setStatusMsg(`Save As failed: ${String(err)}`);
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

  function addEntryFromSelection() {
    if (!selection) {
      setStatusMsg("No selection. Highlight text in the editor first.");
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
    setStatusMsg(`Added ${entry.category} entry to Revision Bible.`);
  }

  function toggleEntry(id: string) {
    setLog((prev) => ({
      ...prev,
      entries: prev.entries.map((e) => (e.id === id ? { ...e, status: e.status === "open" ? "done" : "open" } : e)),
    }));
    setLogDirty(true);
  }

  function deleteEntry(id: string) {
    setLog((prev) => ({ ...prev, entries: prev.entries.filter((e) => e.id !== id) }));
    setLogDirty(true);
  }

  function jumpToEntry(entry: RevisionEntry) {
    const el = editorRef.current;
    if (!el) return;
    setView("editor");
    // try to locate by quote near offset, then fallback to offset
    let idx = -1;
    if (entry.anchor.quote) {
      const windowStart = Math.max(0, entry.anchor.offset - 200);
      const windowEnd = Math.min(text.length, entry.anchor.offset + entry.anchor.quote.length + 200);
      const window = text.slice(windowStart, windowEnd);
      const local = window.indexOf(entry.anchor.quote);
      if (local !== -1) idx = windowStart + local;
      else idx = text.indexOf(entry.anchor.quote);
    }
    if (idx === -1) idx = Math.min(entry.anchor.offset, Math.max(0, text.length - 1));
    const end = Math.min(text.length, idx + (entry.anchor.quote?.length || 0));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(idx, end);
      const lineHeight = 24;
      const beforeText = text.slice(0, idx);
      const line = beforeText.split("\n").length;
      el.scrollTop = Math.max(0, (line - 5) * lineHeight);
    });
  }

  function scanBrackets() {
    const found = parseBrackets(text);
    if (found.length === 0) {
      setStatusMsg("No [FIX: ...] / [CUT?] / [TRIM]/[TODO]/[NOTE] brackets found.");
      return;
    }
    const existing = new Set(log.entries.filter((e) => e.source === "bracket").map((e) => `${e.anchor.offset}|${e.anchor.quote}`));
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
        .join(",")
    );
    const csv = [header.join(","), ...rows].join("\n");
    downloadText(`${defaultManuscriptName(manuscriptPath)}.revision-bible.csv`, csv, "text/csv;charset=utf-8");
    setStatusMsg("Exported Revision Bible as CSV.");
  }

  function exportMarkdown() {
    const lines: string[] = [];
    lines.push(`# Revision Bible`);
    lines.push("");
    lines.push(`- Manuscript: ${defaultManuscriptName(manuscriptPath)}`);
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
    downloadText(`${defaultManuscriptName(manuscriptPath)}.revision-bible.md`, lines.join("\n"));
    setStatusMsg("Exported Revision Bible as Markdown checklist.");
  }

  function exportCleanManuscript() {
    const cleaned = stripBrackets(text);
    const base = defaultManuscriptName(manuscriptPath).replace(/(\.[^.]+)$/, "") || "manuscript";
    downloadText(`${base}.clean.md`, cleaned);
    setStatusMsg("Exported clean manuscript (bracket tags stripped).");
  }

  function updateTarget(value: string) {
    const n = Number(value.replace(/,/g, ""));
    setLog((prev) => ({ ...prev, targetWordCount: Number.isFinite(n) && n >= 0 ? n : 0 }));
    setLogDirty(true);
  }

  const filteredEntries = log.entries.filter((e) => {
    if (filter === "all") return true;
    if (filter === "open" || filter === "done") return e.status === filter;
    return e.category === filter;
  });

  const dirtyMark = dirty || logDirty ? " *" : "";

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
          <button onClick={handleSave} className="primary">Save{dirtyMark}</button>
          <button onClick={handleSaveAs}>Save As</button>
          <div className="divider" />
          <button onClick={() => setView("editor")} className={view === "editor" ? "active" : ""}>Editor</button>
          <button onClick={() => setView("reader")} className={view === "reader" ? "active" : ""}>Reader</button>
        </div>
      </header>

      <div className="workspace">
        <main className="manuscript-pane">
          <div className="pane-header">
            <div className="pane-title">
              {defaultManuscriptName(manuscriptPath)}
              <span className="muted">{manuscriptPath ? ` — ${manuscriptPath}` : " — unsaved"}</span>
            </div>
            <div className="pane-meta">
              <span><strong>{wordCount.toLocaleString()}</strong> words</span>
            </div>
          </div>

          {view === "editor" ? (
            <textarea
              ref={editorRef}
              className="editor"
              value={text}
              onChange={(e) => { setText(e.target.value); setDirty(true); }}
              onSelect={captureSelection}
              placeholder="Open a .md or .txt manuscript, or start typing here..."
              spellCheck={false}
            />
          ) : (
            <div className="reader" onMouseUp={captureSelection}>
              {text ? (
                <pre className="reader-text">{text}</pre>
              ) : (
                <div className="empty">Open a manuscript to read it here.</div>
              )}
              <p className="muted small">Tip: switch to Editor to select text precisely and add a Revision Bible entry.</p>
            </div>
          )}

          <div className="composer">
            <div className="composer-title">Add to Revision Bible</div>
            <div className="composer-row">
              <label>
                Category
                <select value={newCategory} onChange={(e) => setNewCategory(e.target.value as Category)}>
                  {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </label>
              <label className="grow">
                Note
                <input
                  type="text"
                  value={newNote}
                  onChange={(e) => setNewNote(e.target.value)}
                  placeholder="One-line note (what to fix / why)"
                  onKeyDown={(e) => { if (e.key === "Enter") addEntryFromSelection(); }}
                />
              </label>
              <button className="primary" onClick={addEntryFromSelection}>Add entry</button>
            </div>
            <div className="composer-selection muted small">
              {selection ? (
                <>Selected: “{selection.quote.length > 120 ? selection.quote.slice(0, 120) + "…" : selection.quote}”</>
              ) : (
                <>Select text in the editor to anchor an entry.</>
              )}
            </div>
          </div>
        </main>

        <aside className="bible-pane">
          <div className="pane-header">
            <div className="pane-title">Revision Bible</div>
            <div className="pane-meta"><span>{log.entries.length} entries</span></div>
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

          <div className="bible-tools">
            <button onClick={scanBrackets} title="Scan manuscript for [FIX: ...], [CUT?], [TRIM], [TODO], [NOTE] tags">Scan brackets</button>
            <button onClick={exportCsv}>Export CSV</button>
            <button onClick={exportMarkdown}>Export checklist</button>
            <button onClick={exportCleanManuscript}>Export clean</button>
          </div>

          <div className="filter-row">
            <label>
              Show
              <select value={filter} onChange={(e) => setFilter(e.target.value as any)}>
                <option value="all">All</option>
                <option value="open">Open</option>
                <option value="done">Done</option>
                {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
            <span className="muted small">{filteredEntries.length} shown</span>
          </div>

          <div className="entry-list">
            {filteredEntries.length === 0 ? (
              <div className="empty small">No entries yet. Select text and add one, or scan for [FIX]/[CUT] brackets.</div>
            ) : (
              filteredEntries.map((e) => (
                <div key={e.id} className={`entry ${e.status === "done" ? "done" : ""}`}>
                  <div className="entry-top">
                    <span className={`badge cat-${e.category.toLowerCase().replace(/[^a-z]/g, "")}`}>{e.category}</span>
                    <span className="entry-source muted">{e.source}</span>
                    <div className="entry-actions">
                      <button className="link" onClick={() => jumpToEntry(e)} title="Jump to anchor">Jump</button>
                      <button className="link" onClick={() => toggleEntry(e.id)}>{e.status === "open" ? "Done" : "Reopen"}</button>
                      <button className="link danger" onClick={() => deleteEntry(e.id)}>Delete</button>
                    </div>
                  </div>
                  {e.note && <div className="entry-note">{e.note}</div>}
                  {e.anchor.quote && <div className="entry-quote">“{e.anchor.quote.length > 140 ? e.anchor.quote.slice(0, 140) + "…" : e.anchor.quote}”</div>}
                </div>
              ))
            )}
          </div>
        </aside>
      </div>

      <footer className="statusbar">
        <span>{statusMsg}</span>
        <span className="muted">{dirty || logDirty ? "Unsaved changes" : "Saved"}</span>
      </footer>
    </div>
  );
}
