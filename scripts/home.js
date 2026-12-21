/*
 * Home is the dashboard composition layer: it reads the shared store, derives
 * the small summaries shown here, and renders DOM nodes rather than embedding
 * data in the HTML. The page waits for DOMContentLoaded below because its
 * module is deferred and all output elements must exist before rendering.
 */
import { loadDailyQuotes, store } from './models.js';
import { DAILY_QUOTES, selectDailyQuote } from './daily-quotes.mjs';
import { plannedJobUrgency, updatePlannedAlert, watchPlannedDayChange } from './planned.js';
import { ledgerBalanceCents } from './domain.mjs';

/* Locale-aware formatters keep presentation rules in one place; calculations
 * remain numeric until the final rendering step. */
const hourFormat = new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const jobDateFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
const currencyFormat = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' });

/* Build a small DOM element with optional class/text content. Render functions
 * use this helper so dynamic text goes through textContent instead of HTML,
 * avoiding accidental markup interpretation. */
function makeElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

/* Normalize persisted date strings and Date instances for safe arithmetic.
 * Invalid or missing values become null, allowing callers to use explicit
 * fallbacks rather than propagating NaN through totals and sort order. */
function validDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/* Return worked milliseconds overlapping the requested time window. Open
 * shifts/breaks are measured through `now`, and each overlapping break is
 * subtracted. renderOverview calls this for today and week totals. */
function shiftHoursInRange(shift, rangeStart, rangeEnd, now) {
  const start = validDate(shift.clockInTime);
  if (!start) return 0;
  const end = validDate(shift.clockOutTime) || now;
  const activeStart = Math.max(start.getTime(), rangeStart.getTime());
  const activeEnd = Math.min(end.getTime(), rangeEnd.getTime());
  if (activeEnd <= activeStart) return 0;
  
  let workedMs = activeEnd - activeStart;
  for (const pause of shift.breaks || []) {
    const breakStart = validDate(pause.start);
    if (!breakStart) continue;
    const breakEnd = validDate(pause.end) || now;
    const overlapStart = Math.max(activeStart, breakStart.getTime());
    const overlapEnd = Math.min(activeEnd, breakEnd.getTime());
    if (overlapEnd > overlapStart) workedMs -= overlapEnd - overlapStart;
  }
  return Math.max(0, workedMs);
}

/* Convert an elapsed duration into the dashboard's one-decimal hour label. */
function hoursLabel(milliseconds) {
  return `${hourFormat.format(milliseconds / 3_600_000)} h`;
}

/* Produce a compact human-readable duration for an active shift's metadata. */
function elapsedLabel(milliseconds) {
  const totalMinutes = Math.max(0, Math.floor(milliseconds / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes}m elapsed`;
  return minutes ? `${hours}h ${minutes}m elapsed` : `${hours}h elapsed`;
}

/* Identify shifts that have a valid start but no valid clock-out. This shared
 * predicate drives both the count/list and the bulk clock-out action. */
function isActive(shift) {
  return Boolean(validDate(shift.clockInTime) && !validDate(shift.clockOutTime));
}

/* Create an empty-state navigation link that stays inside the application's
 * main-content frame, matching the static dashboard links in home.html. */
function makeLink(text, href) {
  const link = makeElement('a', 'empty-state-link', text);
  link.href = href;
  link.target = 'main-content';
  return link;
}

/* The page's single controller: cache output targets, render quote/data
 * sections, then subscribe to periodic and planned-day refreshes. Store data
 * is loaded before the three data panels render; failures leave useful
 * in-place messages instead of throwing an unhandled initialization error. */
document.addEventListener('DOMContentLoaded', async () => {
  const todayHours = document.getElementById('today-hours');
  const todayHoursNote = document.getElementById('today-hours-note');
  const weekHours = document.getElementById('week-hours');
  const activeCount = document.getElementById('active-count');
  const activeCountNote = document.getElementById('active-count-note');
  const activeList = document.getElementById('active-shift-list');
  const upcomingList = document.getElementById('upcoming-job-list');
  const ledgerList = document.getElementById('ledger-work-list');
  let dailyQuotes = DAILY_QUOTES;
  
  /* Select today's quote from the current list and update all quote fields.
   * The built-in list renders immediately; the shared list replaces it when
   * loadDailyQuotes resolves, and the interval keeps date changes visible. */
  function renderDailyQuote() {
    const dailyQuote = selectDailyQuote(new Date(), dailyQuotes);
    document.getElementById('daily-quote-text').textContent = dailyQuote.text;
    document.getElementById('daily-quote-author').textContent = dailyQuote.author;
    const quoteSource = document.getElementById('daily-quote-source');
    quoteSource.textContent = dailyQuote.work;
    quoteSource.href = dailyQuote.source;
  }
  renderDailyQuote();
  loadDailyQuotes().then(quotes => {
    dailyQuotes = quotes;
    renderDailyQuote();
  }).catch(error => {
    console.warn('Unable to load shared daily quotes; showing the built-in list.', error);
  });
  window.setInterval(renderDailyQuote, 60_000);
  
  /* Derive and render time-based dashboard metrics and active-shift rows.
   * This is called after store.loadPageData and every minute so open shifts
   * advance without a full reload. The bulk action is wired during rendering,
   * because its button belongs to the current list DOM. */
  function renderOverview() {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const weekStart = new Date(todayStart);
    weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
    
    const todayTotal = store.shifts.reduce((total, shift) =>
      total + shiftHoursInRange(shift, todayStart, now, now), 0);
    const weekTotal = store.shifts.reduce((total, shift) =>
      total + shiftHoursInRange(shift, weekStart, now, now), 0);
    const running = store.shifts.filter(isActive).sort((a, b) =>
      (validDate(a.clockInTime)?.getTime() || 0) - (validDate(b.clockInTime)?.getTime() || 0));
    
    todayHours.textContent = hoursLabel(todayTotal);
    weekHours.textContent = hoursLabel(weekTotal);
    todayHoursNote.textContent = running.length ?
      'Includes live time on active shifts' :
      'Recorded work time for today';
    activeCount.textContent = String(running.length);
    activeCountNote.textContent = running.length === 1 ? 'One shift is in progress' : 'Crew currently clocked in';
    
    activeList.replaceChildren();
    if (running.length === 0) {
      activeList.appendChild(makeElement('li', 'dashboard-empty', 'No active shifts right now.'));
      return;
    }
    
    running.forEach(shift => {
      const started = validDate(shift.clockInTime);
      const isOnBreak = Boolean((shift.breaks || []).some(pause => pause.start && !pause.end));
      const item = makeElement('li', 'active-shift-item');
      const copy = makeElement('div', 'shift-copy');
      copy.append(
        makeElement('strong', 'shift-title', `${shift.employee?.name || 'Unknown employee'} · ${shift.customer?.name || 'Unknown job site'}`),
        makeElement('small', 'shift-meta', `Started ${timeFormat.format(started)} · ${elapsedLabel(now.getTime() - started.getTime())}`)
      );
      const status = makeElement('span', `shift-status${isOnBreak ? ' is-on-break' : ''}`, isOnBreak ? 'On break' : 'Working');
      item.append(copy, status);
      activeList.appendChild(item);
    });
    
    // Create and wire the bulk action in the same render scope so its button reference stays valid.
    const clockOutAllAction = makeElement('li', 'clock-out-all-action');
    const clockOutAllBtn = document.createElement('button');
    clockOutAllBtn.textContent = "Clock Out All";
    clockOutAllBtn.type = 'button';
    clockOutAllBtn.className = 'clock-out-all-btn';
    /* Stop every shift represented at click time, persist them as one batch,
     * and restore the captured in-memory state if persistence fails. The
     * render after success rebuilds the list and removes the action if no
     * active shifts remain. */
    clockOutAllBtn.addEventListener('click', async () => {
      const activeShifts = store.shifts.filter(isActive).sort((a, b) =>
        (validDate(a.clockInTime)?.getTime() || 0) - (validDate(b.clockInTime)?.getTime() || 0));
      if (activeShifts.length === 0) {
        renderOverview();
        return;
      }

      clockOutAllAction.querySelector('.clock-out-all-error')?.remove();
      const previousStates = activeShifts.map(shift => ({
        shift,
        clockOutTime: shift.clockOutTime,
        breaks: shift.breaks.map(pause => ({ ...pause }))
      }));
      clockOutAllBtn.disabled = true;
      clockOutAllBtn.textContent = 'Clocking out…';

      try {
        activeShifts.forEach(shift => shift.stopShift());
        // Save every clock-out together so one failed write cannot leave only part of the crew updated.
        await store.saveShifts(activeShifts);
      } catch (error) {
        previousStates.forEach(({ shift, clockOutTime, breaks }) => {
          shift.clockOutTime = clockOutTime;
          shift.breaks = breaks;
        });
        console.error('Unable to clock out all active shifts:', error);
        clockOutAllBtn.disabled = false;
        clockOutAllBtn.textContent = 'Clock Out All';
        const saveError = makeElement('small', 'clock-out-all-error', 'Unable to clock out all shifts. Please try again.');
        saveError.setAttribute('role', 'alert');
        clockOutAllAction.appendChild(saveError);
        return;
      }

      renderOverview();
    });
    clockOutAllAction.appendChild(clockOutAllBtn);
    activeList.appendChild(clockOutAllAction);
  }
  
  /* Render at most three incomplete planned jobs that are overdue or due
   * within seven days. plannedJobUrgency supplies the shared urgency label;
   * this function owns only filtering, ordering, and DOM presentation. */
  function renderPlannedJobs() {
    upcomingList.replaceChildren();
    updatePlannedAlert(document.getElementById('planned-overdue-alert'), store.plannedJobs);
    const jobs = store.plannedJobs
      .filter(job => !job.isComplete)
      .filter(job => {
        const daysAway = plannedJobUrgency(job).daysAway;
        return daysAway !== null && daysAway <= 7;
      })
      .sort((a, b) => {
        const dateA = validDate(a.scheduledDate)?.getTime() ?? null;
        const dateB = validDate(b.scheduledDate)?.getTime() ?? null;
        if (dateA === null && dateB !== null) return 1;
        if (dateA !== null && dateB === null) return -1;
        return (dateA ?? 0) - (dateB ?? 0);
      })
      .slice(0, 3);
    
    if (jobs.length === 0) {
      const empty = makeElement('li', 'dashboard-empty', 'No overdue jobs or jobs due in the next 7 days.');
      empty.appendChild(makeLink('View the full schedule', 'planned.html'));
      upcomingList.appendChild(empty);
      return;
    }
    
    jobs.forEach(job => {
      const date = validDate(job.scheduledDate);
      const urgency = plannedJobUrgency(job);
      const item = makeElement('li', `planned-job-item urgency-${urgency.level}`);
      const dateTile = makeElement('span', 'job-date-tile', date ? jobDateFormat.format(date) : 'Date TBD');
      const copy = makeElement('div', 'job-copy');
      copy.append(
        makeElement('strong', 'job-title', job.description || 'Scheduled job'),
        makeElement('small', 'job-meta', job.customer?.name || 'Customer not available')
      );
      item.append(dateTile, copy, makeElement('span', 'job-timing urgency-label', urgency.label));
      upcomingList.appendChild(item);
    });
  }
  
  /* Summarize non-zero employee ledger balances, largest absolute balance
   * first, and link each row to that employee's ledger. A partial-load flag
   * takes precedence so an incomplete balance is never presented as complete. */
  function renderLedgerWork() {
    ledgerList.replaceChildren();
    if (store.loadFailures?.length) {
      ledgerList.appendChild(makeElement('li', 'dashboard-empty', 'Ledger balances could not be loaded completely. Refresh to try again.'));
      return;
    }
    
    const balances = [...store.employees.values()]
      .map(employee => {
        const entries = store.ledger.entries.filter(entry => String(entry.employeeId) === String(employee.id));
        return { employee, entries, balanceCents: ledgerBalanceCents(entries) };
      })
      .filter(item => item.balanceCents !== 0)
      .sort((a, b) => Math.abs(b.balanceCents) - Math.abs(a.balanceCents) || String(a.employee.name || '').localeCompare(String(b.employee.name || '')))
      .slice(0, 3);
    
    if (balances.length === 0) {
      const empty = makeElement('li', 'dashboard-empty', 'No current employee balances need attention.');
      empty.appendChild(makeLink('Open the ledger', 'payledger.html'));
      ledgerList.appendChild(empty);
      return;
    }
    
    for (const { employee, entries, balanceCents } of balances) {
      const item = makeElement('li', 'ledger-work-item');
      const link = makeElement('a', 'ledger-work-link');
      link.href = `payledger.html?employee=${encodeURIComponent(employee.id)}`;
      link.target = 'main-content';
      const employeeName = employee.name || 'Unknown employee';
      link.setAttribute('aria-label', `Open ledger for ${employeeName}, current balance ${currencyFormat.format(balanceCents / 100)}`);
      link.append(
        makeElement('strong', '', employeeName),
        makeElement('span', 'ledger-balance', currencyFormat.format(balanceCents / 100)),
        makeElement('span', 'ledger-entry-count', `${entries.length} active ${entries.length === 1 ? 'entry' : 'entries'}`)
      );
      item.appendChild(link);
      ledgerList.appendChild(item);
    }
  }
  
  /* Load all datasets needed by the dashboard in one store call. Only after
   * that succeeds do the panels render and their refresh observers start. */
  try {
    await store.loadPageData({ employees: true, customers: true, shifts: true, ledger: true, planned: true });
    renderOverview();
    renderPlannedJobs();
    renderLedgerWork();
    window.setInterval(renderOverview, 60_000);
    watchPlannedDayChange(renderPlannedJobs);
  } catch (error) {
    console.error('Unable to load the Timekeeper dashboard.', error);
    todayHours.textContent = '—';
    weekHours.textContent = '—';
    activeList.replaceChildren(makeElement('li', 'dashboard-empty', 'Could not load shift data. Try refreshing the page.'));
    upcomingList.replaceChildren(makeElement('li', 'dashboard-empty', 'Could not load planned jobs. Try refreshing the page.'));
    ledgerList.replaceChildren(makeElement('li', 'dashboard-empty', 'Could not load ledger balances. Try refreshing the page.'));
  }
});
