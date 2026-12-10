import type { OutlineItem } from '@docbuddy/shared';
import { ParsedBlock, ParsedDocument } from './types.js';

function stripHtmlTags(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<(h[1-6])[^>]*>([\s\S]*?)<\/\1>/gi, (_, tag: string, inner: string) => {
      const level = Number(tag.slice(1));
      const clean = inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      return `\n${'#'.repeat(level)} ${clean}\n`;
    })
    .replace(/<tr[^>]*>([\s\S]*?)<\/tr>/gi, (_, inner: string) => {
      const cells = Array.from(inner.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)).map((m) =>
        m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
      );
      return cells.length > 0 ? `\n| ${cells.join(' | ')} |\n` : '\n';
    })
    .replace(/<\/(p|div|li|section|article|blockquote)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function isMarkdownTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  const cells = trimmed
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
  return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function splitMarkdownRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

export function parseTextLikeDocument(buffer: Buffer, ext: string, filename: string): ParsedDocument {
  let raw = buffer.toString('utf8').replace(/^\uFEFF/, '');
  if (ext === '.html') {
    raw = stripHtmlTags(raw);
  } else if (ext === '.json') {
    try {
      raw = JSON.stringify(JSON.parse(raw), null, 2);
    } catch {
      // keep raw text if invalid JSON
    }
  }

  const lines = raw.split(/\r?\n/);
  const blocks: ParsedBlock[] = [];
  const outline: OutlineItem[] = [];
  const sectionStack: Array<{ level: number; title: string }> = [];
  let detectedTitle: string | null = null;
  let proseBuffer: string[] = [];

  const currentSectionPath = (): string[] => sectionStack.map((s) => s.title);

  const flushProse = (): void => {
    const joined = proseBuffer.join('\n').trim();
    proseBuffer = [];
    if (!joined) return;
    blocks.push({
      kind: 'prose',
      pageStart: 1,
      pageEnd: 1,
      sectionPath: currentSectionPath(),
      text: joined,
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const mdHeading = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (mdHeading) {
      flushProse();
      const level = mdHeading[1].length;
      const title = mdHeading[2].trim();
      while (sectionStack.length > 0 && sectionStack[sectionStack.length - 1].level >= level) {
        sectionStack.pop();
      }
      sectionStack.push({ level, title });
      if (!detectedTitle && level === 1) detectedTitle = title;
      outline.push({ title, level, page: 1 });
      blocks.push({
        kind: 'heading',
        pageStart: 1,
        pageEnd: 1,
        sectionPath: currentSectionPath(),
        headingLevel: level,
        text: title,
      });
      continue;
    }

    // Markdown table detection (header + separator or HTML-extracted pipe table)
    const nextLine = lines[i + 1] ?? '';
    if (line.includes('|') && isMarkdownTableSeparator(nextLine)) {
      flushProse();
      const headers = splitMarkdownRow(line);
      const rows: string[][] = [];
      let j = i + 2;
      while (j < lines.length && lines[j].trim().includes('|') && !isMarkdownTableSeparator(lines[j])) {
        const rowCells = splitMarkdownRow(lines[j]);
        while (rowCells.length < headers.length) rowCells.push('');
        rows.push(rowCells.slice(0, headers.length));
        j++;
      }
      const caption = currentSectionPath().slice(-1)[0] ?? null;
      blocks.push({
        kind: 'table',
        pageStart: 1,
        pageEnd: 1,
        sectionPath: currentSectionPath(),
        table: {
          caption,
          headers,
          rows,
          pageStart: 1,
          pageEnd: 1,
          sectionPath: currentSectionPath(),
        },
      });
      i = j - 1;
      continue;
    }

    // HTML-derived pipe rows without separator row
    if (ext === '.html' && line.trim().startsWith('|') && line.trim().endsWith('|')) {
      flushProse();
      const tableLines: string[] = [];
      let j = i;
      while (j < lines.length && lines[j].trim().startsWith('|') && lines[j].trim().endsWith('|')) {
        tableLines.push(lines[j]);
        j++;
      }
      if (tableLines.length >= 2) {
        const parsedRows = tableLines.map(splitMarkdownRow);
        const colCount = Math.max(...parsedRows.map((r) => r.length));
        const norm = parsedRows.map((r) => {
          const out = r.slice(0, colCount);
          while (out.length < colCount) out.push('');
          return out;
        });
        const caption = currentSectionPath().slice(-1)[0] ?? null;
        blocks.push({
          kind: 'table',
          pageStart: 1,
          pageEnd: 1,
          sectionPath: currentSectionPath(),
          table: {
            caption,
            headers: norm[0],
            rows: norm.slice(1),
            pageStart: 1,
            pageEnd: 1,
            sectionPath: currentSectionPath(),
          },
        });
        i = j - 1;
        continue;
      }
    }

    proseBuffer.push(line);
  }

  flushProse();

  const approxPages = Math.max(1, Math.ceil(raw.length / 3200));
  return {
    blocks,
    outline,
    pageCount: approxPages,
    scannedPages: 0,
    warnings: raw.trim().length === 0 ? [`File "${filename}" appears to be empty.`] : [],
    detectedTitle,
  };
}
