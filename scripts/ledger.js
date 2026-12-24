import {
  store,
  populateEmployeeDropdowns,
  compareByFirstName
} from './models.js';
import { sortLedgerEntriesByDate, sumLedgerHours, ledgerBalanceCents, signedLedgerAmount, ledgerFinancialTotals } from './domain.mjs';
import { initializeTableSorting, sortTableRows } from './table-sort.mjs';
import { calendarDateKey, setupCalendarDisplay } from './calendar-view.mjs';

// This display rule has only one consumer, so keep it with the ledger renderer.
// This display layer derives one concise item name from stored data; table, mobile, calendar, and export views reuse it.
// LEDGER DISPLAY LABEL HELPER
function ledgerItemLabel(entry, shifts = []) {
  const note = String(entry?.notes || '').trim();
  const sourceShiftId = String(entry?.sourceShiftId || '');
  
  if (sourceShiftId) {
    const shift = shifts.find(candidate => String(candidate.id) === sourceShiftId);
    const customer = String(shift?.customer?.name || shift?.customerName || '').trim();
    if (customer) return `Shift · ${customer}`;
    const savedCustomer = note.match(/^shift\s*[·-]\s*([^—]+)/i)?.[1]?.trim();
    if (savedCustomer) return `Shift · ${savedCustomer}`;
    return 'Completed shift';
  }
  
  switch (String(entry?.type || '').toLowerCase()) {
    case 'normal':
      return 'Hourly pay';
    case 'advance':
      return 'Cash advance';
    case 'general':
      return 'Other credit';
    case 'adjustment':
      return 'Ledger adjustment';
    default:
      return 'Ledger adjustment';
  }
}
// END LEDGER DISPLAY LABEL HELPER
// LEDGER CSV EXPORT HELPER
const WINDOWS_1252_TO_BYTE = new Map([
  ['€', 0x80],
  ['‚', 0x82],
  ['ƒ', 0x83],
  ['„', 0x84],
  ['…', 0x85],
  ['†', 0x86],
  ['‡', 0x87],
  ['ˆ', 0x88],
  ['‰', 0x89],
  ['Š', 0x8A],
  ['‹', 0x8B],
  ['Œ', 0x8C],
  ['Ž', 0x8E],
  ['‘', 0x91],
  ['’', 0x92],
  ['“', 0x93],
  ['”', 0x94],
  ['•', 0x95],
  ['–', 0x96],
  ['—', 0x97],
  ['˜', 0x98],
  ['™', 0x99],
  ['š', 0x9A],
  ['›', 0x9B],
  ['œ', 0x9C],
  ['ž', 0x9E],
  ['Ÿ', 0x9F]
]);

// Detect common mis-decoded UTF-8 signatures conservatively so genuine Unicode remains unchanged.
function hasMojibakeMarker(text) {
  return /(?:[ÃÂÐÑ][\u0080-\u00BF]|â(?:[\u0080-\u00BF]|[€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ])|ï»¿|ð[\u0080-\u00BF])/.test(text);
}

const MOJIBAKE_SEQUENCE = /(?:[ÃÂÐÑ][\u0080-\u00BF]|â[\u0080-\u00BF€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]{1,2}|ï»¿|ð[\u0080-\u00BF])/g;

// Repair recognizable byte-like runs before spreadsheet serialization; failed decoding leaves user text untouched.
function repairMojibake(text) {
  if (!hasMojibakeMarker(text)) return text;
  // Decode matching byte-like runs separately so real Unicode elsewhere stays untouched.
  return text.replace(MOJIBAKE_SEQUENCE, sequence => {
    try {
      const bytes = [];
      for (const character of sequence) {
        const codePoint = character.codePointAt(0);
        const byte = codePoint <= 0xFF ? codePoint : WINDOWS_1252_TO_BYTE.get(character);
        if (byte === undefined) return sequence;
        bytes.push(byte);
      }
      const repaired = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes));
      return hasMojibakeMarker(repaired) ? sequence : repaired;
    } catch {
      // Keep an incomplete or otherwise non-reversible sequence unchanged.
      return sequence;
    }
  });
}

// Normalize one exported cell: repair encoding artifacts, remove unsafe invisible controls, preserve whitespace.
function normalizeCsvText(value) {
  return repairMojibake(String(value ?? ''))
    // Remove stray embedded BOMs and invisible spacing/format controls from saved text.
    .replace(/[\uFEFF\u200B-\u200F\u202A-\u202E\u2060-\u2069]/g, '')
    .replace(/\u00A0/g, ' ')
    // Spreadsheet cells should not contain C0/C1 control bytes (newlines and tabs remain valid).
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '');
}

// Quote one CSV field and double embedded quotes; formula protection keeps text from executing in spreadsheet apps.
function csvCell(value, protectFormula = false) {
  const text = normalizeCsvText(value);
  // Prevent spreadsheet apps from treating user-entered text as a formula.
  const safeText = protectFormula && /^[\u0000-\u0020]*[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safeText.replaceAll('"', '""')}"`;
}

// One rectangular, typed representation keeps CSV and XLSX exports in lockstep.
// Build the shared rectangular row model consumed by CSV and OOXML so labels, amounts, totals, and order agree.
function buildLedgerRows({ owner, entries, total, totalHours, archiveHistory = false, includeArchiveTotals = false, archiveSummaries = [] }) {
  // Archive exports need a per-row employee, archive close date, and status;
  // ordinary employee-ledger downloads keep their original seven-column layout.
  const headers = archiveHistory
    ? ['Employee', 'Archive closed', 'Date', 'Item', 'Type', 'Hours', 'Amount ($)', 'Notes', 'Archive status']
    : ['Employee', 'Date', 'Item', 'Type', 'Hours', 'Amount ($)', 'Notes'];
  const rows = [{ values: headers, types: headers.map(() => 'text') }];
  const financialTotals = ledgerFinancialTotals(entries);
  const labelIndex = archiveHistory ? 3 : 2;
  const amountIndex = archiveHistory ? 6 : 5;
  // All summary rows share the same label/amount columns so CSV and XLSX stay aligned.
  const appendAmountSummary = (label, amount) => {
    const values = Array(headers.length).fill('');
    values[labelIndex] = label;
    values[amountIndex] = amount;
    rows.push({
      values,
      types: values.map((_, index) => index === amountIndex ? 'number' : 'text')
    });
  };
  // Heading rows identify the archive whose following financial rows are its subtotals.
  const appendSummaryHeading = (label, archive = null) => {
    const values = Array(headers.length).fill('');
    if (archiveHistory && archive) {
      values[0] = archive.employeeName || 'Unknown employee';
      values[1] = archive.archiveDate || '';
    }
    values[labelIndex] = label;
    rows.push({ values, types: values.map(() => 'text') });
  };
  // Keep deduction magnitudes separate in the calculation, then show each deduction as a negative export amount.
  const appendFinancialSummary = (totals, { overall = false } = {}) => {
    const prefix = overall ? 'Overall total' : 'Total';
    appendAmountSummary(`${prefix} money (before deductions)`, totals.totalMoney);
    appendAmountSummary(`${prefix} advances (deductions)`, -totals.totalAdvances);
    appendAmountSummary(`${prefix} adjustments (deductions)`, -totals.totalAdjustments);
    const netLabel = overall
      ? 'Overall total after all deductions'
      : archiveHistory ? 'Total after all deductions' : 'Total after all deductions (balance)';
    appendAmountSummary(netLabel, totals.totalAfterDeductions);
  };
  for (const entry of entries) {
    const type = String(entry.type || '').toLowerCase();
    let typeLabel = 'Unspecified';
    if (entry.sourceShiftId && type === 'normal') typeLabel = 'Shift pay';
    else if (type === 'normal') typeLabel = 'Normal pay';
    else if (type === 'advance') typeLabel = 'Advance';
    else if (type === 'general') typeLabel = 'Other credit';
    else if (type) typeLabel = type.charAt(0).toUpperCase() + type.slice(1);
    const signedAmount = signedLedgerAmount(entry);
    rows.push(archiveHistory ? {
      values: [entry.employeeName || owner, entry.archiveDate || '', entry.date || '', entry.itemLabel || 'Ledger item', typeLabel,
        Number(entry.hours || 0), signedAmount, String(entry.notes || '').trim(), entry.archiveStatus || 'Archived'],
      types: ['text', 'text', 'text', 'text', 'text', 'number', 'number', 'text', 'text']
    } : {
      values: [owner, entry.date || '', entry.itemLabel || 'Ledger item', typeLabel, Number(entry.hours || 0), signedAmount, String(entry.notes || '').trim()],
      types: ['text', 'text', 'text', 'text', 'number', 'number', 'text']
    });
  }
  // Download-all adds a compact subtotal block for every archived ledger before the grand totals.
  if (archiveHistory && includeArchiveTotals) {
    for (const archive of archiveSummaries) {
      appendSummaryHeading('Archive totals', archive);
      appendFinancialSummary(ledgerFinancialTotals(archive.entries));
      appendAmountSummary('Archive closing balance', archive.closingBalance);
    }
    appendSummaryHeading('Overall totals');
    appendFinancialSummary(financialTotals, { overall: true });
  } else {
    appendFinancialSummary(financialTotals);
  }
  if (archiveHistory) {
    const balanceRow = Array(headers.length).fill('');
    balanceRow[labelIndex] = includeArchiveTotals ? 'Overall archive closing balance' : 'Closing balance';
    balanceRow[6] = total;
    const hoursRow = Array(headers.length).fill('');
    hoursRow[labelIndex] = 'Total hours';
    hoursRow[5] = totalHours;
    rows.push({ values: balanceRow, types: balanceRow.map((_, index) => index === 6 ? 'number' : 'text') });
    rows.push({ values: hoursRow, types: hoursRow.map((_, index) => index === 5 ? 'number' : 'text') });
  } else {
    rows.push({ values: ['', '', 'Total hours', '', totalHours, '', ''], types: ['text', 'text', 'text', 'text', 'number', 'text', 'text'] });
  }
  return rows;
}

// Serialize shared rows as UTF-8 CSV with a BOM and CRLF endings for spreadsheet compatibility.
function formatLedgerCsv(data) {
  const rows = buildLedgerRows(data);
  // Keep a single rectangular table so it opens cleanly in Sheets and Excel.
  const csvRows = rows.map(row => row.values.map((cell, index) => {
    const value = row.types[index] === 'number' ? Number(cell).toFixed(2) : cell;
    // Protect text no matter which export layout supplied the cell, while preserving real negative numbers as numeric values.
    return csvCell(value, row.types[index] !== 'number');
  }).join(','));
  return `\uFEFF${csvRows.join('\r\n')}\r\n`;
}

// Turn formatted CSV into a browser-download Blob with explicit, testable UTF-8 bytes.
function createLedgerCsvBlob(csv) {
  // Keep encoding at the byte boundary so the actual downloadable Blob is testable as UTF-8.
  const bytes = new TextEncoder().encode(csv);
  return new Blob([bytes], { type: 'text/csv;charset=utf-8' });
}

// Sanitize and escape text inserted into OOXML while retaining valid Unicode and spacing.
function xmlText(value) {
  // XML 1.0 excludes only these C0 controls plus noncharacters FFFE/FFFF; retain C1, bidi, NBSP, ZWJ, and genuine Unicode.
  return String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

// Compute the checksum required in both ZIP headers for stored workbook entries.
function crc32(bytes) {
  let crc = 0xFFFFFFFF;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xEDB88320 : 0);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

// Assemble a minimal dependency-free ZIP from path/content pairs using deterministic timestamps and no compression.
function zipStored(files) {
  const encoder = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of files) {
    const nameBytes = encoder.encode(name);
    const data = typeof content === 'string' ? encoder.encode(content) : content;
    const crc = crc32(data);
    const local = new Uint8Array(30 + nameBytes.length);
    const view = new DataView(local.buffer);
    // Store entries without compression so the browser and spreadsheet apps can consume this dependency-free OOXML ZIP.
    view.setUint32(0, 0x04034B50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 0x0800, true);
    // Use a deterministic DOS timestamp (1980-01-01) and the full 32-bit CRC in both ZIP headers.
    view.setUint16(10, 0x21, true);
    view.setUint16(12, 0x21, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, data.length, true);
    view.setUint32(22, data.length, true);
    view.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    chunks.push(local, data);
    const entry = new Uint8Array(46 + nameBytes.length);
    const entryView = new DataView(entry.buffer);
    entryView.setUint32(0, 0x02014B50, true);
    entryView.setUint16(4, 20, true);
    entryView.setUint16(6, 20, true);
    entryView.setUint16(8, 0x0800, true);
    entryView.setUint16(10, 0, true);
    entryView.setUint16(12, 0x21, true);
    entryView.setUint16(14, 0x21, true);
    entryView.setUint32(16, crc, true);
    entryView.setUint32(20, data.length, true);
    entryView.setUint32(24, data.length, true);
    entryView.setUint16(28, nameBytes.length, true);
    entryView.setUint32(42, offset, true);
    entry.set(nameBytes, 46);
    central.push(entry);
    offset += local.length + data.length;
  }
  const centralSize = central.reduce((sum, chunk) => sum + chunk.length, 0);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054B50, true);
  endView.setUint16(8, files.length, true);
  endView.setUint16(10, files.length, true);
  endView.setUint32(12, centralSize, true);
  endView.setUint32(16, offset, true);
  return new Blob([...chunks, ...central, end], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

// Build the minimal Excel-compatible OOXML package, then delegate ZIP framing; no persistence side effects.
function createLedgerWorkbookBlob(data) {
  const rows = buildLedgerRows(data);
  // Match column widths and the worksheet tab name to the selected export kind.
  const archiveHistory = data.archiveHistory === true;
  const sheetName = archiveHistory ? 'Archived History' : 'Employee Ledger';
  const columnWidths = archiveHistory ? [22, 20, 13, 22, 14, 12, 14, 38, 14] : [24, 13, 18, 18, 14, 14, 48];
  const columnMarkup = columnWidths.map((width, index) =>
    `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`
  ).join('');
  const sheetRows = rows.map((row, rowIndex) => `<row r="${rowIndex + 1}">${row.values.map((value, colIndex) => {
    const ref = `${String.fromCharCode(65 + colIndex)}${rowIndex + 1}`;
    if (row.types[colIndex] === 'number') return `<c r="${ref}" s="1"><v>${Number(value).toFixed(2)}</v></c>`;
    const style = rowIndex === 0 ? ' s="2"' : '';
    return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xmlText(value)}</t></is></c>`;
  }).join('')}</row>`).join('');
  const files = [
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
    // OOXML needs a Normal base style plus explicit cell XFs; alignment here makes headers and long notes readable in Sheets/Excel.
    ['xl/styles.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="0.00"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="164" fontId="0" fillId="0" borderId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'],
    ['xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0" tabSelected="1"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${columnMarkup}</cols><sheetData>${sheetRows}</sheetData></worksheet>`]
  ];
  return zipStored(files);
}
// END LEDGER CSV EXPORT HELPER

// Keep PDF statements isolated from the app's navigation and format user data as text, not markup.
// LEDGER PRINT STATEMENT HELPER
// Escape values interpolated into the standalone print document because notes and names become generated HTML.
function escapePrintHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]);
}

// Format a finite statement amount with a visible minus sign and exactly two decimal places.
function formatPrintMoney(value) {
  const amount = Number(value || 0);
  if (!Number.isFinite(amount)) return '$0.00';
  return `${amount < 0 ? '−' : ''}$${Math.abs(amount).toFixed(2)}`;
}

// Format the archive header timestamp for a human-readable PDF table cell.
function formatPrintArchiveDate(value) {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime())
    ? date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
    : String(value || 'Unknown date');
}

// Called once per entry by sortLedgerEntriesForPrint. This turns a stored ledger
// date into a sortable YYYY-MM-DD key. A date-only string is kept as written so
// JavaScript's UTC parsing cannot shift it to the previous day; Date and
// Firestore Timestamp values use their local calendar date. Missing or invalid
// values return null so the caller can place those rows after dated entries.
function ledgerPrintDateKey(entry) {
  const rawValue = entry?.date;
  if (rawValue === null || rawValue === undefined || rawValue === '') return null;
  const value = typeof rawValue?.toDate === 'function' ? rawValue.toDate() : rawValue;
  if (typeof value === 'string') {
    const match = value.trim().match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) {
      const parsedDate = new Date(`${match[1]}T00:00:00Z`);
      if (!Number.isNaN(parsedDate.getTime()) && parsedDate.toISOString().slice(0, 10) === match[1]) return match[1];
    }
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// Called by createLedgerPrintDocument before it builds the statement table.
// It sorts a copy, so the active ledger and the CSV/XLSX export order never
// change. The result is chronological; same-day non-adjustments stay in their
// incoming order, then same-day adjustments follow, also in incoming order.
function sortLedgerEntriesForPrint(entries = []) {
  return entries
    .map((entry, index) => ({
      entry,
      index,
      dateKey: ledgerPrintDateKey(entry),
      isAdjustment: String(entry?.type || '').toLowerCase() === 'adjustment'
    }))
    .sort((left, right) => {
      // Undated rows have no chronological position, so keep them at the end.
      if (left.dateKey === null || right.dateKey === null) {
        // If both rows are undated, preserve their original order.
        if (left.dateKey === right.dateKey) return left.index - right.index;
        return left.dateKey === null ? 1 : -1;
      }
      // Compare normalized date keys so the oldest date appears first.
      if (left.dateKey !== right.dateKey) return left.dateKey < right.dateKey ? -1 : 1;
      // Only after dates tie, move adjustments below every other entry type.
      if (left.isAdjustment !== right.isAdjustment) return left.isAdjustment ? 1 : -1;
      // Keep all remaining ties stable, including multiple adjustments.
      return left.index - right.index;
    })
    .map(item => item.entry);
}

// Shared statement HTML builder: the browser path calls it through
// openLedgerPrintWindow, and the AppMint Android path calls it through
// saveLedgerPdfWithAppMint. It delegates only row ordering to
// sortLedgerEntriesForPrint; balances and hours are passed in unchanged.
function createLedgerPrintDocument({ owner, entries = [], total = 0, totalHours = 0, statementDate = new Date(), archiveHistory = false, archiveCount = 0, includeArchiveTotals = false, archiveSummaries = [] }, { autoPrint = true } = {}) {
  const documentLabel = archiveHistory ? 'Archived Ledger History' : 'Ledger Statement';
  const sectionLabel = archiveHistory ? 'Ledger Archive' : 'Employee Ledger';
  const safeOwner = escapePrintHtml(owner || 'Employee ledger');
  const parsedDate = statementDate instanceof Date ? statementDate : new Date(statementDate);
  const dateLabel = Number.isNaN(parsedDate.getTime()) ?
    'Unknown date' :
    parsedDate.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  const safeDate = escapePrintHtml(dateLabel);
  const safeTitle = escapePrintHtml(`${documentLabel} - ${owner || 'Employee'} - ${dateLabel}`);
  const safeHours = Number.isFinite(Number(totalHours)) ? Number(totalHours).toFixed(2) : '0.00';
  // Build the PDF's rows from a sorted copy without changing the caller's data.
  const orderedEntries = sortLedgerEntriesForPrint(entries);
  const financialTotals = ledgerFinancialTotals(orderedEntries);
  // Full-history statements show each archive's breakdown ahead of the combined chronological entry table.
  const archiveTotalsMarkup = archiveHistory && includeArchiveTotals && Array.isArray(archiveSummaries) && archiveSummaries.length
    ? `<section class="archive-totals" aria-label="Totals by archived ledger"><h2>Totals by archived ledger</h2><div class="archive-total-grid">${archiveSummaries.map(archive => {
      const totals = ledgerFinancialTotals(archive.entries);
      const employeeName = escapePrintHtml(archive.employeeName || 'Unknown employee');
      const archiveDate = escapePrintHtml(formatPrintArchiveDate(archive.archiveDate));
      const archiveStatus = escapePrintHtml(archive.archiveStatus || 'Archived');
      return `<article class="archive-total-card"><h3>${employeeName}</h3><p class="archive-total-meta">Archive closed ${archiveDate} · ${archiveStatus}</p><dl><div><dt>Total money (before deductions)</dt><dd>${formatPrintMoney(totals.totalMoney)}</dd></div><div><dt>Total advances (deductions)</dt><dd>${formatPrintMoney(-totals.totalAdvances)}</dd></div><div><dt>Total adjustments (deductions)</dt><dd>${formatPrintMoney(-totals.totalAdjustments)}</dd></div><div><dt>Total after all deductions</dt><dd>${formatPrintMoney(totals.totalAfterDeductions)}</dd></div><div><dt>Archive closing balance</dt><dd>${formatPrintMoney(archive.closingBalance)}</dd></div></dl></article>`;
    }).join('')}</div></section>`
    : '';
  const totalLabelPrefix = includeArchiveTotals ? 'Overall total' : 'Total';
  const columnsMarkup = archiveHistory
    ? '<col class="employee"><col class="archive-date"><col class="date"><col class="item"><col class="type"><col class="hours"><col class="amount"><col class="notes"><col class="status">'
    : '<col class="date"><col class="item"><col class="type"><col class="hours"><col class="amount"><col class="notes">';
  const headersMarkup = archiveHistory
    ? '<th>Employee</th><th>Archive closed</th><th>Date</th><th>Entry</th><th>Type</th><th class="numeric">Hours</th><th class="numeric">Amount</th><th>Notes</th><th>Status</th>'
    : '<th>Date</th><th>Entry</th><th>Type</th><th class="numeric">Hours</th><th class="numeric">Amount</th><th>Notes</th>';
  const columnCount = archiveHistory ? 9 : 6;
  const emptyMessage = archiveHistory
    ? 'No archived ledger entries are available for this selection.'
    : 'No ledger entries for this employee yet.';
  const rowMarkup = orderedEntries.length ? orderedEntries.map(entry => {
    const type = String(entry.type || '').toLowerCase();
    const typeLabel = entry.sourceShiftId && type === 'normal' ?
      'Shift pay' : type ? type.charAt(0).toUpperCase() + type.slice(1) : 'Unspecified';
    const typeClass = type === 'adjustment' ? 'type-adjustment' : type === 'advance' ? 'type-advance' : 'type-standard';
    const rowClass = type === 'adjustment' ? 'is-adjustment' : type === 'advance' ? 'is-advance' : '';
    const signedAmount = signedLedgerAmount(entry);
    const amountClass = signedAmount < 0 ? 'amount-negative' : 'amount-positive';
    const hours = Number(entry.hours || 0);
    const archiveCells = archiveHistory
      ? `<td>${escapePrintHtml(entry.employeeName || 'Unknown employee')}</td><td>${escapePrintHtml(formatPrintArchiveDate(entry.archiveDate))}</td>`
      : '';
    const statusCell = archiveHistory ? `<td>${escapePrintHtml(entry.archiveStatus || 'Archived')}</td>` : '';
    return `<tr class="${rowClass}">${archiveCells}<td>${escapePrintHtml(entry.date || 'Undated')}</td><td>${escapePrintHtml(entry.itemLabel || 'Ledger item')}</td><td><span class="type-pill ${typeClass}">${escapePrintHtml(typeLabel)}</span></td><td class="numeric">${Number.isFinite(hours) ? hours.toFixed(2) : '0.00'}</td><td class="numeric ${amountClass}">${formatPrintMoney(signedAmount)}</td><td class="notes">${escapePrintHtml(String(entry.notes || '').trim()) || '—'}</td>${statusCell}</tr>`;
  }).join('') : `<tr><td class="empty-row" colspan="${columnCount}">${emptyMessage}</td></tr>`;
  // AppMint renders this document offscreen; avoid triggering a second print dialog there.
  const printScript = autoPrint ?
    '<script>document.getElementById("print-again").addEventListener("click", () => window.print()); document.getElementById("close-preview").addEventListener("click", () => window.close()); window.addEventListener("load", () => window.setTimeout(() => { window.focus(); window.print(); }, 150));</script>' :
    '';
  
  return `<!doctype html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${safeTitle}</title>
<style>
@page { size: letter ${archiveHistory ? 'landscape' : 'portrait'}; margin: 0.62in 0.5in 0.72in; @bottom-right { content: "Page " counter(page) " of " counter(pages); color: #66756c; font: 8pt Arial, sans-serif; } }
* { box-sizing: border-box; }
body { margin: 0; color: #17231b; background: #f3f6f3; font: 10pt/1.45 Arial, Helvetica, sans-serif; }
.screen-only { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px max(18px, calc((100% - 1000px) / 2)); color: #34463a; background: #e8efe9; }
.screen-only p { margin: 0; font-size: 9pt; }
.screen-only button { min-height: 38px; padding: 0 14px; color: #fff; background: #247044; border: 0; border-radius: 8px; cursor: pointer; font: 700 9pt Arial, sans-serif; }
.screen-only button.secondary { color: #25372b; background: #fff; border: 1px solid #c8d4ca; }
main { max-width: 1000px; margin: 28px auto; padding: 34px; background: #fff; border: 1px solid #dce4dd; border-radius: 16px; }
.statement-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 24px; padding-bottom: 22px; border-bottom: 2px solid #247044; }
.eyebrow { margin: 0 0 6px; color: #247044; font-size: 8pt; font-weight: 800; letter-spacing: .14em; text-transform: uppercase; }
h1 { margin: 0; font-size: 23pt; letter-spacing: -.04em; }
.employee-name { margin: 5px 0 0; color: #536259; font-size: 12pt; }
.statement-date { display: grid; gap: 4px; min-width: 130px; padding: 10px 12px; background: #f3f6f3; border-radius: 10px; }
.statement-date span, .summary-card span { color: #637169; font-size: 8pt; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; }
.statement-date strong { font-size: 10pt; }
.summary { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin: 20px 0 24px; }
.summary-card { display: grid; gap: 5px; padding: 13px 15px; background: #f5f8f5; border: 1px solid #dfe8e0; border-radius: 11px; }
.summary-card strong { font-size: 17pt; font-variant-numeric: tabular-nums; }
.summary-card.balance-negative strong { color: #a63232; }
.summary-card.balance-positive strong { color: #247044; }
.archive-totals { margin: 0 0 24px; }
.archive-total-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 10px; }
.archive-total-card { padding: 12px 14px; background: #fbfcfb; border: 1px solid #dfe8e0; border-radius: 11px; break-inside: avoid; }
.archive-total-card h3 { margin: 0; font-size: 11pt; }
.archive-total-meta { margin: 3px 0 8px; color: #637169; font-size: 8pt; }
.archive-total-card dl { display: grid; gap: 6px; margin: 0; }
.archive-total-card dl div { display: flex; justify-content: space-between; gap: 8px; padding-top: 5px; border-top: 1px solid #e4e9e5; }
.archive-total-card dt { color: #536259; font-size: 8pt; }
.archive-total-card dd { margin: 0; font-weight: 700; font-variant-numeric: tabular-nums; white-space: nowrap; }
h2 { margin: 0 0 10px; font-size: 12pt; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; }
col.date { width: 13%; } col.item { width: 19%; } col.type { width: 14%; } col.hours { width: 10%; } col.amount { width: 15%; } col.notes { width: 29%; }
col.employee { width: 14%; } col.archive-date { width: 12%; } col.status { width: 6%; }
table.archive-history-table col.employee { width: 14%; } table.archive-history-table col.archive-date { width: 12%; } table.archive-history-table col.date { width: 9%; } table.archive-history-table col.item { width: 14%; } table.archive-history-table col.type { width: 10%; } table.archive-history-table col.hours { width: 8%; } table.archive-history-table col.amount { width: 10%; } table.archive-history-table col.notes { width: 17%; } table.archive-history-table col.status { width: 6%; }
thead { display: table-header-group; }
th { padding: 8px 7px; color: #fff; background: #285a3c; font-size: 7.5pt; letter-spacing: .06em; text-align: left; text-transform: uppercase; }
td { padding: 8px 7px; vertical-align: top; border-bottom: 1px solid #e4e9e5; overflow-wrap: anywhere; }
tr { break-inside: avoid; page-break-inside: avoid; }
tbody tr:nth-child(even) { background: #f8faf8; }
tbody tr.is-adjustment { background: #fff8e9; }
.type-pill { display: inline-block; padding: 3px 6px; border-radius: 999px; font-size: 7.5pt; font-weight: 700; }
.type-standard { color: #355340; background: #eaf2ec; }
.type-advance { color: #972e2e; background: #fbeaea; }
.type-adjustment { color: #805100; background: #ffedc2; }
.numeric { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.amount-negative { color: #a63232; font-weight: 700; }
.amount-positive { color: #247044; font-weight: 700; }
.notes { color: #536259; white-space: pre-wrap; }
.empty-row { padding: 22px 8px; color: #637169; text-align: center; }
.statement-footer { margin: 17px 0 0; color: #68766e; font-size: 8pt; }
@media print { body { background: #fff; } .screen-only { display: none !important; } main { max-width: none; margin: 0; padding: 0; border: 0; border-radius: 0; } .statement-heading, .summary { break-inside: avoid; } th, .type-pill, .summary-card { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
@media screen and (max-width: 700px) { .screen-only { align-items: flex-start; flex-direction: column; padding: 12px; } main { margin: 12px; padding: 18px; } .statement-heading { flex-direction: column; } .summary { grid-template-columns: 1fr; } table { min-width: 780px; } .table-wrap { overflow-x: auto; } }
</style></head><body>
<div class="screen-only"><p>Page numbers appear in supported browsers. Otherwise, enable “Headers and footers” in the print dialog.</p><div><button type="button" id="print-again">Print / Save PDF</button> <button class="secondary" type="button" id="close-preview">Close preview</button></div></div>
<main><header class="statement-heading"><div><p class="eyebrow">Timekeeper · ${sectionLabel}</p><h1>${documentLabel}</h1><p class="employee-name">${safeOwner}</p></div><div class="statement-date"><span>Statement date</span><strong>${safeDate}</strong></div></header>
<section class="summary" aria-label="Ledger summary"><div class="summary-card"><span>${totalLabelPrefix} money (before deductions)</span><strong>${formatPrintMoney(financialTotals.totalMoney)}</strong></div><div class="summary-card"><span>${totalLabelPrefix} advances (deductions)</span><strong>${formatPrintMoney(-financialTotals.totalAdvances)}</strong></div><div class="summary-card"><span>${totalLabelPrefix} adjustments (deductions)</span><strong>${formatPrintMoney(-financialTotals.totalAdjustments)}</strong></div><div class="summary-card ${financialTotals.totalAfterDeductions < 0 ? 'balance-negative' : 'balance-positive'}"><span>${totalLabelPrefix} after all deductions</span><strong>${formatPrintMoney(financialTotals.totalAfterDeductions)}</strong></div>${archiveHistory ? `<div class="summary-card ${Number(total) < 0 ? 'balance-negative' : 'balance-positive'}"><span>${includeArchiveTotals ? 'Overall archive closing balance' : 'Archive closing balance'}</span><strong>${formatPrintMoney(total)}</strong></div>` : ''}<div class="summary-card"><span>Total hours</span><strong>${safeHours}</strong></div><div class="summary-card"><span>${archiveHistory ? 'Archive records' : 'Entries'}</span><strong>${archiveHistory ? Number(archiveCount || 0) : orderedEntries.length}</strong></div></section>
${archiveTotalsMarkup}
<h2>${archiveHistory ? 'Archived entries' : 'Ledger entries'}</h2><div class="table-wrap"><table class="${archiveHistory ? 'archive-history-table' : ''}" aria-label="${archiveHistory ? 'Archived ledger history' : 'Employee ledger entries'}"><colgroup>${columnsMarkup}</colgroup><thead><tr>${headersMarkup}</tr></thead><tbody>${rowMarkup}</tbody></table></div>
<p class="statement-footer">${archiveHistory ? 'This file contains read-only archived ledger snapshots. Advances and adjustments are shown as deductions.' : 'Prepared from the selected employee ledger. Advances and adjustments are shown as deductions.'}</p></main>
${printScript}
</body></html>`;
}

async function saveLedgerPdfWithAppMint(data, fileName, appMint) {
  if (typeof appMint?.pdf?.fromHtml !== 'function') return null;
  // Preserve the active ledger's portrait options and widen only archive tables.
  const options = { fileName, pageSize: 'Letter', save: 'downloads' };
  if (data.archiveHistory) options.landscape = true;
  return appMint.pdf.fromHtml(
    createLedgerPrintDocument(data, { autoPrint: false }),
    options
  );
}

function openLedgerPrintWindow(data) {
  const statementWindow = window.open('', '_blank');
  if (!statementWindow) return false;
  statementWindow.opener = null;
  statementWindow.document.open();
  statementWindow.document.write(createLedgerPrintDocument(data));
  statementWindow.document.close();
  return true;
}
// END LEDGER PRINT STATEMENT HELPER

// Produce a filesystem-safe, date-stamped name; the selected format determines the suffix.
function ledgerDownloadFilename(owner, format = 'xlsx', date = new Date()) {
  const safeOwner = String(owner || 'ledger')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'ledger';
  const suffix = format === 'csv' ? '-utf8.csv' : format === 'pdf' ? '.pdf' : '.xlsx';
  return `ledger-${safeOwner}-${localDateInputValue(date)}${suffix}`;
}



// Use local calendar fields because date inputs and statements represent the user’s local working day.
function localDateInputValue(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// Build cells through textContent so rendered values cannot inject HTML; makeElement follows the same pattern.
function makeCell(text) {
  const cell = document.createElement('td');
  cell.textContent = text ?? '';
  return cell;
}

function makeElement(tag, className = '', text = undefined) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function makeAdminControlGroup(className, label) {
  const group = makeElement('fieldset', className);
  group.dataset.adminOnly = '';
  group.appendChild(makeElement('legend', 'sr-only', label));
  return group;
}

// Page entry point: load store data, cache controls, wire events, then render; persistence stays in store methods.
document.addEventListener('DOMContentLoaded', async () => {
  // The archive page imports the pure export helpers below, but has no active-ledger form to initialize.
  if (!document.getElementById('ledger-form')) return;

  await store.loadPageData({
    employees: true,
    customers: true,
    shifts: true,
    ledger: true,
    settleLedgerArchives: true
  });
  
  const form = document.getElementById('ledger-form');
  const dateInput = document.getElementById('date');
  const typeSelect = document.getElementById('type');
  const hoursInput = document.getElementById('hours');
  const amountInput = document.getElementById('amount');
  const employeeSelect = document.getElementById('employee-select');
  const ledgerFilter = document.getElementById('ledger-employee-filter');
  const shiftLedgerForm = document.getElementById('shift-ledger-form');
  const shiftSelect = document.getElementById('ledger-shift-select');
  const shiftLedgerStatus = document.getElementById('shift-ledger-status');
  const addShiftButton = document.getElementById('add-shift-to-ledger');
  const ledgerEntryStatus = document.getElementById('ledger-entry-status');
  const ledgerOwner = document.getElementById('ledger-owner');
  const tableBody = document.getElementById('ledger-body');
  const mobileList = document.getElementById('ledger-mobile-list');
  const mobileSummary = document.getElementById('ledger-mobile-summary');
  const mobileBalance = document.getElementById('ledger-mobile-balance');
  const mobileHours = document.getElementById('ledger-mobile-hours');
  const totalRow = document.getElementById('ledger-total');
  const hoursTotal = document.getElementById('ledger-hours-total');
  const downloadLedgerButton = document.getElementById('download-ledger-btn');
  const downloadFormat = document.getElementById('ledger-download-format');
  // Export controls were added to older ledger markup; keep rendering usable on pages that omit them.
  const ledgerTable = document.getElementById('ledger-table');
  const editDialog = document.getElementById('ledger-edit-modal');
  const editForm = document.getElementById('ledger-edit-form');
  const editTitle = document.getElementById('ledger-edit-title');
  const editError = document.getElementById('ledger-edit-error');
  const editSave = document.getElementById('ledger-edit-save');
  const editCancel = document.getElementById('ledger-edit-cancel');
  const editDate = document.getElementById('edit-ledger-date');
  const editType = document.getElementById('edit-ledger-type');
  const editHours = document.getElementById('edit-ledger-hours');
  const editAmount = document.getElementById('edit-ledger-amount');
  const editNotes = document.getElementById('edit-ledger-notes');
  const ledgerCalendarDayList = document.getElementById('ledger-calendar-day-list');
  const ledgerCalendarUndatedList = document.getElementById('ledger-calendar-undated-list');
  const ledgerCalendarSelectedDate = document.getElementById('ledger-calendar-selected-date');
  const ledgerCalendarBalance = document.getElementById('ledger-calendar-balance');
  const ledgerCalendarHours = document.getElementById('ledger-calendar-hours');
  let editingEntryId = null;
  let editingEntryEmployeeId = null;
  let editTrigger = null;
  let ledgerSort = { key: 'date', direction: 'descending', type: 'date' };
  let calendarDisplay;
  
  initializeTableSorting(ledgerTable, {
    initialSort: ledgerSort,
    onSort: sort => {
      ledgerSort = sort;
      renderLedger();
    }
  });
  
  populateEmployeeDropdowns(employeeSelect);
  ledgerFilter.replaceChildren(new Option('Choose an employee', ''));
  for (const employee of [...store.employees.values()].sort(compareByFirstName)) {
    ledgerFilter.add(new Option(employee.name, employee.id));
  }
  const hasUnassignedEntries = store.ledger.entries.some(entry => !entry.employeeId);
  if (hasUnassignedEntries) ledgerFilter.add(new Option('Unassigned legacy entries', 'unassigned'));
  const requestedEmployeeId = new URLSearchParams(window.location.search).get('employee');
  if ([...ledgerFilter.options].some(option => option.value === requestedEmployeeId)) {
    ledgerFilter.value = requestedEmployeeId;
    if (store.employees.has(requestedEmployeeId)) employeeSelect.value = requestedEmployeeId;
  }
  
  dateInput.value = localDateInputValue();
  
  // Manual mode is mutually exclusive: hourly pay derives amount from wage, other types accept an amount.
  function updateTypeInputs() {
    const isHourlyPay = typeSelect.value === 'normal';
    hoursInput.disabled = !isHourlyPay;
    amountInput.disabled = isHourlyPay;
    if (isHourlyPay) amountInput.value = '0';
    else hoursInput.value = '0';
  }
  typeSelect.addEventListener('change', updateTypeInputs);
  
  function selectedEmployeeId() {
    return ledgerFilter.value === 'unassigned' ? null : ledgerFilter.value;
  }
  
  // Select the current employee bucket, then apply date or column sorting using display-aware values.
  function filteredEntries() {
    if (!ledgerFilter.value) return [];
    const employeeId = selectedEmployeeId();
    const entries = store.ledger.entries
      .filter(entry => employeeId ? entry.employeeId === employeeId : !entry.employeeId);
    if (ledgerSort.key === 'date' && ledgerSort.direction === 'descending') {
      return sortLedgerEntriesByDate(entries);
    }
    return sortTableRows(entries, {
      ...ledgerSort,
      getValue: (entry, key) => {
        switch (key) {
          case 'item':
            return ledgerItemLabel(entry, store.shifts);
          case 'date':
            return entry.date;
          case 'type':
            return entry.type;
          case 'hours':
            return entry.hours;
          case 'amount':
            return signedLedgerAmount(entry);
          case 'notes':
            return entry.notes;
          default:
            return '';
        }
      }
    });
  }
  
  function updateEditTypeInputs() {
    const isHourlyPay = editType.value === 'normal';
    editHours.disabled = !isHourlyPay;
    editAmount.disabled = isHourlyPay;
  }
  
  // Recompute completed shifts not already linked by sourceShiftId; rendering and saves call this refresh.
  function renderShiftOptions(preserveStatus = false) {
    const employeeId = ledgerFilter.value;
    const employee = store.employees.get(employeeId);
    const ledgeredShiftIds = new Set(store.ledger.entries
      .map(entry => String(entry.sourceShiftId || ''))
      .filter(Boolean));
    const availableShifts = employee ?
      store.shifts
      .filter(shift => shift.isComplete && shift.employee?.id === employeeId && !ledgeredShiftIds.has(String(shift.id)))
      .sort((a, b) => (b.clockInTime?.getTime() || 0) - (a.clockInTime?.getTime() || 0)) :
      [];
    
    shiftSelect.replaceChildren(new Option('Choose a completed shift', ''));
    for (const shift of availableShifts) {
      const date = shift.clockInTime?.toLocaleDateString() || 'Unknown date';
      const customer = shift.customer?.name || 'Unknown customer';
      const hours = Number(shift.getPaidHours());
      const hoursLabel = Number.isFinite(hours) ? hours.toFixed(2) : '0.00';
      shiftSelect.add(new Option(`${date} · ${customer} · ${hoursLabel} paid hours`, shift.id));
    }
    
    shiftSelect.disabled = !employee || availableShifts.length === 0;
    addShiftButton.disabled = shiftSelect.disabled;
    if (!preserveStatus) {
      shiftLedgerStatus.textContent = !employee ?
        'Choose an employee above to find completed shifts.' :
        availableShifts.length ?
        `${availableShifts.length} completed shift${availableShifts.length === 1 ? '' : 's'} available to add.` :
        'No completed shifts are available to add for this employee.';
    }
  }
  
  function formatSignedLedgerAmount(amount) {
    if (!amount) return '$0.00';
    return `${amount < 0 ? '−' : '+'}$${Math.abs(amount).toFixed(2)}`;
  }
  
  function formatLedgerBalance(amount) {
    return `${amount < 0 ? '−' : ''}$${Math.abs(amount).toFixed(2)}`;
  }
  
  function createLedgerCalendarCard(entry) {
    const type = String(entry.type || '').toLowerCase();
    const typeLabel = entry.sourceShiftId && type === 'normal' ?
      'Shift pay' : type ? type.charAt(0).toUpperCase() + type.slice(1) : 'Unspecified';
    const itemLabel = ledgerItemLabel(entry, store.shifts);
    const signedAmount = signedLedgerAmount(entry);
    const itemActionLabel = `${itemLabel}${entry.date ? `, ${entry.date}` : ''}`;
    const card = makeElement('article', 'ledger-calendar-entry');
    const heading = makeElement('div', 'ledger-calendar-entry-heading');
    heading.append(
      makeElement('h4', '', itemLabel),
      makeElement('strong', type === 'adjustment' ? 'adjustment-amount' : type === 'advance' ? 'advance-amount' : '', `${signedAmount < 0 ? '−' : ''}$${Math.abs(signedAmount).toFixed(2)}`)
    );
    card.append(heading, makeElement('p', 'ledger-calendar-entry-type', `${entry.date || 'Undated'} · ${typeLabel}`));
    const fields = makeElement('dl', 'ledger-calendar-fields');
    const addField = (label, value) => {
      const field = document.createElement('div');
      field.append(makeElement('dt', '', label), makeElement('dd', '', value || '—'));
      fields.appendChild(field);
    };
    addField('Hours', Number(entry.hours || 0).toFixed(2));
    addField('Amount', `${signedAmount < 0 ? '−' : ''}$${Math.abs(signedAmount).toFixed(2)}`);
    addField('Notes', entry.notes || '—');
    const actions = makeAdminControlGroup('ledger-calendar-actions ledger-admin-control-group', 'Ledger entry actions');
    const edit = makeElement('button', 'edit-ledger-btn', 'Edit');
    edit.type = 'button';
    edit.dataset.id = entry.id;
    edit.setAttribute('aria-label', `Edit ${itemActionLabel}`);
    const remove = makeElement('button', 'delete-btn', 'Delete');
    remove.type = 'button';
    remove.dataset.id = entry.id;
    remove.setAttribute('aria-label', `Delete ${itemActionLabel}`);
    actions.append(edit, remove);
    card.append(fields, actions);
    return card;
  }
  
  function renderLedgerCalendarDay(date, dayEntries, allEntries) {
    ledgerCalendarSelectedDate.textContent = date.toLocaleDateString(undefined, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric'
    });
    const currentEntries = allEntries || [];
    const balance = ledgerBalanceCents(currentEntries) / 100;
    ledgerCalendarBalance.textContent = formatLedgerBalance(balance);
    ledgerCalendarHours.textContent = `${sumLedgerHours(currentEntries).toFixed(2)} h`;
    
    ledgerCalendarDayList.replaceChildren();
    if (!ledgerFilter.value) {
      ledgerCalendarDayList.appendChild(makeElement('p', 'ledger-mobile-empty', 'Choose an employee above to browse ledger entries by date.'));
    } else if (!dayEntries.length) {
      ledgerCalendarDayList.appendChild(makeElement('p', 'ledger-mobile-empty', 'No entries for this employee on this date.'));
    } else {
      dayEntries.forEach(entry => ledgerCalendarDayList.appendChild(createLedgerCalendarCard(entry)));
    }
    
    ledgerCalendarUndatedList.replaceChildren();
    const undatedEntries = currentEntries.filter(entry => !calendarDateKey(entry.date));
    if (!undatedEntries.length) {
      ledgerCalendarUndatedList.appendChild(makeElement('p', 'ledger-mobile-empty', 'No undated entries.'));
    } else {
      undatedEntries.forEach(entry => ledgerCalendarUndatedList.appendChild(createLedgerCalendarCard(entry)));
    }
  }
  
  calendarDisplay = setupCalendarDisplay({
    listButton: document.getElementById('ledger-list-view-button'),
    calendarButton: document.getElementById('ledger-calendar-view-button'),
    listView: document.getElementById('ledger-list-view'),
    calendarView: document.getElementById('ledger-calendar-view'),
    previousButton: document.getElementById('ledger-calendar-previous'),
    nextButton: document.getElementById('ledger-calendar-next'),
    todayButton: document.getElementById('ledger-calendar-today'),
    monthLabel: document.getElementById('ledger-calendar-month'),
    grid: document.getElementById('ledger-calendar-grid'),
    getRecords: () => ledgerFilter.value ? filteredEntries() : [],
    getDate: entry => entry.date,
    getSummary: entries => {
      const net = ledgerBalanceCents(entries) / 100;
      return `${entries.length} entr${entries.length === 1 ? 'y' : 'ies'} · ${formatSignedLedgerAmount(net)}`;
    },
    renderSelectedDay: renderLedgerCalendarDay
  });
  
  // Rebuild desktop, mobile, summary, and calendar output from the store snapshot, avoiding stale dynamic rows.
  function renderLedger() {
    renderShiftOptions();
    tableBody.replaceChildren();
    mobileList.replaceChildren();
    const filterValue = ledgerFilter.value;
    if (!filterValue) {
      downloadLedgerButton && (downloadLedgerButton.disabled = true);
      mobileSummary.hidden = true;
      const row = document.createElement('tr');
      const message = makeCell('Choose an employee to view their ledger.');
      message.colSpan = 7;
      row.appendChild(message);
      tableBody.appendChild(row);
      ledgerOwner.textContent = 'Choose an employee to view their ledger.';
      totalRow.innerHTML = '<strong>Total: $0.00</strong>';
      hoursTotal.innerHTML = '<strong>0.00</strong>';
      mobileList.appendChild(makeElement('p', 'ledger-mobile-empty', 'Choose an employee to view their ledger.'));
      calendarDisplay.refresh();
      return;
    }
    
    mobileSummary.hidden = false;
    const employee = store.employees.get(filterValue);
    ledgerOwner.textContent = filterValue === 'unassigned' ?
      'Legacy entries without an employee assignment' :
      `Ledger for ${employee?.name || 'this employee'}`;
    
    const entries = filteredEntries();
    downloadLedgerButton && (downloadLedgerButton.disabled = false);
    if (entries.length === 0) {
      const row = document.createElement('tr');
      const message = makeCell('No entries for this employee yet.');
      message.colSpan = 7;
      row.appendChild(message);
      tableBody.appendChild(row);
      mobileList.appendChild(makeElement('p', 'ledger-mobile-empty', 'No entries for this employee yet.'));
    } else {
      entries.forEach(entry => {
        const row = document.createElement('tr');
        const type = String(entry.type || '').toLowerCase();
        const signedAmount = signedLedgerAmount(entry);
        const typeLabel = entry.sourceShiftId && type === 'normal' ?
          'Shift pay' :
          type ? type.charAt(0).toUpperCase() + type.slice(1) : '';
        const itemLabel = ledgerItemLabel(entry, store.shifts);
        const itemActionLabel = `${itemLabel}${entry.date ? `, ${entry.date}` : ''}`;
        const amountText = `${signedAmount < 0 ? '-' : ''}$${Math.abs(signedAmount).toFixed(2)}`;
        const amountCell = makeCell(amountText);
        if (type === 'advance') amountCell.classList.add('advance-amount');
        if (type === 'adjustment') amountCell.classList.add('adjustment-amount');
        const itemCell = makeCell(itemLabel);
        itemCell.classList.add('ledger-item-cell');
        row.append(
          itemCell,
          makeCell(entry.date || ''),
          makeCell(typeLabel),
          makeCell(Number(entry.hours || 0).toFixed(2)),
          amountCell,
          makeCell(entry.notes || '')
        );
        const actionCell = document.createElement('td');
        const rowActions = makeAdminControlGroup('ledger-row-actions ledger-admin-control-group', 'Ledger entry actions');
        const editButton = document.createElement('button');
        editButton.type = 'button';
        editButton.className = 'edit-ledger-btn';
        editButton.dataset.id = entry.id;
        editButton.setAttribute('aria-label', `Edit ${itemActionLabel}`);
        editButton.textContent = 'Edit';
        const deleteButton = document.createElement('button');
        deleteButton.type = 'button';
        deleteButton.className = 'delete-btn';
        deleteButton.dataset.id = entry.id;
        deleteButton.setAttribute('aria-label', `Delete ${itemActionLabel}`);
        deleteButton.textContent = 'Delete';
        rowActions.append(editButton, deleteButton);
        actionCell.appendChild(rowActions);
        row.appendChild(actionCell);
        tableBody.appendChild(row);
        
        const card = document.createElement('details');
        card.className = 'ledger-mobile-card';
        const summary = document.createElement('summary');
        summary.append(
          makeElement('span', 'ledger-card-entry-label', itemLabel),
          makeElement('span', 'ledger-card-date', entry.date || 'Undated'),
          makeElement('strong', 'ledger-card-amount', amountText)
        );
        const fields = makeElement('dl', 'ledger-mobile-fields');
        const addField = (label, value) => {
          const field = document.createElement('div');
          field.append(makeElement('dt', '', label), makeElement('dd', '', value || '—'));
          fields.appendChild(field);
        };
        addField('Type', typeLabel);
        addField('Hours', Number(entry.hours || 0).toFixed(2));
        addField('Amount', amountText);
        addField('Notes', entry.notes || '—');
        const mobileActions = makeAdminControlGroup('ledger-mobile-actions ledger-admin-control-group', 'Ledger entry actions');
        const mobileEdit = makeElement('button', 'edit-ledger-btn', 'Edit');
        mobileEdit.type = 'button';
        mobileEdit.dataset.id = entry.id;
        mobileEdit.setAttribute('aria-label', `Edit ${itemActionLabel}`);
        const mobileDelete = makeElement('button', 'delete-btn', 'Delete');
        mobileDelete.type = 'button';
        mobileDelete.dataset.id = entry.id;
        mobileDelete.setAttribute('aria-label', `Delete ${itemActionLabel}`);
        mobileActions.append(mobileEdit, mobileDelete);
        card.append(summary, fields, mobileActions);
        mobileList.appendChild(card);
      });
    }
    
    const total = ledgerBalanceCents(entries) / 100;
    const balanceText = formatLedgerBalance(total);
    totalRow.innerHTML = `<strong>Balance: ${balanceText}</strong>`;
    mobileBalance.textContent = balanceText;
    const totalHours = sumLedgerHours(entries);
    hoursTotal.innerHTML = `<strong>${totalHours.toFixed(2)}</strong>`;
    mobileHours.textContent = `${totalHours.toFixed(2)} h`;
    calendarDisplay.refresh();
  }
  
  // Keep export labels, tooltip, and accessible name synchronized with the selected format.
  function updateDownloadButton() {
    if (!downloadLedgerButton) return;
    const format = downloadFormat?.value || 'xlsx';
    downloadLedgerButton.textContent = format === 'pdf' ?
      'Print / Save PDF' : format === 'csv' ? 'Download CSV' : 'Download spreadsheet';
    downloadLedgerButton.title = format === 'pdf' ?
      'Open a polished ledger statement and print or save as PDF' :
      format === 'csv' ? 'Download the ledger as UTF-8 CSV' : 'Download the ledger as an XLSX spreadsheet';
    downloadLedgerButton.setAttribute('aria-label', format === 'pdf' ?
      'Print or save employee ledger statement as PDF' :
      'Download employee ledger for Google Sheets or Excel');
  }
  downloadFormat?.addEventListener('change', updateDownloadButton);
  updateDownloadButton();
  // Export the filtered snapshot: AppMint writes native PDFs, browsers print HTML, CSV/XLSX use object URLs.
  downloadLedgerButton?.addEventListener('click', async () => {
    if (!ledgerFilter.value) return;
    const entries = filteredEntries();
    const total = ledgerBalanceCents(entries) / 100;
    const totalHours = sumLedgerHours(entries);
    const owner = store.employees.get(ledgerFilter.value)?.name ||
      (ledgerFilter.value === 'unassigned' ? 'Unassigned legacy entries' : ledgerOwner.textContent || 'Selected ledger');
    const exportData = {
      owner,
      entries: entries.map(entry => ({ ...entry, itemLabel: ledgerItemLabel(entry, store.shifts) })),
      total,
      totalHours
    };
    const format = ['csv', 'pdf'].includes(downloadFormat?.value) ? downloadFormat.value : 'xlsx';
    if (format === 'pdf') {
      // AppMint's native bridge writes a real PDF directly to Downloads without a print popup.
      if (typeof window.AppMint?.pdf?.fromHtml === 'function') {
        const fileName = ledgerDownloadFilename(owner, 'pdf').replace(/\.pdf$/i, '');
        ledgerEntryStatus.textContent = 'Preparing PDF statement…';
        try {
          const result = await saveLedgerPdfWithAppMint(exportData, fileName, window.AppMint);
          ledgerEntryStatus.textContent = result?.ok ?
            `Saved ${result.fileName || `${fileName}.pdf`} to Downloads.` :
            `PDF save failed: ${result?.message || 'Please try again.'}`;
        } catch (error) {
          ledgerEntryStatus.textContent = `PDF save failed: ${error?.message || 'Please try again.'}`;
        }
        return;
      }
      if (!openLedgerPrintWindow(exportData)) {
        ledgerEntryStatus.textContent = 'Allow pop-ups to open the print-ready ledger statement.';
      }
      return;
    }
    const blob = format === 'csv' ?
      createLedgerCsvBlob(formatLedgerCsv(exportData)) :
      createLedgerWorkbookBlob(exportData);
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = ledgerDownloadFilename(owner, format);
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  
  ledgerFilter.addEventListener('change', () => {
    if (store.employees.has(ledgerFilter.value)) employeeSelect.value = ledgerFilter.value;
    renderLedger();
  });
  
  if (store.recentlyArchivedLedgerIds.length) {
    ledgerEntryStatus.textContent = 'A zero-balance ledger was archived. View archived ledger history to review it.';
  }
  
  // Persist a completed shift through store; the prompt edits it or allows zero-balance archival.
  shiftLedgerForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!shiftLedgerForm.reportValidity()) return;
    
    const shiftId = shiftSelect.value;
    ledgerEntryStatus.textContent = '';
    addShiftButton.disabled = true;
    addShiftButton.textContent = 'Adding…';
    shiftLedgerStatus.textContent = 'Adding the shift to the ledger…';
    let entryWasSaved = false;
    try {
      const entry = await store.saveShiftToLedger(shiftId);
      entryWasSaved = true;
      if (ledgerFilter.value !== entry.employeeId) ledgerFilter.value = entry.employeeId;
      employeeSelect.value = entry.employeeId;
      renderLedger();
      shiftLedgerForm.reset();
      shiftLedgerStatus.textContent = 'Shift added to the ledger.';
      if (window.confirm('Shift added to the ledger. Would you like to adjust this ledger entry?')) {
        const trigger = [...tableBody.querySelectorAll('.edit-ledger-btn[data-id]')]
          .find(button => button.dataset.id === entry.id);
        openEditDialog(entry, trigger);
      } else {
        const archive = await store.archiveSettledLedger(entry.employeeId);
        if (archive) {
          renderLedger();
          shiftLedgerStatus.textContent = 'The balance is $0.00. Ledger history was archived.';
          ledgerEntryStatus.textContent = 'Balance settled at $0.00. View archived ledger history to review it.';
        }
      }
    } catch (error) {
      console.error('Unable to add shift to ledger:', error);
      entryWasSaved ||= Boolean(error.entrySaved);
      if (entryWasSaved) {
        shiftLedgerForm.reset();
        renderLedger();
        shiftLedgerStatus.textContent = `Shift was added, but its settled ledger could not be fully archived. ${error.message || ''}`.trim();
      } else {
        shiftLedgerStatus.textContent = error.message || 'Unable to add this shift to the ledger. Please try again.';
      }
    } finally {
      addShiftButton.textContent = 'Add shift to ledger';
      renderShiftOptions(true);
    }
  });
  
  renderLedger();
  updateTypeInputs();
  
  // Copy a stored entry into the modal and remember its trigger so focus can return after close.
  function openEditDialog(entry, trigger) {
    if (!editDialog || !editForm || !entry) return;
    editingEntryId = entry.id;
    editingEntryEmployeeId = entry.employeeId;
    editTrigger = trigger;
    editError.textContent = '';
    editTitle.textContent = `Edit ${ledgerItemLabel(entry, store.shifts)}`;
    editDate.value = entry.date || '';
    editType.value = String(entry.type || 'normal').toLowerCase();
    editHours.value = String(Number(entry.hours || 0));
    editAmount.value = String(Math.abs(Number(entry.amount || 0)));
    editNotes.value = entry.notes || '';
    updateEditTypeInputs();
    editDialog.showModal();
    editDate.focus();
  }
  
  editType.addEventListener('change', updateEditTypeInputs);
  editCancel.addEventListener('click', () => editDialog.close());
  editDialog.addEventListener('close', async () => {
    const entryId = editingEntryId;
    const employeeId = editingEntryEmployeeId;
    const trigger = editTrigger;
    editingEntryId = null;
    editingEntryEmployeeId = null;
    editTrigger = null;
    if (employeeId && store.pendingLedgerSettlements.has(String(employeeId))) {
      try {
        const archive = await store.archiveSettledLedger(employeeId);
        if (archive) {
          renderLedger();
          ledgerEntryStatus.textContent = 'Balance settled at $0.00. Ledger history was archived; view it in Ledger archive.';
        }
      } catch (error) {
        console.error('Unable to archive the settled ledger:', error);
        ledgerEntryStatus.textContent = error.message || 'The ledger is settled, but archiving is pending. Retry from Ledger archive.';
      }
    }
    if (trigger?.isConnected) {
      trigger.focus();
      return;
    }
    const editTriggers = [
      ...mobileList.querySelectorAll('.edit-ledger-btn[data-id]'),
      ...tableBody.querySelectorAll('.edit-ledger-btn[data-id]')
    ].filter(button => button.dataset.id === entryId);
    const replacementTrigger = editTriggers.find(button => button.getClientRects?.().length > 0) || editTriggers[0];
    (replacementTrigger || ledgerFilter).focus();
  });
  
  // Validate modal values, recalculate normal-pay amounts from wage, and persist through the store.
  editForm.addEventListener('submit', async event => {
    event.preventDefault();
    editError.textContent = '';
    if (!editForm.reportValidity() || !editingEntryId) return;
    
    const entry = store.ledger.getEntry(editingEntryId);
    if (!entry) {
      editError.textContent = 'This ledger entry could not be found. Close the dialog and try again.';
      return;
    }
    
    const type = editType.value;
    const updates = {
      date: editDate.value,
      type,
      notes: editNotes.value.trim()
    };
    if (type === 'normal') {
      const hours = Number(editHours.value);
      if (!Number.isFinite(hours) || hours < 0) {
        editError.textContent = 'Hours must be a valid number of zero or more.';
        editHours.focus();
        return;
      }
      updates.hours = hours;
      const employee = entry.employeeId ? store.employees.get(entry.employeeId) : null;
      updates.amount = employee ? employee.getPay(hours) : Number(entry.amount || 0);
    } else {
      const amount = Number(editAmount.value);
      if (!Number.isFinite(amount) || amount < 0) {
        editError.textContent = 'Amount must be a valid number of zero or more.';
        editAmount.focus();
        return;
      }
      updates.amount = amount;
      if (String(entry.type || '').toLowerCase() === 'normal') updates.hours = 0;
    }
    
    editSave.disabled = true;
    editSave.textContent = 'Saving…';
    try {
      const updatedEntry = await store.updateLedgerEntry(editingEntryId, updates);
      renderLedger();
      if (updatedEntry.archivedOnZero) {
        ledgerEntryStatus.textContent = 'Balance settled at $0.00. Ledger history was archived; view it in Ledger archive.';
      }
      editDialog.close();
    } catch (error) {
      console.error('Unable to update ledger entry:', error);
      if (error.entrySaved) {
        renderLedger();
        ledgerEntryStatus.textContent = error.message;
        editDialog.close();
        return;
      }
      editError.textContent = error.message || 'Unable to save changes. Please try again.';
    } finally {
      editSave.disabled = false;
      editSave.textContent = 'Save changes';
    }
  });
  
  // Validate and persist a manual entry; normal pay derives amount from hours and wage.
  form.addEventListener('submit', async event => {
    event.preventDefault();
    ledgerEntryStatus.textContent = '';
    const employeeId = employeeSelect.value;
    const employee = store.employees.get(employeeId);
    if (!employee) {
      window.alert('Choose an employee before adding a ledger entry.');
      return;
    }
    
    const type = typeSelect.value;
    const notes = document.getElementById('notes').value.trim();
    let hours = 0;
    let amount = 0;
    if (type === 'normal') {
      hours = Number(hoursInput.value);
      if (!Number.isFinite(hours) || hours < 0) {
        window.alert('Hours must be a valid number of zero or more.');
        return;
      }
      amount = employee.getPay(hours);
    } else {
      amount = Number(amountInput.value);
      if (!Number.isFinite(amount) || amount < 0) {
        window.alert('Amount must be a valid number of zero or more.');
        return;
      }
    }
    
    const submitButton = form.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    try {
      const entry = await store.saveLedgerEntry({
        employeeId,
        date: dateInput.value,
        type,
        hours,
        amount,
        notes
      });
      if (ledgerFilter.value !== employeeId) ledgerFilter.value = employeeId;
      renderLedger();
      form.reset();
      dateInput.value = localDateInputValue();
      typeSelect.value = 'normal';
      updateTypeInputs();
      employeeSelect.value = employeeId;
      ledgerEntryStatus.textContent = entry.archivedOnZero ?
        'Balance settled at $0.00. Ledger history was archived; view it in Ledger archive.' :
        '';
    } catch (error) {
      console.error('Unable to save ledger entry:', error);
      if (error.entrySaved) {
        form.reset();
        dateInput.value = localDateInputValue();
        typeSelect.value = 'normal';
        updateTypeInputs();
        employeeSelect.value = employeeId;
        if (ledgerFilter.value !== employeeId) ledgerFilter.value = employeeId;
        renderLedger();
        ledgerEntryStatus.textContent = error.message;
        return;
      }
      window.alert(error.message || 'Unable to save this ledger entry. Please try again.');
    } finally {
      submitButton.disabled = false;
    }
  });
  
  // One delegated handler serves desktop, mobile, and calendar buttons rebuilt by renderLedger.
  async function handleLedgerAction(event) {
    const editButton = event.target.closest('.edit-ledger-btn[data-id]');
    if (editButton) {
      const entry = store.ledger.getEntry(editButton.dataset.id);
      openEditDialog(entry, editButton);
      return;
    }
    const button = event.target.closest('.delete-btn[data-id]');
    if (!button) return;
    button.disabled = true;
    const previousArchiveCount = store.recentlyArchivedLedgerIds.length;
    try {
      await store.deleteLedgerEntry(button.dataset.id);
      renderLedger();
      if (store.recentlyArchivedLedgerIds.length > previousArchiveCount) {
        ledgerEntryStatus.textContent = 'Balance settled at $0.00. Ledger history was archived; view it in Ledger archive.';
      }
    } catch (error) {
      console.error('Unable to delete ledger entry:', error);
      if (error.entrySaved) {
        renderLedger();
        ledgerEntryStatus.textContent = error.message;
        return;
      }
      button.disabled = false;
      window.alert('This ledger entry could not be deleted. Please try again.');
    }
  }
  
  tableBody.addEventListener('click', handleLedgerAction);
  mobileList.addEventListener('click', handleLedgerAction);
  document.getElementById('ledger-calendar-view').addEventListener('click', handleLedgerAction);
});

// Let the archive page reuse the existing tested formats without copying the export implementations.
export {
  ledgerItemLabel,
  formatLedgerCsv,
  createLedgerCsvBlob,
  createLedgerWorkbookBlob,
  createLedgerPrintDocument,
  saveLedgerPdfWithAppMint,
  openLedgerPrintWindow,
  ledgerDownloadFilename
};
