import type { DocumentDossier, TableSummary } from '@docbuddy/shared';
import { BuiltChunk } from './chunker.js';
import { ParsedDocument } from './types.js';

function classifyDocType(title: string, textSample: string, tableCount: number, ext: string): string {
  const combined = `${title}\n${textSample}`.toLowerCase();
  if (ext === '.xlsx' || ext === '.csv' || ext === '.tsv') return 'Spreadsheet / Tabular Data';
  if (/\b(agreement|contract|indemnif|termination|governing law|msa|nda|party|lessor|lessee|warranty)\b/.test(combined)) {
    return 'Contract / Legal Agreement';
  }
  if (/\b(policy|handbook|employee|pto|vacation|leave|compliance|code of conduct|benefits|eligibility)\b/.test(combined)) {
    return 'Policy / Handbook';
  }
  if (/\b(manual|installation|troubleshooting|specification|api|endpoint|configuration|architecture|setup)\b/.test(combined)) {
    return 'Manual / Technical Spec';
  }
  if (/\b(revenue|ebitda|quarter|q[1-4]|balance sheet|forecast|budget|invoice|expense)\b/.test(combined) || tableCount >= 3) {
    return 'Financial / Structured Report';
  }
  return 'General Document';
}

function buildDeterministicSummary(
  title: string,
  docType: string,
  parsed: ParsedDocument,
  chunks: BuiltChunk[],
  tables: TableSummary[],
): string {
  const firstProse = chunks.find((c) => c.chunkType === 'prose')?.content ?? '';
  const leadSentences = firstProse
    .replace(/\s+/g, ' ')
    .match(/[^.!?]+[.!?]/g)
    ?.slice(0, 2)
    .join(' ')
    .trim();

  const parts: string[] = [];
  parts.push(`${title} appears to be a ${docType.toLowerCase()} spanning ${parsed.pageCount} page${parsed.pageCount === 1 ? '' : 's'}.`);
  if (leadSentences && leadSentences.length > 25) {
    parts.push(leadSentences.slice(0, 320));
  }
  if (parsed.outline.length > 0) {
    const topSections = parsed.outline.slice(0, 5).map((o) => o.title);
    parts.push(`Key sections include: ${topSections.join(', ')}.`);
  }
  if (tables.length > 0) {
    const tableDesc = tables
      .slice(0, 3)
      .map((t) => `${t.caption} (${t.headers.slice(0, 4).join(', ')})`)
      .join('; ');
    parts.push(`Contains ${tables.length} structured table${tables.length === 1 ? '' : 's'}: ${tableDesc}.`);
  }
  return parts.join(' ');
}

function buildSuggestedQuestions(
  title: string,
  parsed: ParsedDocument,
  tables: TableSummary[],
  chunks: BuiltChunk[],
): string[] {
  const questions: string[] = [];

  if (tables.length > 0) {
    const t = tables[0];
    const cols = t.headers.filter((h) => h && !/^Column \d+$/i.test(h)).slice(0, 3);
    if (cols.length >= 2) {
      questions.push(
        `What are the key figures in "${t.caption}" (Page ${t.pageStart}) across ${cols.join(' and ')}?`,
      );
    } else {
      questions.push(`Summarize the table "${t.caption}" on Page ${t.pageStart}.`);
    }
  }

  for (const item of parsed.outline.slice(0, 3)) {
    if (item.title.length >= 4 && item.title.length <= 70) {
      questions.push(`What does "${item.title}" (Page ${item.page}) specify?`);
    }
    if (questions.length >= 3) break;
  }

  const allText = chunks.slice(0, 6).map((c) => c.content).join('\n');
  if (/\b(terminat|notice|renewal|expire|deadline|effective date)\b/i.test(allText) && questions.length < 4) {
    questions.push(`What dates, deadlines, or notice periods are stated in ${title}?`);
  }
  if (/\b(\$|usd|eur|fee|price|cost|salary|budget|total)\b/i.test(allText) && questions.length < 4) {
    questions.push(`What financial amounts, fees, or pricing terms appear in ${title}?`);
  }

  if (questions.length < 3) {
    questions.push(`What are the main obligations, rules, or takeaways in ${title}?`);
  }

  return Array.from(new Set(questions)).slice(0, 4);
}

function extractHighlights(chunks: BuiltChunk[]): string[] {
  const sample = chunks.slice(0, 12).map((c) => c.content).join('\n');
  const highlights: string[] = [];

  const moneyMatches = Array.from(new Set(sample.match(/\$[\d,]+(?:\.\d{1,2})?(?:\s*(?:million|billion|M|K|\/mo|\/yr))?/gi) ?? []));
  if (moneyMatches.length > 0) {
    highlights.push(`Monetary values mentioned: ${moneyMatches.slice(0, 5).join(', ')}`);
  }

  const dateMatches = Array.from(
    new Set(
      sample.match(
        /\b(?:\d{4}-\d{2}-\d{2}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+\d{4})\b/gi,
      ) ?? [],
    ),
  );
  if (dateMatches.length > 0) {
    highlights.push(`Dates detected: ${dateMatches.slice(0, 5).join(', ')}`);
  }

  const pctMatches = Array.from(new Set(sample.match(/\b\d+(?:\.\d+)?%/g) ?? []));
  if (pctMatches.length > 0) {
    highlights.push(`Percentages cited: ${pctMatches.slice(0, 5).join(', ')}`);
  }

  return highlights;
}

export function buildDocumentDossier(params: {
  title: string;
  ext: string;
  parsed: ParsedDocument;
  chunks: BuiltChunk[];
}): DocumentDossier {
  const { title, ext, parsed, chunks } = params;

  // Group multi-chunk tables into logical table summaries
  const tableMap = new Map<string, TableSummary>();
  for (const ch of chunks) {
    if (ch.chunkType !== 'table' || !ch.tableHeaders) continue;
    const key = `${ch.tableCaption ?? 'Table'}@${ch.pageStart}@${ch.tableHeaders.join('|')}`;
    const existing = tableMap.get(key);
    const rowsInChunk = ch.rowRange && ch.rowRange[1] >= ch.rowRange[0] && ch.rowRange[0] > 0
      ? ch.rowRange[1] - ch.rowRange[0] + 1
      : 0;
    if (existing) {
      existing.rowCount = Math.max(existing.rowCount, ch.rowRange?.[1] ?? existing.rowCount + rowsInChunk);
      existing.pageEnd = Math.max(existing.pageEnd, ch.pageEnd);
    } else {
      tableMap.set(key, {
        caption: ch.tableCaption || `Table on Page ${ch.pageStart}`,
        headers: ch.tableHeaders,
        rowCount: rowsInChunk,
        pageStart: ch.pageStart,
        pageEnd: ch.pageEnd,
        chunkId: ch.id,
      });
    }
  }
  const tables = Array.from(tableMap.values());

  const fullText = chunks.map((c) => c.content).join('\n');
  const wordCount = fullText.trim() ? fullText.trim().split(/\s+/).length : 0;
  const docType = classifyDocType(title, fullText.slice(0, 4000), tables.length, ext);

  const warnings = [...parsed.warnings];
  if (parsed.scannedPages > 0) {
    warnings.push(
      `${parsed.scannedPages} of ${parsed.pageCount} page(s) contain little or no extractable text and appear to be scanned images (OCR is not enabled in v1).`,
    );
  }

  return {
    docType,
    summary: buildDeterministicSummary(title, docType, parsed, chunks, tables),
    outline: parsed.outline.slice(0, 80),
    tables: tables.slice(0, 60),
    keyHighlights: extractHighlights(chunks),
    suggestedQuestions: buildSuggestedQuestions(title, parsed, tables, chunks),
    warnings,
    stats: {
      pageCount: parsed.pageCount,
      wordCount,
      chunkCount: chunks.length,
      tableCount: tables.length,
      scannedPages: parsed.scannedPages,
      characterCount: fullText.length,
    },
  };
}
