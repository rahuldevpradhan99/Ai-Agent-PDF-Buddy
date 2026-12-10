import type { OutlineItem } from '@docbuddy/shared';
import { ParsedBlock, ParsedDocument, ParsedTable } from './types.js';

interface TextSpan {
  str: string;
  x0: number;
  x1: number;
  y: number;
  fontSize: number;
  isBold: boolean;
}

interface CellSpan {
  text: string;
  x0: number;
  x1: number;
  y: number;
  fontSize: number;
  isBold: boolean;
}

interface VisualRow {
  y: number;
  fontSize: number;
  isBold: boolean;
  spans: CellSpan[];
  fullText: string;
}

interface SegmentLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface PageData {
  pageNumber: number;
  width: number;
  height: number;
  rows: VisualRow[];
  hLines: SegmentLine[];
  vLines: SegmentLine[];
  nonWsChars: number;
  hasImages: boolean;
}

type Matrix6 = [number, number, number, number, number, number];

function multiplyMatrix(m1: Matrix6, m2: Matrix6): Matrix6 {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyMatrix(m: Matrix6, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function extractVectorGrid(
  ops: { fnArray: number[]; argsArray: unknown[] },
  OPS: Record<string, number>,
): { hLines: SegmentLine[]; vLines: SegmentLine[]; hasImages: boolean } {
  const hLines: SegmentLine[] = [];
  const vLines: SegmentLine[] = [];
  let hasImages = false;

  let ctm: Matrix6 = [1, 0, 0, 1, 0, 0];
  const stack: Matrix6[] = [];

  const recordSegment = (ax: number, ay: number, bx: number, by: number): void => {
    const [x1, y1] = applyMatrix(ctm, ax, ay);
    const [x2, y2] = applyMatrix(ctm, bx, by);
    if (Math.abs(y1 - y2) <= 1.5 && Math.abs(x2 - x1) >= 16) {
      hLines.push({
        x1: Math.min(x1, x2),
        y1: (y1 + y2) / 2,
        x2: Math.max(x1, x2),
        y2: (y1 + y2) / 2,
      });
    } else if (Math.abs(x1 - x2) <= 1.5 && Math.abs(y2 - y1) >= 10) {
      vLines.push({
        x1: (x1 + x2) / 2,
        y1: Math.min(y1, y2),
        x2: (x1 + x2) / 2,
        y2: Math.max(y1, y2),
      });
    }
  };

  const processPathOps = (pathOps: number[], coords: number[]): void => {
    let ci = 0;
    let curX = 0;
    let curY = 0;
    let startX = 0;
    let startY = 0;
    for (const op of pathOps) {
      if (op === OPS.moveTo) {
        curX = coords[ci++] ?? 0;
        curY = coords[ci++] ?? 0;
        startX = curX;
        startY = curY;
      } else if (op === OPS.lineTo) {
        const nx = coords[ci++] ?? curX;
        const ny = coords[ci++] ?? curY;
        recordSegment(curX, curY, nx, ny);
        curX = nx;
        curY = ny;
      } else if (op === OPS.curveTo) {
        ci += 4;
        curX = coords[ci++] ?? curX;
        curY = coords[ci++] ?? curY;
      } else if (op === OPS.curveTo2 || op === OPS.curveTo3) {
        ci += 2;
        curX = coords[ci++] ?? curX;
        curY = coords[ci++] ?? curY;
      } else if (op === OPS.closePath) {
        recordSegment(curX, curY, startX, startY);
        curX = startX;
        curY = startY;
      } else if (op === OPS.rectangle) {
        const rx = coords[ci++] ?? 0;
        const ry = coords[ci++] ?? 0;
        const rw = coords[ci++] ?? 0;
        const rh = coords[ci++] ?? 0;
        recordSegment(rx, ry, rx + rw, ry);
        recordSegment(rx + rw, ry, rx + rw, ry + rh);
        recordSegment(rx + rw, ry + rh, rx, ry + rh);
        recordSegment(rx, ry + rh, rx, ry);
      }
    }
  };

  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    const args = ops.argsArray[i];
    if (fn === OPS.save) {
      stack.push([...ctm]);
    } else if (fn === OPS.restore) {
      ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0];
    } else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
      const m: Matrix6 = [
        Number(args[0]),
        Number(args[1]),
        Number(args[2]),
        Number(args[3]),
        Number(args[4]),
        Number(args[5]),
      ];
      ctm = multiplyMatrix(ctm, m);
    } else if (fn === OPS.constructPath && Array.isArray(args) && args.length >= 2) {
      const pathOps = Array.isArray(args[0]) ? (args[0] as number[]) : [];
      const coords = Array.isArray(args[1]) || ArrayBuffer.isView(args[1]) ? Array.from(args[1] as ArrayLike<number>) : [];
      processPathOps(pathOps, coords);
    } else if (
      fn === OPS.paintImageXObject ||
      fn === OPS.paintInlineImageXObject ||
      fn === OPS.paintImageMaskXObject
    ) {
      hasImages = true;
    }
  }

  return { hLines, vLines, hasImages };
}

function groupTextSpansIntoRows(spans: TextSpan[], vLines: SegmentLine[]): VisualRow[] {
  if (spans.length === 0) return [];
  const sorted = [...spans].sort((a, b) => b.y - a.y || a.x0 - b.x0);

  const rawRowGroups: TextSpan[][] = [];
  for (const span of sorted) {
    const lastGroup = rawRowGroups[rawRowGroups.length - 1];
    if (!lastGroup) {
      rawRowGroups.push([span]);
      continue;
    }
    const anchorY = lastGroup[0].y;
    const tol = Math.max(2.2, 0.42 * Math.min(span.fontSize, lastGroup[0].fontSize));
    if (Math.abs(span.y - anchorY) <= tol) {
      lastGroup.push(span);
    } else {
      rawRowGroups.push([span]);
    }
  }

  const visualRows: VisualRow[] = [];
  for (const group of rawRowGroups) {
    group.sort((a, b) => a.x0 - b.x0);
    const avgY = group.reduce((acc, s) => acc + s.y, 0) / group.length;
    const avgFontSize = group.reduce((acc, s) => acc + s.fontSize, 0) / group.length;

    const relevantVLines = vLines
      .filter((vl) => avgY >= vl.y1 - 4 && avgY <= vl.y2 + 4)
      .map((vl) => vl.x1);

    const cellSpans: CellSpan[] = [];
    for (const item of group) {
      const prev = cellSpans[cellSpans.length - 1];
      if (!prev) {
        cellSpans.push({
          text: item.str,
          x0: item.x0,
          x1: item.x1,
          y: item.y,
          fontSize: item.fontSize,
          isBold: item.isBold,
        });
        continue;
      }

      const gap = item.x0 - prev.x1;
      const crossedVerticalBorder = relevantVLines.some((vx) => vx >= prev.x1 - 2 && vx <= item.x0 + 2);
      const cellGapThreshold = Math.max(10.5, 1.25 * Math.min(prev.fontSize, item.fontSize));

      if (!crossedVerticalBorder && gap <= cellGapThreshold) {
        const needsSpace = gap > 0.16 * Math.min(prev.fontSize, item.fontSize) && !prev.text.endsWith(' ') && !item.str.startsWith(' ');
        prev.text += (needsSpace ? ' ' : '') + item.str;
        prev.x1 = Math.max(prev.x1, item.x1);
        prev.isBold = prev.isBold && item.isBold;
      } else {
        cellSpans.push({
          text: item.str,
          x0: item.x0,
          x1: item.x1,
          y: item.y,
          fontSize: item.fontSize,
          isBold: item.isBold,
        });
      }
    }

    const cleanedSpans = cellSpans
      .map((s) => ({ ...s, text: s.text.replace(/\s+/g, ' ').trim() }))
      .filter((s) => s.text.length > 0);
    if (cleanedSpans.length === 0) continue;

    const totalChars = cleanedSpans.reduce((acc, s) => acc + s.text.length, 0);
    const boldChars = cleanedSpans.reduce((acc, s) => acc + (s.isBold ? s.text.length : 0), 0);

    visualRows.push({
      y: avgY,
      fontSize: avgFontSize,
      isBold: totalChars > 0 && boldChars / totalChars >= 0.65,
      spans: cleanedSpans,
      fullText: cleanedSpans.map((s) => s.text).join(' '),
    });
  }

  return visualRows;
}

function computeBodyFontSize(pages: PageData[]): number {
  const counts = new Map<number, number>();
  for (const p of pages) {
    for (const r of p.rows) {
      const rounded = Math.round(r.fontSize * 2) / 2;
      counts.set(rounded, (counts.get(rounded) ?? 0) + r.fullText.length);
    }
  }
  let bestSize = 11;
  let bestWeight = -1;
  for (const [sz, weight] of counts.entries()) {
    if (weight > bestWeight) {
      bestWeight = weight;
      bestSize = sz;
    }
  }
  return bestSize;
}

function suppressRunningHeadersAndFooters(pages: PageData[]): void {
  if (pages.length < 4) return;
  const freq = new Map<string, number>();

  const normalizeEdge = (text: string): string =>
    text
      .toLowerCase()
      .replace(/\d+/g, '#')
      .replace(/\s+/g, ' ')
      .trim();

  const pageCandidates = new Map<number, Set<string>>();
  for (const p of pages) {
    const seenOnPage = new Set<string>();
    for (const r of p.rows) {
      if (r.y > p.height * 0.90 || r.y < p.height * 0.10) {
        const norm = normalizeEdge(r.fullText);
        if (norm.length >= 2 && norm.length <= 120 && !seenOnPage.has(norm)) {
          seenOnPage.add(norm);
          freq.set(norm, (freq.get(norm) ?? 0) + 1);
        }
      }
    }
    pageCandidates.set(p.pageNumber, seenOnPage);
  }

  const threshold = Math.max(3, Math.ceil(pages.length * 0.45));
  const boilerplate = new Set<string>();
  for (const [norm, count] of freq.entries()) {
    if (count >= threshold) boilerplate.add(norm);
  }
  if (boilerplate.size === 0) return;

  for (const p of pages) {
    p.rows = p.rows.filter((r) => {
      if (r.y > p.height * 0.90 || r.y < p.height * 0.10) {
        return !boilerplate.has(normalizeEdge(r.fullText));
      }
      return true;
    });
  }
}

function detectTwoColumnProse(rows: VisualRow[], pageWidth: number, hLines: SegmentLine[]): {
  isTwoColumn: boolean;
  leftRows: VisualRow[];
  rightRows: VisualRow[];
} {
  if (rows.length < 6) return { isTwoColumn: false, leftRows: [], rightRows: [] };

  const midMin = pageWidth * 0.36;
  const midMax = pageWidth * 0.64;

  // Find candidate split X where almost all 2-span rows split cleanly left & right
  const twoSpanRows = rows.filter((r) => r.spans.length === 2);
  if (twoSpanRows.length < Math.max(5, Math.floor(rows.length * 0.55))) {
    return { isTwoColumn: false, leftRows: [], rightRows: [] };
  }

  // Must look like prose (long sentences in each column, no horizontal table ruling lines inside)
  const avgCellLen =
    twoSpanRows.reduce((acc, r) => acc + r.spans[0].text.length + r.spans[1].text.length, 0) /
    (twoSpanRows.length * 2);
  if (avgCellLen < 26) {
    return { isTwoColumn: false, leftRows: [], rightRows: [] };
  }

  const yTop = rows[0].y;
  const yBot = rows[rows.length - 1].y;
  const internalHLines = hLines.filter((hl) => hl.y1 < yTop - 3 && hl.y1 > yBot + 3 && hl.x2 - hl.x1 > pageWidth * 0.4);
  if (internalHLines.length >= 2) {
    return { isTwoColumn: false, leftRows: [], rightRows: [] };
  }

  const leftEnds = twoSpanRows.map((r) => r.spans[0].x1);
  const rightStarts = twoSpanRows.map((r) => r.spans[1].x0);
  const maxLeftEnd = Math.max(...leftEnds);
  const minRightStart = Math.min(...rightStarts);

  if (maxLeftEnd < minRightStart - 10 && maxLeftEnd > midMin * 0.7 && minRightStart < midMax * 1.15) {
    const gutterX = (maxLeftEnd + minRightStart) / 2;
    const leftRows: VisualRow[] = [];
    const rightRows: VisualRow[] = [];
    for (const r of rows) {
      const leftSpans = r.spans.filter((s) => s.x1 <= gutterX + 4);
      const rightSpans = r.spans.filter((s) => s.x0 >= gutterX - 4);
      if (leftSpans.length > 0) {
        leftRows.push({
          ...r,
          spans: leftSpans,
          fullText: leftSpans.map((s) => s.text).join(' '),
        });
      }
      if (rightSpans.length > 0) {
        rightRows.push({
          ...r,
          spans: rightSpans,
          fullText: rightSpans.map((s) => s.text).join(' '),
        });
      }
    }
    return { isTwoColumn: true, leftRows, rightRows };
  }

  return { isTwoColumn: false, leftRows: [], rightRows: [] };
}

function buildColumnsFromRows(
  rows: VisualRow[],
  vLines: SegmentLine[],
  bodyFontSize: number,
): Array<{ x0: number; x1: number }> {
  const minX = Math.floor(Math.min(...rows.flatMap((r) => r.spans.map((s) => s.x0))));
  const maxX = Math.ceil(Math.max(...rows.flatMap((r) => r.spans.map((s) => s.x1))));
  const spanWidth = Math.max(1, maxX - minX);

  const yTop = rows[0].y + 8;
  const yBot = rows[rows.length - 1].y - 8;

  // Check if geometric vertical grid lines cleanly partition the table
  const internalVLines = vLines
    .filter((vl) => vl.y2 >= yBot && vl.y1 <= yTop && vl.x1 > minX + 6 && vl.x1 < maxX - 6)
    .map((vl) => vl.x1)
    .sort((a, b) => a - b);

  const dedupVLines: number[] = [];
  for (const vx of internalVLines) {
    if (dedupVLines.length === 0 || vx - dedupVLines[dedupVLines.length - 1] > 8) {
      dedupVLines.push(vx);
    }
  }

  if (dedupVLines.length >= 1) {
    const boundaries = [minX - 2, ...dedupVLines, maxX + 2];
    const cols: Array<{ x0: number; x1: number }> = [];
    for (let i = 0; i < boundaries.length - 1; i++) {
      cols.push({ x0: boundaries[i], x1: boundaries[i + 1] });
    }
    return cols;
  }

  // Otherwise use 1pt X-occupancy histogram across rows (skip first row if it has wider spanning headers)
  const occupancy = new Uint16Array(spanWidth + 1);
  const bodyRows = rows.length >= 3 ? rows.slice(1) : rows;
  for (const row of bodyRows) {
    for (const s of row.spans) {
      const start = Math.max(0, Math.floor(s.x0 - minX + 1));
      const end = Math.min(spanWidth, Math.ceil(s.x1 - minX - 1));
      for (let x = start; x <= end; x++) {
        occupancy[x]++;
      }
    }
  }

  const maxAllowedNoise = Math.floor(bodyRows.length * 0.08);
  const minGutterWidth = Math.max(4, Math.round(bodyFontSize * 0.45));
  const gutters: Array<{ start: number; end: number }> = [];

  let gapStart = -1;
  for (let x = 0; x <= spanWidth; x++) {
    if (occupancy[x] <= maxAllowedNoise) {
      if (gapStart === -1) gapStart = x;
    } else if (gapStart !== -1) {
      if (x - gapStart >= minGutterWidth && gapStart > 0) {
        gutters.push({ start: minX + gapStart, end: minX + x });
      }
      gapStart = -1;
    }
  }

  const splitPoints = gutters.map((g) => (g.start + g.end) / 2);
  const bounds = [minX - 4, ...splitPoints, maxX + 4];
  const cols: Array<{ x0: number; x1: number }> = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    cols.push({ x0: bounds[i], x1: bounds[i + 1] });
  }
  return cols;
}

function rowsToTable(
  rows: VisualRow[],
  vLines: SegmentLine[],
  hLines: SegmentLine[],
  bodyFontSize: number,
  pageNumber: number,
  sectionPath: string[],
  caption: string | null,
): ParsedTable | null {
  const cols = buildColumnsFromRows(rows, vLines, bodyFontSize);
  if (cols.length < 2) return null;

  const ySpacing: number[] = [];
  for (let i = 1; i < rows.length; i++) {
    ySpacing.push(rows[i - 1].y - rows[i].y);
  }
  const sortedSpacing = [...ySpacing].sort((a, b) => a - b);
  const medianStep = sortedSpacing[Math.floor(sortedSpacing.length / 2)] || bodyFontSize * 1.4;

  const assignRowToCols = (row: VisualRow): string[] => {
    const cells = new Array<string>(cols.length).fill('');
    for (const span of row.spans) {
      let bestCol = 0;
      let bestOverlap = -1;
      for (let c = 0; c < cols.length; c++) {
        const overlap = Math.min(span.x1, cols[c].x1) - Math.max(span.x0, cols[c].x0);
        if (overlap > bestOverlap) {
          bestOverlap = overlap;
          bestCol = c;
        }
      }
      if (bestOverlap <= 0) {
        const center = (span.x0 + span.x1) / 2;
        let bestDist = Infinity;
        for (let c = 0; c < cols.length; c++) {
          const colCenter = (cols[c].x0 + cols[c].x1) / 2;
          const d = Math.abs(center - colCenter);
          if (d < bestDist) {
            bestDist = d;
            bestCol = c;
          }
        }
      }
      cells[bestCol] = cells[bestCol] ? `${cells[bestCol]} ${span.text}` : span.text;
    }
    return cells.map((c) => c.trim());
  };

  const rawMatrix = rows.map((r) => ({ y: r.y, cells: assignRowToCols(r), spansCount: r.spans.length }));

  // Merge tight wrapped continuation lines inside cells (only when first column is empty and no hLine separates rows)
  const mergedMatrix: string[][] = [];
  let prevY = 0;
  for (let i = 0; i < rawMatrix.length; i++) {
    const cur = rawMatrix[i];
    const hasHorizontalSep = hLines.some((hl) => hl.y1 < prevY - 1 && hl.y1 > cur.y + 1);
    const nonEmptyIndices = cur.cells.map((v, idx) => (v ? idx : -1)).filter((idx) => idx !== -1);
    const isLikelyWrap =
      i > 1 &&
      !hasHorizontalSep &&
      mergedMatrix.length >= 2 &&
      cur.cells[0] === '' &&
      nonEmptyIndices.length > 0 &&
      nonEmptyIndices.length < cols.length &&
      prevY - cur.y <= Math.max(bodyFontSize * 1.45, medianStep * 0.92);

    if (isLikelyWrap) {
      const target = mergedMatrix[mergedMatrix.length - 1];
      for (const idx of nonEmptyIndices) {
        target[idx] = target[idx] ? `${target[idx]} ${cur.cells[idx]}` : cur.cells[idx];
      }
    } else {
      mergedMatrix.push(cur.cells);
    }
    prevY = cur.y;
  }

  if (mergedMatrix.length < 2) return null;

  const headers = mergedMatrix[0].map((h, i) => h || `Column ${i + 1}`);
  const dataRows = mergedMatrix.slice(1).filter((r) => r.some((c) => c !== ''));
  if (dataRows.length === 0) return null;

  return {
    caption,
    headers,
    rows: dataRows,
    pageStart: pageNumber,
    pageEnd: pageNumber,
    sectionPath: [...sectionPath],
  };
}

function classifyHeadingLevel(row: VisualRow, bodyFontSize: number): number | null {
  const text = row.fullText.trim();
  if (!text || text.length > 130) return null;
  if (row.spans.length >= 3) return null;
  // Don't classify sentences ending in periods or pure numbers as headings
  if (/\.\s*$/.test(text) && !/^(?:section|article|chapter)\b/i.test(text)) return null;
  if (/^[\d$,.%+-]+$/.test(text)) return null;

  const ratio = row.fontSize / bodyFontSize;
  if (ratio >= 1.55) return 1;
  if (ratio >= 1.28) return 2;
  if (ratio >= 1.14 && (row.isBold || /^(?:\d+\.|\d+\.\d+|section|article|chapter)\b/i.test(text))) {
    return 3;
  }
  if (
    row.isBold &&
    text.length <= 85 &&
    (/^(?:\d+(?:\.\d+){0,2}\s+[A-Z]|Section\s+\d+|Article\s+[IVX\d]+|Table\s+\d+|Appendix\s+[A-Z])/i.test(text) ||
      text.split(' ').length <= 8)
  ) {
    return 3;
  }
  return null;
}

function segmentPageRows(
  rows: VisualRow[],
  page: PageData,
  bodyFontSize: number,
): Array<{ kind: 'row'; row: VisualRow } | { kind: 'table'; rows: VisualRow[] }> {
  // Check multi-column prose first
  const twoCol = detectTwoColumnProse(rows, page.width, page.hLines);
  if (twoCol.isTwoColumn) {
    const ordered = [...twoCol.leftRows, ...twoCol.rightRows];
    return ordered.map((row) => ({ kind: 'row' as const, row }));
  }

  // Identify table blocks: consecutive multi-span rows (or single-span sparse rows bridged between multi-span rows)
  const items: Array<{ kind: 'row'; row: VisualRow } | { kind: 'table'; rows: VisualRow[] }> = [];
  let i = 0;

  while (i < rows.length) {
    if (rows[i].spans.length >= 2) {
      const start = i;
      let end = i + 1;
      while (end < rows.length) {
        if (rows[end].spans.length >= 2) {
          end++;
          continue;
        }
        // Allow at most 1 single-span continuation/sparse row if followed immediately by another multi-span row close by
        if (
          end + 1 < rows.length &&
          rows[end + 1].spans.length >= 2 &&
          rows[end - 1].y - rows[end + 1].y < bodyFontSize * 5
        ) {
          end++;
          continue;
        }
        break;
      }

      const candidateRows = rows.slice(start, end);
      const multiCount = candidateRows.filter((r) => r.spans.length >= 2).length;
      if (multiCount >= 2) {
        items.push({ kind: 'table', rows: candidateRows });
        i = end;
        continue;
      }
    }

    items.push({ kind: 'row', row: rows[i] });
    i++;
  }

  return items;
}

export async function parsePdfDocument(buffer: Buffer, filename: string): Promise<ParsedDocument> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0,
  });

  const pdf = await loadingTask.promise;
  const pageCount = pdf.numPages;

  let metadataTitle: string | null = null;
  try {
    const meta = await pdf.getMetadata();
    const info = meta?.info as { Title?: unknown } | undefined;
    if (typeof info?.Title === 'string' && info.Title.trim() && !/untitled/i.test(info.Title)) {
      metadataTitle = info.Title.trim();
    }
  } catch {
    // ignore metadata errors
  }

  const pages: PageData[] = [];
  let scannedPages = 0;

  for (let pNum = 1; pNum <= pageCount; pNum++) {
    const page = await pdf.getPage(pNum);
    const viewport = page.getViewport({ scale: 1.0 });
    const textContent = await page.getTextContent();
    const ops = await page.getOperatorList();
    const { hLines, vLines, hasImages } = extractVectorGrid(
      ops as unknown as { fnArray: number[]; argsArray: unknown[] },
      pdfjs.OPS as unknown as Record<string, number>,
    );

    const styles = (textContent.styles ?? {}) as Record<string, { fontFamily?: string }>;
    const spans: TextSpan[] = [];
    let nonWsChars = 0;

    for (const rawItem of textContent.items) {
      if (!('str' in rawItem) || !rawItem.str || rawItem.str.trim() === '') continue;
      const tr = rawItem.transform as number[];
      const fontSize = Math.max(5, Math.hypot(tr[0], tr[1]) || rawItem.height || 10);
      const x0 = tr[4];
      const x1 = x0 + Math.max(0, rawItem.width || rawItem.str.length * fontSize * 0.45);
      const y = tr[5];
      const styleInfo = styles[rawItem.fontName]?.fontFamily ?? '';
      const isBold = /bold|black|heavy|semibold|demi/i.test(`${rawItem.fontName} ${styleInfo}`);
      nonWsChars += rawItem.str.replace(/\s+/g, '').length;

      spans.push({
        str: rawItem.str,
        x0,
        x1,
        y,
        fontSize,
        isBold,
      });
    }

    if (nonWsChars < 20 && (hasImages || pageCount > 0)) {
      if (hasImages || nonWsChars === 0) {
        scannedPages++;
      }
    }

    const rows = groupTextSpansIntoRows(spans, vLines);
    pages.push({
      pageNumber: pNum,
      width: viewport.width,
      height: viewport.height,
      rows,
      hLines,
      vLines,
      nonWsChars,
      hasImages,
    });
  }

  await pdf.destroy();

  suppressRunningHeadersAndFooters(pages);
  const bodyFontSize = computeBodyFontSize(pages);

  const blocks: ParsedBlock[] = [];
  const outline: OutlineItem[] = [];
  const sectionStack: Array<{ level: number; title: string }> = [];
  let proseLines: string[] = [];
  let prosePageStart = 1;
  let prosePageEnd = 1;
  let detectedTitle: string | null = metadataTitle;
  let lastCaptionHint: string | null = null;

  const currentSectionPath = (): string[] => sectionStack.map((s) => s.title);

  const flushProse = (): void => {
    const text = proseLines.join('\n').trim();
    proseLines = [];
    if (!text) return;
    blocks.push({
      kind: 'prose',
      pageStart: prosePageStart,
      pageEnd: prosePageEnd,
      sectionPath: currentSectionPath(),
      text,
    });
  };

  for (const page of pages) {
    const segments = segmentPageRows(page.rows, page, bodyFontSize);

    for (const seg of segments) {
      if (seg.kind === 'table') {
        const caption = lastCaptionHint ?? currentSectionPath().slice(-1)[0] ?? null;
        const table = rowsToTable(
          seg.rows,
          page.vLines,
          page.hLines,
          bodyFontSize,
          page.pageNumber,
          currentSectionPath(),
          caption,
        );

        if (table) {
          flushProse();
          lastCaptionHint = null;

          // Merge multi-page continuation table if previous block was a table with matching column count & headers
          const prevBlock = blocks[blocks.length - 1];
          if (
            prevBlock &&
            prevBlock.kind === 'table' &&
            prevBlock.table &&
            prevBlock.pageEnd === page.pageNumber - 1 &&
            prevBlock.table.headers.length === table.headers.length
          ) {
            const sameHeader = prevBlock.table.headers.every(
              (h, idx) => h.toLowerCase() === table.headers[idx].toLowerCase(),
            );
            if (sameHeader) {
              prevBlock.table.rows.push(...table.rows);
              prevBlock.table.pageEnd = page.pageNumber;
              prevBlock.pageEnd = page.pageNumber;
              continue;
            }
          }

          blocks.push({
            kind: 'table',
            pageStart: page.pageNumber,
            pageEnd: page.pageNumber,
            sectionPath: currentSectionPath(),
            table,
          });
          continue;
        }

        // Fallback if table parser rejected candidate (treat as normal rows)
        for (const r of seg.rows) {
          if (proseLines.length === 0) prosePageStart = page.pageNumber;
          prosePageEnd = page.pageNumber;
          proseLines.push(r.fullText);
        }
        continue;
      }

      const row = seg.row;
      const headingLevel = classifyHeadingLevel(row, bodyFontSize);
      if (headingLevel !== null) {
        flushProse();
        const title = row.fullText.trim();
        while (sectionStack.length > 0 && sectionStack[sectionStack.length - 1].level >= headingLevel) {
          sectionStack.pop();
        }
        sectionStack.push({ level: headingLevel, title });
        if (!detectedTitle && headingLevel === 1) {
          detectedTitle = title;
        }
        outline.push({ title, level: headingLevel, page: page.pageNumber });
        blocks.push({
          kind: 'heading',
          pageStart: page.pageNumber,
          pageEnd: page.pageNumber,
          sectionPath: currentSectionPath(),
          headingLevel,
          text: title,
        });
        lastCaptionHint = /^table\s+\d+/i.test(title) ? title : null;
        continue;
      }

      if (/^table\s+\d+[:.\s-]/i.test(row.fullText.trim()) && row.fullText.length <= 140) {
        lastCaptionHint = row.fullText.trim();
      } else {
        lastCaptionHint = null;
      }

      if (proseLines.length === 0) {
        prosePageStart = page.pageNumber;
      }
      prosePageEnd = page.pageNumber;
      proseLines.push(row.fullText);
    }
  }

  flushProse();

  const warnings: string[] = [];
  if (blocks.length === 0 && scannedPages === pageCount) {
    warnings.push(
      `All ${pageCount} pages in "${filename}" appear to be scanned images with no embedded text layer. Upload a text-based PDF or run OCR before uploading.`,
    );
  } else if (blocks.length === 0) {
    warnings.push(`No extractable text or tables were found in "${filename}".`);
  }

  return {
    blocks,
    outline,
    pageCount,
    scannedPages,
    warnings,
    detectedTitle,
  };
}
