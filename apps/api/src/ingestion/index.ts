import path from 'node:path';
import { parseDelimitedDocument } from './csvParser.js';
import { parseDocxDocument } from './docxParser.js';
import { parsePdfDocument } from './pdfParser.js';
import { parseTextLikeDocument } from './textParser.js';
import { ParsedDocument } from './types.js';
import { parseXlsxDocument } from './xlsxParser.js';

export async function parseDocumentFile(
  buffer: Buffer,
  filename: string,
): Promise<{ parsed: ParsedDocument; ext: string }> {
  const ext = path.extname(filename).toLowerCase();

  switch (ext) {
    case '.pdf':
      return { parsed: await parsePdfDocument(buffer, filename), ext };
    case '.docx':
      return { parsed: await parseDocxDocument(buffer, filename), ext };
    case '.xlsx':
      return { parsed: await parseXlsxDocument(buffer, filename), ext };
    case '.csv':
      return { parsed: parseDelimitedDocument(buffer, filename, false), ext };
    case '.tsv':
      return { parsed: parseDelimitedDocument(buffer, filename, true), ext };
    case '.md':
    case '.txt':
    case '.html':
    case '.json':
      return { parsed: parseTextLikeDocument(buffer, ext, filename), ext };
    default:
      throw new Error(`Unsupported file type "${ext}". Supported types: PDF, DOCX, XLSX, CSV, TSV, MD, TXT, HTML, JSON.`);
  }
}
