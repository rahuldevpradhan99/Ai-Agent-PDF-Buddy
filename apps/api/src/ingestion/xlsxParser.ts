import JSZip from 'jszip';
import { XMLParser } from 'fast-xml-parser';
import type { OutlineItem } from '@docbuddy/shared';
import { ParsedBlock, ParsedDocument } from './types.js';

function colLettersToIndex(ref: string): number {
  const letters = ref.replace(/\d+/g, '').toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, col - 1);
}

function asArray<T>(val: T | T[] | undefined): T[] {
  if (!val) return [];
  return Array.isArray(val) ? val : [val];
}

function extractSharedStrings(xml: string, parser: XMLParser): string[] {
  const parsed = parser.parse(xml) as {
    sst?: { si?: Array<{ t?: unknown; r?: Array<{ t?: unknown }> }> | { t?: unknown; r?: Array<{ t?: unknown }> } };
  };
  const items = asArray(parsed.sst?.si);
  return items.map((si) => {
    if (typeof si.t === 'string' || typeof si.t === 'number') return String(si.t);
    if (si.t && typeof si.t === 'object' && '#text' in si.t) return String((si.t as { '#text': unknown })['#text']);
    if (si.r) {
      return asArray(si.r)
        .map((run) => {
          if (typeof run.t === 'string' || typeof run.t === 'number') return String(run.t);
          if (run.t && typeof run.t === 'object' && '#text' in run.t) return String((run.t as { '#text': unknown })['#text']);
          return '';
        })
        .join('');
    }
    return '';
  });
}

export async function parseXlsxDocument(buffer: Buffer, filename: string): Promise<ParsedDocument> {
  const zip = await JSZip.loadAsync(buffer);
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    trimValues: false,
  });

  let sharedStrings: string[] = [];
  const ssFile = zip.file('xl/sharedStrings.xml');
  if (ssFile) {
    sharedStrings = extractSharedStrings(await ssFile.async('text'), parser);
  }

  // Resolve sheet names via workbook.xml
  const sheetNames: string[] = [];
  const wbFile = zip.file('xl/workbook.xml');
  if (wbFile) {
    const wb = parser.parse(await wbFile.async('text')) as {
      workbook?: { sheets?: { sheet?: Array<{ '@_name'?: string }> | { '@_name'?: string } } };
    };
    for (const s of asArray(wb.workbook?.sheets?.sheet)) {
      if (s['@_name']) sheetNames.push(String(s['@_name']));
    }
  }

  const sheetPaths = Object.keys(zip.files)
    .filter((p) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(p))
    .sort((a, b) => {
      const na = Number(a.match(/sheet(\d+)/i)?.[1] ?? 0);
      const nb = Number(b.match(/sheet(\d+)/i)?.[1] ?? 0);
      return na - nb;
    });

  const blocks: ParsedBlock[] = [];
  const outline: OutlineItem[] = [];

  for (let idx = 0; idx < sheetPaths.length; idx++) {
    const sheetFile = zip.file(sheetPaths[idx]);
    if (!sheetFile) continue;
    const sheetName = sheetNames[idx] || `Sheet ${idx + 1}`;
    const pageNum = idx + 1;
    const parsed = parser.parse(await sheetFile.async('text')) as {
      worksheet?: {
        sheetData?: {
          row?:
            | Array<{
                '@_r'?: string;
                c?:
                  | Array<{ '@_r'?: string; '@_t'?: string; v?: unknown; is?: { t?: unknown } }>
                  | { '@_r'?: string; '@_t'?: string; v?: unknown; is?: { t?: unknown } };
              }>
            | {
                '@_r'?: string;
                c?:
                  | Array<{ '@_r'?: string; '@_t'?: string; v?: unknown; is?: { t?: unknown } }>
                  | { '@_r'?: string; '@_t'?: string; v?: unknown; is?: { t?: unknown } };
              };
        };
      };
    };

    const rowNodes = asArray(parsed.worksheet?.sheetData?.row);
    const grid: string[][] = [];

    for (const rNode of rowNodes) {
      const cells = asArray(rNode.c);
      const rowValues: string[] = [];
      let fallbackCol = 0;
      for (const cell of cells) {
        const colIdx = cell['@_r'] ? colLettersToIndex(cell['@_r']) : fallbackCol;
        fallbackCol = colIdx + 1;
        while (rowValues.length <= colIdx) rowValues.push('');

        const cellType = cell['@_t'];
        let val = '';
        if (cellType === 's' && cell.v !== undefined) {
          val = sharedStrings[Number(cell.v)] ?? '';
        } else if (cellType === 'inlineStr' && cell.is?.t !== undefined) {
          val = String(cell.is.t);
        } else if (cell.v !== undefined && cell.v !== null) {
          val = String(cell.v);
        }
        rowValues[colIdx] = val.replace(/\s+/g, ' ').trim();
      }
      if (rowValues.some((v) => v !== '')) {
        grid.push(rowValues);
      }
    }

    if (grid.length === 0) continue;

    // Trim trailing empty columns and skip leading title row if single-cell banner before a multi-column header
    let startIdx = 0;
    const bannerLines: string[] = [];
    while (startIdx < grid.length - 1 && grid[startIdx].filter(Boolean).length <= 1 && grid[startIdx + 1].filter(Boolean).length >= 2) {
      const text = grid[startIdx].find(Boolean);
      if (text) bannerLines.push(text);
      startIdx++;
    }

    const tableRows = grid.slice(startIdx);
    const colCount = Math.max(...tableRows.map((r) => r.length));
    const norm = (r: string[]): string[] => {
      const out = r.slice(0, colCount);
      while (out.length < colCount) out.push('');
      return out;
    };

    outline.push({ title: sheetName, level: 1, page: pageNum });
    blocks.push({
      kind: 'heading',
      pageStart: pageNum,
      pageEnd: pageNum,
      sectionPath: [sheetName],
      headingLevel: 1,
      text: sheetName,
    });

    if (bannerLines.length > 0) {
      blocks.push({
        kind: 'prose',
        pageStart: pageNum,
        pageEnd: pageNum,
        sectionPath: [sheetName],
        text: bannerLines.join('\n'),
      });
    }

    blocks.push({
      kind: 'table',
      pageStart: pageNum,
      pageEnd: pageNum,
      sectionPath: [sheetName],
      table: {
        caption: bannerLines[0] ?? sheetName,
        headers: norm(tableRows[0]),
        rows: tableRows.slice(1).map(norm),
        pageStart: pageNum,
        pageEnd: pageNum,
        sectionPath: [sheetName],
      },
    });
  }

  return {
    blocks,
    outline,
    pageCount: Math.max(1, sheetPaths.length),
    scannedPages: 0,
    warnings: blocks.length === 0 ? [`Workbook "${filename}" contained no readable worksheet cells.`] : [],
    detectedTitle: filename.replace(/\.[^.]+$/, ''),
  };
}
