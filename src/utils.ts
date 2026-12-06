export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function makeId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `id_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

export function makeAnchor(text: string, start: number, end: number): { quote: string; before: string; after: string; offset: number } {
  const quote = text.slice(start, end);
  const before = text.slice(Math.max(0, start - 40), start);
  const after = text.slice(end, Math.min(text.length, end + 40));
  return { quote, before, after, offset: start };
}

export function escapeCsv(value: string): string {
  const needs = /[",\n\r]/.test(value);
  const escaped = value.replace(/"/g, '""');
  return needs ? `"${escaped}"` : escaped;
}

export function stripBrackets(text: string): string {
  // Remove inline bracket tags like [FIX: ...] or [CUT?] or [CUT: reason]
  return text.replace(/\s*\[(?:FIX|CUT|NOTE|TODO|TRIM)(?::[^\]]*|\?)\]\s*/gi, (m) => (m.startsWith(" ") ? " " : ""));
}

export interface ParsedBracket {
  tag: "FIX" | "CUT" | "NOTE" | "TODO" | "TRIM";
  note: string;
  quote: string;
  before: string;
  after: string;
  offset: number;
}

export function parseBrackets(text: string): ParsedBracket[] {
  const re = /\[(FIX|CUT|NOTE|TODO|TRIM)(?::\s*([^\]]*?)|(\?))\]/gi;
  const results: ParsedBracket[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const tag = m[1].toUpperCase() as ParsedBracket["tag"];
    const note = (m[2] ?? (m[3] ? "?" : "")).trim();
    const start = m.index;
    const end = start + m[0].length;
    results.push({
      tag,
      note,
      quote: m[0],
      before: text.slice(Math.max(0, start - 40), start),
      after: text.slice(end, Math.min(text.length, end + 40)),
      offset: start,
    });
  }
  return results;
}

export function categoryForTag(tag: string): "Plot Hole" | "Pacing" | "Cut" | "Continuity" | "Trim" {
  switch (tag.toUpperCase()) {
    case "CUT":
      return "Cut";
    case "TRIM":
      return "Trim";
    case "FIX":
      return "Plot Hole";
    default:
      return "Continuity";
  }
}
