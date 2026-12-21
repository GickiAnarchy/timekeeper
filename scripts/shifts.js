import {
  store,
  populateEmployeeDropdowns,
  populateCustomerDropdowns,
  WorkShift
} from './models.js';
import { isFocusableElement } from './keyboard.mjs';
import { promptForCompletedPlannedJobs } from './planned.js';
import { calendarDateKey, setupCalendarDisplay } from './calendar-view.mjs';

// Keep the shift dialog's visual-viewport behavior beside its controller; the
// focusability predicate remains shared with the app-wide keyboard module.
// SHIFT DIALOG VIEWPORT HELPERS
const VIEWPORT_GUTTER = 8;

/** Clear CSS variables and the class used to constrain the native dialog to the visible viewport. */
function resetShiftDialogViewport(dialog) {
  if (!dialog) return;

  dialog.classList.remove('viewport-constrained');
  dialog.style.removeProperty('--shift-visible-top');
  dialog.style.removeProperty('--shift-visible-bottom');
  dialog.style.removeProperty('--shift-visible-max-height');
}

/** Recompute dialog bounds for layout/visual viewport changes and keep a focused control visible. */
function syncShiftDialogViewport(dialog, view = globalThis.window) {
  if (!dialog || !view) return false;
  if (!dialog.open) {
    resetShiftDialogViewport(dialog);
    return false;
  }

  const doc = dialog.ownerDocument || view.document;
  const layoutHeight = Number(view.innerHeight) || Number(doc?.documentElement?.clientHeight);
  if (!Number.isFinite(layoutHeight) || layoutHeight <= 0) return false;

  const viewport = view.visualViewport;
  const reportedTop = Number(viewport?.offsetTop);
  const visibleTop = Math.max(0, Math.min(layoutHeight, Number.isFinite(reportedTop) ? reportedTop : 0));
  const reportedHeight = Number(viewport?.height);
  const visibleHeight = Number.isFinite(reportedHeight) && reportedHeight > 0
    ? reportedHeight
    : layoutHeight;
  const visibleBottom = Math.min(layoutHeight, visibleTop + visibleHeight);
  const maxHeight = Math.max(1, visibleBottom - visibleTop - VIEWPORT_GUTTER * 2);
  const bottomInset = Math.max(VIEWPORT_GUTTER, layoutHeight - visibleBottom + VIEWPORT_GUTTER);

  dialog.style.setProperty('--shift-visible-top', `${visibleTop + VIEWPORT_GUTTER}px`);
  dialog.style.setProperty('--shift-visible-bottom', `${bottomInset}px`);
  dialog.style.setProperty('--shift-visible-max-height', `${maxHeight}px`);
  dialog.classList.add('viewport-constrained');

  const focusedControl = doc?.activeElement;
  if (!dialog.contains(focusedControl) || !isFocusableElement(focusedControl)) return true;

  const setTimeout = view.setTimeout?.bind(view) || globalThis.setTimeout;
  const requestFrame = view.requestAnimationFrame?.bind(view)
    || (callback => setTimeout(callback, 0));
  requestFrame(() => {
    if (dialog.open && doc.activeElement === focusedControl && dialog.contains(focusedControl)) {
      const rect = focusedControl.getBoundingClientRect?.();
      if (rect && (rect.top < visibleTop || rect.bottom > visibleBottom)) {
        focusedControl.scrollIntoView?.({ behavior: 'auto', block: 'nearest', inline: 'nearest' });
      }
    }
  });

  return true;
}
// END SHIFT DIALOG VIEWPORT HELPERS

/** Convert a valid Date to the local datetime-local input format; invalid values become blank. */
function formatForDateTimeLocal(date) {
  if (!date || !(date instanceof Date) || Number.isNaN(date.getTime())) return '';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${year}-${month}-${day}T${hours}:${minutes}`;
}

/** Create a DOM element with optional class and text content for safe rendering. */
function makeElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

/* Page controller: load store data, wire filters/modal/calendar events, and render initial history. */
document.addEventListener('DOMContentLoaded', async () => {
  await store.loadPageData({ employees: true, customers: true, shifts: true, planned: true });

  const shiftList = document.getElementById('shiftList');
  const empFilter = document.getElementById('emp-filter');
  const custFilter = document.getElementById('cust-filter');
  const paidCheckbox = document.getElementById('paid-filter');
  const addButton = document.getElementById('add-button');
  const shiftCalendarList = document.getElementById('shift-calendar-day-list');
  const shiftCalendarDate = document.getElementById('shift-calendar-selected-date');
  const modal = document.getElementById('viewShiftModal');
  const empSelect = document.getElementById('shift-emp');
  const custSelect = document.getElementById('shift-cust');
  const timeIn = document.getElementById('shift-start');
  const timeOut = document.getElementById('shift-end');
  const actualHours = document.getElementById('total-hours');
  const paidHours = document.getElementById('paid-hours');
  const noteView = document.getElementById('note-view');
  const paidBox = document.getElementById('paid-checkbox-view');
  const notWorkBox = document.getElementById('not-work-checkbox');
  const breaksList = document.getElementById('breaks-list');
  const formError = document.getElementById('shift-form-error');
  const okBtn = document.getElementById('ok-btn');
  const cancelBtn = document.getElementById('cancel-btn');
  const addBreakButton = document.getElementById('add-break-button');
  let activeShift = null;
  let isNewShift = false;
  let duplicateSource = null;
  const syncModalViewport = () => syncShiftDialogViewport(modal, window);
  const calendarDisplay = setupCalendarDisplay({
    listButton: document.getElementById('shift-list-view-button'),
    calendarButton: document.getElementById('shift-calendar-view-button'),
    listView: document.getElementById('shift-list-view'),
    calendarView: document.getElementById('shift-calendar-view'),
    previousButton: document.getElementById('shift-calendar-previous'),
    nextButton: document.getElementById('shift-calendar-next'),
    todayButton: document.getElementById('shift-calendar-today'),
    monthLabel: document.getElementById('shift-calendar-month'),
    grid: document.getElementById('shift-calendar-grid'),
    getRecords: getFilteredCompleteShifts,
    getDate: shift => shift.clockInTime,
    getSummary: dayShifts => {
      const hours = dayShifts.reduce((total, shift) => total + shift.getHoursWorked(), 0);
      return `${dayShifts.length} shift${dayShifts.length === 1 ? '' : 's'} · ${hours.toFixed(2)} h`;
    },
    renderSelectedDay: renderCalendarDay
  });

  modal.addEventListener('focusin', syncModalViewport);
  window.addEventListener('resize', syncModalViewport);
  window.visualViewport?.addEventListener('resize', syncModalViewport);
  window.visualViewport?.addEventListener('scroll', syncModalViewport);

  populateEmployeeDropdowns(empFilter);
  populateCustomerDropdowns(custFilter);
  empFilter.insertAdjacentHTML('afterbegin', '<option value="all" selected>All Employees</option>');
  custFilter.insertAdjacentHTML('afterbegin', '<option value="all" selected>All Customers</option>');
  populateEmployeeDropdowns(empSelect);
  populateCustomerDropdowns(custSelect);

  empFilter.addEventListener('change', renderList);
  custFilter.addEventListener('change', renderList);
  paidCheckbox.addEventListener('change', renderList);
  notWorkBox.addEventListener('change', () => {
    if (activeShift) {
      activeShift.isNotWork = notWorkBox.checked;
    }
    paidBox.checked = !notWorkBox.checked;
    paidBox.disabled = notWorkBox.checked;
    addBreakButton.disabled = notWorkBox.checked;
  });

  addButton.addEventListener('click', () => {
    const employeeId = empFilter.value;
    const customerId = custFilter.value;
    const employee = employeeId !== 'all' ? store.employees.get(employeeId) : null;
    const customer = customerId !== 'all' ? store.customers.get(customerId) : null;
    if (!employee || !customer) {
      window.alert('Choose a specific employee and customer in the filters before adding a shift.');
      return;
    }
    showViewModal(new WorkShift(employee, customer));
  });

    /** Append an editable break row; its inputs feed the live hours calculation. */
  function addBreakRow(breakItem = null) {
    const row = document.createElement('li');
    row.className = 'break-row';

    const label = makeElement('span', 'break-label', `Break ${breaksList.children.length + 1}`);
    const startLabel = document.createElement('label');
    startLabel.textContent = 'From';
    const start = document.createElement('input');
    start.type = 'datetime-local';
    start.className = 'break-start';
    start.value = formatForDateTimeLocal(breakItem?.start || null);
    start.setAttribute('aria-label', 'Break start');
    start.addEventListener('input', updateActualHours);
    startLabel.appendChild(start);

    const endLabel = document.createElement('label');
    endLabel.textContent = 'To';
    const end = document.createElement('input');
    end.type = 'datetime-local';
    end.className = 'break-end';
    end.value = formatForDateTimeLocal(breakItem?.end || null);
    end.setAttribute('aria-label', 'Break end');
    end.addEventListener('input', updateActualHours);
    endLabel.appendChild(end);

    const removeButton = makeElement('button', 'remove-break-button', 'Remove');
    removeButton.type = 'button';
    removeButton.setAttribute('aria-label', `Remove break ${breaksList.children.length + 1}`);
    row.append(label, startLabel, endLabel, removeButton);
    breaksList.appendChild(row);
  }

    /** Read dynamic break rows into Date pairs and reject partially filled rows before saving. */
  function collectBreaks() {
    const result = [];
    for (const [index, row] of [...breaksList.querySelectorAll('.break-row')].entries()) {
      const startValue = row.querySelector('.break-start').value;
      const endValue = row.querySelector('.break-end').value;
      if (!startValue && !endValue) continue;
      if (!startValue || !endValue) {
        throw new Error(`Break ${index + 1} needs both a start and end time.`);
      }
      result.push({ start: new Date(startValue), end: new Date(endValue) });
    }
    return result;
  }

    /** Recalculate the read-only hours field from shift duration minus valid breaks. */
  function updateActualHours() {
    const start = new Date(timeIn.value);
    const end = new Date(timeOut.value);
    if (!timeIn.value || !timeOut.value || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
      actualHours.value = '0.00';
      return;
    }
    let breakMs = 0;
    for (const row of breaksList.querySelectorAll('.break-row')) {
      const breakStartValue = row.querySelector('.break-start').value;
      const breakEndValue = row.querySelector('.break-end').value;
      if (!breakStartValue || !breakEndValue) continue;
      const breakStart = new Date(breakStartValue);
      const breakEnd = new Date(breakEndValue);
      if (!Number.isNaN(breakStart.getTime()) && !Number.isNaN(breakEnd.getTime()) && breakEnd > breakStart) {
        breakMs += breakEnd - breakStart;
      }
    }
    actualHours.value = Math.max(0, (end - start - breakMs) / 3600000).toFixed(2);
  }

  timeIn.addEventListener('input', updateActualHours);
  timeOut.addEventListener('input', updateActualHours);
  addBreakButton.addEventListener('click', () => addBreakRow());
  breaksList.addEventListener('click', event => {
    const button = event.target.closest('.remove-break-button');
    if (!button) return;
    button.closest('.break-row').remove();
    [...breaksList.querySelectorAll('.break-row')].forEach((row, index) => {
      row.querySelector('.break-label').textContent = `Break ${index + 1}`;
      row.querySelector('.remove-break-button').setAttribute('aria-label', `Remove break ${index + 1}`);
    });
    updateActualHours();
  });

    /** Populate and open the edit/new/duplicate dialog; the save handler persists the active shift. */
  function showViewModal(shift, source = null) {
    activeShift = shift;
    duplicateSource = source;
    isNewShift = !store.shifts.some(candidate => candidate.id === shift.id);
    document.getElementById('shift-modal-title').textContent = source ? 'Duplicate work shift for…' : 'Shift Details';
    const duplicateHint = document.getElementById('shift-duplicate-hint');
    duplicateHint.hidden = !source;
    duplicateHint.textContent = source
      ? `Copy of ${source.employee?.name || 'another employee'}’s shift. Choose the employee who worked the same shift, review the details, then save. The copy starts unpaid.`
      : '';
    for (const option of empSelect.options) {
      option.disabled = Boolean(source && option.value === source.employee?.id);
    }
    formError.textContent = '';
    empSelect.value = source ? '' : shift.employee?.id || '';
    custSelect.value = shift.customer?.id || '';
    timeIn.value = formatForDateTimeLocal(shift.clockInTime);
    timeOut.value = formatForDateTimeLocal(shift.clockOutTime);
    noteView.value = shift.note || '';
    paidBox.checked = Boolean(shift.isPaid);
    notWorkBox.checked = Boolean(shift.isNotWork);
    paidHours.value = Number.isFinite(shift.paidHours) ? String(shift.paidHours) : '';
    breaksList.replaceChildren();
    shift.breaks.forEach(breakItem => addBreakRow(breakItem));
    updateActualHours();
    modal.showModal();
    syncModalViewport();
    if (source) empSelect.focus();
  }

  okBtn.addEventListener('click', async () => {
    if (!activeShift || okBtn.disabled) return;
    formError.textContent = '';
    const employee = store.employees.get(empSelect.value);
    const customer = store.customers.get(custSelect.value);
    if (!employee || !customer) {
      formError.textContent = 'Choose an employee and customer.';
      return;
    }
    if (duplicateSource && employee.id === duplicateSource.employee?.id) {
      formError.textContent = 'Choose a different employee for the duplicate shift.';
      return;
    }

    let start = undefined;
    let end = undefined;

    if (!notWorkBox.checked && (timeIn.value && timeOut.value)) {
      start = new Date(timeIn.value);
      end = new Date(timeOut.value);
    } else if (notWorkBox.checked && (timeIn.value)) {
      start = new Date(timeIn.value);
      end = new Date(timeIn.value);
    } else if (!timeIn.value && !timeOut.value) {
      formError.textContent = 'Need at least Time In. Time Out is optional for a non-work shift, but both are required for a work shift.';
      return;
    }

    if (!start || !end || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) ||
        (notWorkBox.checked ? end < start : end <= start)) {
      formError.textContent = 'Enter a valid start time and an end time after it.';
      return;
    }

    let breaks;
    try {
      breaks = collectBreaks();
    } catch (error) {
      formError.textContent = error.message;
      return;
    }
    const orderedBreaks = [...breaks].sort((a, b) => a.start - b.start);
    for (let index = 0; index < orderedBreaks.length; index += 1) {
      const breakItem = orderedBreaks[index];
      if (breakItem.start < start || breakItem.end > end || breakItem.end <= breakItem.start) {
        formError.textContent = `Break ${index + 1} must be valid and fall within the shift.`;
        return;
      }
      if (index > 0 && breakItem.start < orderedBreaks[index - 1].end) {
        formError.textContent = 'Break times cannot overlap.';
        return;
      }
    }
    const paidHoursValue = paidHours.value === '' ? null : Number(paidHours.value);
    if (paidHoursValue !== null && (!Number.isFinite(paidHoursValue) || paidHoursValue < 0)) {
      formError.textContent = 'Paid hours must be a non-negative number, or left blank to use actual hours.';
      return;
    }

    okBtn.disabled = true;
    okBtn.textContent = 'Saving…';
    try {
      let completedNow = false;
      if (isNewShift) {
        activeShift.employee = employee;
        activeShift.customer = customer;
        activeShift.clockInTime = start;
        activeShift.clockOutTime = end;
        activeShift.note = noteView.value.trim() || null;
        activeShift.isPaid = paidBox.checked;
        activeShift.isNotWork = notWorkBox.checked;
        activeShift.breaks = breaks;
        activeShift.paidHours = paidHoursValue;
        await store.saveShift(activeShift);
        store.shifts.push(activeShift);
        completedNow = activeShift.isComplete;
      } else {
        const wasComplete = activeShift.isComplete;
        await store.updateShift(
          activeShift.id,
          employee,
          customer,
          start,
          end,
          noteView.value,
          paidBox.checked,
          breaks,
          paidHoursValue,
          notWorkBox.checked
        );
        completedNow = !wasComplete && activeShift.isComplete;
      }
      // Keep the new employee’s shift visible even when the source was filtered.
      if (duplicateSource) empFilter.value = employee.id;
      const savedShift = activeShift;
      modal.close();
      activeShift = null;
      renderList();
      if (completedNow) {
        try {
          await promptForCompletedPlannedJobs(savedShift, store, window);
        } catch (error) {
          console.error('Unable to check planned jobs after shift completion:', error);
          window.alert('The shift was saved, but planned jobs could not be checked. You can review them in Planned Jobs.');
        }
      }
    } catch (error) {
      console.error('Unable to save shift:', error);
      formError.textContent = error.message || 'Unable to save this shift. Please try again.';
    } finally {
      okBtn.disabled = false;
      okBtn.textContent = 'Save changes';
    }
  });

  cancelBtn.addEventListener('click', () => {
    activeShift = null;
    modal.close();
  });
  
  modal.addEventListener('close', () => {
    resetShiftDialogViewport(modal);
    activeShift = null;
    duplicateSource = null;
  });

  // Both displays use the same filters so switching views never changes the visible record set.
    /** Return the common filtered and newest-first record set used by list and calendar views. */
  function getFilteredCompleteShifts() {
    const employeeSelection = empFilter.value;
    const customerSelection = custFilter.value;
    let completeShifts = store.shifts.filter(shift => shift.isComplete);

    if (employeeSelection && employeeSelection !== 'all') {
      completeShifts = completeShifts.filter(shift => shift.employee?.id === employeeSelection);
    }
    if (customerSelection && customerSelection !== 'all') {
      completeShifts = completeShifts.filter(shift => shift.customer?.id === customerSelection);
    }
    if (paidCheckbox.checked) completeShifts = completeShifts.filter(shift => !shift.isPaid);

    completeShifts.sort((a, b) => (b.clockInTime?.getTime() || 0) - (a.clockInTime?.getTime() || 0));
    return completeShifts;
  }

    /** Build one shift card; delegated listeners later handle its edit, duplicate, and delete buttons. */
  function createShiftCard(shift) {
    const item = makeElement('li', `shift-card${shift.isPaid ? ' is-paid' : ''}`);
    if (shift.isPaid) {
      // DOMTokenList exposes add(), not append(); append crashes before paid history can render.
      item.classList.add('paid-border');
    }
    if (shift.isNotWork) item.classList.add('not-work-border');
    const date = makeElement('div', 'date-div');
    date.appendChild(makeElement('p', '', shift.clockInTime?.toLocaleDateString() || 'Unknown date'));
    const summary = makeElement('div', 'emp-cust-div');
    const employeeName = makeElement('strong', '', shift.employee?.name || 'Unknown employee');
    const details = makeElement('div', '', ` @ ${shift.customer?.name || 'Unknown customer'}`);
    const timeLine = makeElement('small', 'time-small',
      `In: ${shift.clockInTime?.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) || 'Unknown'}  ·  Out: ${shift.clockOutTime?.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) || 'Unknown'}`);
    const workedLine = makeElement('small', 'time-small',
      `Worked ${shift.getHoursWorked().toFixed(2)} h  ·  Paid ${shift.getPaidHours().toFixed(2)} h`);
    summary.append(employeeName, details, document.createElement('br'), timeLine, document.createElement('br'), workedLine);

    const actions = makeElement('div', 'list-item-buttons');
    const editButton = makeElement('button', 'view-btn', 'Edit');
    editButton.type = 'button';
    editButton.dataset.id = shift.id;
    const duplicateButton = makeElement('button', 'duplicate-btn', 'Duplicate work shift for…');
    duplicateButton.type = 'button';
    duplicateButton.dataset.id = shift.id;
    const deleteButton = makeElement('button', 'delete-btn', 'Delete');
    deleteButton.type = 'button';
    deleteButton.dataset.id = shift.id;
    actions.append(editButton, duplicateButton, deleteButton);
    item.append(date, summary, actions);
    return item;
  }

    /** Replace the selected calendar-day detail list with cards for the supplied shifts. */
  function renderCalendarDay(date, shifts) {
    shiftCalendarDate.textContent = date.toLocaleDateString(undefined, {
      weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'
    });
    shiftCalendarList.replaceChildren();
    if (!shifts.length) {
      shiftCalendarList.appendChild(makeElement('li', 'empty-list shift-card', 'No completed shifts match these filters on this date.'));
      return;
    }
    shifts.forEach(shift => shiftCalendarList.appendChild(createShiftCard(shift)));
  }

    /** Render the filtered list and refresh the calendar from the same records. */
  function renderList() {
    if (!shiftList) return;
    const completeShifts = getFilteredCompleteShifts();
    shiftList.replaceChildren();
    if (completeShifts.length === 0) {
      shiftList.appendChild(makeElement('li', 'empty-list shift-card', 'No completed shifts match these filters.'));
    } else {
      completeShifts.forEach(shift => shiftList.appendChild(createShiftCard(shift)));
    }
    calendarDisplay.refresh();
  }

    /** Handle card actions through delegation for both displays and re-render after persistence. */
  async function handleShiftCardAction(event) {
    const button = event.target.closest('button[data-id]');
    if (!button) return;
    const shift = store.shifts.find(candidate => candidate.id === button.dataset.id);
    if (!shift) return;

    if (button.classList.contains('view-btn')) {
      showViewModal(shift);
      return;
    }
    if (button.classList.contains('duplicate-btn')) {
      const employee = [...store.employees.values()].find(candidate => candidate.id !== shift.employee?.id);
      if (!employee) {
        window.alert('Add another employee before duplicating this shift.');
        return;
      }
      try {
        showViewModal(shift.duplicateFor(employee), shift);
      } catch (error) {
        window.alert(error.message || 'This shift could not be duplicated.');
      }
      return;
    }
    if (button.classList.contains('delete-btn') && window.confirm('Are you sure you want to delete this shift?')) {
      button.disabled = true;
      try {
        await store.deleteShift(shift.id);
        renderList();
      } catch (error) {
        console.error('Unable to delete shift:', error);
        button.disabled = false;
        window.alert('This shift could not be deleted. Please try again.');
      }
    }
  }

  shiftList.addEventListener('click', handleShiftCardAction);
  shiftCalendarList.addEventListener('click', handleShiftCardAction);

  renderList();
});
