export type Category = "Plot Hole" | "Pacing" | "Cut" | "Continuity" | "Trim";
export type EntryStatus = "open" | "done";

export interface Anchor {
  quote: string;
  before: string;
  after: string;
  offset: number;
}

export interface RevisionEntry {
  id: string;
  category: Category;
  note: string;
  status: EntryStatus;
  anchor: Anchor;
  source: "manual" | "bracket";
  createdAt: string;
}

export interface RevisionLog {
  version: 1;
  manuscriptPath: string | null;
  targetWordCount: number;
  entries: RevisionEntry[];
}

export const CATEGORIES: Category[] = ["Plot Hole", "Pacing", "Cut", "Continuity", "Trim"];

export function emptyLog(): RevisionLog {
  return { version: 1, manuscriptPath: null, targetWordCount: 100000, entries: [] };
}
