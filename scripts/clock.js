
/*
  Clock-page controller: loads the shared store, builds the employee/customer
  controls, and keeps the active-shift cards synchronized with saved shifts.
  The page delegates persistence and domain rules to models.js/WorkShift;
  this module is responsible for DOM rendering, validation feedback, and
  wiring user actions to those APIs.
*/
import { 
  store, 
  WorkShift, 
  roundTo15Minutes,
  populateCustomerDropdowns 
} from './models.js';
import { promptForCompletedPlannedJobs } from './planned.js';
import { employeeSelectionLabel, selectedEmployeeIds } from './employee-picker.mjs';

/* Convert an elapsed millisecond interval into the HH:MM:SS text shown on a
   break badge. Negative intervals are clamped so a clock correction cannot
   display a negative duration; callers pass Date.now() minus the break start. */
function formatBreakDuration(milliseconds) {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [hours, minutes, seconds].map(value => String(value).padStart(2, '0')).join(':');
}

/* Small DOM factory used by the renderer. It returns a newly created element,
   optionally assigns its class, and uses textContent (rather than HTML) so
   employee/customer names are rendered as text instead of interpreted markup. */
function makeElement(tag, className = '', text = undefined) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

/*
  DOM CONTROLLER
*/

/* Wait for the deferred page modules and markup, then load all data needed by
   this screen. Every nested listener below closes over these element references
   and the loaded store, so the page has one controller lifecycle. */
document.addEventListener('DOMContentLoaded', async () => {
  await store.loadPageData({ employees: true, customers: true, shifts: true, planned: true });
  
  const employeeOptions = document.getElementById('employee-options');
  const employeeSelectionCount = document.getElementById('employee-selection-count');
  const cDd = document.getElementById('cust-select');
  const clockInButton = document.getElementById('clock-in-button');
  const activeShiftsList = document.getElementById('activeShiftsList');
  const shiftError = document.getElementById('shift-error');

  /* Refresh only currently rendered break badges once per second. The start
     timestamp is stored in data-started-at by renderActiveShifts, allowing this
     display update to avoid mutating or re-saving the underlying shift. */
  function updateBreakTimers() {
    const now = Date.now();
    activeShiftsList.querySelectorAll('.break-timer').forEach(timer => {
      const startedAt = Number(timer.dataset.startedAt);
      if (!Number.isFinite(startedAt)) return;
      timer.textContent = `Break ${formatBreakDuration(now - startedAt)}`;
    });
  }

  /* Rebuild the active-shift list from store.shifts. Completed shifts are
     omitted; each remaining card gets its current break state and action
     buttons. Callers use this after load, clock-in, break changes, and rollback
     so the DOM always reflects the in-memory model after persistence attempts. */
  function renderActiveShifts() {
    if (!activeShiftsList) return;
    const activeShifts = store.shifts.filter(s => !s.isComplete);

    if (activeShifts.length === 0) {
      activeShiftsList.replaceChildren(makeElement('li', 'empty-msg', 'No active shifts right now.'));
      return;
    }
    activeShiftsList.replaceChildren();

    activeShifts.forEach((shift) => {
      const li = document.createElement('li');
      li.className = 'shift-card';
      const timeStr = shift.clockInTime ? shift.clockInTime.toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit'
      }) : 'Unknown';
      const activeBreak = shift.breaks.find(breakItem => breakItem.start && !breakItem.end);
      const breakStartedAt = activeBreak ? new Date(activeBreak.start).getTime() : NaN;
      const card = makeElement('div', 'active-card');
      const info = makeElement('div', 'active-info');
      info.append(
        makeElement('strong', '', shift.employee?.name || 'Unknown'),
        makeElement('span', '', ` @ ${shift.customer?.name || 'Unknown'}`),
        document.createElement('br'),
        makeElement('small', '', `Started: ${timeStr}`)
      );
      card.appendChild(info);
      if (shift.isOnBreak && Number.isFinite(breakStartedAt)) {
        const breakTimer = makeElement('span', 'break-timer', `Break ${formatBreakDuration(Date.now() - breakStartedAt)}`);
        breakTimer.setAttribute('role', 'timer');
        breakTimer.setAttribute('aria-label', 'Break duration');
        breakTimer.dataset.startedAt = String(breakStartedAt);
        card.appendChild(breakTimer);
      }
      const breakButtons = makeElement('div', 'break-buttons');
      const breakInBtn = makeElement('button', 'start-break-btn', 'Start Break');
      breakInBtn.type = 'button';
      breakInBtn.dataset.id = shift.id;
      const breakOutBtn = makeElement('button', 'stop-break-btn', 'Stop Break');
      breakOutBtn.type = 'button';
      breakOutBtn.dataset.id = shift.id;
      breakOutBtn.disabled = true;
      breakButtons.append(breakInBtn, breakOutBtn);
      const clockOutButton = makeElement('button', 'stop-btn', 'Clock Out');
      clockOutButton.type = 'button';
      clockOutButton.dataset.id = shift.id;
      card.append(breakButtons, clockOutButton);
      li.appendChild(card);
      
      if (shift.isOnBreak) {
        breakInBtn.disabled = true;
        breakOutBtn.disabled = false;
        li.classList.add('on-break');
      } else {
        breakInBtn.disabled = false;
        breakOutBtn.disabled = true;
        li.classList.remove('on-break');
      }
      activeShiftsList.appendChild(li);
    });
  }
  
  /* Employee choices are derived from the store, sorted for predictable and
     accessible scanning, then represented as checkbox inputs. The change
     handler updates only the visible count; selected IDs are read at clock-in
     time so the controls remain the source of truth. */
  if (employeeOptions) {
    const employees = [...store.employees.values()].sort((first, second) =>
      (first.name || '').localeCompare(second.name || '', undefined, { sensitivity: 'base' })
    );
    if (employees.length === 0) {
      employeeOptions.appendChild(makeElement('p', 'employee-picker-empty', 'No employees are available.'));
    } else {
      employees.forEach(employee => {
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.name = 'employeeIds';
        checkbox.value = employee.id;
        checkbox.id = `clock-employee-${employee.id}`;

        const label = makeElement('label', 'employee-option');
        label.htmlFor = checkbox.id;
        label.append(
          checkbox,
          makeElement('span', 'employee-option-name', `${employee.name || 'Unnamed employee'} — ($${employee.wage}/hr)`)
        );
        employeeOptions.appendChild(label);
      });
    }
    employeeOptions.addEventListener('change', () => {
      const checked = employeeOptions.querySelectorAll('input[name="employeeIds"]:checked');
      employeeSelectionCount.textContent = employeeSelectionLabel(checked.length);
    });
  }

  /* Customer options are populated by the shared model helper so this page
     uses the same customer labels and values as other clocking workflows. */
  if (cDd) {
    populateCustomerDropdowns(cDd);
  }
  
  /* Clock-in validation happens before any write: at least one employee and a
     customer are required, and employees with an incomplete shift are rejected.
     A successful request creates one WorkShift per selected employee, persists
     them as a batch, updates the local collection, and re-renders the list. */
  if (clockInButton) {
    clockInButton.addEventListener('click', async () => {
      const employeeInputs = employeeOptions.querySelectorAll('input[name="employeeIds"]');
      const empIds = selectedEmployeeIds(employeeInputs);
      const custId = cDd.value;
      
      if (empIds.length === 0 || !custId) {
        shiftError.textContent = 'Please select at least one employee and a job site.';
        return;
      }
      
      const employees = empIds.map(empId => store.employees.get(empId)).filter(Boolean);
      const alreadyClockedIn = employees.filter(emp =>
        store.shifts.some(s => s.employee && s.employee.id === emp.id && !s.isComplete)
      );
      if (alreadyClockedIn.length > 0) {
        const names = alreadyClockedIn.map(emp => emp.name).join(', ');
        shiftError.textContent = `${names} ${alreadyClockedIn.length === 1 ? 'is' : 'are'} already clocked in!`;
        return;
      }
      
      const cust = store.customers.get(custId);

      clockInButton.disabled = true;
      shiftError.textContent = '';
      try {
        const clockInTime = roundTo15Minutes();
        const shifts = employees.map(emp => {
          const shift = new WorkShift(emp, cust);
          shift.startShift(clockInTime);
          return shift;
        });

        await store.saveShifts(shifts);
        store.shifts.push(...shifts);
        renderActiveShifts();
      } catch (error) {
        console.error('Unable to clock in employees:', error);
        shiftError.textContent = 'Unable to clock in the selected employees. Please try again.';
      } finally {
        clockInButton.disabled = false;
      }
    }); //clock in button listener
  } // clock in button if statement

  /* One click listener handles all controls created inside the active list.
     Each action snapshots mutable break/clock-out fields before changing the
     model; a failed primary save restores that snapshot. Clock-out persists
     the shift before its optional ledger write, which can have stricter access
     rules, so a ledger error must never undo or mislabel a saved clock-out. */
  if (activeShiftsList) {
    activeShiftsList.addEventListener('click', async (e) => {
      if (e.target.classList.contains('stop-btn')) {
        const shiftId = e.target.getAttribute('data-id');
        const shiftToStop = store.shifts.find(s => s.id === shiftId);
        
        if (shiftToStop) {
          if (confirm("Are you sure you want to clock out?")) {
            const previousClockOut = shiftToStop.clockOutTime;
            const previousBreaks = shiftToStop.breaks.map(item => ({ ...item }));
            shiftToStop.stopShift();
            try {
              // Only this primary shift write can make clock-out fail. The store
              // reports any optional ledger error separately after it succeeds.
              const { ledgerError } = await store.saveClockOutShift(shiftToStop);
              renderActiveShifts();
              if (!ledgerError) {
                shiftError.textContent = '';
              } else if (ledgerError.entrySaved) {
                shiftError.textContent = `Shift was clocked out and its ledger entry was saved, but ledger archiving needs attention. ${ledgerError.message || ''}`.trim();
              } else if (/already been added to the ledger/i.test(ledgerError.message || '')) {
                shiftError.textContent = 'Shift was clocked out. Its ledger entry was already present.';
              } else {
                shiftError.textContent = `Shift was clocked out, but its ledger entry could not be saved. You can add it later from Employee Ledger. ${ledgerError.message || ''}`.trim();
              }
            } catch (error) {
              // Restore the optimistic clock-out only when saving the shift itself
              // failed; a ledger failure is returned above and cannot reach here.
              shiftToStop.clockOutTime = previousClockOut;
              shiftToStop.breaks = previousBreaks;
              shiftError.textContent = error.message || 'Unable to clock out. Please try again.';
              renderActiveShifts();
              return;
            }
            try {
              await promptForCompletedPlannedJobs(shiftToStop, store, window);
            } catch (error) {
              console.error('Unable to check planned jobs after clock-out:', error);
              window.alert('The shift was saved, but planned jobs could not be checked. You can review them in Planned Jobs.');
            }
          }
            
        } // shifttostop if statement
      }
      
      if (e.target.classList.contains('start-break-btn')) {
        const shiftId = e.target.getAttribute('data-id');
        const shiftToBreak = store.shifts.find(s => s.id === shiftId);
        if (shiftToBreak) {
          const previousBreaks = shiftToBreak.breaks.map(item => ({ ...item }));
          shiftToBreak.startBreak();
          try {
            await store.saveShift(shiftToBreak, { routine: true });
            renderActiveShifts();
            shiftError.textContent = '';
          } catch (error) {
            shiftToBreak.breaks = previousBreaks;
            shiftError.textContent = error.message || 'Unable to submit the break request.';
            renderActiveShifts();
          }
        }
      }
      
      if (e.target.classList.contains('stop-break-btn')) {
        const shiftId = e.target.getAttribute('data-id');
        const shiftToBreak = store.shifts.find(s => s.id === shiftId);
        if (shiftToBreak) {
          const previousBreaks = shiftToBreak.breaks.map(item => ({ ...item }));
          shiftToBreak.stopBreak();
          try {
            await store.saveShift(shiftToBreak, { routine: true });
            renderActiveShifts();
            shiftError.textContent = '';
          } catch (error) {
            shiftToBreak.breaks = previousBreaks;
            shiftError.textContent = error.message || 'Unable to submit the break request.';
            renderActiveShifts();
          }
        }
      }
      
    }); //active shift list slistener
    
    renderActiveShifts();
    window.setInterval(updateBreakTimers, 1000);
  } // active shifts list if statement

});
