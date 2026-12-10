import type { OutlineItem } from '@docbuddy/shared';

export interface ParsedTable {
  caption: string | null;
  headers: string[];
  rows: string[][];
  pageStart: number;
  pageEnd: number;
  sectionPath: string[];
}

export interface ParsedBlock {
  kind: 'heading' | 'prose' | 'table';
  pageStart: number;
  pageEnd: number;
  sectionPath: string[];
  text?: string;
  headingLevel?: number;
  table?: ParsedTable;
}

export interface ParsedDocument {
  blocks: ParsedBlock[];
  outline: OutlineItem[];
  pageCount: number;
  scannedPages: number;
  warnings: string[];
  detectedTitle: string | null;
}
