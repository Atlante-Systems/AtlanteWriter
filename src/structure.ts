import { countWords } from "./utils";

export interface Chapter {
  index: number;
  title: string;
  /** Character offset where the chapter heading starts. */
  start: number;
  /** Character offset just after the heading line. */
  contentStart: number;
  /** Character offset where the next chapter starts (or end of text). */
  end: number;
  wordCount: number;
  sceneCount: number;
}

export interface Structure {
  chapters: Chapter[];
  /** Character offsets of scene breaks (`***`, `---`, `###`, etc.). */
  sceneBreaks: number[];
  /** True when real chapter headings were detected (vs. one fallback chapter). */
  hasChapters: boolean;
}

interface LineInfo {
  text: string;
  start: number;
  end: number;
}

const MARKDOWN_HEADING = /^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const CHAPTER_WORD =
  /^(chapter|part|book|act|scene|prologue|epilogue|interlude|foreword|afterword)\b[\s.:\u2014\u2013-]*(\S.*)?$/i;
const NUMBER_ONLY = /^(?:\d{1,4}|[IVXLCDM]{1,8})$/i;

function splitLines(text: string): LineInfo[] {
  const lines: LineInfo[] = [];
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    const atEnd = i === text.length;
    const ch = atEnd ? "\n" : text[i];
    if (ch === "\n") {
      let end = i;
      if (end > start && text[end - 1] === "\r") end -= 1;
      lines.push({ text: text.slice(start, end), start, end });
      start = i + 1;
    }
  }
  if (lines.length === 0) lines.push({ text: "", start: 0, end: 0 });
  return lines;
}

function detectHeading(
  line: LineInfo,
  prevBlank: boolean,
  nextBlank: boolean,
): { level: number; title: string } | null {
  const md = MARKDOWN_HEADING.exec(line.text);
  if (md) {
    const title = md[2].trim();
    if (!title) return null;
    return { level: md[1].length, title };
  }

  const trimmed = line.text.trim();
  if (!trimmed || trimmed.length > 60) return null;

  if (CHAPTER_WORD.test(trimmed) && (prevBlank || nextBlank)) {
    return { level: 1, title: trimmed };
  }

  if (NUMBER_ONLY.test(trimmed) && prevBlank && nextBlank) {
    return { level: 1, title: trimmed };
  }

  return null;
}

function isSceneBreak(line: string): boolean {
  const s = line.trim();
  if (!s) return false;
  if (/^(?:\*\s*){3,}$/.test(s)) return true;
  if (/^(?:#\s*){3,}$/.test(s)) return true;
  if (/^(?:[-_\u2014\u2013=]\s*){3,}$/.test(s) && /^[-_\u2014\u2013]+$/.test(s.replace(/\s/g, ""))) {
    return true;
  }
  return false;
}

/**
 * Detect chapter headings (Markdown `#`/`##`, "Chapter N", "Prologue", short
 * number-only lines) and scene breaks. Markdown headings of level 3+ are treated
 * as scene divisions inside the current chapter.
 */
export function parseStructure(text: string): Structure {
  const lines = splitLines(text);
  const headings: Array<{ level: number; title: string; start: number; contentStart: number }> = [];
  const sceneBreaks: number[] = [];

  for (let i = 0; i < lines.length; i++) {
    const prevBlank = i === 0 || lines[i - 1].text.trim() === "";
    const nextBlank = i === lines.length - 1 || lines[i + 1].text.trim() === "";
    const heading = detectHeading(lines[i], prevBlank, nextBlank);

    if (heading) {
      if (heading.level <= 2) {
        headings.push({
          level: heading.level,
          title: heading.title,
          start: lines[i].start,
          contentStart: lines[i].end + 1,
        });
      } else {
        sceneBreaks.push(lines[i].start);
      }
    } else if (isSceneBreak(lines[i].text)) {
      sceneBreaks.push(lines[i].start);
    }
  }

  const chapters: Chapter[] = [];

  if (headings.length === 0) {
    chapters.push({
      index: 0,
      title: "Entire manuscript",
      start: 0,
      contentStart: 0,
      end: text.length,
      wordCount: countWords(text),
      sceneCount: 0,
    });
  } else {
    const firstStart = headings[0].start;
    if (countWords(text.slice(0, firstStart)) > 0) {
      chapters.push({
        index: 0,
        title: "Front matter",
        start: 0,
        contentStart: 0,
        end: firstStart,
        wordCount: countWords(text.slice(0, firstStart)),
        sceneCount: 0,
      });
    }

    for (let i = 0; i < headings.length; i++) {
      const h = headings[i];
      const end = i + 1 < headings.length ? headings[i + 1].start : text.length;
      chapters.push({
        index: chapters.length,
        title: h.title,
        start: h.start,
        contentStart: Math.min(h.contentStart, end),
        end,
        wordCount: countWords(text.slice(h.start, end)),
        sceneCount: 0,
      });
    }
  }

  for (const chapter of chapters) {
    if (chapter.wordCount === 0) {
      chapter.sceneCount = 0;
      continue;
    }
    const breaks = sceneBreaks.filter((o) => o >= chapter.start && o < chapter.end).length;
    chapter.sceneCount = breaks + 1;
  }

  return { chapters, sceneBreaks, hasChapters: headings.length > 0 };
}

/** Index of the chapter containing `offset` (clamped to the nearest chapter). */
export function chapterIndexForOffset(structure: Structure, offset: number): number {
  const { chapters } = structure;
  if (chapters.length === 0) return -1;
  let index = 0;
  for (let i = 0; i < chapters.length; i++) {
    if (offset >= chapters[i].start) index = i;
    else break;
  }
  return index;
}

export function chapterForOffset(structure: Structure, offset: number): Chapter | null {
  const index = chapterIndexForOffset(structure, offset);
  return index >= 0 ? structure.chapters[index] : null;
}

export function totalScenes(structure: Structure): number {
  return structure.chapters.reduce((sum, c) => sum + c.sceneCount, 0);
}
