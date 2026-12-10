import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import PDFDocument from 'pdfkit';
import { buildChunks } from '../src/ingestion/chunker.js';
import { buildDocumentDossier } from '../src/ingestion/dossier.js';
import { parseDocumentFile } from '../src/ingestion/index.js';

function createPdfBuffer(buildFn: (doc: PDFKit.PDFDocument) => void): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50, size: 'LETTER' });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    buildFn(doc);
    doc.end();
  });
}

test('parses complex multi-page PDF with bordered empty-cell table, 45-row spanning table, 2-column prose, and scanned warning', async () => {
  const pdfBuf = await createPdfBuffer((doc) => {
    // Page 1: Heading, prose, and a bordered table WITH an empty middle cell
    doc.font('Helvetica-Bold').fontSize(18).text('Master Services Agreement', 50, 55);
    doc.font('Helvetica').fontSize(11).text(
      'This agreement governs enterprise software licensing and uptime service levels between Vendor and Customer.',
      50,
      90,
      { width: 500 },
    );

    doc.font('Helvetica-Bold').fontSize(13).text('1. Service Level Tiers', 50, 145);

    // Draw bordered table with 4 columns at y=180..260
    const colXs = [50, 170, 290, 410, 550];
    const rowYs = [180, 205, 230, 255, 280];
    for (const y of rowYs) {
      doc.moveTo(colXs[0], y).lineTo(colXs[4], y).stroke();
    }
    for (const x of colXs) {
      doc.moveTo(x, rowYs[0]).lineTo(x, rowYs[4]).stroke();
    }

    const writeRow = (y: number, cells: [string, string, string, string], bold = false) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10);
      cells.forEach((txt, idx) => {
        if (txt) doc.text(txt, colXs[idx] + 6, y + 7, { width: colXs[idx + 1] - colXs[idx] - 12 });
      });
    };

    writeRow(rowYs[0], ['Tier', 'Uptime SLA', 'Dedicated Support', 'Monthly Fee'], true);
    writeRow(rowYs[1], ['Starter', '99.5%', '', '$199']); // Empty Dedicated Support cell!
    writeRow(rowYs[2], ['Growth', '99.9%', 'Business Hours', '$799']);
    writeRow(rowYs[3], ['Enterprise', '99.99%', '24/7 Named TAM', '$3,500']);

    // Page 2 & 3: Long 45-row fee schedule spanning page break
    doc.addPage();
    doc.font('Helvetica-Bold').fontSize(14).text('2. SKU Pricing Schedule', 50, 55);

    const renderSkuHeader = (y: number) => {
      doc.font('Helvetica-Bold').fontSize(10);
      doc.text('SKU Code', 55, y);
      doc.text('Module Name', 165, y);
      doc.text('Annual Price', 415, y);
    };

    let y = 90;
    renderSkuHeader(y);
    y += 22;

    for (let i = 1; i <= 45; i++) {
      if (y > 710) {
        doc.addPage();
        y = 60;
        renderSkuHeader(y);
        y += 22;
      }
      doc.font('Helvetica').fontSize(10);
      doc.text(`SKU-${String(i).padStart(3, '0')}`, 55, y);
      doc.text(`Analytics Module ${i}`, 165, y);
      doc.text(`$${i * 100}`, 415, y);
      y += 20;
    }

    // Page 4: Two-column prose layout (must read left column before right column)
    doc.addPage();
    doc.font('Helvetica-Bold').fontSize(14).text('3. General Provisions', 50, 55);
    const leftLines = [
      'Left column clause one explains confidentiality obligations.',
      'Left column clause two covers intellectual property rights.',
      'Left column clause three states thirty days written notice.',
      'Left column clause four restricts unauthorized sublicensing.',
      'Left column clause five details audit rights annually.',
      'Left column clause six specifies Delaware governing law.',
    ];
    const rightLines = [
      'Right column clause alpha describes force majeure events.',
      'Right column clause beta addresses assignment consent.',
      'Right column clause gamma establishes severability rules.',
      'Right column clause delta confirms entire agreement scope.',
      'Right column clause epsilon sets notice email addresses.',
      'Right column clause zeta defines survival after termination.',
    ];
    doc.font('Helvetica').fontSize(10);
    for (let i = 0; i < leftLines.length; i++) {
      const ly = 95 + i * 24;
      doc.text(leftLines[i], 50, ly, { width: 220 });
      doc.text(rightLines[i], 320, ly, { width: 230 });
    }

    // Page 5: Blank / scanned-like page with zero text
    doc.addPage();
    doc.rect(80, 100, 400, 300).stroke();
  });

  const { parsed, ext } = await parseDocumentFile(pdfBuf, 'Vendor_MSA.pdf');
  assert.equal(ext, '.pdf');
  assert.equal(parsed.pageCount, 5);
  assert.equal(parsed.scannedPages, 1);

  const chunks = buildChunks(parsed, 'Vendor_MSA.pdf');
  const tableChunks = chunks.filter((c) => c.chunkType === 'table');
  assert.ok(tableChunks.length >= 2, 'Expected bordered table and multi-page SKU table chunks');

  // Verify empty cell preservation in Starter row
  const slaChunk = tableChunks.find((c) => c.content.includes('Starter') && c.content.includes('$199'));
  assert.ok(slaChunk, 'SLA table chunk should exist');
  assert.match(slaChunk.content, /\|\s*Starter\s*\|\s*99\.5%\s*\|\s*\|\s*\$199\s*\|/);

  // Verify 45-row spanning table repeats headers on every split chunk and preserves row 45
  const skuChunks = tableChunks.filter((c) => c.content.includes('SKU Code'));
  assert.ok(skuChunks.length >= 1);
  for (const sc of skuChunks) {
    assert.ok(sc.content.includes('| SKU Code | Module Name | Annual Price |'));
  }
  assert.ok(skuChunks.some((sc) => sc.content.includes('SKU-045') && sc.content.includes('$4500')));

  // Verify 2-column prose kept left column together before right column
  const prose3 = chunks.find((c) => c.content.includes('Left column clause one'));
  assert.ok(prose3, 'Two-column prose chunk should exist');
  const idxLeft6 = prose3.content.indexOf('Left column clause six');
  const idxRight1 = prose3.content.indexOf('Right column clause alpha');
  assert.ok(idxLeft6 !== -1 && idxRight1 !== -1 && idxLeft6 < idxRight1);

  // Verify dossier surfaces scanned page warning, tables, outline, and starter questions
  const dossier = buildDocumentDossier({ title: 'Vendor_MSA.pdf', ext, parsed, chunks });
  assert.equal(dossier.docType, 'Contract / Legal Agreement');
  assert.ok(dossier.tables.length >= 2);
  assert.ok(dossier.warnings.some((w) => w.includes('scanned images')));
  assert.ok(dossier.suggestedQuestions.length >= 2);
});

test('suppresses repetitive running headers and footers on long PDFs', async () => {
  const pdfBuf = await createPdfBuffer((doc) => {
    for (let p = 1; p <= 5; p++) {
      if (p > 1) doc.addPage();
      doc.font('Helvetica').fontSize(9).text(`ACME CONFIDENTIAL HEADER - Page ${p} of 5`, 50, 30);
      doc.font('Helvetica').fontSize(11).text(
        `Unique body paragraph on page ${p} describing policy requirement number ${p * 100}.`,
        50,
        120,
      );
      doc.font('Helvetica').fontSize(9).text(`Copyright 2026 Acme Corp - Page ${p}`, 50, 745);
    }
  });

  const { parsed } = await parseDocumentFile(pdfBuf, 'Long_Policy.pdf');
  const chunks = buildChunks(parsed, 'Long_Policy.pdf');
  const joined = chunks.map((c) => c.content).join('\n');
  assert.equal(joined.includes('ACME CONFIDENTIAL HEADER'), false);
  assert.equal(joined.includes('Copyright 2026 Acme Corp'), false);
  assert.ok(joined.includes('policy requirement number 300'));
});

test('parses DOCX headings and tables, XLSX worksheets, and RFC-4180 CSV cleanly', async () => {
  // 1. Build real minimal DOCX
  const docxZip = new JSZip();
  docxZip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>
        <w:p>
          <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
          <w:r><w:t>Benefits Guide</w:t></w:r>
        </w:p>
        <w:p><w:r><w:t>All full-time staff qualify for health coverage on day one.</w:t></w:r></w:p>
        <w:tbl>
          <w:tr>
            <w:tc><w:p><w:r><w:t>Plan</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>Deductible</w:t></w:r></w:p></w:tc>
          </w:tr>
          <w:tr>
            <w:tc><w:p><w:r><w:t>Gold PPO</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>$500</w:t></w:r></w:p></w:tc>
          </w:tr>
        </w:tbl>
      </w:body>
    </w:document>`,
  );
  const docxBuf = await docxZip.generateAsync({ type: 'nodebuffer' });
  const docxParsed = await parseDocumentFile(docxBuf, 'Benefits.docx');
  const docxChunks = buildChunks(docxParsed.parsed, 'Benefits.docx');
  assert.ok(docxParsed.parsed.outline.some((o) => o.title === 'Benefits Guide'));
  assert.ok(docxChunks.some((c) => c.chunkType === 'table' && c.content.includes('| Gold PPO | $500 |')));

  // 2. Build real minimal XLSX
  const xlsxZip = new JSZip();
  xlsxZip.file(
    'xl/sharedStrings.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
    <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <si><t>Region</t></si>
      <si><t>Revenue</t></si>
      <si><t>North America</t></si>
    </sst>`,
  );
  xlsxZip.file(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
    <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <sheets><sheet name="Q4 Sales" sheetId="1"/></sheets>
    </workbook>`,
  );
  xlsxZip.file(
    'xl/worksheets/sheet1.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
    <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <sheetData>
        <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
        <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>125000</v></c></row>
      </sheetData>
    </worksheet>`,
  );
  const xlsxBuf = await xlsxZip.generateAsync({ type: 'nodebuffer' });
  const xlsxParsed = await parseDocumentFile(xlsxBuf, 'Sales.xlsx');
  const xlsxChunks = buildChunks(xlsxParsed.parsed, 'Sales.xlsx');
  assert.ok(xlsxChunks.some((c) => c.chunkType === 'table' && c.content.includes('| North America | 125000 |')));

  // 3. CSV with quoted commas
  const csvBuf = Buffer.from('Vendor,Notes,Amount\n"Acme, Inc.","Net 30, wire",4500\n', 'utf8');
  const csvParsed = await parseDocumentFile(csvBuf, 'Invoices.csv');
  const csvChunks = buildChunks(csvParsed.parsed, 'Invoices.csv');
  assert.ok(csvChunks.some((c) => c.content.includes('Acme, Inc.') && c.content.includes('4500')));
});
