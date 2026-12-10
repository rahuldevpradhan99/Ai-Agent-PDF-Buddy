import JSZip from 'jszip';
import { XMLParser } from 'fast-xml-parser';
import type { OutlineItem } from '@docbuddy/shared';
import { ParsedBlock, ParsedDocument } from './types.js';

interface XmlOrderedNode {
  [key: string]: unknown;
  ':@'?: Record<string, string>;
}

function collectText(nodes: XmlOrderedNode[]): string {
  let out = '';
  for (const node of nodes) {
    for (const [key, val] of Object.entries(node)) {
      if (key === ':@') continue;
      if (key === '#text') {
        out += String(val);
      } else if (key === 'w:tab') {
        out += ' ';
      } else if (key === 'w:br' || key === 'w:cr') {
        out += '\n';
      } else if (Array.isArray(val)) {
        out += collectText(val as XmlOrderedNode[]);
      }
    }
  }
  return out;
}

function findChildNodes(nodes: XmlOrderedNode[], tagName: string): XmlOrderedNode[] {
  const results: XmlOrderedNode[] = [];
  for (const node of nodes) {
    if (Array.isArray(node[tagName])) {
      results.push(node);
    }
  }
  return results;
}

function extractParagraphHeadingLevel(pChildren: XmlOrderedNode[]): number | null {
  for (const child of pChildren) {
    const pPr = child['w:pPr'];
    if (!Array.isArray(pPr)) continue;
    for (const prop of pPr as XmlOrderedNode[]) {
      const pStyle = prop['w:pStyle'];
      if (Array.isArray(pStyle)) {
        const val = prop[':@']?.['@_w:val'] ?? '';
        const match = val.match(/^(?:Heading|Title|Subtitle)[\s_-]*(\d)?$/i);
        if (match) {
          if (/title/i.test(val) && !/subtitle/i.test(val)) return 1;
          if (/subtitle/i.test(val)) return 2;
          return Math.min(6, Math.max(1, Number(match[1] || 1)));
        }
      }
      const outlineLvl = prop['w:outlineLvl'];
      if (Array.isArray(outlineLvl)) {
        const val = prop[':@']?.['@_w:val'];
        if (val !== undefined && !Number.isNaN(Number(val))) {
          return Math.min(6, Math.max(1, Number(val) + 1));
        }
      }
    }
  }
  return null;
}

function extractTable(tblChildren: XmlOrderedNode[], sectionPath: string[]): { headers: string[]; rows: string[][] } | null {
  const trNodes = findChildNodes(tblChildren, 'w:tr');
  const matrix: string[][] = [];
  for (const tr of trNodes) {
    const trChildren = tr['w:tr'] as XmlOrderedNode[];
    const tcNodes = findChildNodes(trChildren, 'w:tc');
    const rowCells: string[] = [];
    for (const tc of tcNodes) {
      const tcChildren = tc['w:tc'] as XmlOrderedNode[];
      const pNodes = findChildNodes(tcChildren, 'w:p');
      const cellParts = pNodes
        .map((p) => collectText(p['w:p'] as XmlOrderedNode[]).replace(/\s+/g, ' ').trim())
        .filter(Boolean);
      rowCells.push(cellParts.join(' / '));
    }
    if (rowCells.some((c) => c !== '')) {
      matrix.push(rowCells);
    }
  }

  if (matrix.length === 0) return null;
  const colCount = Math.max(...matrix.map((r) => r.length));
  const normalize = (r: string[]): string[] => {
    const out = r.slice(0, colCount);
    while (out.length < colCount) out.push('');
    return out;
  };
  return {
    headers: normalize(matrix[0]),
    rows: matrix.slice(1).map(normalize),
  };
}

export async function parseDocxDocument(buffer: Buffer, filename: string): Promise<ParsedDocument> {
  const zip = await JSZip.loadAsync(buffer);
  const docFile = zip.file('word/document.xml');
  if (!docFile) {
    throw new Error('Invalid DOCX archive: missing word/document.xml');
  }
  const xmlText = await docFile.async('text');
  const parser = new XMLParser({
    preserveOrder: true,
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    trimValues: false,
  });

  const parsed = parser.parse(xmlText) as XmlOrderedNode[];
  const docNode = parsed.find((n) => Array.isArray(n['w:document']));
  const docChildren = (docNode?.['w:document'] as XmlOrderedNode[] | undefined) ?? [];
  const bodyNode = docChildren.find((n) => Array.isArray(n['w:body']));
  const bodyChildren = (bodyNode?.['w:body'] as XmlOrderedNode[] | undefined) ?? [];

  const blocks: ParsedBlock[] = [];
  const outline: OutlineItem[] = [];
  const sectionStack: Array<{ level: number; title: string }> = [];
  let proseBuffer: string[] = [];
  let detectedTitle: string | null = null;
  let approxChars = 0;

  const currentSectionPath = (): string[] => sectionStack.map((s) => s.title);
  const currentApproxPage = (): number => Math.max(1, Math.floor(approxChars / 2600) + 1);

  const flushProse = (): void => {
    const joined = proseBuffer.join('\n').trim();
    proseBuffer = [];
    if (!joined) return;
    const pStart = Math.max(1, Math.floor((approxChars - joined.length) / 2600) + 1);
    const pEnd = currentApproxPage();
    blocks.push({
      kind: 'prose',
      pageStart: pStart,
      pageEnd: Math.max(pStart, pEnd),
      sectionPath: currentSectionPath(),
      text: joined,
    });
  };

  for (const child of bodyChildren) {
    if (Array.isArray(child['w:p'])) {
      const pChildren = child['w:p'] as XmlOrderedNode[];
      const text = collectText(pChildren).replace(/\s+\n/g, '\n').trim();
      if (!text) continue;
      approxChars += text.length + 1;

      const headingLevel = extractParagraphHeadingLevel(pChildren);
      if (headingLevel !== null && text.length <= 180) {
        flushProse();
        while (sectionStack.length > 0 && sectionStack[sectionStack.length - 1].level >= headingLevel) {
          sectionStack.pop();
        }
        sectionStack.push({ level: headingLevel, title: text });
        if (!detectedTitle && headingLevel === 1) detectedTitle = text;
        const page = currentApproxPage();
        outline.push({ title: text, level: headingLevel, page });
        blocks.push({
          kind: 'heading',
          pageStart: page,
          pageEnd: page,
          sectionPath: currentSectionPath(),
          headingLevel,
          text,
        });
      } else {
        proseBuffer.push(text);
      }
    } else if (Array.isArray(child['w:tbl'])) {
      flushProse();
      const tbl = extractTable(child['w:tbl'] as XmlOrderedNode[], currentSectionPath());
      if (tbl) {
        const page = currentApproxPage();
        const tblChars = tbl.headers.join(' ').length + tbl.rows.reduce((acc, r) => acc + r.join(' ').length, 0);
        approxChars += tblChars;
        const pageEnd = currentApproxPage();
        blocks.push({
          kind: 'table',
          pageStart: page,
          pageEnd: Math.max(page, pageEnd),
          sectionPath: currentSectionPath(),
          table: {
            caption: currentSectionPath().slice(-1)[0] ?? null,
            headers: tbl.headers,
            rows: tbl.rows,
            pageStart: page,
            pageEnd: Math.max(page, pageEnd),
            sectionPath: currentSectionPath(),
          },
        });
      }
    }
  }

  flushProse();

  const pageCount = Math.max(1, currentApproxPage());
  return {
    blocks,
    outline,
    pageCount,
    scannedPages: 0,
    warnings: blocks.length === 0 ? [`DOCX file "${filename}" contained no readable text or tables.`] : [],
    detectedTitle,
  };
}
