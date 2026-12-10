import crypto from 'node:crypto';
import type { ChunkType } from '@docbuddy/shared';
import { ParsedBlock, ParsedDocument, ParsedTable } from './types.js';

export interface BuiltChunk {
  id: string;
  chunkIndex: number;
  chunkType: ChunkType;
  pageStart: number;
  pageEnd: number;
  sectionPath: string[];
  content: string;
  embeddingText: string;
  tableHeaders: string[] | null;
  tableCaption: string | null;
  rowRange: [number, number] | null;
  tokenEstimate: number;
}

const PROSE_TARGET_CHARS = 1400;
const PROSE_MAX_CHARS = 1800;
const PROSE_OVERLAP_CHARS = 200;
const TABLE_MAX_CHARS = 2200;

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function escapeCell(val: string): string {
  return val.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
}

export function formatMarkdownTable(headers: string[], rows: string[][], caption?: string | null): string {
  const safeHeaders = headers.map((h, i) => escapeCell(h) || `Column ${i + 1}`);
  const headerLine = `| ${safeHeaders.join(' | ')} |`;
  const sepLine = `| ${safeHeaders.map(() => '---').join(' | ')} |`;
  const rowLines = rows.map((r) => {
    const padded = safeHeaders.map((_, idx) => escapeCell(r[idx] ?? ''));
    return `| ${padded.join(' | ')} |`;
  });

  const body = [headerLine, sepLine, ...rowLines].join('\n');
  return caption ? `Table: ${caption}\n${body}` : body;
}

function buildEmbeddingText(title: string, sectionPath: string[], pageStart: number, content: string): string {
  const sec = sectionPath.length > 0 ? sectionPath.join(' > ') : 'Main';
  return `${title} | ${sec} | Page ${pageStart}\n${content}`;
}

function splitLongProseText(text: string): string[] {
  if (text.length <= PROSE_MAX_CHARS) return [text];

  const paragraphs = text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const units: string[] = [];

  for (const para of paragraphs) {
    if (para.length <= PROSE_MAX_CHARS) {
      units.push(para);
    } else {
      // Split oversized paragraphs by sentence boundaries
      const sentences = para.match(/[^.!?]+(?:[.!?]+|$)/g) ?? [para];
      let current = '';
      for (const s of sentences) {
        const trimmed = s.trim();
        if (!trimmed) continue;
        if (current.length + trimmed.length + 1 > PROSE_TARGET_CHARS && current.length > 0) {
          units.push(current.trim());
          current = trimmed;
        } else {
          current = current ? `${current} ${trimmed}` : trimmed;
        }
      }
      if (current.trim()) {
        // Hard-slice if a single sentence is still huge
        const finalStr = current.trim();
        if (finalStr.length <= PROSE_MAX_CHARS) {
          units.push(finalStr);
        } else {
          for (let i = 0; i < finalStr.length; i += PROSE_TARGET_CHARS - PROSE_OVERLAP_CHARS) {
            units.push(finalStr.slice(i, i + PROSE_MAX_CHARS));
          }
        }
      }
    }
  }

  const chunks: string[] = [];
  let buf = '';
  for (const unit of units) {
    if (buf.length > 0 && buf.length + unit.length + 2 > PROSE_TARGET_CHARS) {
      chunks.push(buf);
      const overlap = buf.length > PROSE_OVERLAP_CHARS ? buf.slice(-PROSE_OVERLAP_CHARS).trimStart() : '';
      const overlapClean = overlap.includes(' ') ? overlap.slice(overlap.indexOf(' ') + 1) : overlap;
      buf = overlapClean ? `${overlapClean}\n\n${unit}` : unit;
    } else {
      buf = buf ? `${buf}\n\n${unit}` : unit;
    }
  }
  if (buf.trim()) chunks.push(buf.trim());
  return chunks;
}

function chunkTable(
  table: ParsedTable,
  title: string,
  startIndex: number,
): BuiltChunk[] {
  const results: BuiltChunk[] = [];
  const safeHeaders = table.headers.map((h, i) => escapeCell(h) || `Column ${i + 1}`);
  const headerLine = `| ${safeHeaders.join(' | ')} |`;
  const sepLine = `| ${safeHeaders.map(() => '---').join(' | ')} |`;
  const prefix = table.caption ? `Table: ${table.caption}\n${headerLine}\n${sepLine}` : `${headerLine}\n${sepLine}`;

  if (table.rows.length === 0) {
    const content = prefix;
    results.push({
      id: crypto.randomUUID(),
      chunkIndex: startIndex,
      chunkType: 'table',
      pageStart: table.pageStart,
      pageEnd: table.pageEnd,
      sectionPath: table.sectionPath,
      content,
      embeddingText: buildEmbeddingText(title, table.sectionPath, table.pageStart, content),
      tableHeaders: safeHeaders,
      tableCaption: table.caption,
      rowRange: [0, 0],
      tokenEstimate: estimateTokens(content),
    });
    return results;
  }

  let batchRows: string[][] = [];
  let batchChars = prefix.length;
  let batchStartRow = 1;

  const flushBatch = (endRow: number): void => {
    if (batchRows.length === 0) return;
    const content = formatMarkdownTable(safeHeaders, batchRows, table.caption);
    results.push({
      id: crypto.randomUUID(),
      chunkIndex: startIndex + results.length,
      chunkType: 'table',
      pageStart: table.pageStart,
      pageEnd: table.pageEnd,
      sectionPath: table.sectionPath,
      content,
      embeddingText: buildEmbeddingText(title, table.sectionPath, table.pageStart, content),
      tableHeaders: safeHeaders,
      tableCaption: table.caption,
      rowRange: [batchStartRow, endRow],
      tokenEstimate: estimateTokens(content),
    });
    batchRows = [];
    batchChars = prefix.length;
  };

  for (let i = 0; i < table.rows.length; i++) {
    const row = table.rows[i];
    const rowLine = `| ${safeHeaders.map((_, idx) => escapeCell(row[idx] ?? '')).join(' | ')} |`;
    if (batchRows.length > 0 && batchChars + rowLine.length + 1 > TABLE_MAX_CHARS) {
      flushBatch(batchStartRow + batchRows.length - 1);
      batchStartRow = i + 1;
    }
    batchRows.push(row);
    batchChars += rowLine.length + 1;
  }
  flushBatch(batchStartRow + batchRows.length - 1);
  return results;
}

export function buildChunks(parsed: ParsedDocument, documentTitle: string): BuiltChunk[] {
  const chunks: BuiltChunk[] = [];
  let pendingHeadingPrefix: string | null = null;

  // Group adjacent prose blocks with identical sectionPath and page before splitting
  const mergedBlocks: ParsedBlock[] = [];
  for (const block of parsed.blocks) {
    if (block.kind === 'heading') {
      pendingHeadingPrefix = block.text ?? null;
      continue;
    }
    if (block.kind === 'prose') {
      const text = pendingHeadingPrefix ? `${pendingHeadingPrefix}\n${block.text ?? ''}` : (block.text ?? '');
      pendingHeadingPrefix = null;
      const prev = mergedBlocks[mergedBlocks.length - 1];
      if (
        prev &&
        prev.kind === 'prose' &&
        prev.sectionPath.join('>') === block.sectionPath.join('>') &&
        (prev.text?.length ?? 0) + text.length < PROSE_TARGET_CHARS
      ) {
        prev.text = `${prev.text}\n\n${text}`;
        prev.pageEnd = Math.max(prev.pageEnd, block.pageEnd);
      } else {
        mergedBlocks.push({ ...block, text });
      }
      continue;
    }
    if (block.kind === 'table' && block.table) {
      if (pendingHeadingPrefix && !block.table.caption) {
        block.table.caption = pendingHeadingPrefix;
      }
      pendingHeadingPrefix = null;
      mergedBlocks.push(block);
    }
  }

  for (const block of mergedBlocks) {
    if (block.kind === 'table' && block.table) {
      const tableChunks = chunkTable(block.table, documentTitle, chunks.length);
      chunks.push(...tableChunks);
    } else if (block.kind === 'prose' && block.text) {
      const pieces = splitLongProseText(block.text);
      for (const piece of pieces) {
        const cleaned = piece.trim();
        if (!cleaned) continue;
        chunks.push({
          id: crypto.randomUUID(),
          chunkIndex: chunks.length,
          chunkType: 'prose',
          pageStart: block.pageStart,
          pageEnd: block.pageEnd,
          sectionPath: block.sectionPath,
          content: cleaned,
          embeddingText: buildEmbeddingText(documentTitle, block.sectionPath, block.pageStart, cleaned),
          tableHeaders: null,
          tableCaption: null,
          rowRange: null,
          tokenEstimate: estimateTokens(cleaned),
        });
      }
    }
  }

  return chunks;
}
