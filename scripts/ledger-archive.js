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
import { signedLedgerAmount } from './domain.mjs';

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
      header.append(headingCopy, badge);

      const details = document.createElement('details');
      details.className = 'archive-details';
      details.appendChild(element('summary', '', 'View archived entries'));
      /*
       * Rows are joined to a summary by archiveId, then ordered by date and
       * original index so the visible history is deterministic even when two
       * entries share a date. A pending archive may legitimately have no rows
       * yet; the empty message explains that persistence state to the user.
       */
      const rows = store.ledgerArchiveRows
        .filter(row => row.archiveId === archive.id)
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || Number(b.index || 0) - Number(a.index || 0));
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
        item.append(topLine, detail);
        list.appendChild(item);
      }
      details.appendChild(list);
      card.append(header, details);
      archiveList.appendChild(card);
    }

    const pendingCount = store.ledgerArchives.filter(archive => archive.status === 'pending').length;
    retryButton.hidden = pendingCount === 0;
    archiveStatus.textContent = store.loadFailures.length
      ? 'Some workspace records could not be loaded. Retry the visible connection warning; archived history may be incomplete.'
      : archives.length
        ? `${archives.length} archived ledger${archives.length === 1 ? '' : 's'} shown.${pendingCount ? ` ${pendingCount} archive${pendingCount === 1 ? '' : 's'} pending completion.` : ''}`
        : 'No archived ledgers found.';
  }

  // Filtering is local: changing the select only reruns rendering against the
  // already loaded store, while the button below re-runs persistence loading.
  employeeFilter.addEventListener('change', renderArchive);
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
