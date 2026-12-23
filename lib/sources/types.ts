import type { SourceInputType } from "./limits";

/** Where a piece of text came from, for reference chips */
export interface SourceRef {
  page?: number;
  slide?: number;
  /** Word files have no fixed pages: numbered sections instead */
  section?: number;
}

export interface ExtractedBlock {
  ref: SourceRef;
  heading?: string;
  text: string;
  /** Speaker notes rather than slide text */
  notes?: boolean;
  /** Set when the text sits on a page that also hides text: the piece is kept out of lessons */
  suspicious?: string;
}

export interface ExtractResult {
  inputType: SourceInputType;
  /** Pages or slides in the file (estimated for Word) */
  pageCount: number;
  blocks: ExtractedBlock[];
  /** PDF pages with no readable text that need the AI to read them as images */
  visionPages: number[];
  /** Plain-language notes for the learner */
  warnings: string[];
  /** Some hidden text was found (and dropped or quarantined) */
  hiddenText: boolean;
}

export interface SourceChunk {
  ordinal: number;
  pageStart: number | null;
  pageEnd: number | null;
  heading: string | null;
  content: string;
  tokenEstimate: number;
  flagged: boolean;
  flagReason: string | null;
}

export interface OutlineEntry {
  /** Short reference used in prompts: c<ordinal> */
  ref: string;
  heading: string | null;
  gist: string;
  pages: string | null;
  tokens: number;
}
