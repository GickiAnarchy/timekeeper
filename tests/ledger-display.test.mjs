import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { signedLedgerAmount, sumLedgerHours, ledgerFinancialTotals, sortLedgerEntriesChronologically, ledgerRunningBalances } from '../scripts/domain.mjs';

// Browser controller code is DOM-bound, so tests extract stable helper sections from source markers.
const ledgerSource = readFileSync(new URL('../scripts/ledger.js', import.meta.url), 'utf8');
const labelSection = ledgerSource.match(/\/\/ LEDGER DISPLAY LABEL HELPER\n([\s\S]*?)\n\/\/ END LEDGER DISPLAY LABEL HELPER/);
assert.ok(labelSection, 'display label helper should stay in ledger.js');
const ledgerItemLabel = new Function(`${labelSection[1]}\nreturn ledgerItemLabel;`)();
const csvSection = ledgerSource.match(/\/\/ LEDGER CSV EXPORT HELPER\n([\s\S]*?)\n\/\/ END LEDGER CSV EXPORT HELPER/);
assert.ok(csvSection, 'CSV export helper should stay in ledger.js');
const { formatLedgerCsv, createLedgerCsvBlob, createLedgerWorkbookBlob } = new Function('signedLedgerAmount', 'ledgerFinancialTotals', 'sortLedgerEntriesChronologically', 'ledgerRunningBalances', `${csvSection[1]}\nreturn { formatLedgerCsv, createLedgerCsvBlob, createLedgerWorkbookBlob };`)(signedLedgerAmount, ledgerFinancialTotals, sortLedgerEntriesChronologically, ledgerRunningBalances);
const printSection = ledgerSource.match(/\/\/ LEDGER PRINT STATEMENT HELPER\n([\s\S]*?)\n\/\/ END LEDGER PRINT STATEMENT HELPER/);
assert.ok(printSection, 'print statement helper should stay in ledger.js');
const { createLedgerPrintDocument, saveLedgerPdfWithAppMint } = new Function('signedLedgerAmount', 'ledgerFinancialTotals', 'sortLedgerEntriesChronologically', 'ledgerRunningBalances', `${printSection[1]}\nreturn { createLedgerPrintDocument, saveLedgerPdfWithAppMint };`)(signedLedgerAmount, ledgerFinancialTotals, sortLedgerEntriesChronologically, ledgerRunningBalances);
const archiveSource = readFileSync(new URL('../scripts/ledger-archive.js', import.meta.url), 'utf8');
const archiveDataSection = archiveSource.match(/\/\/ ARCHIVE DOWNLOAD DATA HELPER\n([\s\S]*?)\n\/\/ END ARCHIVE DOWNLOAD DATA HELPER/);
assert.ok(archiveDataSection, 'archive download data helper should stay in ledger-archive.js');
const buildArchiveExportData = new Function('ledgerItemLabel', 'sumLedgerHours', `${archiveDataSection[1]}\nreturn buildArchiveExportData;`)(ledgerItemLabel, sumLedgerHours);


// Test-side CRC validation checks ZIP integrity without importing browser-page code.
function crc32ForTest(bytes) {
  let crc = 0xFFFFFFFF;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xEDB88320 : 0);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

// Parse the uncompressed XLSX ZIP and verify local/central metadata before returning OOXML files.
function readStoredZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const files = new Map();
  const localCrcs = new Map();
  let offset = 0;
  while (offset + 4 <= bytes.length && view.getUint32(offset, true) === 0x04034B50) {
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const compressedSize = view.getUint32(offset + 18, true);
    const localCrc = view.getUint32(offset + 14, true);
    const name = decoder.decode(bytes.slice(offset + 30, offset + 30 + nameLength));
    const dataStart = offset + 30 + nameLength + extraLength;
    const data = bytes.slice(dataStart, dataStart + compressedSize);
    assert.equal(localCrc, crc32ForTest(data), `local CRC should match ${name}`);
    assert.equal(view.getUint16(offset + 12, true), 0x21, `local DOS date should be 1980-01-01 for ${name}`);
    localCrcs.set(name, localCrc);
    files.set(name, data);
    offset = dataStart + compressedSize;
  }
  assert.equal(view.getUint32(offset, true), 0x02014B50, 'ZIP should have a central directory');
  for (let central = offset; central + 46 <= bytes.length && view.getUint32(central, true) === 0x02014B50;) {
    const nameLength = view.getUint16(central + 28, true);
    const name = decoder.decode(bytes.slice(central + 46, central + 46 + nameLength));
    const data = files.get(name);
    assert.ok(data, `central directory should reference ${name}`);
    const centralCrc = view.getUint32(central + 16, true);
    assert.equal(crc32ForTest(data), centralCrc, `CRC should match ${name}`);
    assert.equal(view.getUint16(central + 14, true), 0x21, `central DOS date should be 1980-01-01 for ${name}`);
    assert.equal(view.getUint32(central + 16, true), localCrcs.get(name), `local and central CRC should match ${name}`);
    central += 46 + nameLength + view.getUint16(central + 30, true) + view.getUint16(central + 32, true);
  }
  return files;
}

test('shift-linked ledger items use the customer identity instead of repeating the full note', () => {
  assert.equal(ledgerItemLabel({
    sourceShiftId: 'shift-1',
    notes: 'Shift · Oak Street — Front lawn'
  }), 'Shift · Oak Street');
});

test('shift-linked ledger items use the customer name from the source shift', () => {
  assert.equal(ledgerItemLabel({ sourceShiftId: 'shift-2' }, [{
    id: 'shift-2',
    customer: { name: 'Maple House' },
    note: 'Fence repair'
  }]), 'Shift · Maple House');
});

test('manual item labels distinguish entry types without repeating the Notes field', () => {
  assert.equal(ledgerItemLabel({ type: 'advance', notes: 'Fuel reimbursement' }), 'Cash advance');
  assert.equal(ledgerItemLabel({ type: 'normal', notes: 'Weekly wages' }), 'Hourly pay');
  assert.equal(ledgerItemLabel({ type: 'normal' }), 'Hourly pay');
  assert.equal(ledgerItemLabel({ type: 'advance' }), 'Cash advance');
  assert.equal(ledgerItemLabel({ type: 'general' }), 'Other credit');
  assert.equal(ledgerItemLabel({ type: 'unexpected' }), 'Ledger adjustment');
});

test('linked shift without available detail is still identified as a completed shift', () => {
  assert.equal(ledgerItemLabel({ sourceShiftId: 'missing-shift' }), 'Completed shift');
});

test('ledger CSV includes spreadsheet columns, readable entries, signed advances, and totals', () => {
  const csv = formatLedgerCsv({
    owner: 'Alex Example',
    total: 125.5,
    totalHours: 8.25,
    entries: [
      { itemLabel: 'Hourly pay', date: '2026-11-02', type: 'normal', hours: 8.25, amount: 155.5, notes: 'Weekly wages' },
      { itemLabel: 'Cash advance', date: '2026-11-03', type: 'advance', hours: 0, amount: 25, notes: 'Fuel, "reimbursement"' },
      { itemLabel: 'Ledger adjustment', date: '2026-11-04', type: 'adjustment', hours: 0, amount: 5, notes: 'Correction' }
    ]
  });
  assert.ok(csv.startsWith('\uFEFF"Employee","Date","Item","Type","Hours","Amount ($)","Balance after entry ($)","Notes"\r\n'));
  assert.match(csv, /"Alex Example","2026-11-03","Cash advance","Advance","0\.00","-25\.00","130\.50","Fuel, ""reimbursement"""\r\n/);
  assert.match(csv, /"","","Total money \(before deductions\)","","","155\.50","",""\r\n/);
  assert.match(csv, /"","","Total advances \(deductions\)","","","-25\.00","",""\r\n/);
  assert.match(csv, /"","","Total adjustments \(deductions\)","","","-5\.00","",""\r\n/);
  assert.match(csv, /"","","Total after all deductions \(balance\)","","","125\.50","",""\r\n/);
  assert.match(csv, /"","","Total hours","","8\.25","","",""\r\n/);
});

test('ledger CSV and XLSX export adjustments as negative amounts', async () => {
  const data = {
    owner: 'Alex Example', total: -12.5, totalHours: 4,
    entries: [{ itemLabel: 'Ledger adjustment', date: '2026-11-05', type: 'adjustment', hours: 0, amount: 12.5, notes: 'Correction' }]
  };
  const csv = formatLedgerCsv(data);
  assert.match(csv, /"Alex Example","2026-11-05","Ledger adjustment","Adjustment","0\.00","-12\.50","-12\.50","Correction"/);
  assert.match(csv, /"","","Total money \(before deductions\)","","","0\.00","",""/);
  assert.match(csv, /"","","Total advances \(deductions\)","","","0\.00","",""/);
  assert.match(csv, /"","","Total adjustments \(deductions\)","","","-12\.50","",""/);
  assert.match(csv, /"","","Total after all deductions \(balance\)","","","-12\.50","",""/);

  const files = readStoredZip(new Uint8Array(await createLedgerWorkbookBlob(data).arrayBuffer()));
  const sheet = new TextDecoder().decode(files.get('xl/worksheets/sheet1.xml'));
  assert.match(sheet, /<c r="F2" s="1"><v>-12\.50<\/v><\/c>/);
  assert.match(sheet, /<c r="G2" s="1"><v>-12\.50<\/v><\/c>/);
  assert.match(sheet, /<c r="F3" s="1"><v>0\.00<\/v><\/c>/);
  assert.match(sheet, /<c r="F4" s="1"><v>0\.00<\/v><\/c>/);
  assert.match(sheet, /<c r="F5" s="1"><v>-12\.50<\/v><\/c>/);
  assert.match(sheet, /<c r="F6" s="1"><v>-12\.50<\/v><\/c>/);
});

test('CSV, XLSX, and PDF exports order entries oldest to newest with same-day adjustments last and running balances', async () => {
  const entries = [
    { itemLabel: 'Same-day adjustment', date: '2026-11-03', type: 'adjustment', amount: 2 },
    { itemLabel: 'Latest pay', date: '2026-11-05', type: 'normal', amount: 1 },
    { itemLabel: 'Same-day advance', date: '2026-11-03', type: 'advance', amount: 1 },
    { itemLabel: 'First pay', date: '2026-11-01', type: 'normal', amount: 10 },
    { itemLabel: 'Same-day pay', date: '2026-11-03', type: 'normal', amount: 3 }
  ];
  const data = { owner: 'Alex Example', entries, total: 11, totalHours: 0 };
  const expectedLabels = ['First pay', 'Same-day advance', 'Same-day pay', 'Same-day adjustment', 'Latest pay'];
  const originalOrder = entries.map(entry => entry.itemLabel);

  const csv = formatLedgerCsv(data);
  const csvPositions = expectedLabels.map(label => csv.indexOf(`"${label}"`));
  assert.ok(csvPositions.every(position => position >= 0));
  assert.deepEqual(csvPositions, [...csvPositions].sort((left, right) => left - right));
  assert.match(csv, /"Alex Example","2026-11-01","First pay","Normal pay","0\.00","10\.00","10\.00",""/);
  assert.match(csv, /"Alex Example","2026-11-03","Same-day advance","Advance","0\.00","-1\.00","9\.00",""/);
  assert.match(csv, /"Alex Example","2026-11-03","Same-day pay","Normal pay","0\.00","3\.00","12\.00",""/);
  assert.match(csv, /"Alex Example","2026-11-03","Same-day adjustment","Adjustment","0\.00","-2\.00","10\.00",""/);
  assert.match(csv, /"Alex Example","2026-11-05","Latest pay","Normal pay","0\.00","1\.00","11\.00",""/);

  const files = readStoredZip(new Uint8Array(await createLedgerWorkbookBlob(data).arrayBuffer()));
  const sheet = new TextDecoder().decode(files.get('xl/worksheets/sheet1.xml'));
  for (const [row, balance] of [[2, '10.00'], [3, '9.00'], [4, '12.00'], [5, '10.00'], [6, '11.00']]) {
    assert.match(sheet, new RegExp(`<c r="G${row}" s="1"><v>${balance.replace('.', '\\.')}<\\/v><\\/c>`));
  }

  const pdf = createLedgerPrintDocument(data, { autoPrint: false });
  const pdfPositions = expectedLabels.map(label => pdf.indexOf(label));
  assert.ok(pdfPositions.every(position => position >= 0));
  assert.deepEqual(pdfPositions, [...pdfPositions].sort((left, right) => left - right));
  assert.match(pdf, /Balance after entry/);
  assert.match(pdf, /class="numeric[^"]*">\$9\.00<\/td>/);
  assert.deepEqual(entries.map(entry => entry.itemLabel), originalOrder, 'export sorting must not mutate the source entries');
});

test('archive exports keep employee and archive context and order saved rows chronologically', async () => {
  const archives = [
    { id: 'archive-morgan', employeeName: 'Morgan Example', archivedAt: '2026-12-01T09:00:00.000Z', balanceCents: 0, status: 'pending' },
    { id: 'archive-alex', employeeName: 'Alex Example', archivedAt: '2026-11-30T09:00:00.000Z', balanceCents: 0, status: 'archived' }
  ];
  const archiveRows = [
    { id: 'morgan-entry', archiveId: 'archive-morgan', employeeId: 'morgan', index: 1, date: '2026-11-28', type: 'advance', hours: 0, amount: 5, notes: 'Cash advance' },
    { id: 'alex-adjustment', archiveId: 'archive-alex', employeeId: 'alex', index: 2, date: '2026-11-30', type: 'adjustment', hours: 0, amount: 2, notes: 'Correction' },
    { id: 'alex-normal', archiveId: 'archive-alex', employeeId: 'alex', index: 1, date: '2026-11-29', type: 'normal', hours: 2, amount: 20, notes: 'Shift pay' }
  ];
  const data = buildArchiveExportData(archives, archiveRows, ledgerItemLabel, sumLedgerHours);

  assert.equal(data.archiveHistory, true);
  assert.equal(data.archiveCount, 2);
  assert.equal(data.owner, 'Entire ledger archive history');
  assert.equal(data.totalHours, 2);
  assert.equal(data.total, 0);
  assert.equal(data.includeArchiveTotals, false);
  assert.deepEqual(data.archiveSummaries, []);
  assert.deepEqual(data.entries.map(entry => entry.employeeName), ['Morgan Example', 'Alex Example', 'Alex Example']);
  assert.deepEqual(data.entries.map(entry => entry.date), ['2026-11-28', '2026-11-29', '2026-11-30']);
  assert.equal(data.entries[0].archiveDate, '2026-12-01T09:00:00.000Z');
  assert.equal(data.entries[0].archiveStatus, 'Pending');
  assert.equal(data.entries[1].archiveStatus, 'Archived');

  const singleArchive = buildArchiveExportData([archives[1]], archiveRows, ledgerItemLabel, sumLedgerHours);
  assert.equal(singleArchive.owner, 'Alex Example ledger archive');
  assert.equal(singleArchive.archiveCount, 1);
  assert.equal(singleArchive.entries.length, 2);
});

test('archive CSV, XLSX, and PDF include employee, archive-close date, and status', async () => {
  const archives = [
    { id: 'archive-one', employeeName: 'Alex Example', archivedAt: '2026-11-30T09:00:00.000Z', balanceCents: 0, status: 'archived' }
  ];
  const rows = [
    { id: 'normal', archiveId: 'archive-one', employeeId: 'alex', index: 1, date: '2026-11-29', type: 'normal', hours: 2, amount: 20, notes: 'Shift pay' },
    { id: 'adjustment', archiveId: 'archive-one', employeeId: 'alex', index: 2, date: '2026-11-30', type: 'adjustment', hours: 0, amount: 2, notes: 'Correction' }
  ];
  const data = buildArchiveExportData(archives, rows, ledgerItemLabel, sumLedgerHours);
  const csv = formatLedgerCsv(data);
  assert.ok(csv.startsWith('\uFEFF"Employee","Archive closed","Date","Item","Type","Hours","Amount ($)","Balance after entry ($)","Notes","Archive status"\r\n'));
  assert.match(csv, /"Alex Example","2026-11-30T09:00:00\.000Z","2026-11-29","Hourly pay","Normal pay","2\.00","20\.00","20\.00","Shift pay","Archived"/);
  assert.match(csv, /"Alex Example","2026-11-30T09:00:00\.000Z","2026-11-30","Ledger adjustment","Adjustment","0\.00","-2\.00","18\.00","Correction","Archived"/);
  assert.match(csv, /"","","","Total money \(before deductions\)","","","20\.00","","",""\r\n/);
  assert.match(csv, /"","","","Total advances \(deductions\)","","","0\.00","","",""\r\n/);
  assert.match(csv, /"","","","Total adjustments \(deductions\)","","","-2\.00","","",""\r\n/);
  assert.match(csv, /"","","","Total after all deductions","","","18\.00","","",""\r\n/);

  const files = readStoredZip(new Uint8Array(await createLedgerWorkbookBlob(data).arrayBuffer()));
  const workbook = new TextDecoder().decode(files.get('xl/workbook.xml'));
  const sheet = new TextDecoder().decode(files.get('xl/worksheets/sheet1.xml'));
  assert.match(workbook, /Archived History/);
  assert.match(sheet, /Alex Example/);
  assert.match(sheet, /2026-11-30T09:00:00\.000Z/);
  assert.match(sheet, /Archived/);
  assert.match(sheet, /<c r="G2" s="1"><v>20\.00<\/v><\/c>/);
  assert.match(sheet, /<c r="H2" s="1"><v>20\.00<\/v><\/c>/);
  assert.match(sheet, /<c r="G3" s="1"><v>-2\.00<\/v><\/c>/);
  assert.match(sheet, /<c r="H3" s="1"><v>18\.00<\/v><\/c>/);
  assert.match(sheet, /<c r="G4" s="1"><v>20\.00<\/v><\/c>/);
  assert.match(sheet, /<c r="G5" s="1"><v>0\.00<\/v><\/c>/);
  assert.match(sheet, /<c r="G6" s="1"><v>-2\.00<\/v><\/c>/);
  assert.match(sheet, /<c r="G7" s="1"><v>18\.00<\/v><\/c>/);

  const pdf = createLedgerPrintDocument(data, { autoPrint: false });
  assert.match(pdf, /Archived Ledger History/);
  assert.match(pdf, /Archive closed/);
  assert.match(pdf, /Alex Example/);
  assert.match(pdf, /Nov 30, 2026/);
  assert.match(pdf, /Archive status|Status/);
  assert.match(pdf, /Total money \(before deductions\)[\s\S]*?\$20\.00/);
  assert.match(pdf, /Total advances \(deductions\)[\s\S]*?\$0\.00/);
  assert.match(pdf, /Total adjustments \(deductions\)[\s\S]*?−\$2\.00/);
  assert.match(pdf, /Total after all deductions[\s\S]*?\$18\.00/);
  assert.match(pdf, /letter landscape/);
});

test('full-history exports show each archive subtotal and the overall totals', async () => {
  const archives = [
    { id: 'archive-morgan', employeeName: 'Morgan Example', archivedAt: '2026-12-01T09:00:00.000Z', balanceCents: -300, status: 'pending' },
    { id: 'archive-alex', employeeName: 'Alex Example', archivedAt: '2026-11-30T09:00:00.000Z', balanceCents: 1600, status: 'archived' }
  ];
  const archiveRows = [
    { id: 'morgan-entry', archiveId: 'archive-morgan', employeeId: 'morgan', index: 1, date: '2026-11-28', type: 'advance', hours: 0, amount: 5, notes: 'Cash advance' },
    { id: 'alex-adjustment', archiveId: 'archive-alex', employeeId: 'alex', index: 2, date: '2026-11-30', type: 'adjustment', hours: 0, amount: 2, notes: 'Correction' },
    { id: 'alex-normal', archiveId: 'archive-alex', employeeId: 'alex', index: 1, date: '2026-11-29', type: 'normal', hours: 2, amount: 20, notes: 'Shift pay' }
  ];
  const data = buildArchiveExportData(archives, archiveRows, ledgerItemLabel, sumLedgerHours, { includeArchiveTotals: true });
  assert.equal(data.owner, 'Entire ledger archive history');
  assert.equal(data.includeArchiveTotals, true);
  assert.equal(data.total, 13);
  assert.deepEqual(data.archiveSummaries.map(archive => archive.employeeName), ['Alex Example', 'Morgan Example']);
  assert.deepEqual(data.archiveSummaries.map(archive => archive.entries.length), [2, 1]);

  const csv = formatLedgerCsv(data);
  assert.match(csv, /"Alex Example","2026-11-30T09:00:00\.000Z","","Archive totals"/);
  assert.match(csv, /"Morgan Example","2026-12-01T09:00:00\.000Z","","Archive totals"/);
  assert.match(csv, /"","","","Total advances \(deductions\)","","","-5\.00","",""/);
  assert.match(csv, /"","","","Total adjustments \(deductions\)","","","-2\.00","",""/);
  assert.match(csv, /"","","","Overall total money \(before deductions\)","","","20\.00","",""/);
  assert.match(csv, /"","","","Overall total advances \(deductions\)","","","-5\.00","",""/);
  assert.match(csv, /"","","","Overall total adjustments \(deductions\)","","","-2\.00","",""/);
  assert.match(csv, /"","","","Overall total after all deductions","","","13\.00","",""/);
  assert.match(csv, /"","","","Overall archive closing balance","","","13\.00","",""/);

  const files = readStoredZip(new Uint8Array(await createLedgerWorkbookBlob(data).arrayBuffer()));
  const sheet = new TextDecoder().decode(files.get('xl/worksheets/sheet1.xml'));
  assert.match(sheet, /<c r="G8" s="1"><v>-2\.00<\/v><\/c>/);
  assert.match(sheet, /<c r="G13" s="1"><v>-5\.00<\/v><\/c>/);
  assert.match(sheet, /<c r="G14" s="1"><v>0\.00<\/v><\/c>/);
  assert.match(sheet, /<c r="G19" s="1"><v>-5\.00<\/v><\/c>/);
  assert.match(sheet, /<c r="G20" s="1"><v>-2\.00<\/v><\/c>/);
  assert.match(sheet, /<c r="G21" s="1"><v>13\.00<\/v><\/c>/);

  const pdf = createLedgerPrintDocument(data, { autoPrint: false });
  const summaryHeading = pdf.indexOf('<h2>Totals by archived ledger</h2>');
  const alexSummary = pdf.indexOf('<h3>Alex Example</h3>');
  const morganSummary = pdf.indexOf('<h3>Morgan Example</h3>');
  const entryTable = pdf.indexOf('<h2>Archived entries</h2>');
  assert.ok(summaryHeading >= 0 && summaryHeading < alexSummary && alexSummary < morganSummary && morganSummary < entryTable);
  assert.match(pdf, /Total advances \(deductions\)<\/dt><dd>−\$5\.00<\/dd>/);
  assert.match(pdf, /Total adjustments \(deductions\)<\/dt><dd>−\$2\.00<\/dd>/);
  assert.match(pdf, /Overall total advances \(deductions\)[\s\S]*?−\$5\.00/);
  assert.match(pdf, /Overall total adjustments \(deductions\)[\s\S]*?−\$2\.00/);
  assert.match(pdf, /Overall total after all deductions[\s\S]*?\$13\.00/);
});

test('PDF statement is polished, repeats headers, numbers pages where supported, and escapes saved text', () => {
  const html = createLedgerPrintDocument({
    owner: 'Alex <Example>', total: -12.5, totalHours: 4,
    statementDate: new Date('2026-12-20T12:00:00Z'),
    entries: [{ itemLabel: 'Ledger adjustment', date: '2026-11-05', type: 'adjustment', hours: 0, amount: 12.5, notes: '<script>alert(1)</script>' }]
  });
  const appMintHtml = createLedgerPrintDocument({ owner: 'Alex Example' }, { autoPrint: false });
  assert.match(html, /Ledger Statement/);
  assert.match(html, /Alex &lt;Example&gt;/);
  assert.match(html, /Total money \(before deductions\)[\s\S]*?\$0\.00/);
  assert.match(html, /Total advances \(deductions\)[\s\S]*?\$0\.00/);
  assert.match(html, /Total adjustments \(deductions\)[\s\S]*?−\$12\.50/);
  assert.match(html, /Total after all deductions[\s\S]*?−\$12\.50/);
  assert.match(html, /Total hours[\s\S]*?4\.00/);
  assert.match(html, /Statement date/);
  assert.match(html, /type-adjustment/);
  assert.match(html, /amount-negative/);
  assert.match(html, /−\$12\.50/);
  assert.match(html, /thead \{ display: table-header-group; \}/);
  assert.match(html, /counter\(page\)[\s\S]*counter\(pages\)/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /window\.print\(\)/, 'browser preview should still auto-open the print dialog');
  assert.doesNotMatch(appMintHtml, /window\.print\(\)/, 'AppMint PDF rendering must not trigger a second print dialog');
});

// Regression coverage for PDF ordering: source order is preserved while dates and same-day adjustments are sorted.
test('PDF statement sorts oldest to newest and moves same-day adjustments after other entries', () => {
  // Deliberately scramble dates and put an adjustment before regular entries on the same day.
  const entries = [
    { itemLabel: 'Adjustment B', date: '2026-11-03', type: 'adjustment', amount: 2 },
    { itemLabel: 'Newest entry', date: '2026-11-05', type: 'normal', amount: 1 },
    { itemLabel: 'Advance same day', date: '2026-11-03', type: 'advance', amount: 1 },
    { itemLabel: 'Oldest entry', date: '2026-11-01', type: 'normal', amount: 1 },
    { itemLabel: 'Adjustment A', date: '2026-11-03', type: 'adjustment', amount: 2 },
    { itemLabel: 'Normal same day', date: '2026-11-03', type: 'normal', amount: 1 },
    { itemLabel: 'Undated entry', date: '', type: 'normal', amount: 1 }
  ];
  const originalOrder = entries.map(entry => entry.itemLabel);
  const html = createLedgerPrintDocument({ owner: 'Alex Example', entries });
  const labelsInExpectedOrder = [
    'Oldest entry', 'Advance same day', 'Normal same day',
    'Adjustment B', 'Adjustment A', 'Newest entry', 'Undated entry'
  ];
  const positions = labelsInExpectedOrder.map(label => html.indexOf(label));

  assert.ok(positions.every(position => position >= 0), 'every test entry should appear in the PDF table');
  assert.deepEqual(positions, [...positions].sort((left, right) => left - right));
  assert.deepEqual(entries.map(entry => entry.itemLabel), originalOrder, 'PDF sorting must not mutate the source ledger');
});

test('AppMint PDF helper saves a print-safe statement to Downloads with the supplied filename', async () => {
  let request;
  const appMint = { pdf: { fromHtml: async (html, options) => {
    request = { html, options };
    return { ok: true, fileName: `${options.fileName}.pdf` };
  } } };
  const result = await saveLedgerPdfWithAppMint({ owner: 'Alex Example', entries: [] }, 'ledger-alex-example', appMint);

  assert.equal(result.ok, true);
  assert.equal(request.options.fileName, 'ledger-alex-example');
  assert.equal(request.options.pageSize, 'Letter');
  assert.equal(request.options.save, 'downloads');
  assert.match(request.html, /Ledger Statement/);
  assert.doesNotMatch(request.html, /window\.print\(\)/);
  await saveLedgerPdfWithAppMint({ owner: 'Entire ledger archive history', archiveHistory: true, entries: [] }, 'ledger-history', appMint);
  assert.equal(request.options.landscape, true, 'archive PDFs use landscape pages for the wider history table');
  assert.match(request.html, /Archive closed/);
});

test('ledger CSV includes a zeroed summary when there are no unassigned legacy entries', () => {
  const csv = formatLedgerCsv({
    owner: 'Legacy entries without an employee assignment',
    total: 0,
    totalHours: 0,
    entries: []
  });
  assert.match(csv, /"","","Total money \(before deductions\)","","","0\.00","",""\r\n/);
  assert.match(csv, /"","","Total advances \(deductions\)","","","0\.00","",""\r\n/);
  assert.match(csv, /"","","Total adjustments \(deductions\)","","","0\.00","",""\r\n/);
  assert.match(csv, /"","","Total after all deductions \(balance\)","","","0\.00","",""\r\n/);
  assert.match(csv, /"","","Total hours","","0\.00","","",""\r\n/);
});

test('CSV export escapes quotes, commas, newlines, and spreadsheet formulas in text cells', () => {
  const csv = formatLedgerCsv({
    owner: '=2+2',
    total: 0,
    totalHours: 0,
    entries: [{
      itemLabel: 'Repair, "front"',
      date: '2026-11-04',
      type: 'general',
      amount: 12,
      hours: 0,
      notes: '=HYPERLINK("https://example.test")\nsecond line'
    }]
  });
  assert.match(csv, /"'=2\+2","2026-11-04","Repair, ""front""","Other credit","0\.00","12\.00","12\.00","'=HYPERLINK\(""https:\/\/example\.test""\)\nsecond line"/);
});

test('CSV repairs common mojibake and invisible controls while preserving genuine Unicode in the actual UTF-8 Blob', async () => {
  const csv = formatLedgerCsv({
    owner: 'JosÃ© ï»¿',
    total: 1,
    totalHours: 1,
    entries: [{
      itemLabel: 'Coffee break',
      date: '2026-11-04',
      type: 'general',
      amount: 1,
      hours: 1,
      notes: 'smokeÂ break “café”\u200B\u0001'
    }]
  });

  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes('"José "'));
  assert.ok(csv.includes('"smoke break “café”"'));
  assert.ok(!csv.includes('JosÃ©'));
  assert.ok(!csv.includes('ï»¿'));
  assert.ok(!csv.includes('Â '));
  assert.ok(!csv.includes('\u200B'));
  assert.ok(!csv.includes('\u0001'));

  const blob = createLedgerCsvBlob(csv);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  assert.equal(blob.type, 'text/csv;charset=utf-8');
  assert.deepEqual(Array.from(bytes.slice(0, 3)), [0xEF, 0xBB, 0xBF]);
  assert.deepEqual(bytes, new TextEncoder().encode(csv));
  assert.equal(new TextDecoder('utf-8', { fatal: true }).decode(bytes), csv.slice(1));
});


test('XLSX is a real UTF-8 OOXML ZIP with typed values, safe text, and exact Unicode', async () => {
  const blob = createLedgerWorkbookBlob({
    owner: 'José 👩‍🔧 שלום', total: -25, totalHours: 1.2,
    entries: [{ itemLabel: '=2+2 & <repair>', date: '2026-11-03', type: 'advance', hours: 1.2, amount: 25, notes: 'café 😀\u0001 RTL שלום' }]
  });
  assert.equal(blob.type, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  assert.deepEqual(Array.from(bytes.slice(0, 4)), [0x50, 0x4B, 0x03, 0x04], 'XLSX must begin with ZIP signature, without a BOM');
  const files = readStoredZip(bytes);
  for (const name of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/worksheets/sheet1.xml', 'xl/styles.xml']) assert.ok(files.has(name), name);
  const sheet = new TextDecoder().decode(files.get('xl/worksheets/sheet1.xml'));
  assert.match(new TextDecoder().decode(files.get('xl/workbook.xml')), /Employee Ledger/);
  assert.match(sheet, /José 👩‍🔧 שלום/);
  assert.match(sheet, /=2\+2 &amp; &lt;repair&gt;/);
  assert.match(sheet, /café 😀 RTL שלום/);
  assert.match(sheet, /<c r="E2" s="1"><v>1\.20<\/v><\/c>/);
  assert.match(sheet, /<c r="F2" s="1"><v>-25\.00<\/v><\/c>/);
  assert.match(sheet, /<c r="F3" s="1"><v>0\.00<\/v><\/c>/);
  assert.match(sheet, /<c r="F4" s="1"><v>-25\.00<\/v><\/c>/);
  assert.match(sheet, /<c r="F5" s="1"><v>0\.00<\/v><\/c>/);
  assert.match(sheet, /<c r="F6" s="1"><v>-25\.00<\/v><\/c>/);
  assert.match(sheet, /<c r="E7" s="1"><v>1\.20<\/v><\/c>/);
  assert.match(sheet, /<c r="A1" s="2"/);
  assert.match(sheet, /<c r="G1" s="2"/);
  assert.doesNotMatch(sheet, /\u0001/);
  assert.doesNotMatch(sheet, /<f[ >]/, 'XLSX text must never create formula elements');
  assert.match(sheet, /t="inlineStr"/);
});

test('XLSX preserves Unicode that resembles mojibake instead of repairing genuine text', async () => {
  const collisionText = 'Â Ã â ï»¿ Â\u00A0';
  const blob = createLedgerWorkbookBlob({
    owner: collisionText,
    total: 0,
    totalHours: 0,
    entries: [{ itemLabel: collisionText, date: '2026-11-04', type: 'general', hours: 0, amount: 0, notes: collisionText }]
  });
  const files = readStoredZip(new Uint8Array(await blob.arrayBuffer()));
  const sheet = new TextDecoder().decode(files.get('xl/worksheets/sheet1.xml'));
  assert.match(sheet, new RegExp(collisionText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(sheet, /Â\u00A0/);
});

// Source-shape checks protect optional-control startup behavior and all export branches.
test('ledger export wiring preserves XLSX by default and cannot break startup without controls', () => {
  assert.match(ledgerSource, /function createLedgerWorkbookBlob/);
  assert.match(ledgerSource, /function formatLedgerCsv/);
  assert.match(ledgerSource, /downloadLedgerButton\?\.addEventListener\('click'/);
  assert.match(ledgerSource, /downloadFormat\?\.addEventListener/);
  assert.match(ledgerSource, /const format = \['csv', 'pdf'\]\.includes\(downloadFormat\?\.value\)/);
  assert.match(ledgerSource, /createLedgerWorkbookBlob\(exportData\)/);
  assert.match(ledgerSource, /createLedgerCsvBlob\(formatLedgerCsv\(exportData\)\)/);
  assert.match(ledgerSource, /openLedgerPrintWindow\(exportData\)/);
  assert.match(ledgerSource, /downloadLedgerButton && \(downloadLedgerButton\.disabled = true\)/);
});
