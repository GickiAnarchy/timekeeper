import {
  store,
  PlannedJob,
  populateCustomerDropdowns
} from './models.js';
import { asValidDate, plannedDateStatus, plannedJobsForCompletedShift } from './domain.mjs';
import { setupCalendarDisplay } from './calendar-view.mjs';

// Planned-job helpers are shared by Home, Clock, Shifts, and this page. Keep the
// page controller scoped to Planned so those imports do not bind unrelated DOM.

const formatJobDate = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  year: 'numeric'
});
const formatMonth = new Intl.DateTimeFormat(undefined, { month: 'short' });
const formatWeekday = new Intl.DateTimeFormat(undefined, { weekday: 'short' });

// Normalize values coming from the store or form before date arithmetic and
// formatting. The helper deliberately delegates validation to the shared
// domain function so this page uses the same date rules as other views.
function asDate(value) {
  return asValidDate(value);
}

// Convert a valid Date into the date-input format without a timezone conversion.
// The form represents a local calendar day, so using local getters avoids an
// otherwise surprising one-day shift for users west or east of UTC.
function dateInputValue(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

// Small DOM factory used by both list and calendar rendering. It centralizes
// class/text assignment while leaving attributes and event behavior explicit at
// each call site.
function makeElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}


// PLANNED-JOB-CONFIRMATION

// Ask whether a completed shift also completed its candidate planned jobs.
// The domain helper selects only eligible jobs; this function records that the
// prompt was shown, then persists each affirmative completion through the store.
// It returns the candidates for callers/tests and accepts an injectable window
// so confirmation and alert behavior can be exercised without a real browser.
export async function promptForCompletedPlannedJobs(shift, store, ui = globalThis.window) {
  const candidates = plannedJobsForCompletedShift(shift, store?.plannedJobs);
  if (!candidates.length) return [];

  try {
    await store.markShiftPlannedJobsPrompted(shift.id);
  } catch (error) {
    // Suppress repeat prompts in this session even if the marker write fails.
    shift.plannedJobsPrompted = true;
    console.error('Unable to save planned-job prompt status:', error);
  }

  const shiftDate = shift.clockInTime.toLocaleDateString();
  for (const [index, job] of candidates.entries()) {
    const dueDate = job.scheduledDate.toLocaleDateString();
    const jobLabel = job.description || 'Scheduled job';
    const prompt = candidates.length > 1
      ? `Did the ${shiftDate} work shift complete planned job ${index + 1} of ${candidates.length}: “${jobLabel}” for ${job.customer?.name || 'this customer'}? (Due ${dueDate})`
      : `Did the ${shiftDate} work shift complete planned job “${jobLabel}” for ${job.customer?.name || 'this customer'}? (Due ${dueDate})`;
    if (!ui.confirm(prompt)) continue;
    try {
      await store.setPlannedComplete(job.id, true);
    } catch (error) {
      console.error('Unable to mark planned job complete:', error);
      ui.alert(`“${jobLabel}” could not be marked complete. You can update it in Planned Jobs.`);
    }
  }
  return candidates;
}
//:END PLANNED-JOB-CONFIRMATION

// PLANNED-URGENCY

// Compare local calendar days, not elapsed hours (which vary across DST).
// Return a presentation-ready status object consumed by cards and urgency CSS.
// Completed and undated jobs are handled before subtraction; dated open jobs
// compare UTC-midnight numbers made from local date parts, preserving calendar
// semantics across daylight-saving transitions.
export function plannedJobUrgency(job, today = new Date()) {
  if (job.isComplete) return { level: 'complete', label: 'Completed', daysAway: null };
  const date = asValidDate(job.scheduledDate);
  if (!date) return { level: 'tbd', label: 'Date TBD', daysAway: null };
  const now = asValidDate(today) || new Date();
  const dayNumber = value => Date.UTC(value.getFullYear(), value.getMonth(), value.getDate()) / 86_400_000;
  const daysAway = dayNumber(date) - dayNumber(now);
  if (daysAway < 0) return { level: 'overdue', label: `Overdue by ${-daysAway} ${daysAway === -1 ? 'day' : 'days'}`, daysAway };
  if (daysAway === 0) return { level: 'today', label: 'Due today', daysAway };
  if (daysAway === 1) return { level: 'tomorrow', label: 'Due tomorrow', daysAway };
  const level = daysAway <= 3 ? 'soon' : daysAway <= 7 ? 'week' : 'upcoming';
  return { level, label: `Due in ${daysAway} days`, daysAway };
}

export function plannedOverdueMessage(jobs, today = new Date()) {
  const count = jobs.filter(job => plannedJobUrgency(job, today).level === 'overdue').length;
  return count ? `Action needed: ${count} planned ${count === 1 ? 'job is' : 'jobs are'} overdue. Review the schedule to complete or reschedule ${count === 1 ? 'it' : 'them'}.` : '';
}

export function updatePlannedAlert(element, jobs, today = new Date()) {
  const message = plannedOverdueMessage(jobs, today);
  // Avoid repeat screen-reader announcements on filter changes or timer ticks.
  if (element.textContent !== message) element.textContent = message;
  element.hidden = !message;
}

export function watchPlannedDayChange(refresh, doc = document, view = window) {
  // Refresh when the local day changes while the page remains open. The timer
  // covers an active tab, focus catches a return to the app, and visibilitychange
  // avoids stale urgency after a hidden tab becomes visible.
  const dayKey = () => new Date().toDateString();
  let previousDay = dayKey();
  const check = () => {
    const currentDay = dayKey();
    if (currentDay === previousDay) return;
    previousDay = currentDay;
    refresh();
  };
  view.setInterval(check, 60_000);
  view.addEventListener('focus', check);
  doc.addEventListener('visibilitychange', () => {
    if (!doc.hidden) check();
  });
}
// END PLANNED-URGENCY



async function initializePlannedPage() {
  // Page controller: load persisted customers/jobs, wire controls, and render
  // both list and calendar views. All mutations go through store methods so
  // persistence and the in-memory collection stay coordinated.
  const plannedList = document.getElementById('planned-list');
  const plannedCalendarDayList = document.getElementById('planned-calendar-day-list');
  const plannedCalendarTbdList = document.getElementById('planned-calendar-tbd-list');
  const addButton = document.getElementById('add-button');
  const modal = document.getElementById('add-modal');
  const form = document.getElementById('add-form');
  const customerSelect = document.getElementById('planned-cust');
  const dateInput = document.getElementById('planned-date');
  const dateTbdCheckbox = document.getElementById('planned-date-tbd');
  const descriptionInput = document.getElementById('planned-description');
  const formError = document.getElementById('planned-form-error');
  const customerHelp = document.getElementById('customer-help');
  const submitButton = document.getElementById('modal-add-button');
  const modalTitle = document.getElementById('add-job-title');
  const modalEyebrow = modal.querySelector('.eyebrow');
  const jobCount = document.getElementById('job-count');
  const filterButtons = [...document.querySelectorAll('.filter-button')];
  let activeFilter = 'open';
  let editingJobId = null;
  let calendarDisplay;

  await store.loadPageData({ customers: true, planned: true });
  populateCustomerDropdowns(customerSelect);

  // Sort open jobs first, then dated jobs chronologically, with undated jobs at
  // the end. A copied array prevents the presentation order from mutating the
  // store's canonical collection.
  function sortedJobs() {
    return [...store.plannedJobs].sort((a, b) => {
      if (a.isComplete !== b.isComplete) return Number(a.isComplete) - Number(b.isComplete);
      const dateA = asDate(a.scheduledDate)?.getTime() ?? null;
      const dateB = asDate(b.scheduledDate)?.getTime() ?? null;
      if (dateA === null && dateB !== null) return 1;
      if (dateA !== null && dateB === null) return -1;
      return (dateA ?? 0) - (dateB ?? 0);
    });
  }

  function updateSummary() {
    // Summary counts are derived from the full store collection, not the active
    // filter, so the three cards remain a stable overview of all planned work.
    const openJobs = store.plannedJobs.filter(job => !job.isComplete);
    const dueToday = openJobs.filter(job => plannedDateStatus(job.scheduledDate) === 'due-today');
    const completedJobs = store.plannedJobs.filter(job => job.isComplete);
    document.getElementById('open-count').textContent = openJobs.length;
    document.getElementById('today-count').textContent = dueToday.length;
    document.getElementById('completed-count').textContent = completedJobs.length;
    updatePlannedAlert(document.getElementById('planned-overdue-alert'), store.plannedJobs);
  }

  function createJobCard(job) {
    // Build one accessible card for either list. Buttons carry action/id data;
    // the parent list later handles clicks through event delegation.
    const urgency = plannedJobUrgency(job);
    const item = makeElement('li', `job-card urgency-${urgency.level}${job.isComplete ? ' is-complete' : ''}`);
    const date = asDate(job.scheduledDate);

    const dateTile = makeElement('div', 'date-tile');
    dateTile.append(
      makeElement('span', 'date-weekday', date ? formatWeekday.format(date) : ''),
      makeElement('strong', 'date-day', date ? String(date.getDate()) : 'TBD'),
      makeElement('span', 'date-month', date ? formatMonth.format(date) : '')
    );

    const content = makeElement('div', 'job-content');
    const titleRow = makeElement('div', 'job-title-row');
    titleRow.appendChild(makeElement('h3', 'job-description', job.description || 'Scheduled job'));

    titleRow.appendChild(makeElement('span', 'status-pill urgency-label', urgency.label));

    content.append(
      titleRow,
      makeElement('p', 'job-customer', job.customer?.name || 'Customer not available'),
      makeElement('p', 'job-date', date ? formatJobDate.format(date) : 'Date TBD')
    );

    const actions = makeElement('div', 'job-actions');
    const editButton = makeElement('button', 'button button-small button-secondary', 'Edit');
    editButton.type = 'button';
    editButton.dataset.action = 'edit';
    editButton.dataset.id = job.id;
    editButton.setAttribute('aria-label', `Edit ${job.description || 'scheduled job'}`);

    const completeButton = makeElement('button', 'button button-small button-primary', job.isComplete ? 'Reopen' : 'Complete');
    completeButton.type = 'button';
    completeButton.dataset.action = 'toggle-complete';
    completeButton.dataset.id = job.id;
    completeButton.setAttribute('aria-label', `${job.isComplete ? 'Reopen' : 'Complete'} ${job.description || 'scheduled job'}`);

    const deleteButton = makeElement('button', 'button button-small button-quiet', 'Remove');
    deleteButton.type = 'button';
    deleteButton.dataset.action = 'delete';
    deleteButton.dataset.id = job.id;
    deleteButton.setAttribute('aria-label', `Remove ${job.description || 'scheduled job'}`);
    actions.append(editButton, completeButton, deleteButton);
    item.append(dateTile, content, actions);
    return item;
  }

  function visibleJobs() {
    // Apply the selected view filter only after sorting, keeping ordering
    // consistent when users switch between Open, Completed, and All jobs.
    return sortedJobs().filter(job => {
      if (activeFilter === 'open') return !job.isComplete;
      if (activeFilter === 'completed') return job.isComplete;
      return true;
    });
  }

  function renderCalendarDay(date, jobs) {
    // Calendar-view callback: replace the selected-day list with the records
    // supplied by the shared calendar component, including an empty-state row.
    document.getElementById('planned-calendar-selected-date').textContent = formatJobDate.format(date);
    plannedCalendarDayList.replaceChildren();
    if (!jobs.length) {
      plannedCalendarDayList.appendChild(makeElement('li', 'empty-state', 'No jobs match this filter on this date.'));
      return;
    }
    jobs.forEach(job => plannedCalendarDayList.appendChild(createJobCard(job)));
  }

  function renderCalendarTbdJobs() {
    // Date-TBD records cannot occupy a calendar day, so they are rendered in a
    // separate section while still respecting the current list filter.
    plannedCalendarTbdList.replaceChildren();
    const jobs = visibleJobs().filter(job => !asDate(job.scheduledDate));
    if (!jobs.length) {
      plannedCalendarTbdList.appendChild(makeElement('li', 'empty-state', 'No date-TBD jobs match this filter.'));
      return;
    }
    jobs.forEach(job => plannedCalendarTbdList.appendChild(createJobCard(job)));
  }

  calendarDisplay = setupCalendarDisplay({
    // The shared calendar owns month navigation and day selection. This page
    // supplies filtered records, their date field, a compact month summary,
    // and the renderer for the selected day.
    listButton: document.getElementById('planned-list-view-button'),
    calendarButton: document.getElementById('planned-calendar-view-button'),
    listView: document.getElementById('planned-list-view'),
    calendarView: document.getElementById('planned-calendar-view'),
    previousButton: document.getElementById('planned-calendar-previous'),
    nextButton: document.getElementById('planned-calendar-next'),
    todayButton: document.getElementById('planned-calendar-today'),
    monthLabel: document.getElementById('planned-calendar-month'),
    grid: document.getElementById('planned-calendar-grid'),
    getRecords: visibleJobs,
    getDate: job => job.scheduledDate,
    getSummary: jobs => {
      const open = jobs.filter(job => !job.isComplete).length;
      const complete = jobs.length - open;
      return `${jobs.length} job${jobs.length === 1 ? '' : 's'} · ${open} open${complete ? `, ${complete} done` : ''}`;
    },
    renderSelectedDay: renderCalendarDay
  });

  function renderJobs() {
    // List updates must not strand keyboard users on the page body.
    const jobLists = [plannedList, plannedCalendarDayList, plannedCalendarTbdList];
    const focusedButton = jobLists.some(list => list.contains(document.activeElement)) ? document.activeElement : null;
    const focusedId = focusedButton?.dataset.id;
    const focusedAction = focusedButton?.dataset.action;
    updateSummary();
    const jobs = visibleJobs();

    plannedList.replaceChildren();
    jobCount.textContent = `${jobs.length} ${jobs.length === 1 ? 'job' : 'jobs'}`;

    if (jobs.length === 0) {
      const empty = makeElement('li', 'empty-state');
      const icon = makeElement('span', 'empty-state-icon', activeFilter === 'completed' ? '✓' : '＋');
      icon.setAttribute('aria-hidden', 'true');
      const heading = makeElement('h3', '', activeFilter === 'completed' ? 'Nothing completed yet' : 'Your schedule is clear');
      const message = makeElement('p', '', activeFilter === 'completed'
        ? 'Jobs you complete will show up here.'
        : 'Add a planned job to keep upcoming work in view.');
      empty.append(icon, heading, message);
      plannedList.appendChild(empty);
      calendarDisplay.refresh();
      renderCalendarTbdJobs();
      if (focusedId) filterButtons.find(button => button.dataset.filter === activeFilter)?.focus({ preventScroll: true });
      return;
    }

    jobs.forEach(job => plannedList.appendChild(createJobCard(job)));
    calendarDisplay.refresh();
    renderCalendarTbdJobs();
    if (focusedId) {
      const replacement = jobLists.flatMap(list => [...list.querySelectorAll('button[data-action]')])
        .find(button => button.dataset.id === focusedId && button.dataset.action === focusedAction);
      (replacement || filterButtons.find(button => button.dataset.filter === activeFilter))?.focus({ preventScroll: true });
    }
  }

  function setActiveFilter(filter) {
    // Keep the filter state and its ARIA pressed states synchronized before the
    // caller requests a render.
    activeFilter = filter;
    filterButtons.forEach(button => {
      const selected = button.dataset.filter === activeFilter;
      button.classList.toggle('is-active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
  }

  filterButtons.forEach(button => {
    // Filter buttons intentionally redraw through the same render path as data
    // mutations, keeping list, calendar, counts, and focus restoration aligned.
    button.addEventListener('click', () => {
      setActiveFilter(button.dataset.filter);
      renderJobs();
    });
  });

  function openJobModal(job = null) {
    // Reuse one dialog for create and edit. Form fields, labels, requiredness,
    // and customer availability are reset from the optional existing job; the
    // submit handler later decides whether to update or create in the store.
    form.reset();
    formError.textContent = '';
    editingJobId = job?.id || null;
    const today = new Date();
    dateTbdCheckbox.checked = Boolean(job && !asDate(job.scheduledDate));
    dateInput.disabled = dateTbdCheckbox.checked;
    dateInput.required = !dateTbdCheckbox.checked;
    dateInput.value = job ? (asDate(job.scheduledDate) ? dateInputValue(asDate(job.scheduledDate)) : '') : dateInputValue(today);
    customerSelect.value = job?.customer?.id || '';
    descriptionInput.value = job?.description || '';
    modalTitle.textContent = job ? 'Edit planned job' : 'Plan a job';
    modalEyebrow.textContent = job ? 'UPDATE SCHEDULE ITEM' : 'NEW SCHEDULE ITEM';
    submitButton.textContent = job ? 'Save changes' : 'Save job';
    const hasCustomers = store.customers.size > 0;
    customerHelp.replaceChildren();
    if (!hasCustomers) {
      const customerLink = makeElement('a', 'customer-management-link', 'People Data');
      customerLink.href = 'basic-data.html';
      customerLink.target = 'main-content';
      customerHelp.append(
        document.createTextNode('No customers are available yet. Add one in '),
        customerLink,
        document.createTextNode('. Profile details remain editable in Admin Settings.')
      );
    }
    submitButton.disabled = !hasCustomers;
    modal.showModal();
  }

  addButton.addEventListener('click', () => openJobModal());

  // A TBD date disables native date entry and removes its required constraint;
  // switching back restores today's date as a useful default.
  dateTbdCheckbox.addEventListener('change', () => {
    dateInput.disabled = dateTbdCheckbox.checked;
    dateInput.required = !dateTbdCheckbox.checked;
    if (dateTbdCheckbox.checked) dateInput.value = '';
    else if (!dateInput.value) dateInput.value = dateInputValue(new Date());
  });

  form.addEventListener('submit', async event => {
    // Validate browser-form values again in JavaScript, construct a local-noon
    // Date for a chosen calendar day, then persist through the appropriate store
    // method. The button is locked during the async operation to prevent double
    // writes; failures stay in the dialog so the user can correct or retry.
    event.preventDefault();
    formError.textContent = '';
    const customer = store.customers.get(customerSelect.value);
    const description = descriptionInput.value.trim();
    const dateValue = dateInput.value;

    if (!customer) {
      formError.textContent = 'Choose a customer before saving this job.';
      return;
    }
    if ((!dateValue && !dateTbdCheckbox.checked) || !description) {
      formError.textContent = 'Choose a planned date or mark it TBD, and add a job description.';
      return;
    }

    let scheduledDate = null;
    if (dateValue && !dateTbdCheckbox.checked) {
      const [year, month, day] = dateValue.split('-').map(Number);
      scheduledDate = new Date(year, month - 1, day, 12, 0, 0, 0);
    }
    const wasEditing = Boolean(editingJobId);
    const targetJobId = editingJobId;

    submitButton.disabled = true;
    submitButton.textContent = 'Saving…';
    try {
      if (wasEditing) {
        await store.updatePlanned(targetJobId, description, scheduledDate, customer);
      } else {
        const newJob = new PlannedJob(description, scheduledDate, customer);
        await store.savePlanned(newJob);
        store.plannedJobs.push(newJob);
        setActiveFilter('open');
      }
      modal.close();
      editingJobId = null;
      renderJobs();
    } catch (error) {
      console.error('Unable to save planned job:', error);
      formError.textContent = error.message || 'This job could not be saved. Check your connection and try again.';
    } finally {
      submitButton.disabled = false;
      submitButton.textContent = editingJobId ? 'Save changes' : 'Save job';
    }
  });

  function closeModal() {
    // Cancel and backdrop dismissal share this cleanup path so edit state and
    // validation text cannot leak into the next create/edit operation.
    editingJobId = null;
    form.reset();
    formError.textContent = '';
    modal.close();
  }

  document.getElementById('modal-cancel-button').addEventListener('click', closeModal);
  document.getElementById('modal-cancel-action').addEventListener('click', closeModal);
  modal.addEventListener('click', event => {
    if (event.target === modal) closeModal();
  });

  async function handlePlannedJobAction(event) {
    // Event delegation handles cards rendered in all three lists. The action and
    // record id come from data attributes, while store methods perform durable
    // mutations and a successful mutation redraws every dependent view.
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const job = store.plannedJobs.find(candidate => candidate.id === button.dataset.id);
    if (!job) return;

    if (button.dataset.action === 'edit') {
      openJobModal(job);
      return;
    }

    if (button.dataset.action === 'toggle-complete') {
      button.disabled = true;
      try {
        await store.setPlannedComplete(job.id, !job.isComplete);
        renderJobs();
      } catch (error) {
        console.error('Unable to update planned job:', error);
        button.disabled = false;
        window.alert('This job could not be updated. Please try again.');
      }
    }

    if (button.dataset.action === 'delete') {
      const label = job.description || 'this planned job';
      if (!window.confirm(`Remove “${label}” from the schedule?`)) return;
      button.disabled = true;
      try {
        await store.deletePlanned(job.id);
        renderJobs();
      } catch (error) {
        console.error('Unable to remove planned job:', error);
        button.disabled = false;
        window.alert('This job could not be removed. Please try again.');
      }
    }
  }

  plannedList.addEventListener('click', handlePlannedJobAction);
  plannedCalendarDayList.addEventListener('click', handlePlannedJobAction);
  plannedCalendarTbdList.addEventListener('click', handlePlannedJobAction);

  renderJobs();
  watchPlannedDayChange(renderJobs);
}

if (document.getElementById('planned-list')) {
  document.addEventListener('DOMContentLoaded', initializePlannedPage);
}
