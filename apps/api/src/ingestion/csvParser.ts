import { ParsedDocument } from './types.js';

function detectDelimiter(sample: string, fallback: string): string {
  const firstLine = sample.split(/\r?\n/)[0] ?? '';
  const candidates = [',', '\t', ';', '|'];
  let best = fallback;
  let bestCount = 0;
  for (const delim of candidates) {
    let count = 0;
    let inQuotes = false;
    for (let i = 0; i < firstLine.length; i++) {
      const ch = firstLine[i];
      if (ch === '"') inQuotes = !inQuotes;
      else if (!inQuotes && ch === delim) count++;
    }
    if (count > bestCount) {
      bestCount = count;
      best = delim;
    }
  }
  return best;
}

export function parseCsvRecords(input: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  const text = input.replace(/^\uFEFF/, '');

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field !== '' || row.length > 0) {
    row.push(field.trim());
    if (row.some((c) => c !== '')) rows.push(row);
  }

  return rows;
}

export function parseDelimitedDocument(buffer: Buffer, filename: string, isTsv: boolean): ParsedDocument {
  const raw = buffer.toString('utf8');
  const delimiter = isTsv ? '\t' : detectDelimiter(raw, ',');
  const records = parseCsvRecords(raw, delimiter);

  if (records.length === 0) {
    return {
      blocks: [],
      outline: [],
      pageCount: 1,
      scannedPages: 0,
      warnings: ['The uploaded delimited file contained no data rows.'],
      detectedTitle: filename,
    };
  }

  const colCount = Math.max(...records.map((r) => r.length));
  const normalizeRow = (r: string[]): string[] => {
    const out = r.slice(0, colCount);
    while (out.length < colCount) out.push('');
    return out;
  };

  const headers = normalizeRow(records[0]);
  const dataRows = records.slice(1).map(normalizeRow);
  const caption = filename.replace(/\.[^.]+$/, '');

  return {
    blocks: [
      {
        kind: 'table',
        pageStart: 1,
        pageEnd: 1,
        sectionPath: [caption],
        table: {
          caption,
          headers,
          rows: dataRows,
          pageStart: 1,
          pageEnd: 1,
          sectionPath: [caption],
        },
      },
    ],
    outline: [{ title: caption, level: 1, page: 1 }],
    pageCount: 1,
    scannedPages: 0,
    warnings: dataRows.length === 0 ? ['File contains a header row with no data rows.'] : [],
    detectedTitle: caption,
  };
}
