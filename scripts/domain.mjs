/** Convert Date-like or Firestore Timestamp-like input into a defensive Date; invalid or empty values become null for validators and calculations. */
export function asValidDate(value) {
  if (value === null || value === undefined || value === '') return null;
  const source = typeof value?.toDate === 'function' ? value.toDate() : value;
  const date = source instanceof Date ? new Date(source) : new Date(source);
  return Number.isNaN(date.getTime()) ? null : date;
}

// A shared store can hold a Map created by the shell or a previous iframe.
// Check for the Map interface instead of instanceof, which fails across realms.
/** Resolve a customer across Map, array, and object collection shapes; this read-only adapter shares lookup behavior across import and UI callers. */
export function getCustomerById(customers, customerId) {
  const id = String(customerId ?? '');
  if (!id) return null;
  
  if (typeof customers?.get === 'function') {
    return customers.get(id) ?? customers.get(Number(id)) ?? null;
  }
  if (Array.isArray(customers)) {
    return customers.find(customer => String(customer?.id) === id) ?? null;
  }
  if (customers && typeof customers === 'object') return customers[id] ?? null;
  return null;
}

/** Return a newest-first copy with date, index, and ID tie-breakers so rendering is deterministic without mutating stored order. */
export function sortLedgerEntriesByDate(entries = []) {
  const dateValue = value => asValidDate(value)?.getTime() ?? Number.NEGATIVE_INFINITY;
  return [...entries].sort((a, b) => {
    const dateDifference = dateValue(b?.date) - dateValue(a?.date);
    if (dateDifference) return dateDifference;
    const indexDifference = Number(b?.index || 0) - Number(a?.index || 0);
    if (indexDifference) return indexDifference;
    return String(a?.id || '').localeCompare(String(b?.id || ''));
  });
}

// Normalize ledger dates as calendar days so date-only values are not shifted by timezone conversion.
function ledgerChronologicalDateKey(value) {
  if (value === null || value === undefined || value === '') return null;
  const source = typeof value?.toDate === 'function' ? value.toDate() : value;
  if (typeof source === 'string') {
    const match = source.trim().match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) {
      const parsed = new Date(`${match[1]}T00:00:00Z`);
      return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === match[1] ? match[1] : null;
    }
  }
  const date = asValidDate(source);
  if (!date) return null;
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** Return an oldest-to-newest copy, keeping same-day adjustments after other entry types. */
export function sortLedgerEntriesChronologically(entries = []) {
  return (Array.isArray(entries) ? entries : [])
    .map((entry, sourceIndex) => ({
      entry,
      sourceIndex,
      dateKey: ledgerChronologicalDateKey(entry?.date),
      isAdjustment: String(entry?.type || '').toLowerCase() === 'adjustment'
    }))
    .sort((left, right) => {
      // Place missing/invalid dates after dated entries while preserving their original order.
      if (left.dateKey === null || right.dateKey === null) {
        if (left.dateKey === right.dateKey) return left.sourceIndex - right.sourceIndex;
        return left.dateKey === null ? 1 : -1;
      }
      if (left.dateKey !== right.dateKey) return left.dateKey < right.dateKey ? -1 : 1;
      // Adjustments are deliberately evaluated after every other type on their date.
      if (left.isAdjustment !== right.isAdjustment) return left.isAdjustment ? 1 : -1;
      const leftGroup = left.entry?.archiveId ?? left.entry?.employeeId ?? '';
      const rightGroup = right.entry?.archiveId ?? right.entry?.employeeId ?? '';
      const leftIndex = Number(left.entry?.index);
      const rightIndex = Number(right.entry?.index);
      // Entry indexes order one ledger; across different ledgers keep the export's stable grouping.
      if (leftGroup === rightGroup && Number.isFinite(leftIndex) && Number.isFinite(rightIndex) && leftIndex !== rightIndex) {
        return leftIndex - rightIndex;
      }
      return left.sourceIndex - right.sourceIndex;
    })
    .map(item => item.entry);
}

/** Return the cent-safe balance immediately after each entry, grouped by archived ledger or employee. */
export function ledgerRunningBalances(entries = [], getGroupKey = entry => entry?.archiveId ?? entry?.employeeId ?? entry?.employeeName ?? '') {
  const balances = new Map();
  const runningCentsByLedger = new Map();
  for (const entry of sortLedgerEntriesChronologically(entries)) {
    const groupKey = getGroupKey(entry);
    const nextCents = (runningCentsByLedger.get(groupKey) || 0) + Math.round(signedLedgerAmount(entry) * 100);
    runningCentsByLedger.set(groupKey, nextCents);
    balances.set(entry, nextCents / 100);
  }
  return balances;
}

/** Sum valid non-advance ledger hours, ignoring invalid hour values because advances represent money movement rather than worked time. */
export function sumLedgerHours(entries = []) {
  return (Array.isArray(entries) ? entries : []).reduce((sum, entry) => {
    if (String(entry?.type || '').toLowerCase() === 'advance') return sum;
    const hours = Number(entry?.hours || 0);
    return Number.isFinite(hours) ? sum + hours : sum;
  }, 0);
}

// Ledger amounts are stored as positive magnitudes; deduction types supply their sign here.
/** Translate stored positive money magnitudes into accounting signs; advances and adjustments reduce the balance. */
export function signedLedgerAmount(entry = {}) {
  const amount = Number(entry?.amount || 0);
  if (!Number.isFinite(amount)) return 0;
  const type = String(entry?.type || '').toLowerCase();
  return type === 'advance' || type === 'adjustment' ? -Math.abs(amount) : amount;
}

/** Accumulate signed amounts as rounded integer cents to avoid floating-point currency drift. */
export function ledgerBalanceCents(entries = []) {
  return (Array.isArray(entries) ? entries : []).reduce((balance, entry) => {
    return balance + Math.round(signedLedgerAmount(entry) * 100);
  }, 0);
}

/** Split money, advance deductions, and adjustment deductions into cent-safe totals. */
export function ledgerFinancialTotals(entries = []) {
  const totals = (Array.isArray(entries) ? entries : []).reduce((sum, entry) => {
    const type = String(entry?.type || '').toLowerCase();
    const amountCents = Math.round(signedLedgerAmount(entry) * 100);
    if (type === 'advance') sum.advancesCents += Math.abs(amountCents);
    else if (type === 'adjustment') sum.adjustmentsCents += Math.abs(amountCents);
    else sum.moneyCents += amountCents;
    return sum;
  }, { moneyCents: 0, advancesCents: 0, adjustmentsCents: 0 });

  const totalDeductionsCents = totals.advancesCents + totals.adjustmentsCents;
  return {
    totalMoney: totals.moneyCents / 100,
    totalAdvances: totals.advancesCents / 100,
    totalAdjustments: totals.adjustmentsCents / 100,
    totalDeductions: totalDeductionsCents / 100,
    totalAfterDeductions: (totals.moneyCents - totalDeductionsCents) / 100
  };
}

/** Parse only the strict date-time shapes accepted by shift persistence, rejecting loose Date.parse input. */
function validShiftDate(value) {
  const source = typeof value?.toDate === 'function' ? value.toDate() : value;
  if (source instanceof Date) return Number.isFinite(source.getTime()) ? new Date(source) : null;
  // Shift records need a date and a clock time; reject loose Date.parse inputs.
  const parts = typeof source === 'string' && source.match(/^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?$/i);
  if (!parts) return null;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText = '0'] = parts;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (!year || !daysInMonth || day < 1 || day > daysInMonth || hour > 23 || minute > 59 || second > 59) return null;
  const date = new Date(source);
  return Number.isFinite(date.getTime()) ? date : null;
}

/** Normalize a required shift-related identifier and reject empty or path-like values before persistence. */
function shiftId(value, label) {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!id || id.includes('/')) throw new TypeError(`A shift needs a valid ${label} reference.`);
  return id;
}

/** Parse and validate shift timestamps, returning Date objects or throwing; equal times are allowed for non-work records, not ordinary work. */
export function validateShiftTimeRange(clockInTime, clockOutTime, isNotWork = false) {
  let start = validShiftDate(clockInTime);
  let end = validShiftDate(clockOutTime);
  if (clockInTime === clockOutTime) {
    let eend = roundUp15Minutes(clockOutTime);
    end = validShiftDate(eend);
  }
  if (!start || !end) throw new Error('Please provide valid start and end times.');
  // Non-work records may use one timestamp for both fields, but never reversed times.
  if (start.getTime() === end.getTime()) {
    
    return { start, end };
  }
  if (end.getTime() < start.getTime) {
    console.log('times are similar');
  }
  if (!isNotWork && end.getTime() === start.getTime()) {
    throw new Error('End time must be after start time.');
  }
  return { start, end };
}

/** Validate one external shift and return canonical persistence data, checking IDs, dates, flags, paid hours, and sorted non-overlapping breaks without mutating input. */
export function normalizeShiftRecord(shift, { allowOpen = false } = {}) {
  if (!shift || typeof shift !== 'object' || Array.isArray(shift)) {
    throw new TypeError('A shift record is required.');
  }
  const id = shiftId(shift.id, 'shift ID');
  const employeeId = shiftId(shift.employee?.id ?? shift.employeeId, 'employee');
  const customerId = shiftId(shift.customer?.id ?? shift.custId ?? shift.customerId, 'customer');
  const isNotWork = shift.isNotWork === true;
  if (shift.isNotWork !== undefined && typeof shift.isNotWork !== 'boolean') {
    throw new TypeError(`Shift ${id} has an invalid non-work flag.`);
  }
  const start = validShiftDate(shift.clockInTime);
  if (!start) throw new TypeError(`Shift ${id} needs a valid clock-in date and time.`);
  const end = shift.clockOutTime === null || shift.clockOutTime === undefined || shift.clockOutTime === '' ?
    null :
    validShiftDate(shift.clockOutTime);
  if (shift.clockOutTime !== null && shift.clockOutTime !== undefined && shift.clockOutTime !== '' && !end) {
    throw new TypeError(`Shift ${id} needs a valid clock-out date and time.`);
  }
  if (end) validateShiftTimeRange(start, end, isNotWork);
  else if (!allowOpen || isNotWork) throw new TypeError(`Shift ${id} needs a valid clock-out time.`);
  
  const paidHoursValue = shift.paidHours;
  const paidHours = paidHoursValue === null || paidHoursValue === undefined || paidHoursValue === '' ?
    null :
    typeof paidHoursValue === 'number' ? paidHoursValue : Number.NaN;
  if (paidHours !== null && (!Number.isFinite(paidHours) || paidHours < 0)) {
    throw new TypeError(`Shift ${id} needs valid non-negative paid hours.`);
  }
  
  const sourceBreaks = shift.breaks ?? [];
  if (!Array.isArray(sourceBreaks)) throw new TypeError(`Shift ${id} has invalid break data.`);
  const normalizedBreaks = sourceBreaks.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new TypeError(`Shift ${id} break ${index + 1} is invalid.`);
    }
    const breakStart = validShiftDate(item.start);
    const breakEnd = item.end === null || item.end === undefined || item.end === '' ? null : validShiftDate(item.end);
    if (!breakStart || (item.end !== null && item.end !== undefined && item.end !== '' && !breakEnd)) {
      throw new TypeError(`Shift ${id} break ${index + 1} needs valid start and end times.`);
    }
    if (breakStart < start || (end && breakStart > end) ||
      (breakEnd && (breakEnd <= breakStart || (end && breakEnd > end)))) {
      throw new TypeError(`Shift ${id} break ${index + 1} must fall within the shift and end after it starts.`);
    }
    if (!breakEnd && (!allowOpen || end || isNotWork)) {
      throw new TypeError(`Shift ${id} break ${index + 1} needs a valid end time.`);
    }
    return { start: breakStart, end: breakEnd };
  }).sort((a, b) => a.start - b.start);
  for (let index = 1; index < normalizedBreaks.length; index += 1) {
    const previous = normalizedBreaks[index - 1];
    if (!previous.end || normalizedBreaks[index].start < previous.end) {
      throw new TypeError(`Shift ${id} break times cannot overlap.`);
    }
  }
  
  return {
    id,
    employeeId,
    custId: customerId,
    clockInTime: start.toISOString(),
    clockOutTime: end?.toISOString() || null,
    note: shift.note ? String(shift.note).trim() : null,
    isPaid: Boolean(shift.isPaid),
    isNotWork,
    breaks: normalizedBreaks.map(item => ({ start: item.start.toISOString(), end: item.end?.toISOString() || null })),
    paidHours,
    plannedJobsPrompted: shift.plannedJobsPrompted === true
  };
}

/** Normalize a batch and reject duplicate IDs or missing directory references before import code writes anything. */
export function normalizeShiftRecords(records, { allowOpen = false, employeeIds, customerIds } = {}) {
  if (!Array.isArray(records)) throw new TypeError('Shift data must be a JSON list.');
  const seen = new Set();
  return records.map(record => {
    const normalized = normalizeShiftRecord(record, { allowOpen });
    if (seen.has(normalized.id)) throw new TypeError(`Shift data contains duplicate ID ${normalized.id}.`);
    seen.add(normalized.id);
    if (employeeIds && !employeeIds.has(normalized.employeeId)) {
      throw new TypeError(`Shift ${normalized.id} refers to a missing employee ${normalized.employeeId}.`);
    }
    if (customerIds && !customerIds.has(normalized.custId)) {
      throw new TypeError(`Shift ${normalized.id} refers to a missing customer ${normalized.custId}.`);
    }
    return normalized;
  });
}

/** Build a non-mutating deletion and renumbering plan for one employee ledger; null means the requested entry is absent. */
export function planLedgerEntryDeletion(entries = [], entryId) {
  const source = Array.isArray(entries) ? entries : [];
  const entry = source.find(candidate => candidate.id === entryId);
  if (!entry) return null;
  const employeeId = entry.employeeId || null;
  const affectedEntries = source
    .filter(candidate => candidate.id !== entryId && (candidate.employeeId || null) === employeeId)
    .map((candidate, index) => ({ entry: candidate, index: index + 1 }));
  return { entry, employeeId, affectedEntries };
}

/** Sort a copied table-row array by text, number, or date, keeping blanks last and preserving stable ties. */
export function sortTableRows(rows = [], { key, direction = 'ascending', type = 'text', getValue = row => row?.[key] } = {}) {
  const source = Array.isArray(rows) ? rows : [];
  if (!key || !['ascending', 'descending'].includes(direction)) return [...source];
  
  const normalizedType = ['number', 'date'].includes(type) ? type : 'text';
  const comparable = value => {
    if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) return null;
    if (normalizedType === 'number') {
      const number = Number(value);
      return Number.isFinite(number) ? number : null;
    }
    if (normalizedType === 'date') return asValidDate(value)?.getTime() ?? null;
    return String(value).trim();
  };
  
  return source.map((row, index) => ({ row, index, value: comparable(getValue(row, key)) }))
    .sort((a, b) => {
      if (a.value === null || b.value === null) {
        if (a.value === null && b.value === null) return a.index - b.index;
        return a.value === null ? 1 : -1;
      }
      const comparison = normalizedType === 'text' ?
        a.value.localeCompare(b.value, undefined, { numeric: true, sensitivity: 'base' }) :
        a.value - b.value;
      return comparison === 0 ? a.index - b.index : direction === 'descending' ? -comparison : comparison;
    })
    .map(item => item.row);
}

/** Validate a date and return a new Date rounded to the nearest quarter hour. */
export function roundTo15Minutes(date = new Date()) {
  const source = asValidDate(date);
  if (!source) throw new TypeError('A valid date is required.');
  const interval = 15 * 60 * 1000;
  return new Date(Math.round(source.getTime() / interval) * interval);
}

/** Validate a date and return a new Date rounded down to the preceding quarter hour. */
export function roundDown15Minutes(date = new Date()) {
  const source = asValidDate(date);
  if (!source) throw new TypeError('A valid date is required.');
  const interval = 15 * 60 * 1000;
  return new Date(Math.floor(source.getTime() / interval) * interval);
}

/** Validate a date and return a new Date rounded up to the next quarter hour. */
export function roundUp15Minutes(date = new Date()) {
  const source = asValidDate(date);
  if (!source) throw new TypeError('A valid date is required.');
  const interval = 15 * 60 * 1000;
  return new Date(Math.ceil(source.getTime() / interval) * interval);
}

/** Calculate break-adjusted hours; clip, sort, and merge breaks so overlap is subtracted once, with invalid inputs yielding zero. */
export function actualShiftHours(clockInTime, clockOutTime, breaks = []) {
  const start = asValidDate(clockInTime);
  const end = asValidDate(clockOutTime);
  if (!start || !end || end <= start) return 0;
  
  const intervals = (Array.isArray(breaks) ? breaks : [])
    .map(item => ({ start: asValidDate(item?.start), end: asValidDate(item?.end) }))
    .filter(item => item.start && item.end && item.end > item.start)
    .map(item => ({
      start: Math.max(start.getTime(), item.start.getTime()),
      end: Math.min(end.getTime(), item.end.getTime())
    }))
    .filter(item => item.end > item.start)
    .sort((a, b) => a.start - b.start);
  
  let breakMs = 0;
  let current = null;
  for (const interval of intervals) {
    if (!current || interval.start > current.end) {
      if (current) breakMs += current.end - current.start;
      current = { ...interval };
    } else {
      current.end = Math.max(current.end, interval.end);
    }
  }
  if (current) breakMs += current.end - current.start;
  
  return Number((Math.max(0, end.getTime() - start.getTime() - breakMs) / 3_600_000).toFixed(2));
}

/** Classify a planned-job date by calendar day relative to today, returning tbd, overdue, due-today, tomorrow, or upcoming. */
export function plannedDateStatus(scheduledDate, today = new Date()) {
  const date = asValidDate(scheduledDate);
  if (!date) return 'tbd';
  const todayDate = asValidDate(today) || new Date();
  const dayNumber = value => Date.UTC(value.getFullYear(), value.getMonth(), value.getDate()) / 86_400_000;
  const difference = dayNumber(date) - dayNumber(todayDate);
  if (difference < 0) return 'overdue';
  if (difference === 0) return 'due-today';
  if (difference === 1) return 'tomorrow';
  return 'upcoming';
}

/** Collect linked shift IDs from both invoice-level IDs and item-level links for compatibility with older invoices. */
export function invoiceShiftIds(invoice) {
  const ids = new Set((Array.isArray(invoice?.shiftIds) ? invoice.shiftIds : []).filter(Boolean).map(String));
  (Array.isArray(invoice?.items) ? invoice.items : []).forEach(item => {
    if (item?.shiftId) ids.add(String(item.shiftId));
  });
  return ids;
}

/** Check whether a shift is linked to an invoice other than the invoice currently being edited. */
export function shiftIsAttachedElsewhere(invoices, shiftId, invoiceId) {
  const targetShiftId = String(shiftId);
  return (Array.isArray(invoices) ? invoices : []).some(invoice =>
    String(invoice?.id) !== String(invoiceId) && invoiceShiftIds(invoice).has(targetShiftId)
  );
}

/** Capture billable identity, timestamps, breaks, and hours at invoice time so later edits can be audited. */
export function shiftSnapshot(shift) {
  const asIso = value => asValidDate(value)?.toISOString() || null;
  const breaks = (Array.isArray(shift?.breaks) ? shift.breaks : [])
    .map(item => ({ start: asIso(item?.start), end: asIso(item?.end) }))
    .sort((a, b) => String(a.start || '').localeCompare(String(b.start || '')) || String(a.end || '').localeCompare(String(b.end || '')));
  return {
    employeeId: shift?.employee?.id == null ? null : String(shift.employee.id),
    customerId: shift?.customer?.id == null ? null : String(shift.customer.id),
    clockInTime: asIso(shift?.clockInTime),
    clockOutTime: asIso(shift?.clockOutTime),
    breaks,
    billedHours: actualShiftHours(shift?.clockInTime, shift?.clockOutTime, shift?.breaks)
  };
}

/** Create a validated labor invoice line from a completed shift and rate, including saved hours and an audit snapshot. */
export function makeShiftInvoiceLine(shift, billingRate) {
  const rate = Number(billingRate);
  if (!Number.isFinite(rate) || rate < 0) throw new TypeError('A valid non-negative customer billing rate is required.');
  const snapshot = shiftSnapshot(shift);
  if (!snapshot.clockInTime || !snapshot.clockOutTime || !Number.isFinite(snapshot.billedHours) || snapshot.billedHours < 0) {
    throw new TypeError('A completed shift with valid break-adjusted hours is required.');
  }
  return {
    name: '',
    value: Number((snapshot.billedHours * rate).toFixed(2)),
    shiftId: String(shift.id),
    actualHours: snapshot.billedHours,
    billedHours: snapshot.billedHours,
    billingRate: rate,
    shiftSnapshot: snapshot
  };
}

/** Project a completed shift into payroll-ledger data, preferring explicit paid hours and leaving the source shift unchanged. */
export function makeShiftLedgerEntryData(shift) {
  const start = asValidDate(shift?.clockInTime);
  const end = asValidDate(shift?.clockOutTime);
  const employeeId = shift?.employee?.id;
  const shiftId = shift?.id;
  const hours = Number(typeof shift?.getPaidHours === 'function' ?
    shift.getPaidHours() :
    Number.isFinite(shift?.paidHours) ?
    shift.paidHours :
    actualShiftHours(start, end, shift?.breaks));
  const wage = Number(shift?.employee?.wage);
  
  if (!start || !end || end <= start || !employeeId || !shiftId) {
    throw new TypeError('A completed shift with an employee is required.');
  }
  if (!Number.isFinite(hours) || hours < 0 || !Number.isFinite(wage) || wage < 0) {
    throw new TypeError('The shift must have valid non-negative paid hours and an employee wage.');
  }
  
  const year = start.getFullYear();
  const month = String(start.getMonth() + 1).padStart(2, '0');
  const day = String(start.getDate()).padStart(2, '0');
  const customerName = String(shift.customer?.name || '').trim();
  const shiftNote = String(shift.note || '').trim();
  const notes = [customerName ? `Shift · ${customerName}` : 'Shift pay', shiftNote]
    .filter(Boolean)
    .join(' — ');
  const amount = Number((wage * hours).toFixed(2));
  if (!Number.isFinite(amount)) throw new TypeError('The shift pay amount is not valid.');
  
  return {
    employeeId: String(employeeId),
    date: `${year}-${month}-${day}`,
    type: 'normal',
    hours,
    amount,
    notes,
    sourceShiftId: String(shiftId)
  };
}

// Keep paid-status persistence isolated from invoice item data; restore the
// exact prior flag when the focused Firestore write fails so the UI can retry.
/** Persist only an invoice paid flag and restore its exact previous value if the async write fails. */
export async function persistInvoicePaidStatus(invoice, isPaid, persist) {
  if (!invoice || typeof invoice !== 'object') throw new TypeError('An invoice is required.');
  if (typeof persist !== 'function') throw new TypeError('A persistence function is required.');
  
  const previousStatus = invoice.isPaid;
  const nextStatus = Boolean(isPaid);
  if (Boolean(previousStatus) === nextStatus) return invoice;
  
  invoice.isPaid = nextStatus;
  try {
    await persist(invoice);
    return invoice;
  } catch (error) {
    if (previousStatus === undefined) delete invoice.isPaid;
    else invoice.isPaid = previousStatus;
    throw error;
  }
}

/** Compare a line snapshot with the current shift and distinguish missing, unverifiable, current, and changed links. */
export function shiftInvoiceLineStatus(line, currentShift) {
  if (!currentShift) return 'missing';
  const recorded = line?.shiftSnapshot;
  if (!recorded || typeof recorded !== 'object') return 'unverified';
  const current = shiftSnapshot(currentShift);
  const sameBreaks = Array.isArray(recorded.breaks) && recorded.breaks.length === current.breaks.length &&
    recorded.breaks.every((item, index) => item?.start === current.breaks[index].start && item?.end === current.breaks[index].end);
  const same = String(recorded.employeeId ?? '') === String(current.employeeId ?? '') &&
    String(recorded.customerId ?? '') === String(current.customerId ?? '') &&
    recorded.clockInTime === current.clockInTime && recorded.clockOutTime === current.clockOutTime &&
    Number(recorded.billedHours) === current.billedHours && sameBreaks;
  return same ? 'current' : 'changed';
}

/** Recalculate linked labor amounts at a new rate while preserving saved hours and manual items; legacy lines may use a source shift. */
export function repriceInvoiceShiftItems(invoice, billingRate, shifts = []) {
  const rate = Number(billingRate);
  if (!Number.isFinite(rate) || rate < 0) throw new TypeError('A valid non-negative customer billing rate is required.');
  const shiftsById = new Map((Array.isArray(shifts) ? shifts : []).map(shift => [String(shift?.id), shift]));
  
  return (Array.isArray(invoice?.items) ? invoice.items : []).map(item => {
    if (!item?.shiftId) return item;
    const sourceShift = shiftsById.get(String(item.shiftId));
    const savedHours = item.billedHours ?? item.actualHours ?? item.shiftSnapshot?.billedHours;
    const start = asValidDate(sourceShift?.clockInTime);
    const end = asValidDate(sourceShift?.clockOutTime);
    const sourceHasValidTimes = start && end && end > start;
    const liveHours = sourceHasValidTimes ?
      typeof sourceShift.getHoursWorked === 'function' ?
      sourceShift.getHoursWorked() :
      actualShiftHours(start, end, sourceShift.breaks) :
      null;
    const sourceHours = savedHours ?? liveHours;
    const hours = sourceHours === null || sourceHours === undefined ? Number.NaN : Number(sourceHours);
    if (!Number.isFinite(hours) || hours < 0) {
      throw new TypeError(`Cannot reprice linked shift ${item.shiftId} because its billed hours are missing and the source shift is unavailable.`);
    }
    
    const rateLabel = `(${hours.toFixed(2)} h × $${rate.toFixed(2)}/h)`;
    const originalName = String(item.name || '').trim();
    const name = /\([^()]*\d+(?:\.\d+)?\s*h\s*×\s*\$[\d,.]+\s*\/h\)\s*$/i.test(originalName) ?
      originalName.replace(/\([^()]*\d+(?:\.\d+)?\s*h\s*×\s*\$[\d,.]+\s*\/h\)\s*$/i, rateLabel) :
      `${originalName || 'Labor'} ${rateLabel}`;
    const updated = {
      ...item,
      name,
      value: Number((hours * rate).toFixed(2)),
      billedHours: hours,
      billingRate: rate
    };
    if (updated.actualHours === undefined) updated.actualHours = hours;
    if (!updated.shiftSnapshot && sourceShift) updated.shiftSnapshot = shiftSnapshot(sourceShift);
    return updated;
  });
}

/** Present linked labor grouped by employee while retaining original indexes; manual items remain in flat-list order for editing. */
export function groupInvoiceItemsByEmployee(items = [], shifts = [], employees = new Map()) {
  const shiftById = new Map((Array.isArray(shifts) ? shifts : []).map(shift => [String(shift?.id), shift]));
  const employeeById = employees instanceof Map ?
    employees :
    new Map((Array.isArray(employees) ? employees : []).map(employee => [String(employee?.id), employee]));
  const rows = [];
  const laborGroups = new Map();
  
  (Array.isArray(items) ? items : []).forEach((item, index) => {
    if (!item?.shiftId) {
      rows.push({ kind: 'item', item, indices: [index], label: String(item?.name || ''), value: Number(item?.value || 0) });
      return;
    }
    
    const shift = shiftById.get(String(item.shiftId));
    const employeeId = item.shiftSnapshot?.employeeId ?? shift?.employee?.id ?? null;
    const key = employeeId == null || employeeId === '' ? `shift:${String(item.shiftId)}:${index}` : `employee:${String(employeeId)}`;
    let group = laborGroups.get(key);
    if (!group) {
      const employee = employeeId == null ? null : employeeById.get(String(employeeId));
      group = {
        kind: 'labor',
        employeeId: employeeId == null ? null : String(employeeId),
        employeeName: employee?.name || shift?.employee?.name || (employeeId == null ? `Shift ${item.shiftId}` : `Employee ${employeeId}`),
        items: [],
        indices: [],
        totalHours: 0,
        valueCents: 0
      };
      laborGroups.set(key, group);
      rows.push(group);
    } else if (group.employeeName === `Employee ${employeeId}` && shift?.employee?.name) {
      group.employeeName = shift.employee.name;
    }
    
    const hours = Number(item.billedHours ?? item.actualHours ?? item.shiftSnapshot?.billedHours ?? 0);
    const amount = Number(item.value || 0);
    group.items.push({ item, index, shift });
    group.indices.push(index);
    if (Number.isFinite(hours) && hours >= 0) group.totalHours = Number((group.totalHours + hours).toFixed(2));
    if (Number.isFinite(amount)) group.valueCents += Math.round(amount * 100);
  });
  
  return rows.map(row => row.kind === 'labor' ?
    { ...row, value: row.valueCents / 100 } :
    row);
}

const INVOICE_ITEM_TYPES = ['general', 'material', 'labor', 'payment'];
const INVOICE_ITEM_TYPE_LABELS = {
  general: 'General',
  material: 'Materials',
  labor: 'Labor',
  payment: 'Payments'
};

/** Canonicalize an invoice item type, defaulting unsupported or missing values to general. */
export function normalizeInvoiceItemType(type) {
  const normalized = String(type || 'general').trim().toLowerCase();
  return INVOICE_ITEM_TYPES.includes(normalized) ? normalized : 'general';
}

/** Create a validated invoice item while supporting the legacy name-and-amount call signature. */
export function createInvoiceItem(name, type = 'general', value = undefined) {
  const legacyAmount = typeof type === 'number' || (
    typeof type === 'string' && type.trim() !== '' &&
    !INVOICE_ITEM_TYPES.includes(type.trim().toLowerCase()) && Number.isFinite(Number(type))
  );
  if (legacyAmount && value === undefined) {
    value = type;
    type = 'general';
  }
  const normalizedType = normalizeInvoiceItemType(type);
  const amount = Number(value);
  if (!Number.isFinite(amount)) throw new TypeError('A valid invoice item amount is required.');
  if (normalizedType === 'payment' && amount <= 0) {
    throw new TypeError('Payment amounts must be greater than zero.');
  }
  return { name: String(name ?? ''), type: normalizedType, value: amount };
}

/** Return an item contribution to the invoice total; payment items reduce the amount due. */
export function invoiceItemSignedValue(item) {
  const amount = Number(item?.value ?? 0);
  if (!Number.isFinite(amount)) return 0;
  const type = item?.shiftId ? 'labor' : normalizeInvoiceItemType(item?.type);
  return type === 'payment' ? -amount : amount;
}

/** Sum signed invoice item values and round the result to cents. */
export function invoiceTotal(items = []) {
  const total = (Array.isArray(items) ? items : [])
    .reduce((sum, item) => sum + invoiceItemSignedValue(item), 0);
  return Number(total.toFixed(2));
}

/** Group invoice display rows by canonical type while preserving each original item index. */
export function groupInvoiceItemsByType(items = [], shifts = [], employees = new Map()) {
  const buckets = new Map();
  (Array.isArray(items) ? items : []).forEach((item, index) => {
    const type = item?.shiftId ? 'labor' : normalizeInvoiceItemType(item?.type);
    if (!buckets.has(type)) buckets.set(type, []);
    buckets.get(type).push({ item, index });
  });
  
  return INVOICE_ITEM_TYPES.filter(type => buckets.has(type)).map(type => {
    const indexedItems = buckets.get(type);
    const localItems = indexedItems.map(({ item }) => item);
    const rows = groupInvoiceItemsByEmployee(localItems, shifts, employees).map(row => ({
      ...row,
      indices: row.indices.map(index => indexedItems[index].index),
      ...(row.kind === 'labor' ? {
        items: row.items.map(({ item, index, shift }) => ({
          item,
          index: indexedItems[index].index,
          shift
        }))
      } : {})
    }));
    return {
      type,
      label: INVOICE_ITEM_TYPE_LABELS[type],
      rows,
      value: Number(indexedItems.reduce((sum, { item }) => sum + invoiceItemSignedValue(item), 0).toFixed(2))
    };
  });
}

/** Find incomplete planned jobs for the same customer scheduled on or after a completed shift, then sort them for the post-save prompt. */
export function plannedJobsForCompletedShift(shift, plannedJobs = []) {
  if (!shift?.isComplete || shift.plannedJobsPrompted || !shift?.customer?.id) return [];
  const shiftDate = asValidDate(shift.clockInTime);
  if (!shiftDate) return [];
  const calendarDay = date => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const shiftDay = calendarDay(shiftDate);
  return (Array.isArray(plannedJobs) ? plannedJobs : [])
    .filter(job => {
      if (!job || job.isComplete || String(job.customer?.id ?? '') !== String(shift.customer.id)) return false;
      const dueDate = asValidDate(job.scheduledDate);
      return Boolean(dueDate && shiftDay <= calendarDay(dueDate));
    })
    .sort((a, b) => (asValidDate(a.scheduledDate)?.getTime() ?? 0) - (asValidDate(b.scheduledDate)?.getTime() ?? 0) ||
      String(a.description || '').localeCompare(String(b.description || '')));
}
