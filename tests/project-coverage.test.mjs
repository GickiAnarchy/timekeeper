import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// All checks read source artifacts from the repository root so this suite validates
// the files that are shipped, not a copied fixture or the test runner's cwd.
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Embedded pages are discovered rather than hard-coded: adding a new HTML page
// automatically subjects it to the shared accessibility/runtime contract.
const htmlDirectory = join(projectRoot, 'html');
const embeddedPages = readdirSync(htmlDirectory)
  .filter(file => file.endsWith('.html'))
  .sort();

// Centralize UTF-8 source loading. Callers pass repository-relative path segments;
// the helper has no side effects beyond reading the current working tree.
const readProjectFile = (...parts) => readFileSync(join(projectRoot, ...parts), 'utf8');

// Page-discovery contract: every embedded document must load the shared keyboard helper so focus/viewport behavior is consistent.
test('every embedded project page loads the shared keyboard-visibility helper', () => {
  assert.ok(embeddedPages.length > 0, 'expected embedded HTML pages');
  for (const file of embeddedPages) {
    const markup = readProjectFile('html', file);
    assert.match(markup, /<script\b(?=[^>]*\btype=["']module["'])(?=[^>]*\bsrc=["']\.\.\/scripts\/keyboard\.mjs["'])[^>]*>/i, file);
  }
});

// Shell wiring contract: the outer page must observe iframe focus and visual viewport changes used by mobile keyboard handling.
test('the parent shell monitors keyboard focus and viewport changes in its active iframe', () => {
  const script = readProjectFile('scripts', 'index.js');
  assert.match(script, /mainIframe\?\.contentDocument\?\.activeElement/);
  assert.match(script, /frameDocument\.addEventListener\('focusin'/);
  assert.match(script, /visualViewport\?\.addEventListener\('resize'/);
});

// Navigation and footer contract: privileged settings stay reachable from Settings while the public shell keeps its intended download/footer layout.
test('Admin Settings is linked from Settings, not the footer, and the Android download link remains centered', () => {
  const markup = readProjectFile('index.html');
  const settingsMarkup = readProjectFile('html', 'settings.html');
  const peopleMarkup = readProjectFile('html', 'basic-data.html');
  const stylesheet = readProjectFile('styles', 'style.css');
  assert.match(settingsMarkup, /<a class="settings-admin-link" href="admin-settings\.html" target="main-content">Open Admin Settings<\/a>/);
  assert.doesNotMatch(peopleMarkup, /href="admin-settings\.html"/);
  assert.match(peopleMarkup, /open Admin Settings from the Settings page/i);
  assert.doesNotMatch(markup, /href="html\/admin-settings\.html"/);
  assert.match(markup, /<span class="site-footer-link">© 2026 GickiStudios<\/span>/);
  assert.match(markup, /<a class="site-footer-app-link" href="https:\/\/github\.com\/GickiAnarchy\/timekeeper\/releases\/download\/[^"]+"[^>]*><u>Get the app<\/u><\/a>/);
  assert.match(markup, /<div class="site-footer-meta">[\s\S]*?Timekeeping made simple[\s\S]*?version-badge/);
  assert.match(stylesheet, /\.site-footer-link\s*\{\s*color:\s*inherit;\s*text-decoration:\s*none;/);
  assert.match(stylesheet, /\.site-footer-app-link\s*\{[^}]*justify-self:\s*center;[^}]*\}/);
});

// Accessibility contract: sortable table headers need semantic column scope, declared type, and an operable visible control.
test('every native data table has accessible sortable controls for each sortable column', () => {
  const tablePages = ['invoice.html', 'payledger.html'];
  for (const file of tablePages) {
    const markup = readProjectFile('html', file);
    const tables = [...markup.matchAll(/<table\b[\s\S]*?<\/table>/gi)];
    assert.ok(tables.length > 0, `${file} should contain a data table`);
    for (const [table] of tables) {
      const sortableHeaders = [...table.matchAll(/<th\b([^>]*)>([\s\S]*?)<\/th>/gi)]
        .filter(([, attributes]) => /\bdata-sort-key=/.test(attributes));
      assert.ok(sortableHeaders.length > 0, `${file} should declare sortable data columns`);
      for (const [, attributes, content] of sortableHeaders) {
        assert.match(attributes, /\bscope="col"/i, `${file} sortable header should identify its column`);
        assert.match(attributes, /\bdata-sort-type="(?:text|date|number)"/i, `${file} sortable header should declare its sort type`);
        assert.match(content, /<button\b[^>]*class="[^"]*table-sort-button[^"]*"[^>]*>[\s\S]*?table-sort-indicator[\s\S]*?<\/button>/i,
          `${file} sortable header should contain a button and visible direction indicator`);
      }
    }
  }
});

// Invoice rendering contract: labor is grouped for readable totals but retains expandable shift detail and rate-driven repricing.
test('invoice labor rows group by employee but retain expandable shift details and reprice paid invoices', () => {
  const invoiceMarkup = readProjectFile('html', 'invoice.html');
  const invoiceScript = readProjectFile('scripts', 'invoice.js');
  const model = readProjectFile('scripts', 'models.js');
  assert.match(invoiceScript, /groupInvoiceItemsByType\(invoice\.items, store\.shifts, store\.employees\)/);
  assert.match(invoiceScript, /className = 'invoice-type-details'/);
  assert.match(invoiceScript, /className = 'invoice-shift-details'/);
  assert.match(invoiceScript, /querySelectorAll\('tr\[data-invoice-row\]'\)/);
  assert.match(readProjectFile('scripts', 'domain.mjs'), /groupInvoiceItemsByEmployee\(localItems, shifts, employees\)/);
  assert.match(invoiceMarkup, /one labor total per employee; expand the row to see every linked shift/i);
  const rateUpdate = model.slice(model.indexOf('async updateCustomerAndLinkedInvoices'), model.indexOf('async deleteCustomer', model.indexOf('async updateCustomerAndLinkedInvoices')));
  assert.match(rateUpdate, /repriceInvoiceShiftItems\(invoice, updates\.billingRate, this\.shifts\)/);
  assert.match(rateUpdate, /batch\.update\(doc\(db, "invoices", invoice\.id\), \{ items \}\)/);
  assert.doesNotMatch(rateUpdate, /invoice\.isPaid/);
});

// Ledger summary contract: desktop and mobile views expose the same balance and total-hours information.
test('employee ledger footer includes a separate total-hours summary after the balance', () => {
  const markup = readProjectFile('html', 'payledger.html');
  const script = readProjectFile('scripts', 'ledger.js');
  const styles = readProjectFile('styles', 'ledger.css');
  assert.match(markup, /id="ledger-hours-total"/);
  assert.match(markup, /<strong>Total hours<\/strong>[\s\S]*?id="ledger-hours-total"/);
  assert.match(markup, /data-sort-key="balance"[\s\S]*?Running balance/);
  assert.match(script, /sumLedgerHours\(entries\)/);
  assert.match(script, /const runningBalances = ledgerRunningBalances\(entries\)/);
  assert.match(script, /Running balance: \$\{formatLedgerBalance\(runningBalance\)\}/);
  assert.match(markup, /<section id="ledger-mobile-summary"[^>]*\bhidden>[\s\S]*?id="ledger-mobile-balance"[\s\S]*?id="ledger-mobile-hours"/);
  assert.match(styles, /@media \(max-width: 700px\)[\s\S]*?\.ledger-mobile-summary:not\(\[hidden\]\)[\s\S]*?display: grid/);
  assert.match(script, /mobileBalance\.textContent = balanceText/);
  assert.match(script, /mobileHours\.textContent = `\$\{totalHours\.toFixed\(2\)\} h`/);
});

// Ledger-entry workflow contract: a completed shift can be persisted and immediately offered for adjustment.
test('employee ledger can add completed shifts and offer adjustments to the new entry', () => {
  const markup = readProjectFile('html', 'payledger.html');
  const script = readProjectFile('scripts', 'ledger.js');
  const model = readProjectFile('scripts', 'models.js');
  const domain = readProjectFile('scripts', 'domain.mjs');
  assert.match(markup, /id="shift-ledger-form"/);
  assert.match(markup, /id="ledger-shift-select"/);
  assert.match(script, /Would you like to adjust this ledger entry\?/);
  assert.match(script, /openEditDialog\(entry/);
  assert.match(model, /async saveShiftToLedger\(shiftId\)/);
  assert.match(model, /already been added to the ledger/);
  assert.match(domain, /sourceShiftId: String\(shiftId\)/);
});

// Export/edit contract: ledger statements support the printable PDF path and preserve adjustment semantics during edits.
test('employee ledger offers a printable PDF statement and preserves adjustment type in edits', () => {
  const markup = readProjectFile('html', 'payledger.html');
  const script = readProjectFile('scripts', 'ledger.js');
  const domain = readProjectFile('scripts', 'domain.mjs');
  assert.match(markup, /option value="pdf">PDF statement/);
  assert.match(markup, /id="edit-ledger-type"[\s\S]*?option value="adjustment">Adjustment/);
  assert.match(script, /openLedgerPrintWindow\(exportData\)/);
  assert.match(script, /thead \{ display: table-header-group; \}/);
  assert.match(script, /counter\(page\)/);
  assert.match(domain, /type === 'advance' \|\| type === 'adjustment'/);
});

// Native PDF contract: AppMint saves directly to Downloads and exposes a failure path instead of opening a print popup.
test('employee ledger saves AppMint PDFs directly to Downloads without opening a print popup', () => {
  const script = readProjectFile('scripts', 'ledger.js');
  assert.match(script, /window\.AppMint\?\.pdf\?\.fromHtml/);
  assert.match(script, /saveLedgerPdfWithAppMint\(exportData, fileName, window\.AppMint\)/);
  assert.match(script, /const options = \{ fileName, pageSize: 'Letter', save: 'downloads' \}/);
  assert.match(script, /if \(data\.archiveHistory\) options\.landscape = true/);
  assert.match(script, /ledgerDownloadFilename\(owner, 'pdf'\)/);
  assert.match(script, /PDF save failed:/);
});

// Shift validation contract: equal timestamps are reserved for non-work records while work records remain strictly ordered.
test('shift edits allow equal times only for non-work records and retain strict work validation', () => {
  const model = readProjectFile('scripts', 'models.js');
  const domain = readProjectFile('scripts', 'domain.mjs');
  const shiftScript = readProjectFile('scripts', 'shifts.js');
  const updateShift = model.slice(model.indexOf('async updateShift('), model.indexOf('async markShiftPlannedJobsPrompted'));

  assert.match(updateShift, /normalizeShiftRecord\(/);
  assert.match(updateShift, /isNotWork/);
  assert.match(domain, /if \(end\.getTime\(\) < start\.getTime\(\) \|\| \(!isNotWork && end\.getTime\(\) === start\.getTime\(\)\)\)/);
  assert.match(shiftScript, /!start \|\| !end \|\| Number\.isNaN\(start\.getTime\(\)\)/);
});

// Persistence contract: save, import, export, backup preview, and restore share normalization and retain non-work metadata.
test('shift persistence, imports, and backups share strict validation and retain non-work flags', () => {
  const model = readProjectFile('scripts', 'models.js');
  const saveShift = model.slice(model.indexOf('async saveShift('), model.indexOf('async saveShifts('));
  const saveShifts = model.slice(model.indexOf('async saveShifts('), model.indexOf('async deleteShift('));
  const shiftExport = model.slice(model.indexOf('exportShiftData('), model.indexOf('async importShiftData('));
  const shiftImport = model.slice(model.indexOf('async importShiftData('), model.indexOf('exportFullBackup('));
  const backupExport = model.slice(model.indexOf('exportFullBackup('), model.indexOf('previewFullBackup('));
  const backupPreview = model.slice(model.indexOf('previewFullBackup('), model.indexOf('async restoreFullBackup('));
  const backupRestore = model.slice(model.indexOf('async restoreFullBackup('), model.indexOf('// PLANNED JOBS'));

  assert.match(saveShift, /normalizeShiftRecord\(shift, \{ allowOpen: true \}\)/);
  assert.match(saveShifts, /normalizeShiftRecords\(shifts, \{ allowOpen: true \}\)/);
  assert.match(shiftImport, /normalizeShiftRecords\(parsed,[\s\S]*?employeeIds:[\s\S]*?for \(const \{ id, \.\.\.data \} of normalizedShifts\)/);
  assert.match(shiftExport, /isNotWork: Boolean\(s\.isNotWork\)/);
  assert.match(backupExport, /isNotWork: Boolean\(shift\.isNotWork\)/);
  assert.match(backupPreview, /normalizeShiftRecords\(backup\.data\.shifts,[\s\S]*?employeeIds:[\s\S]*?customerIds:/);
  assert.match(backupRestore, /const normalizedShiftRecords = normalizeShiftRecords/);
  assert.match(backupRestore, /key === 'shifts' \? normalizedShiftRecords : backup\.data\[key\]/);
});

// Atomic mutation contract: deletion and index repair must commit together before local state changes.
test('ledger deletion and reindexing share one guarded Firestore batch before local mutation', () => {
  const model = readProjectFile('scripts', 'models.js');
  const deletion = model.slice(model.indexOf('async deleteLedgerEntry('), model.indexOf('// INVOICE --'));
  const commitPosition = deletion.indexOf('await commitBatch(batch');
  const localMutationPosition = deletion.indexOf('this.ledger.deleteEntry(entryId)');

  assert.match(deletion, /planLedgerEntryDeletion\(this\.ledger\.entries, entryId\)/);
  assert.match(deletion, /affectedEntries\.length \+ 1 > 500/);
  assert.match(deletion, /batch\.delete\(doc\(db, "ledgerRows", entryId\)\)/);
  assert.match(deletion, /batch\.update\(ref, \{ index \}\)/);
  assert.equal((deletion.match(/await commitBatch\(batch/g) || []).length, 1);
  assert.ok(commitPosition >= 0 && localMutationPosition > commitPosition, 'local state should change only after the atomic Firestore commit');
  assert.doesNotMatch(deletion, /await deleteDoc/);
});

// Archive contract: settled ledgers remain browsable and represented in both durable rows and backup data.
test('settled employee ledgers are archived and browsable without losing backup coverage', () => {
  const shell = readProjectFile('index.html');
  const archiveMarkup = readProjectFile('html', 'ledger-archive.html');
  const archiveScript = readProjectFile('scripts', 'ledger-archive.js');
  const model = readProjectFile('scripts', 'models.js');
  const domain = readProjectFile('scripts', 'domain.mjs');
  const settings = readProjectFile('html', 'settings.html');

  assert.match(shell, /data-page="html\/ledger-archive\.html" data-title="Ledger archive"/);
  assert.match(archiveMarkup, /id="archive-employee-filter"/);
  assert.match(archiveMarkup, /id="archive-download-format"/);
  assert.match(archiveMarkup, /id="download-all-archives"[^>]*>Download entire history/);
  assert.match(archiveScript, /store\.ledgerArchiveRows/);
  assert.match(archiveScript, /sortLedgerEntriesChronologically\(store\.ledgerArchiveRows/);
  assert.match(archiveScript, /ledgerRunningBalances\(rows\)/);
  assert.match(archiveScript, /Running balance:/);
  assert.match(archiveScript, /buildArchiveExportData/);
  assert.match(archiveScript, /data-archive-download/);
  assert.match(archiveScript, /createLedgerCsvBlob\(formatLedgerCsv\(exportData\)\)/);
  assert.match(archiveScript, /createLedgerWorkbookBlob\(exportData\)/);
  assert.match(archiveScript, /saveLedgerPdfWithAppMint\(exportData, fileName, window\.AppMint\)/);
  assert.match(archiveScript, /openLedgerPrintWindow\(exportData\)/);
  assert.match(domain, /export function ledgerBalanceCents/);
  assert.match(model, /async archiveSettledLedger\(employeeId\)/);
  assert.match(model, /ledgerArchives/);
  assert.match(model, /ledgerArchiveRows/);
  assert.match(model, /resumePendingLedgerArchives/);
  assert.match(model, /ledgerArchiveRows: this\.ledgerArchiveRows/);
  assert.match(settings, /archived ledger history/);
});

// Clock-out contract: only a failed shift save can restore the optimistic clock state;
// an optional ledger error stays visible as a separate warning after success.
test('clock-out preserves a saved shift when its optional ledger write fails', () => {
  const clock = readProjectFile('scripts', 'clock.js');
  const model = readProjectFile('scripts', 'models.js');
  const handlerStart = clock.indexOf("activeShiftsList.addEventListener('click'");
  const handlerEnd = clock.indexOf("if (e.target.classList.contains('start-break-btn'))", handlerStart);
  const clockOutHandler = clock.slice(handlerStart, handlerEnd);
  const clockOutStoreMethod = model.slice(model.indexOf('async saveClockOutShift('), model.indexOf('async saveShifts(', model.indexOf('async saveClockOutShift(')));

  assert.ok(handlerStart >= 0 && handlerEnd > handlerStart, 'clock-out handler should exist');
  assert.match(clockOutHandler, /await store\.saveClockOutShift\(shiftToStop\)/);
  assert.match(clockOutHandler, /Shift was clocked out, but its ledger entry could not be saved/);
  assert.match(clockOutHandler, /shiftToStop\.clockOutTime = previousClockOut/);
  assert.match(clockOutStoreMethod, /await this\.saveShift\(shift\)/);
  assert.match(clockOutStoreMethod, /try \{\s*await this\.saveShiftToLedger\(shift\.id\)/);
  assert.match(clockOutStoreMethod, /return \{ ledgerError \}/);
});

// Authentication/UI contract: the default shell is usable without login while approved admin affordances remain narrowly gated.
test('the workspace opens to Home with no login UI and shows an active-admin badge only for the approved owner', () => {
  const markup = readProjectFile('index.html');
  const sharedAdminScript = readProjectFile('scripts', 'admin.js');
  const sharedStylesheet = readProjectFile('styles', 'style.css');
  const embeddedStylesheet = readProjectFile('styles', 'ui.css');

  assert.match(markup, /<iframe[^>]*src="html\/home\.html"/);
  assert.doesNotMatch(markup, /sign.?in|sign.?out|password|guest-access-badge|owner-access-badge/i);
  assert.match(markup, /id="admin-access-badge"[^>]*hidden>Admin privileges/);
  assert.match(markup, /scripts\/admin\.js\?v=admin-auth-persistence-1/);
  assert.match(sharedAdminScript, /prepareDailyQuotesAdminSignIn\(\)/);
  assert.match(sharedAdminScript, /observeDailyQuotesAdminSession/);
  assert.match(sharedAdminScript, /isDailyQuotesAdmin\(user\)/);
  assert.match(sharedStylesheet, /\.admin-access-badge\s*\{[^}]*position:\s*fixed;[^}]*left:\s*0;[^}]*bottom:\s*0/);
  assert.doesNotMatch(sharedStylesheet + embeddedStylesheet, /data-owner-only|data-owner=/i);

  for (const file of embeddedPages) {
    const page = readProjectFile('html', file);
    assert.doesNotMatch(page, /data-owner-only|data-owner=/i, `${file} should not use legacy owner markers`);
    if (/data-admin-only/.test(page)) {
      assert.match(page, /scripts\/admin\.js\?v=admin-auth-persistence-1/, `${file} should load the shared admin controller`);
    }
  }
});

// Data-layer contract: the model writes canonical Firestore collections directly, with no obsolete request/projection indirection.
test('the app writes directly to its canonical Firestore collections without request or projection layers', () => {
  const model = readProjectFile('scripts', 'models.js');
  assert.match(model, /collection\(db, "employees"\)/);
  assert.match(model, /collection\(db, "customers"\)/);
  assert.match(model, /collection\(db, "shifts"\)/);
  assert.match(model, /collection\(db, "invoices"\)/);
  assert.match(model, /collection\(db, "payments"\)/);
  assert.match(model, /collection\(db, "ledgerRows"\)/);
  assert.match(model, /collection\(db, "planned"\)/);
  assert.match(model, /setDoc\(doc\(db, "shifts", id\), data\)/);
  assert.doesNotMatch(model, /publicEmployees|publicCustomers|publicShifts|changeRequests|getCurrentOwner|requireRecentOwnerReauthentication/);
});

// Clock workflow contract: a touch-friendly multi-employee picker feeds the store's batch shift persistence API.
test('the no-login clock screen offers an accessible touch-friendly multi-employee checklist', () => {
  const clockMarkup = readProjectFile('html', 'clock.html');
  const clockScript = readProjectFile('scripts', 'clock.js');
  const clockStyles = readProjectFile('styles', 'clock.css');
  const model = readProjectFile('scripts', 'models.js');
  const picker = readProjectFile('scripts', 'employee-picker.mjs');
  assert.match(clockMarkup, /<details class="employee-picker" id="employee-picker">[\s\S]*?<summary[^>]*aria-describedby="employee-picker-help"[^>]*>[\s\S]*?id="employee-selection-count"[^>]*aria-live="polite"[\s\S]*?<fieldset id="employee-options"/);
  assert.match(clockMarkup, /Choose one or more employees\. Everyone selected will clock in together\./);
  assert.doesNotMatch(clockMarkup, /<select id="emp-select"/);
  assert.match(clockScript, /checkbox\.name = 'employeeIds'/);
  assert.match(clockScript, /employeeSelectionCount\.textContent = employeeSelectionLabel\(checked\.length\)/);
  assert.match(clockScript, /selectedEmployeeIds\(employeeInputs\)/);
  assert.match(picker, /input => input\?\.checked \? input\.value : ''/);
  assert.match(clockStyles, /\.employee-option \{[^}]*min-height: 48px/);
  assert.match(clockStyles, /\.employee-picker > summary:focus-visible/);
  assert.match(clockMarkup, /id="clock-in-button"/);
  assert.match(clockScript, /saveShifts\(shifts\)/);
  assert.match(model, /async saveShifts\(shifts\)/);
  assert.match(model, /async saveShift\(shift\)/);
});

// Planned Jobs navigation contract: missing-customer guidance points to People Data while profile editing stays in Admin Settings.
test('Planned Jobs sends missing-customer setup to People Data and keeps profile editing in Admin Settings', () => {
  const plannedMarkup = readProjectFile('html', 'planned.html');
  const plannedScript = readProjectFile('scripts', 'planned.js');
  const plannedStyles = readProjectFile('styles', 'planned.css');
  const peopleMarkup = readProjectFile('html', 'basic-data.html');
  const adminMarkup = readProjectFile('html', 'admin-settings.html');

  assert.match(plannedMarkup, /id="customer-help"/);
  assert.match(plannedScript, /customerLink\.href = 'basic-data\.html'/);
  assert.match(plannedScript, /customerLink\.target = 'main-content'/);
  assert.match(plannedScript, /Profile details remain editable in Admin Settings\./);
  assert.match(plannedScript, /submitButton\.disabled = !hasCustomers/);
  assert.match(plannedStyles, /\.customer-management-link/);
  assert.match(peopleMarkup, /Adding and deleting records stays here/);
  assert.match(adminMarkup, /Edit employee and customer profiles here/);
  assert.doesNotMatch(readProjectFile('index.html'), /data-page="html\/basic-data\.html"/);
});

// Rules-source contract: the checked-in policy keeps reads public, protects ledger surfaces, and preserves other public writes.
test('Firestore rules keep reads public, restrict ledger writes to the owner, and preserve other public writes', () => {
  const rules = readProjectFile('firestore.rules');
  assert.match(rules, /match \/\{collection\}\/\{document=\*\*\}/);
  assert.match(rules, /allow read: if true;/);
  assert.match(rules, /collection != 'appSettings' &&\s*collection != 'ledgerRows' &&\s*collection != 'ledgerArchives' &&\s*collection != 'ledgerArchiveRows'/);
  for (const collection of ['ledgerRows', 'ledgerArchives', 'ledgerArchiveRows']) {
    assert.ok(rules.includes(`match /${collection}/{ledgerDocument=**}`), `${collection} should have an explicit protected match`);
  }
  assert.match(rules, /allow write: if isApprovedOwner\(\);/);
  assert.match(rules, /match \/appSettings\/\{settingsDocument\}/);
  assert.match(rules, /settingsDocument != 'dailyQuotes' \|\| isApprovedOwner\(\)/);
  assert.match(rules, /request\.auth != null && request\.auth\.uid == 'N9fh9kr98neSYBSNdyDHBZn9IGv1'/);
  assert.match(rules, /match \/appSettings\/\{settingsDocument\}\/\{subcollection\}\/\{nestedDocument=\*\*\}/);
  assert.doesNotMatch(rules, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if true;/);
});

// Disclosure contract: secondary add forms and shift tools start collapsed while remaining native and keyboard accessible.
test('inline add forms and shift-management sections use collapsed native disclosures', () => {
  const people = readProjectFile('html', 'basic-data.html');
  const ledger = readProjectFile('html', 'payledger.html');
  const invoice = readProjectFile('html', 'invoice.html');
  const sharedStyles = readProjectFile('styles', 'ui.css');

  assert.match(people, /<details class="form-container add-form-disclosure">\s*<summary>Add Employee<\/summary>\s*<form class="add-form" id="add-emp-form">/);
  assert.match(people, /<details class="form-container add-form-disclosure">\s*<summary>Add Customer<\/summary>\s*<form class="add-form" id="add-cust-form">/);
  assert.match(ledger, /<details class="form-container shift-ledger-container">\s*<summary[^>]*>Add completed shift<\/summary>[\s\S]*?<form id="shift-ledger-form">/);
  assert.match(ledger, /<details class="form-container ledger-add-container">\s*<summary>Add manual entry<\/summary>\s*<form id="ledger-form">/);
  assert.doesNotMatch(ledger, /<details\b[^>]*\bopen(?:\s|>)/i);
  assert.match(invoice, /<details class="shift-link-panel">\s*<summary[^>]*>[\s\S]*?Work shifts and labor[\s\S]*?<\/summary>[\s\S]*?id="shift-link-list"/);
  assert.match(sharedStyles, /summary:focus-visible/);
});

// Ledger layout contract: add actions precede a compact sortable table without forcing mobile users into horizontal scrolling.
test('ledger add controls stay collapsed above a compact, readable table', () => {
  const ledger = readProjectFile('html', 'payledger.html');
  const styles = readProjectFile('styles', 'ledger.css');
  const actionsStart = ledger.indexOf('<section class="ledger-add-actions"');
  const tableStart = ledger.indexOf('<div class="table-div">');
  assert.ok(actionsStart >= 0 && actionsStart < tableStart, 'add controls should precede the table');

  const actionSection = ledger.slice(actionsStart, tableStart);
  assert.match(actionSection, /<details class="form-container shift-ledger-container">/);
  assert.match(actionSection, /<details class="form-container ledger-add-container">/);
  assert.match(actionSection, /<h2>Add to this ledger<\/h2>/);
  assert.doesNotMatch(actionSection, /<details\b[^>]*\bopen(?:\s|>)/i);
  assert.match(ledger, /data-sort-key="item" data-sort-type="text"[\s\S]*?<span class="table-sort-label">Item<\/span>/);
  assert.match(styles, /\.ledger-add-actions \{[^}]*background: var\(--green-soft\)[^}]*border: 1px solid var\(--green-line\)/);
  assert.match(styles, /th, td \{ padding: 6px 10px;[^}]*font-size: 12px/);
  assert.match(styles, /@media \(max-width: 480px\)[\s\S]*?#ledger-table th, #ledger-table td \{[^}]*font-size: 13px/);
  assert.match(styles, /\.ledger-row-actions \{[^}]*flex-wrap: nowrap/);
  assert.match(styles, /\.edit-ledger-btn, \.delete-btn \{ min-height: 32px/);
});

// Home contract: the launchpad links to core workflows and derives near-term job and ledger summaries from shared data.
test('Home is a task-oriented launchpad for shifts, jobs due soon, and ledger work', () => {
  const home = readProjectFile('html', 'home.html');
  const script = readProjectFile('scripts', 'home.js');
  const ledger = readProjectFile('scripts', 'ledger.js');
  assert.match(home, /href="clock\.html" target="main-content"/);
  assert.match(home, /href="planned\.html" target="main-content"/);
  assert.match(home, /id="ledger-work-list"/);
  assert.match(home, /href="payledger\.html" target="main-content"/);
  assert.match(script, /await store\.loadPageData\(\{[^}]*ledger: true[^}]*planned: true/);
  assert.match(script, /plannedJobUrgency\(job\)\.daysAway/);
  assert.match(script, /daysAway <= 7/);
  assert.match(script, /ledgerBalanceCents\(entries\)/);
  assert.match(script, /payledger\.html\?employee=/);
  assert.match(ledger, /requestedEmployeeId/);
});

// Home mutation contract: the overview binds its bulk clock-out handler in scope and persists all active shifts through the batch API.
test('Home Clock Out All binds in render scope and persists active shifts through the store batch API', () => {
  const script = readProjectFile('scripts', 'home.js');
  const overviewStart = script.indexOf('function renderOverview()');
  const overviewEnd = script.indexOf('function renderPlannedJobs()', overviewStart);
  assert.ok(overviewStart >= 0 && overviewEnd > overviewStart, 'expected a Home overview render function');
  const overview = script.slice(overviewStart, overviewEnd);
  assert.match(overview, /clockOutAllBtn\.addEventListener\('click'/);
  assert.match(overview, /await store\.saveShifts\(activeShifts\)/);
  assert.doesNotMatch(overview, /shift\.saveShift\(/);
  assert.match(overview, /previousStates\.forEach/);
  assert.doesNotMatch(script.slice(overviewEnd), /\bclockOutAllBtn\b/);
});

// Daily-quote contract: admin CRUD persists the shared list that Home loads and selects for display.
test('Admin Settings manages the shared daily quote list displayed on Home', () => {
  const adminMarkup = readProjectFile('html', 'admin-settings.html');
  const adminScript = readProjectFile('scripts', 'admin.js');
  const homeScript = readProjectFile('scripts', 'home.js');
  const model = readProjectFile('scripts', 'models.js');

  assert.match(adminMarkup, /id="quote-text"/);
  assert.match(adminMarkup, /id="quote-author"/);
  assert.match(adminMarkup, /id="quote-work"/);
  assert.match(adminMarkup, /id="quote-source"/);
  assert.match(adminScript, /loadDailyQuotes\(\)/);
  assert.match(adminScript, /saveDailyQuotes\(nextQuotes\)/);
  assert.match(adminScript, /dataset\.action = 'edit'/);
  assert.match(adminScript, /dataset\.action = 'delete'/);
  assert.match(model, /doc\(db, \.\.\.DAILY_QUOTES_DOCUMENT\)/);
  assert.match(homeScript, /loadDailyQuotes\(\)/);
  assert.match(homeScript, /selectDailyQuote\(new Date\(\), dailyQuotes\)/);
});

// Admin-auth contract: the approved Firebase owner is prompted, persisted safely, and rejected sessions are routed home.
test('Admin Settings prompts for the approved Firebase owner and routes rejected access to Home', () => {
  const adminMarkup = readProjectFile('html', 'admin-settings.html');
  const adminScript = readProjectFile('scripts', 'admin.js');
  const authScript = adminScript;

  assert.match(adminMarkup, /<dialog[^>]*id="owner-auth-dialog"/);
  assert.match(adminMarkup, /id="owner-auth-email"[^>]*type="email"/);
  assert.match(adminMarkup, /id="owner-auth-password"[^>]*type="password"/);
  assert.match(adminMarkup, /id="admin-content" hidden/);
  assert.match(adminScript, /authDialog\.showModal\(\)/);
  assert.match(adminScript, /authApi\.isDailyQuotesAdmin\(user\)/);
  assert.match(adminScript, /authDialog\.addEventListener\('cancel'/);
  assert.match(adminScript, /new URL\('home\.html'/);
  assert.match(adminScript, /const currentUser = await authApi\.prepareDailyQuotesAdminSignIn\(\)/);
  assert.match(adminScript, /showAdminContent\(\)/);
  assert.match(authScript, /api\.signInWithEmailAndPassword\(auth, email, password\)/);
  assert.match(authScript, /setAdminAuthPersistence\(api, auth\)/);
  assert.match(authScript, /api\.indexedDBLocalPersistence/);
  assert.match(authScript, /api\.browserSessionPersistence/);
  assert.match(authScript, /describeAdminAuthError\(error\)/);
  assert.match(authScript, /observeDailyQuotesAdminSession/);
  assert.doesNotMatch(authScript, /inMemoryPersistence/);
  const prepareSession = authScript.match(/export async function prepareDailyQuotesAdminSignIn\(\) \{([^}]*)\}/)?.[1] || '';
  assert.doesNotMatch(prepareSession, /signOut/);
  assert.match(authScript, /DAILY_QUOTES_OWNER_UID = 'N9fh9kr98neSYBSNdyDHBZn9IGv1'/);
  assert.match(authScript, /watchAdminOnlyControls/);
  assert.match(authScript, /initializeAdminSectionToggles/);
  assert.doesNotMatch(authScript, /admin-auth\.mjs|admin-controls\.mjs|admin-page-controls\.mjs|admin-section-toggles\.mjs/);
});

// Authorization UI contract: mutation controls are admin-only, while filters, sorting, and read-only archive tools remain available.
test('ledger mutation controls are admin-only while read-only ledger tools stay available', () => {
  const ledgerMarkup = readProjectFile('html', 'payledger.html');
  const ledgerScript = readProjectFile('scripts', 'ledger.js');
  const archiveMarkup = readProjectFile('html', 'ledger-archive.html');
  const settingsMarkup = readProjectFile('html', 'settings.html');

  assert.match(ledgerMarkup, /class="ledger-admin-control-group ledger-add-control-group" data-admin-only/);
  assert.match(ledgerMarkup, /class="ledger-admin-control-group ledger-edit-control-group" data-admin-only/);
  assert.match(ledgerScript, /group\.dataset\.adminOnly = ''/);
  assert.match(ledgerScript, /makeAdminControlGroup\('ledger-row-actions/);
  assert.match(ledgerScript, /makeAdminControlGroup\('ledger-mobile-actions/);
  assert.match(archiveMarkup, /class="archive-admin-control" data-admin-only/);
  assert.match(settingsMarkup, /class="backup-restore-control" data-admin-only/);
  assert.doesNotMatch(settingsMarkup.match(/id="download-backup-btn"[^>]*>/)?.[0] || '', /data-admin-only/);
  assert.match(ledgerMarkup, /id="ledger-employee-filter"/);
  assert.match(ledgerMarkup, /class="table-sort-button"/);
  assert.match(archiveMarkup, /id="archive-employee-filter"/);
});

// Shift-history layout contract: filters and the add action stay grouped near the top and become full-width on small screens.
test('Shift History keeps filters and its Add action together near the top', () => {
  const markup = readProjectFile('html', 'viewshifts.html');
  const styles = readProjectFile('styles', 'shifts.css');
  const toolbarMatch = markup.match(/<div\b(?=[^>]*\bclass=["'][^"']*\bshift-toolbar\b[^"']*["'])[^>]*>[\s\S]*?<\/div\s*>\s*<hr\b/i);
  assert.ok(toolbarMatch, 'the toolbar should remain grouped before the shift list');
  const toolbar = toolbarMatch[0];
  assert.match(toolbar, /id="emp-filter"/);
  assert.match(toolbar, /id="cust-filter"/);
  assert.match(toolbar, /id="paid-filter"/);
  assert.match(toolbar, /id="add-button"/);
  const toolbarRules = styles.match(/\.shift-toolbar\s*\{([^}]*)\}/)?.[1] || '';
  assert.match(toolbarRules, /(?:^|;)\s*display\s*:\s*grid\s*(?:;|$)/);
  const mobileButtonRules = styles.match(/@media\s*\(\s*max-width\s*:\s*680px\s*\)[\s\S]*?\.button-div button\s*\{([^}]*)\}/)?.[1] || '';
  assert.match(mobileButtonRules, /(?:^|;)\s*width\s*:\s*100%\s*(?:;|$)/);
  assert.match(mobileButtonRules, /(?:^|;)\s*min-height\s*:\s*44px\s*(?:;|$)/);
});

// Responsive-record contract: dense tables have expandable mobile-card alternatives across ledger, review, and invoice surfaces.
test('dense mobile records use expandable cards instead of horizontal scrolling', () => {
  const ledgerMarkup = readProjectFile('html', 'payledger.html');
  const ledgerScript = readProjectFile('scripts', 'ledger.js');
  const ledgerStyles = readProjectFile('styles', 'ledger.css');
  const reviewMarkup = readProjectFile('html', 'pay-period-review.html');
  const reviewScript = readProjectFile('scripts', 'pay-period-review.js');
  const reviewStyles = readProjectFile('styles', 'pay-period-review.css');
  const invoiceScript = readProjectFile('scripts', 'invoice.js');
  const invoiceStyles = readProjectFile('styles', 'invoices.css');

  assert.match(ledgerMarkup, /id="ledger-mobile-list"/);
  assert.match(ledgerScript, /className = 'ledger-mobile-card'/);
  assert.match(ledgerScript, /ledgerItemLabel\(entry, store\.shifts\)/);
  assert.doesNotMatch(ledgerScript, /Entry \$\{entry\.index\}/);
  assert.match(ledgerScript, /mobileList\.addEventListener\('click', handleLedgerAction\)/);
  assert.match(ledgerStyles, /@media \(max-width: 700px\)[\s\S]*?\.table-div \{ display: none/);
  assert.match(ledgerStyles, /\.ledger-mobile-card\s*>\s*summary[^}]*min-height:\s*54px/);

  assert.match(reviewMarkup, /id="review-people-mobile"/);
  assert.match(reviewMarkup, /id="review-shifts-mobile"/);
  assert.match(reviewScript, /function reviewCard\(/);
  assert.match(reviewStyles, /@media \(max-width: 760px\)[\s\S]*?\.review-table-wrap\s*\{\s*display:\s*none/);
  assert.match(reviewStyles, /\.review-mobile-card\s*>\s*summary[^}]*min-height:\s*52px/);

  assert.match(invoiceScript, /className = 'invoice-type-details'/);
  assert.match(invoiceStyles, /\.table-box \{ overflow: visible/);
  assert.match(invoiceStyles, /#inv-table, #inv-table thead, #inv-table tbody, #inv-table tfoot \{ display: block; width: 100%; min-width: 0/);
  assert.match(invoiceStyles, /\.invoice-type-details > summary \{ min-height: 52px/);
});
