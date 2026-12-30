import test from 'node:test';
import assert from 'node:assert/strict';
import {
  actualShiftHours,
  ledgerBalanceCents,
  ledgerFinancialTotals,
  ledgerRunningBalances,
  signedLedgerAmount,
  makeShiftLedgerEntryData,
  makeShiftInvoiceLine,
  plannedDateStatus,
  roundDown15Minutes,
  roundTo15Minutes,
  roundUp15Minutes,
  planLedgerEntryDeletion,
  sortLedgerEntriesByDate,
  sortLedgerEntriesChronologically,
  sortTableRows,
  sumLedgerHours,
  validateShiftTimeRange,
  normalizeShiftRecord,
  normalizeShiftRecords,
  shiftInvoiceLineStatus,
  shiftIsAttachedElsewhere,
  repriceInvoiceShiftItems,
  groupInvoiceItemsByEmployee,
  persistInvoicePaidStatus
} from '../scripts/domain.mjs';

const date = value => new Date(value);

// Regression case: ledger entries sort newest first, then by entry index, without mutating the source.
test('ledger entries sort newest first, then by entry index, without mutating the source', () => {
  const entries = [
    { id: 'older', date: '2026-10-08', index: 4 },
    { id: 'newer-first', date: '2026-10-09', index: 2 },
    { id: 'newer-last', date: '2026-10-09', index: 5 },
    { id: 'invalid-date', date: 'not-a-date', index: 99 }
  ];

  assert.deepEqual(sortLedgerEntriesByDate(entries).map(entry => entry.id), [
    'newer-last', 'newer-first', 'older', 'invalid-date'
  ]);
  assert.equal(entries[0].id, 'older');
});

// Running balances follow oldest-to-newest transaction order and keep adjustments last within each date.
test('ledger entries expose cent-safe balances after each chronological entry', () => {
  const entries = [
    { id: 'adjustment', employeeId: 'alex', date: '2026-11-03', index: 4, type: 'adjustment', amount: 2 },
    { id: 'newest', employeeId: 'alex', date: '2026-11-05', index: 5, type: 'normal', amount: 10 },
    { id: 'advance', employeeId: 'alex', date: '2026-11-03', index: 2, type: 'advance', amount: 5 },
    { id: 'oldest', employeeId: 'alex', date: '2026-11-01', index: 1, type: 'normal', amount: 20 },
    { id: 'same-day-normal', employeeId: 'alex', date: '2026-11-03', index: 3, type: 'normal', amount: 3 },
    { id: 'undated', employeeId: 'alex', date: '', index: 6, type: 'general', amount: 7 }
  ];
  const balances = ledgerRunningBalances(entries);

  assert.deepEqual(sortLedgerEntriesChronologically(entries).map(entry => entry.id), [
    'oldest', 'advance', 'same-day-normal', 'adjustment', 'newest', 'undated'
  ]);
  assert.deepEqual(entries.map(entry => balances.get(entry)), [16, 26, 15, 20, 18, 33]);

  const archived = [
    { id: 'first-cycle', employeeId: 'alex', archiveId: 'archive-1', date: '2026-11-06', type: 'normal', amount: 8 },
    { id: 'second-cycle', employeeId: 'alex', archiveId: 'archive-2', date: '2026-11-07', type: 'normal', amount: 5 }
  ];
  const archiveBalances = ledgerRunningBalances(archived);
  assert.deepEqual(archived.map(entry => archiveBalances.get(entry)), [8, 5]);
});

// Regression case: table sorting handles text, numeric, and date values without mutating rows or moving blanks first.
test('table sorting handles text, numeric, and date values without mutating rows or moving blanks first', () => {
  const rows = [
    { name: 'Item 12', amount: 12, date: '2026-10-09' },
    { name: 'item 2', amount: 2, date: '2026-01-12' },
    { name: 'Alpha', amount: null, date: '' }
  ];

  assert.deepEqual(sortTableRows(rows, { key: 'name', type: 'text' }).map(row => row.name), [
    'Alpha', 'item 2', 'Item 12'
  ]);
  assert.deepEqual(sortTableRows(rows, { key: 'amount', type: 'number' }).map(row => row.name), [
    'item 2', 'Item 12', 'Alpha'
  ]);
  assert.deepEqual(sortTableRows(rows, { key: 'date', type: 'date', direction: 'descending' }).map(row => row.name), [
    'Item 12', 'item 2', 'Alpha'
  ]);
  assert.deepEqual(rows.map(row => row.name), ['Item 12', 'item 2', 'Alpha']);
});

// Regression case: ledger hour totals exclude advances and ignore invalid hour values.
test('ledger hour totals exclude advances and ignore invalid hour values', () => {
  assert.equal(sumLedgerHours([
    { type: 'normal', hours: 3.5 },
    { type: 'advance', hours: 20 },
    { type: 'general', hours: 2 },
    { type: 'normal', hours: 'not a number' }
  ]), 5.5);
});

// Regression case: ledger balances are calculated in integer cents with adjustments and advances as deductions.
test('ledger balances are calculated in integer cents with adjustments and advances as deductions', () => {
  assert.equal(ledgerBalanceCents([
    { type: 'normal', amount: 10.10 },
    { type: 'general', amount: 2.25 },
    { type: 'advance', amount: 12.35 },
    { type: 'adjustment', amount: 1.00 }
  ]), -100);
  assert.equal(ledgerBalanceCents([
    { type: 'normal', amount: 0.1 },
    { type: 'advance', amount: 0.09 }
  ]), 1);
  assert.equal(ledgerBalanceCents([{ type: 'adjustment', amount: 8.5 }]), -850);
  assert.equal(signedLedgerAmount({ type: 'adjustment', amount: -8.5 }), -8.5);
});

// Regression case: downloads report gross money, advances, adjustments, combined deductions, and net separately.
test('ledger financial totals separate money, advances, adjustments, and net after deductions', () => {
  assert.deepEqual(ledgerFinancialTotals([
    { type: 'normal', amount: 100.10 },
    { type: 'general', amount: 2.25 },
    { type: 'advance', amount: 12.35 },
    { type: 'adjustment', amount: -1.00 }
  ]), {
    totalMoney: 102.35,
    totalAdvances: 12.35,
    totalAdjustments: 1,
    totalDeductions: 13.35,
    totalAfterDeductions: 89.00
  });
  assert.deepEqual(ledgerFinancialTotals([]), {
    totalMoney: 0,
    totalAdvances: 0,
    totalAdjustments: 0,
    totalDeductions: 0,
    totalAfterDeductions: 0
  });
});

// Regression case: saved non-work shifts may use equal times while work shifts still need positive duration.
test('saved non-work shifts may use equal times while work shifts still need positive duration', () => {
  const sameTime = date('2026-10-09T09:00:00Z');
  const validated = validateShiftTimeRange(sameTime, sameTime, true);
  assert.equal(validated.start.getTime(), sameTime.getTime());
  assert.equal(validated.end.getTime(), sameTime.getTime());
  assert.throws(() => validateShiftTimeRange(sameTime, sameTime, false), /End time must be after start time/);
  assert.throws(() => validateShiftTimeRange('2026-10-09T10:00:00Z', sameTime, true), /End time must be after start time/);
  assert.throws(() => validateShiftTimeRange(null, sameTime, true), /valid start and end times/);
});

// Regression case: shift timestamp validation requires a real date and clock time rather than loose date parsing.
test('shift timestamp validation requires a real date and clock time rather than loose date parsing', () => {
  assert.throws(() => validateShiftTimeRange('2026-10-09', '2026-10-09T12:00:00Z'), /valid start and end times/);
  assert.throws(() => validateShiftTimeRange('next Friday at noon', '2026-10-09T12:00:00Z'), /valid start and end times/);
  assert.throws(() => validateShiftTimeRange('2026-02-30T09:00:00Z', '2026-02-30T10:00:00Z'), /valid start and end times/);
});

// Regression case: shift normalization preserves valid open clock-in records and equal-time non-work records.
test('shift normalization preserves valid open clock-in records and equal-time non-work records', () => {
  const openShift = normalizeShiftRecord({
    id: 'open-1', employeeId: 'employee-1', custId: 'customer-1',
    clockInTime: '2026-10-09T09:00:00Z', clockOutTime: null, breaks: []
  }, { allowOpen: true });
  assert.equal(openShift.clockOutTime, null);
  assert.equal(openShift.isNotWork, false);

  const openBreak = normalizeShiftRecord({
    id: 'open-break-1', employeeId: 'employee-1', custId: 'customer-1',
    clockInTime: '2026-10-09T09:00:00Z', clockOutTime: null,
    breaks: [{ start: '2026-10-09T10:00:00Z', end: null }]
  }, { allowOpen: true });
  assert.equal(openBreak.breaks[0].end, null);

  const equalTime = normalizeShiftRecord({
    id: 'note-1', employeeId: 'employee-1', custId: 'customer-1',
    clockInTime: '2026-10-09T09:00:00Z', clockOutTime: '2026-10-09T09:00:00Z',
    isNotWork: true, breaks: []
  });
  assert.equal(equalTime.isNotWork, true);
  assert.equal(equalTime.clockInTime, equalTime.clockOutTime);
});

// Regression case: shift normalization rejects missing references, bad dates, invalid break ranges, and invalid paid hours.
test('shift normalization rejects missing references, bad dates, invalid break ranges, and invalid paid hours', () => {
  const shift = {
    id: 'shift-1', employeeId: 'employee-1', custId: 'customer-1',
    clockInTime: '2026-10-09T09:00:00Z', clockOutTime: '2026-10-09T12:00:00Z',
    breaks: [], paidHours: 2.5
  };
  assert.throws(() => normalizeShiftRecord({ ...shift, employeeId: '' }), /employee reference/);
  assert.throws(() => normalizeShiftRecord({ ...shift, custId: undefined }), /customer reference/);
  assert.throws(() => normalizeShiftRecord({ ...shift, clockInTime: '2026-10-09' }), /valid clock-in/);
  assert.throws(() => normalizeShiftRecord({ ...shift, clockOutTime: 'bad time' }), /valid clock-out/);
  assert.throws(() => normalizeShiftRecord({ ...shift, paidHours: -0.5 }), /non-negative paid hours/);
  assert.throws(() => normalizeShiftRecord({ ...shift, paidHours: 'NaN' }), /non-negative paid hours/);
  assert.throws(() => normalizeShiftRecord({ ...shift, paidHours: '2.5' }), /non-negative paid hours/);
  assert.throws(() => normalizeShiftRecord({ ...shift, breaks: 'not a list' }), /invalid break data/);
  assert.throws(() => normalizeShiftRecord({ ...shift, breaks: [{ start: 'bad', end: '2026-10-09T10:30:00Z' }] }), /valid start and end/);
  assert.throws(() => normalizeShiftRecord({ ...shift, breaks: [{ start: '2026-10-09T08:30:00Z', end: '2026-10-09T09:30:00Z' }] }), /fall within the shift/);
  assert.throws(() => normalizeShiftRecord({ ...shift, breaks: [{ start: '2026-10-09T10:00:00Z', end: null }] }), /needs a valid end/);
  assert.throws(() => normalizeShiftRecord({ ...shift, breaks: [
    { start: '2026-10-09T10:00:00Z', end: '2026-10-09T10:45:00Z' },
    { start: '2026-10-09T10:30:00Z', end: '2026-10-09T11:00:00Z' }
  ] }), /cannot overlap/);
});

// Regression case: shift import normalization rejects duplicate IDs and missing directory references before writes.
test('shift import normalization rejects duplicate IDs and missing directory references before writes', () => {
  const row = {
    id: 'shift-1', employeeId: 'employee-1', custId: 'customer-1',
    clockInTime: '2026-10-09T09:00:00Z', clockOutTime: '2026-10-09T12:00:00Z', breaks: []
  };
  const options = { employeeIds: new Set(['employee-1']), customerIds: new Set(['customer-1']) };
  assert.equal(normalizeShiftRecords([row], options).length, 1);
  assert.throws(() => normalizeShiftRecords([row, { ...row, id: 'shift-2', employeeId: 'missing' }], options), /missing employee/);
  assert.throws(() => normalizeShiftRecords([row, row], options), /duplicate ID/);
});

// Regression case: ledger deletion planning renumbers only the affected employee without mutating saved rows.
test('ledger deletion planning renumbers only the affected employee without mutating saved rows', () => {
  const entries = [
    { id: 'first', employeeId: 'employee-1', index: 1 },
    { id: 'other-employee', employeeId: 'employee-2', index: 1 },
    { id: 'removed', employeeId: 'employee-1', index: 2 },
    { id: 'last', employeeId: 'employee-1', index: 3 }
  ];
  const plan = planLedgerEntryDeletion(entries, 'removed');

  assert.equal(plan.entry.id, 'removed');
  assert.deepEqual(plan.affectedEntries.map(({ entry, index }) => [entry.id, index]), [
    ['first', 1], ['last', 2]
  ]);
  assert.deepEqual(entries.map(entry => entry.index), [1, 1, 2, 3]);
  assert.equal(planLedgerEntryDeletion(entries, 'missing'), null);
});

// Regression case: completed shifts can be converted to payroll ledger entries without changing the source shift.
test('completed shifts can be converted to payroll ledger entries without changing the source shift', () => {
  const start = new Date(2026, 9, 9, 9, 0);
  const end = new Date(2026, 9, 9, 12, 0);
  const shift = {
    id: 'shift-payroll-1',
    employee: { id: 'employee-1', wage: 23.5 },
    customer: { name: 'Oak Street' },
    clockInTime: start,
    clockOutTime: end,
    paidHours: 2.5,
    breaks: [],
    note: 'Front lawn'
  };

  assert.deepEqual(makeShiftLedgerEntryData(shift), {
    employeeId: 'employee-1',
    date: `${start.getFullYear()}-10-09`,
    type: 'normal',
    hours: 2.5,
    amount: 58.75,
    notes: 'Shift · Oak Street — Front lawn',
    sourceShiftId: 'shift-payroll-1'
  });
  assert.equal(shift.isPaid, undefined);
});

// Regression case: an incomplete or invalid shift cannot be converted to a ledger entry.
test('an incomplete or invalid shift cannot be converted to a ledger entry', () => {
  assert.throws(() => makeShiftLedgerEntryData({
    id: 'open-shift',
    employee: { id: 'employee-1', wage: 20 },
    clockInTime: new Date(2026, 9, 9, 9, 0),
    clockOutTime: null
  }), /completed shift with an employee/);
});

// Regression case: quarter-hour rounding preserves the nearest/down/up behavior at boundaries.
test('quarter-hour rounding preserves the nearest/down/up behavior at boundaries', () => {
  assert.equal(roundTo15Minutes(date('2026-10-09T09:07:00Z')).toISOString(), '2026-10-09T09:00:00.000Z');
  assert.equal(roundTo15Minutes(date('2026-10-09T09:08:00Z')).toISOString(), '2026-10-09T09:15:00.000Z');
  assert.equal(roundDown15Minutes(date('2026-10-09T09:14:59Z')).toISOString(), '2026-10-09T09:00:00.000Z');
  assert.equal(roundUp15Minutes(date('2026-10-09T09:00:01Z')).toISOString(), '2026-10-09T09:15:00.000Z');
});

// Regression case: actual shift hours support overnight shifts and subtract breaks across midnight.
test('actual shift hours support overnight shifts and subtract breaks across midnight', () => {
  const hours = actualShiftHours(
    '2026-10-08T22:00:00Z',
    '2026-10-09T06:00:00Z',
    [{ start: '2026-10-09T01:00:00Z', end: '2026-10-09T01:30:00Z' }]
  );
  assert.equal(hours, 7.5);
});

// Regression case: breaks are clipped to the shift and overlapping break records are not double-subtracted.
test('breaks are clipped to the shift and overlapping break records are not double-subtracted', () => {
  const hours = actualShiftHours(
    '2026-10-09T09:00:00Z',
    '2026-10-09T11:00:00Z',
    [
      { start: '2026-10-09T08:30:00Z', end: '2026-10-09T09:45:00Z' },
      { start: '2026-10-09T09:30:00Z', end: '2026-10-09T10:00:00Z' }
    ]
  );
  assert.equal(hours, 1);
});

// Regression case: a TBD date has no due or overdue state, including when the value is null.
test('a TBD date has no due or overdue state, including when the value is null', () => {
  const today = date('2026-10-09T12:00:00');
  assert.equal(plannedDateStatus(null, today), 'tbd');
  assert.equal(plannedDateStatus('', today), 'tbd');
  assert.equal(plannedDateStatus('2026-10-09T12:00:00', today), 'due-today');
  assert.equal(plannedDateStatus('2026-10-08T12:00:00', today), 'overdue');
});

// Regression case: a shift cannot be attached to two invoices and linked lines preserve audit snapshots.
test('a shift cannot be attached to two invoices and linked lines preserve audit snapshots', () => {
  const shift = {
    id: 'shift-1',
    employee: { id: 'employee-1' },
    customer: { id: 'customer-1' },
    clockInTime: date('2026-10-09T09:00:00Z'),
    clockOutTime: date('2026-10-09T12:00:00Z'),
    breaks: [{ start: date('2026-10-09T10:00:00Z'), end: date('2026-10-09T10:15:00Z') }]
  };
  const line = makeShiftInvoiceLine(shift, 60);
  line.name = 'Labor';
  const invoices = [{ id: 'invoice-1', items: [line] }];
  assert.equal(line.shiftId, 'shift-1');
  assert.equal(line.billedHours, 2.75);
  assert.equal(line.billingRate, 60);
  assert.equal(line.value, 165);
  assert.equal(shiftIsAttachedElsewhere(invoices, 'shift-1', 'invoice-2'), true);
  assert.equal(shiftIsAttachedElsewhere(invoices, 'shift-1', 'invoice-1'), false);
  assert.equal(shiftInvoiceLineStatus(line, shift), 'current');
  const editedShift = { ...shift, clockOutTime: date('2026-10-09T12:15:00Z') };
  assert.equal(shiftInvoiceLineStatus(line, editedShift), 'changed');
});

// Regression case: invoice display groups linked labor by employee while retaining each shift and exact totals.
test('invoice display groups linked labor by employee while retaining each shift and exact totals', () => {
  const items = [
    { name: 'Labor · Oct 9 · Alice (1.25 h × $40.00/h)', value: 50, shiftId: 's1', billedHours: 1.25, shiftSnapshot: { employeeId: 'e1' } },
    { name: 'Travel', value: 12.5 },
    { name: 'Labor · Oct 10 · Alice (2.00 h × $40.00/h)', value: 80, shiftId: 's2', billedHours: 2, shiftSnapshot: { employeeId: 'e1' } },
    { name: 'Labor · Oct 10 · Ben (0.50 h × $45.00/h)', value: 22.5, shiftId: 's3', billedHours: 0.5, shiftSnapshot: { employeeId: 'e2' } }
  ];
  const rows = groupInvoiceItemsByEmployee(items, [{ id: 's1', employee: { id: 'e9', name: 'Reassigned' } }], new Map([
    ['e1', { id: 'e1', name: 'Alice' }], ['e2', { id: 'e2', name: 'Ben' }], ['e9', { id: 'e9', name: 'Reassigned' }]
  ]));

  assert.deepEqual(rows.map(row => row.kind), ['labor', 'item', 'labor']);
  assert.equal(rows[0].employeeName, 'Alice');
  assert.equal(rows[0].items.length, 2);
  assert.equal(rows[0].totalHours, 3.25);
  assert.equal(rows[0].value, 130);
  assert.equal(rows[0].items[1].item.shiftId, 's2');
  assert.equal(rows[1].item.name, 'Travel');
  assert.equal(rows[2].employeeName, 'Ben');
  assert.equal(rows[2].value, 22.5);
});

// Regression case: customer rate changes reprice linked shift items on paid invoices without changing saved hours or timestamps.
test('customer rate changes reprice linked shift items on paid invoices without changing saved hours or timestamps', () => {
  const line = makeShiftInvoiceLine({
    id: 'shift-rate-1',
    employee: { id: 'employee-1' },
    customer: { id: 'customer-1' },
    clockInTime: date('2026-10-09T09:00:00Z'),
    clockOutTime: date('2026-10-09T12:00:00Z'),
    breaks: [{ start: date('2026-10-09T10:00:00Z'), end: date('2026-10-09T10:15:00Z') }]
  }, 60);
  line.name = 'Labor · Oct 9 · Alice (2.75 h × $60.00/h)';
  const manual = { name: 'Materials', value: 15 };
  const invoice = { isPaid: true, items: [line, manual] };
  const originalSnapshot = structuredClone(line.shiftSnapshot);

  const repriced = repriceInvoiceShiftItems(invoice, 80);

  assert.equal(repriced[0].value, 220);
  assert.equal(repriced[0].billingRate, 80);
  assert.match(repriced[0].name, /2\.75 h × \$80\.00\/h/);
  assert.equal(repriced[0].billedHours, 2.75);
  assert.deepEqual(repriced[0].shiftSnapshot, originalSnapshot);
  assert.equal(repriced[1], manual);
  assert.equal(invoice.items[0].value, 165);
  assert.equal(invoice.isPaid, true);
});

// Regression case: reverting a paid invoice changes only its paid flag and preserves payment lines and all other data.
test('reverting a paid invoice changes only its paid flag and preserves payment lines and all other data', async () => {
  const invoice = {
    id: 'invoice-1',
    customer: { id: 'customer-1', name: 'Oak Street' },
    date: '2026-10-09',
    isPaid: true,
    shiftIds: ['shift-1'],
    items: [
      { name: 'Labor', value: 120, shiftId: 'shift-1', billedHours: 2 },
      { name: 'Payment received', type: 'payment', value: 35 }
    ]
  };
  const original = structuredClone(invoice);
  let savedInvoice;

  await persistInvoicePaidStatus(invoice, false, async value => {
    savedInvoice = structuredClone(value);
  });

  const expected = { ...original, isPaid: false };
  assert.deepEqual(invoice, expected);
  assert.deepEqual(savedInvoice, expected);
  assert.deepEqual(invoice.items, original.items);
});

// Regression case: invoice paid-status change restores its previous flag when persistence fails.
test('invoice paid-status change restores its previous flag when persistence fails', async () => {
  const invoice = { id: 'invoice-2', isPaid: true, items: [{ name: 'Payment', type: 'payment', value: 10 }] };
  const original = structuredClone(invoice);

  await assert.rejects(
    persistInvoicePaidStatus(invoice, false, async () => { throw new Error('save failed'); }),
    /save failed/
  );
  assert.deepEqual(invoice, original);
});

// Regression case: legacy linked labor without saved hours can use its source shift to get repriced.
test('legacy linked labor without saved hours can use its source shift to get repriced', () => {
  const shift = {
    id: 'legacy-shift',
    employee: { id: 'employee-1' },
    customer: { id: 'customer-1' },
    clockInTime: date('2026-10-09T09:00:00Z'),
    clockOutTime: date('2026-10-09T12:00:00Z'),
    breaks: [{ start: date('2026-10-09T10:00:00Z'), end: date('2026-10-09T10:15:00Z') }]
  };
  const [repriced] = repriceInvoiceShiftItems({ items: [{ name: 'Labor · Alice', shiftId: 'legacy-shift', value: 165 }] }, 80, [shift]);

  assert.equal(repriced.value, 220);
  assert.equal(repriced.billedHours, 2.75);
  assert.equal(repriced.billingRate, 80);
  assert.equal(repriced.shiftSnapshot.employeeId, 'employee-1');
});

// Regression case: repricing refuses to commit an unverifiable legacy shift with no saved or source hours.
test('repricing refuses to commit an unverifiable legacy shift with no saved or source hours', () => {
  assert.throws(
    () => repriceInvoiceShiftItems({ items: [{ shiftId: 'deleted-shift', value: 165 }] }, 80),
    /Cannot reprice linked shift deleted-shift/
  );
});
