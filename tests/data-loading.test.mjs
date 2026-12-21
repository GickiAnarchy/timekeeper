import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Timestamp } from '@firebase/firestore';
import { asValidDate } from '../scripts/domain.mjs';
import { calendarDateKey } from '../scripts/calendar-view.mjs';

// These tests inspect the source of browser-oriented modules because importing
// the full application would require browser Firebase URLs. The extracted
// methods are still the production method bodies, so their coordination and
// data-hydration behavior can be exercised with small test doubles.
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readProjectFile = (...parts) => readFileSync(join(projectRoot, ...parts), 'utf8');
const modelSource = readProjectFile('scripts', 'models.js');

// Extract the real class method so its coordination behavior can be tested
// without importing browser-only Firebase URLs. The surrounding source markers
// deliberately stop before init, keeping only loadPageData's method body.
const methodStart = modelSource.indexOf('  async loadPageData(');
const methodEnd = modelSource.indexOf('\n\n  async init(', methodStart);
assert.ok(methodStart >= 0 && methodEnd > methodStart, 'AppDataStore.loadPageData should exist');
const loadPageData = new Function(`return ({ ${modelSource.slice(methodStart, methodEnd).trim()} }).loadPageData;`)();

const shiftLoaderStart = modelSource.indexOf('  async loadShifts()');
const shiftLoaderEnd = modelSource.indexOf('\n  async saveShift(', shiftLoaderStart);
assert.ok(shiftLoaderStart >= 0 && shiftLoaderEnd > shiftLoaderStart, 'AppDataStore.loadShifts should exist');
const loadShifts = new Function(
  'getDocs', 'collection', 'db', 'Employee', 'Customer', 'WorkShift', 'asValidDate',
  `return ({ ${modelSource.slice(shiftLoaderStart, shiftLoaderEnd).trim()} }).loadShifts;`
);

// Build the smallest AppDataStore-shaped object needed by loadPageData. Each
// loader records its invocation, while the ledger double can simulate a failed
// read so the test can verify that dependent archive recovery is skipped.
function makeStore({ failedLoad = null } = {}) {
  const calls = [];
  const store = {
    loadFailures: [new Error('stale failure')],
    pendingLedgerSettlements: new Set(['stale employee']),
    recentlyArchivedLedgerIds: ['stale archive'],
    calls,
    async loadEmployees() { calls.push('employees'); },
    async loadCustomers() { calls.push('customers'); },
    async loadShifts() { calls.push('shifts'); },
    async loadPayments() { calls.push('payments'); },
    async loadInvoices() { calls.push('invoices'); },
    async loadLedger() {
      calls.push('ledger');
      if (failedLoad === 'ledger') this.loadFailures.push(new Error('ledger read failed'));
    },
    async loadLedgerArchives() { calls.push('ledgerArchives'); },
    async loadPlanned() { calls.push('planned'); },
    async resumePendingLedgerArchives() { calls.push('resumeArchives'); },
    async archiveAlreadySettledLedgers() { calls.push('scanSettledLedgers'); }
  };
  store.loadPageData = loadPageData;
  return store;
}

// The production page loader starts independent collection reads together and
// runs settlement/recovery only after those reads have completed successfully.
test('page loader parallelizes independent reads before dependent hydration and archive recovery', async () => {
  const store = makeStore();
  await store.loadPageData({
    customers: true,
    shifts: true,
    payments: true,
    invoices: true,
    ledger: true,
    ledgerArchives: true,
    planned: true,
    settleLedgerArchives: true
  });

  assert.deepEqual(store.calls, [
    'employees', 'customers', 'payments', 'ledger', 'ledgerArchives',
    'shifts', 'invoices', 'planned', 'resumeArchives', 'scanSettledLedgers'
  ]);
  assert.deepEqual(store.loadFailures, []);
  assert.deepEqual([...store.pendingLedgerSettlements], []);
  assert.deepEqual(store.recentlyArchivedLedgerIds, []);
});

// A narrowly scoped page request must not accidentally perform unrelated reads
// or trigger ledger archive side effects left over from another page.
test('read-only page loads fetch only requested records and never run ledger archive side effects', async () => {
  const store = makeStore();
  await store.loadPageData({ employees: true, customers: true });

  assert.deepEqual(store.calls, ['employees', 'customers']);
  assert.deepEqual(store.loadFailures, []);
  assert.deepEqual([...store.pendingLedgerSettlements], []);
  assert.deepEqual(store.recentlyArchivedLedgerIds, []);
});

// Recovery depends on a valid ledger read; this guards the failure boundary so
// an incomplete load cannot mutate archive state.
test('a failed required collection read prevents ledger archive recovery', async () => {
  const store = makeStore({ failedLoad: 'ledger' });
  await store.loadPageData({ employees: true, ledger: true, settleLedgerArchives: true });

  assert.ok(store.loadFailures.some(error => error.message === 'ledger read failed'));
  assert.ok(!store.calls.includes('resumeArchives'));
  assert.ok(!store.calls.includes('scanSettledLedgers'));
});

// Firestore returns Timestamp values, but calendar grouping expects JavaScript
// Dates. This fixture verifies conversion for both shift bounds and breaks,
// plus the employee/customer references used to construct a WorkShift.
test('Shift History hydrates Firestore Timestamps into dates the calendar can group', async () => {
  const expectedStart = new Date(2026, 10, 16, 9, 15);
  const expectedEnd = new Date(2026, 10, 16, 17, 30);
  const breakStart = new Date(2026, 10, 16, 12, 0);
  const breakEnd = new Date(2026, 10, 16, 12, 30);
  const employee = { id: 'employee-1', name: 'Jordan' };
  const customer = { id: 'customer-1', name: 'North Yard' };
  const store = {
    employees: new Map([[employee.id, employee]]),
    customers: new Map([[customer.id, customer]]),
    shifts: [],
    loadFailures: []
  };
  class TestWorkShift {
    constructor(loadedEmployee, loadedCustomer, id, note, isPaid, breaks, paidHours, isNotWork) {
      Object.assign(this, { employee: loadedEmployee, customer: loadedCustomer, id, note, isPaid, breaks, paidHours, isNotWork });
      this.clockInTime = null;
      this.clockOutTime = null;
    }
  }
  const snapshot = {
    forEach(callback) {
      callback({
        id: 'shift-1',
        data: () => ({
          employeeId: employee.id,
          custId: customer.id,
          clockInTime: Timestamp.fromDate(expectedStart),
          clockOutTime: Timestamp.fromDate(expectedEnd),
          breaks: [{ start: Timestamp.fromDate(breakStart), end: Timestamp.fromDate(breakEnd) }],
          isPaid: false
        })
      });
    }
  };
  const loader = loadShifts(
    async () => snapshot,
    (_database, collectionName) => collectionName,
    {},
    class TestEmployee {},
    class TestCustomer {},
    TestWorkShift,
    asValidDate
  );

  await loader.call(store);

  assert.deepEqual(store.loadFailures, []);
  assert.equal(store.shifts.length, 1);
  const [shift] = store.shifts;
  assert.equal(shift.clockInTime.getTime(), expectedStart.getTime());
  assert.equal(shift.clockOutTime.getTime(), expectedEnd.getTime());
  assert.equal(calendarDateKey(shift.clockInTime), '2026-11-16',
    'the Firestore shift should be visible on its calendar day');
  assert.equal(shift.breaks[0].start.getTime(), breakStart.getTime());
  assert.equal(shift.breaks[0].end.getTime(), breakEnd.getTime());
});

// Page startup should declare only the collections it needs. Settings remains
// the intentional full-workspace backup path, while these assertions protect
// the source-level boot contract used by each route.
test('page startup uses narrowly scoped fresh loads while backup retains the full initializer', () => {
  const expectedLoads = new Map([
    ['data.js', /loadPageData\(\{ employees: true, customers: true \}\)/],
    ['clock.js', /loadPageData\(\{ employees: true, customers: true, shifts: true, planned: true \}\)/],
    ['shifts.js', /loadPageData\(\{ employees: true, customers: true, shifts: true, planned: true \}\)/],
    ['planned.js', /loadPageData\(\{ customers: true, planned: true \}\)/],
    ['invoice.js', /loadPageData\(\{ employees: true, customers: true, shifts: true, invoices: true \}\)/],
    ['admin.js', /loadPageData\(\{ employees: true, customers: true, shifts: true, invoices: true \}\)/],
    ['home.js', /loadPageData\(\{ employees: true, customers: true, shifts: true, ledger: true, planned: true \}\)/],
    ['pay-period-review.js', /loadPageData\([\s\S]*?ledgerArchives: true[\s\S]*?\}\)/]
  ]);

  for (const [file, expected] of expectedLoads) {
    const source = readProjectFile('scripts', file);
    assert.match(source, expected, `${file} should declare its required collections`);
    assert.doesNotMatch(source, /store\.init\s*\(/, `${file} should not invoke the full-workspace initializer`);
  }

  for (const file of ['ledger.js', 'ledger-archive.js']) {
    const source = readProjectFile('scripts', file);
    assert.match(source, /settleLedgerArchives: true/, `${file} must preserve ledger archive recovery`);
    assert.doesNotMatch(source, /store\.init\s*\(/, `${file} should use the narrowed settlement-aware loader`);
  }
  assert.match(readProjectFile('scripts', 'settings.js'), /await store\.ensureInitialized\(\)/,
    'full backup must await the session-level full-workspace initializer');
  assert.match(modelSource, /async ensureInitialized\(\)[\s\S]*?return this\.init\(\)/,
    'full backup initialization must enter init only when this app session has not completed it');
  assert.match(modelSource, /await this\.init\(\{ force: true \}\)/,
    'explicit data imports and restores must still refresh the full workspace');
  assert.doesNotMatch(readProjectFile('calendar', 'cal.js'), /store\.init\s*\(/,
    'Calendar must remain a shift-only read-only page');
});
