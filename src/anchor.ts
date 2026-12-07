import { Anchor, Category, RevisionEntry } from "./types";

export interface Range {
  start: number;
  end: number;
}

export interface Highlight extends Range {
  entryId: string;
  category: Category;
  note: string;
}

interface Token {
  norm: string;
  start: number;
  end: number;
}

const WORD_RE = /[\p{L}\p{N}][\p{L}\p{N}'\u2019-]*/gu;

export function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  WORD_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = WORD_RE.exec(text)) !== null) {
    tokens.push({
      norm: match[0].toLowerCase().replace(/[\u2019']/g, "'"),
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  return tokens;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function whitespaceInsensitiveRegex(quote: string): RegExp | null {
  const trimmed = quote.trim();
  if (!trimmed) return null;
  const pattern = escapeRegExp(trimmed).replace(/\s+/g, "\\s+");
  try {
    return new RegExp(pattern, "i");
  } catch {
    return null;
  }
}

function scoreWindow(textTokens: Token[], start: number, quoteTokens: Token[]): number {
  const length = Math.min(quoteTokens.length, 120);
  let hits = 0;
  for (let i = 0; i < length; i++) {
    const a = textTokens[start + i]?.norm;
    const b = quoteTokens[i].norm;
    if (!a || !b) continue;
    if (a === b) {
      hits += 1;
    } else if (a.length >= 3 && b.length >= 3 && (a.startsWith(b) || b.startsWith(a))) {
      hits += 0.5;
    }
  }
  return length === 0 ? 0 : hits / length;
}

/**
 * Best-effort fuzzy re-location of an anchor after the manuscript has been edited.
 * Tries: exact near the old offset -> exact anywhere -> whitespace/case-insensitive
 * -> token-overlap fuzzy match.
 */
export function relocateAnchor(text: string, anchor: Anchor): Range | null {
  const quote = anchor.quote;
  if (!quote) return null;

  // 1. Exact match near the recorded offset (fast path, most common).
  const radius = 800;
  const windowStart = Math.max(0, anchor.offset - radius);
  const windowEnd = Math.min(text.length, anchor.offset + quote.length + radius);
  const windowText = text.slice(windowStart, windowEnd);
  const local = windowText.indexOf(quote);
  if (local !== -1) {
    const start = windowStart + local;
    return { start, end: start + quote.length };
  }

  // 2. Exact match anywhere.
  const exact = text.indexOf(quote);
  if (exact !== -1) {
    return { start: exact, end: exact + quote.length };
  }

  // 3. Whitespace / case insensitive match.
  const regex = whitespaceInsensitiveRegex(quote);
  if (regex) {
    const match = regex.exec(text);
    if (match) {
      return { start: match.index, end: match.index + match[0].length };
    }
  }

  // 4. Fuzzy token overlap.
  const quoteTokens = tokenize(quote);
  if (quoteTokens.length < 3) return null;

  const textTokens = tokenize(text);
  if (textTokens.length < quoteTokens.length) return null;

  const step = Math.max(1, Math.floor(quoteTokens.length / 8));
  const sampleIndexes: number[] = [];
  for (let i = 0; i < quoteTokens.length; i += step) sampleIndexes.push(i);
  if (sampleIndexes[sampleIndexes.length - 1] !== quoteTokens.length - 1) {
    sampleIndexes.push(quoteTokens.length - 1);
  }

  let bestStart = -1;
  let bestScore = 0;
  const seen = new Set<number>();
  const maxOccurrences = 80;

  for (const sampleIndex of sampleIndexes) {
    const sample = quoteTokens[sampleIndex];
    if (sample.norm.length < 2) continue;

    let occurrences = 0;
    for (let i = 0; i < textTokens.length; i++) {
      if (textTokens[i].norm !== sample.norm) continue;
      occurrences += 1;
      if (occurrences > maxOccurrences) break;

      const start = i - sampleIndex;
      if (start < 0 || start + quoteTokens.length > textTokens.length) continue;
      if (seen.has(start)) continue;
      seen.add(start);

      const score = scoreWindow(textTokens, start, quoteTokens);
      if (score > bestScore) {
        bestScore = score;
        bestStart = start;
      }
    }
  }

  if (bestStart === -1 || bestScore < 0.55) return null;

  const last = bestStart + quoteTokens.length - 1;
  return {
    start: textTokens[bestStart].start,
    end: textTokens[last].end,
  };
}

/** Re-locate every entry once; returns entry id -> current range. */
export function relocateEntries(
  text: string,
  entries: RevisionEntry[],
): Map<string, Range> {
  const ranges = new Map<string, Range>();
  for (const entry of entries) {
    const range = relocateAnchor(text, entry.anchor);
    if (range) ranges.set(entry.id, range);
  }
  return ranges;
}

/** Build non-overlapping highlight ranges for the reader view. */
export function buildHighlights(
  entries: RevisionEntry[],
  ranges: Map<string, Range>,
): Highlight[] {
  const candidates: Highlight[] = [];
  for (const entry of entries) {
    const range = ranges.get(entry.id);
    if (!range || range.end <= range.start) continue;
    candidates.push({
      ...range,
      entryId: entry.id,
      category: entry.category,
      note: entry.note,
    });
  }

  candidates.sort((a, b) => a.start - b.start || b.end - a.end);

  const highlights: Highlight[] = [];
  let lastEnd = -1;
  for (const candidate of candidates) {
    if (candidate.start < lastEnd) {
      if (candidate.end <= lastEnd) continue;
      candidate.start = lastEnd;
    }
    highlights.push(candidate);
    lastEnd = candidate.end;
  }
  return highlights;
}
