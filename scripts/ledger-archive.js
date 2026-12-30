/*
 * Ledger archive page controller.
 *
 * The page reads archive summaries and their copied entry rows from the shared
 * store, then builds the view with DOM APIs rather than inserting HTML strings.
 * Archive records can be temporarily pending while the store finishes copying
 * historical entries, so the same load path is also exposed through the retry
 * control below.
 */
import { store } from './models.js';
import { ledgerRunningBalances, sortLedgerEntriesChronologically, signedLedgerAmount, sumLedgerHours } from './domain.mjs';
import {
  createLedgerCsvBlob,
  createLedgerWorkbookBlob,
  formatLedgerCsv,
  ledgerDownloadFilename,
  ledgerItemLabel,
  formatLedgerBalance,
  openLedgerPrintWindow,
  saveLedgerPdfWithAppMint
} from './ledger.js';

/*
 * Convert a persisted timestamp into the user's locale. Invalid or missing
 * values deliberately become a visible fallback instead of producing an
 * unreadable "Invalid Date" label. Called while each archive card is rendered.
 */
function formatDate(value) {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : 'Unknown date';
}

/*
 * Format one archived ledger row as a signed currency string. The domain
 * helper remains the source of truth for whether an entry is positive or
 * negative; this function only adds the display sign, dollar symbol, and cents.
 * renderArchive calls it for every visible entry row.
 */
function formatAmount(entry) {
  const amount = signedLedgerAmount(entry);
  return `${amount < 0 ? '-' : ''}$${Math.abs(amount).toFixed(2)}`;
}

/*
 * Small DOM factory used throughout rendering. It creates an element, applies
 * an optional class, and assigns text through textContent (which keeps stored
 * employee names and notes as text rather than executable markup). The caller
 * receives the node so it can append children or attach it to the page.
 */
function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// ARCHIVE DOWNLOAD DATA HELPER
/*
 * Convert selected archive headers and their saved rows into the common export
 * model used by the active ledger's tested CSV, XLSX, and PDF builders. The
 * explicit employee/archive context keeps a combined history understandable.
 */
function buildArchiveExportData(selectedArchives, archiveRows, labelItem, totalHoursForEntries, { includeArchiveTotals = false } = {}) {
  const archives = (Array.isArray(selectedArchives) ? selectedArchives : []).filter(Boolean);
  const rows = Array.isArray(archiveRows) ? archiveRows : [];
  const archiveById = new Map(archives.map(archive => [String(archive.id), archive]));
  const orderedArchives = archives
    .map((archive, sourceIndex) => ({ archive, sourceIndex }))
    .sort((left, right) => String(left.archive.archivedAt || '').localeCompare(String(right.archive.archivedAt || '')) || left.sourceIndex - right.sourceIndex);
  const archiveOrder = new Map(orderedArchives.map(({ archive }, index) => [String(archive.id), index]));

  const entries = rows
    .map((row, sourceIndex) => {
      const archive = archiveById.get(String(row.archiveId));
      if (!archive) return null;
      const timestamp = archive.archivedAt ? new Date(archive.archivedAt) : null;
      const archiveDate = timestamp && !Number.isNaN(timestamp.getTime())
        ? timestamp.toISOString()
        : String(archive.archivedAt || '');
      return {
        sourceIndex,
        entry: {
          ...row,
          employeeName: archive.employeeName || 'Unknown employee',
          archiveDate,
          archiveStatus: archive.status === 'pending' ? 'Pending' : 'Archived',
          itemLabel: labelItem(row, [])
        }
      };
    })
    .filter(Boolean)
    // A combined export is chronological across employees, just like the PDF;
    // same-day adjustments follow the other entries, with archive date breaking ties.
    .sort((left, right) => {
      const leftDate = String(left.entry.date || '');
      const rightDate = String(right.entry.date || '');
      if (leftDate !== rightDate) {
        if (!leftDate || !rightDate) return leftDate ? -1 : 1;
        return leftDate < rightDate ? -1 : 1;
      }
      const leftAdjustment = String(left.entry.type || '').toLowerCase() === 'adjustment';
      const rightAdjustment = String(right.entry.type || '').toLowerCase() === 'adjustment';
      if (leftAdjustment !== rightAdjustment) return leftAdjustment ? 1 : -1;
      const archiveDifference = (archiveOrder.get(String(left.entry.archiveId)) ?? Infinity) -
        (archiveOrder.get(String(right.entry.archiveId)) ?? Infinity);
      if (archiveDifference) return archiveDifference;
      return left.sourceIndex - right.sourceIndex;
    })
    .map(item => item.entry);

  // Keep each archive's own entry set and closing balance beside the combined export data.
  const archiveSummaries = includeArchiveTotals
    ? orderedArchives.map(({ archive }) => {
      const timestamp = archive.archivedAt ? new Date(archive.archivedAt) : null;
      const archiveDate = timestamp && !Number.isNaN(timestamp.getTime())
        ? timestamp.toISOString()
        : String(archive.archivedAt || '');
      const closingBalanceCents = Number(archive.balanceCents || 0);
      return {
        employeeName: archive.employeeName || 'Unknown employee',
        archiveDate,
        archiveStatus: archive.status === 'pending' ? 'Pending' : 'Archived',
        entries: entries.filter(entry => String(entry.archiveId) === String(archive.id)),
        closingBalance: Number.isFinite(closingBalanceCents) ? closingBalanceCents / 100 : 0
      };
    })
    : [];

  const balanceCents = archives.reduce((sum, archive) => {
    const cents = Number(archive.balanceCents || 0);
    return sum + (Number.isFinite(cents) ? cents : 0);
  }, 0);
  const owner = archives.length === 1 && !includeArchiveTotals
    ? `${archives[0].employeeName || 'Unknown employee'} ledger archive`
    : 'Entire ledger archive history';

  return {
    owner,
    entries,
    total: balanceCents / 100,
    totalHours: totalHoursForEntries(entries),
    archiveHistory: true,
    archiveCount: archives.length,
    includeArchiveTotals,
    archiveSummaries
  };
}
// END ARCHIVE DOWNLOAD DATA HELPER

/*
 * Wait until the deferred page modules can safely access the document. This
 * handler wires the filter and retry events, loads the store's employee and
 * archive data, and performs the initial render. The store load is attempted
 * before rendering, but the catch path intentionally still renders whatever
 * records are available and exposes the failure through the status message.
 */
document.addEventListener('DOMContentLoaded', async () => {
  const employeeFilter = document.getElementById('archive-employee-filter');
  const archiveList = document.getElementById('ledger-archive-list');
  const archiveStatus = document.getElementById('archive-status');
  const retryButton = document.getElementById('retry-archive-button');
  const downloadFormat = document.getElementById('archive-download-format');
  const downloadAllButton = document.getElementById('download-all-archives');

  try {
    await store.loadPageData({ employees: true, ledgerArchives: true, settleLedgerArchives: true });
  } catch (error) {
    console.error('Unable to load ledger archives:', error);
    archiveStatus.textContent = error.message || 'Unable to load archived ledgers.';
  }

  /*
   * Rebuild the employee filter from employees that actually have archive
   * records. A Map collapses duplicate employee IDs, and the prior selection
   * is restored when it still exists after a reload. Called initially and
   * after retrying so the options follow freshly loaded store data.
   */
  function populateEmployeeFilter() {
    const previousValue = employeeFilter.value;
    const archivedEmployees = new Map();
    for (const archive of store.ledgerArchives) {
      archivedEmployees.set(String(archive.employeeId), archive.employeeName || 'Unknown employee');
    }
    const employeeOptions = [...archivedEmployees.entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
    employeeFilter.replaceChildren(new Option('All employees', ''));
    for (const employee of employeeOptions) employeeFilter.add(new Option(employee.name, employee.id));
    if (employeeOptions.some(employee => employee.id === previousValue)) employeeFilter.value = previousValue;
  }

  populateEmployeeFilter();

  /*
   * Render the current filtered archive state from store data. This function
   * clears and rebuilds the list, sorts summaries newest-first, expands each
   * archive into its separately persisted rows, and updates both pending-state
   * controls and the live status text. It is called on first load, filter
   * changes, and after the retry operation completes.
   */
  function renderArchive() {
    const employeeId = employeeFilter.value;
    const archives = store.ledgerArchives
      .filter(archive => !employeeId || String(archive.employeeId) === employeeId)
      .sort((a, b) => String(b.archivedAt || '').localeCompare(String(a.archivedAt || '')));
    archiveList.replaceChildren();

    if (archives.length === 0) {
      archiveList.appendChild(element('p', 'archive-empty', 'No archived ledgers found for this selection.'));
    }

    for (const archive of archives) {
      const card = element('article', 'archive-card');
      const header = element('header', 'archive-card-heading');
      const headingCopy = element('div', 'archive-card-copy');
      headingCopy.append(
        element('p', 'archive-card-eyebrow', 'SETTLED LEDGER'),
        element('h2', '', archive.employeeName || 'Unknown employee'),
        element('p', 'archive-card-meta', `${formatDate(archive.archivedAt)} · Balance closed at $${(Number(archive.balanceCents || 0) / 100).toFixed(2)} · ${Number(archive.entryCount || 0)} entries`)
      );
      const badge = element('span', `archive-badge${archive.status === 'pending' ? ' is-pending' : ''}`,
        archive.status === 'pending' ? 'Archive pending' : 'Settled');
      const cardActions = element('div', 'archive-card-actions');
      const downloadButton = element('button', 'archive-download-button', 'Download');
      downloadButton.type = 'button';
      downloadButton.dataset.archiveDownload = String(archive.id);
      downloadButton.setAttribute('aria-label', `Download ${archive.employeeName || 'employee'} archived ledger`);
      downloadButton.title = 'Download this archive using the selected format';
      downloadButton.disabled = !store.ledgerArchiveRows.some(row => String(row.archiveId) === String(archive.id));
      cardActions.append(badge, downloadButton);
      header.append(headingCopy, cardActions);

      const details = document.createElement('details');
      details.className = 'archive-details';
      details.appendChild(element('summary', '', 'View archived entries'));
      /*
       * Rows are joined to a summary by archiveId, then ordered by date and
       * original index so the visible history is deterministic even when two
       * entries share a date. A pending archive may legitimately have no rows
       * yet; the empty message explains that persistence state to the user.
       */
      // Use the same chronological order as downloads so each displayed balance reflects the ledger's date sequence.
      const rows = sortLedgerEntriesChronologically(store.ledgerArchiveRows
        .filter(row => String(row.archiveId) === String(archive.id)));
      const runningBalances = ledgerRunningBalances(rows);
      const list = element('ol', 'archive-entry-list');
      if (rows.length === 0) {
        list.appendChild(element('li', 'archive-entry-empty', archive.status === 'pending'
          ? 'Entries are being copied into the archive. Use Retry pending archive if this message remains.'
          : 'No entry details are available in this archive.'));
      }
      for (const row of rows) {
        const item = element('li', 'archive-entry');
        const topLine = element('div', 'archive-entry-topline');
        const type = row.sourceShiftId && String(row.type || '').toLowerCase() === 'normal'
          ? 'Shift pay'
          : String(row.type || 'Entry').replace(/^./, letter => letter.toUpperCase());
        topLine.append(element('strong', '', `${row.date || 'Undated'} · ${type}`));
        topLine.append(element('strong', 'archive-entry-amount', formatAmount(row)));
        const detail = element('p', 'archive-entry-detail', `${Number(row.hours || 0).toFixed(2)} hours${row.notes ? ` · ${row.notes}` : ''}`);
        const balance = element('p', 'archive-entry-balance', `Balance after entry: ${formatLedgerBalance(runningBalances.get(row) ?? 0)}`);
        item.append(topLine, detail, balance);
        list.appendChild(item);
      }
      details.appendChild(list);
      card.append(header, details);
      archiveList.appendChild(card);
    }

    const pendingCount = store.ledgerArchives.filter(archive => archive.status === 'pending').length;
    retryButton.hidden = pendingCount === 0;
    downloadAllButton.disabled = store.ledgerArchives.length === 0 || store.ledgerArchiveRows.length === 0;
    archiveStatus.textContent = store.loadFailures.length
      ? 'Some workspace records could not be loaded. Retry the visible connection warning; archived history may be incomplete.'
      : archives.length
        ? `${archives.length} archived ledger${archives.length === 1 ? '' : 's'} shown.${pendingCount ? ` ${pendingCount} archive${pendingCount === 1 ? '' : 's'} pending completion.` : ''}`
        : 'No archived ledgers found.';
  }

  /*
   * Export a selected set with the format control above the list. The shared
   * helpers retain the active ledger's signed amounts and AppMint PDF behavior;
   * PDF output also carries employee and archive-close context on every row.
   */
  async function downloadArchives(selectedArchives, button, { includeArchiveTotals = false } = {}) {
    const exportData = buildArchiveExportData(
      selectedArchives,
      store.ledgerArchiveRows,
      ledgerItemLabel,
      sumLedgerHours,
      { includeArchiveTotals }
    );
    if (exportData.entries.length === 0) {
      archiveStatus.textContent = 'No archived entry details are available to download.';
      return;
    }

    const format = ['csv', 'pdf'].includes(downloadFormat.value) ? downloadFormat.value : 'xlsx';
    const filename = ledgerDownloadFilename(exportData.owner, format);
    button.disabled = true;
    try {
      if (format === 'pdf') {
        if (typeof window.AppMint?.pdf?.fromHtml === 'function') {
          const fileName = filename.replace(/\.pdf$/i, '');
          archiveStatus.textContent = 'Preparing archive PDF…';
          const result = await saveLedgerPdfWithAppMint(exportData, fileName, window.AppMint);
          archiveStatus.textContent = result?.ok
            ? `Saved ${result.fileName || `${fileName}.pdf`} to Downloads.`
            : `PDF save failed: ${result?.message || 'Please try again.'}`;
        } else if (openLedgerPrintWindow(exportData)) {
          archiveStatus.textContent = 'Opened a print-ready archive statement. Choose Save as PDF in the print dialog.';
        } else {
          archiveStatus.textContent = 'Allow pop-ups to open the print-ready archive statement.';
        }
        return;
      }

      const blob = format === 'csv'
        ? createLedgerCsvBlob(formatLedgerCsv(exportData))
        : createLedgerWorkbookBlob(exportData);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      archiveStatus.textContent = `Download started: ${filename}.`;
    } catch (error) {
      console.error('Unable to download ledger archive:', error);
      archiveStatus.textContent = error.message || 'Unable to download this archive. Please try again.';
    } finally {
      button.disabled = false;
    }
  }

  // Filtering is local: changing the select only reruns rendering against the
  // already loaded store, while the button below re-runs persistence loading.
  employeeFilter.addEventListener('change', renderArchive);
  downloadAllButton.addEventListener('click', () => downloadArchives(
    store.ledgerArchives,
    downloadAllButton,
    { includeArchiveTotals: true }
  ));
  archiveList.addEventListener('click', async event => {
    const button = event.target?.closest?.('button[data-archive-download]');
    if (!button) return;
    const archive = store.ledgerArchives.find(item => String(item.id) === button.dataset.archiveDownload);
    if (archive) await downloadArchives([archive], button);
  });
  /*
   * Retry pending archive persistence. The button is disabled and relabeled
   * during the asynchronous load to prevent duplicate requests. On success,
   * options and status are refreshed; on failure, the error is announced. The
   * finally block always restores the control and renders the resulting state.
   */
  retryButton.addEventListener('click', async () => {
    retryButton.disabled = true;
    retryButton.textContent = 'Retrying…';
    try {
      await store.loadPageData({ employees: true, ledgerArchives: true, settleLedgerArchives: true });
      populateEmployeeFilter();
      archiveStatus.textContent = 'Pending archives completed.';
    } catch (error) {
      console.error('Unable to retry pending ledger archives:', error);
      archiveStatus.textContent = error.message || 'Unable to complete pending archives. Please try again.';
    } finally {
      retryButton.disabled = false;
      retryButton.textContent = 'Retry pending archive';
      renderArchive();
    }
  });

  renderArchive();
});
