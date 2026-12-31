import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getSessionStore } from '../scripts/session-store.mjs';

// Source extraction lets these tests exercise AppDataStore's initialization
// methods without importing browser-only Firebase modules. The test itself
// supplies the store methods that the extracted production code calls.
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readProjectFile = (...parts) => readFileSync(join(projectRoot, ...parts), 'utf8');
const modelSource = readProjectFile('scripts', 'models.js');

function extractMethod(startMarker, endMarker, methodName) {
  // Locate one class method by stable source markers and turn it into a callable
  // function. This keeps the test focused on behavior rather than duplicating
  // the initialization implementation in the fixture.
  const start = modelSource.indexOf(startMarker);
  const end = modelSource.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `${methodName} should exist on AppDataStore`);
  return new Function(`return ({ ${modelSource.slice(start, end).trim()} }).${methodName};`)();
}

const init = extractMethod('  async init(', '\n\n  // Backup pages', 'init');
const ensureInitialized = extractMethod('  async ensureInitialized()', '  // LEDGER --', 'ensureInitialized');
const saveClockOutShift = extractMethod('  async saveClockOutShift(', '\n  async saveShifts(', 'saveClockOutShift');

function makeWindow(parent, origin = 'https://timekeeper.example') {
  // A minimal window model: parent and location.origin are the only browser
  // properties getSessionStore needs to decide whether state can be shared.
  return { parent, location: { origin } };
}

// A route change replaces the iframe document but not the shell. The first boot
// therefore creates the shared store and the next boot must reuse its records,
// cached initialization, and page-specific loading API.
test('the first iframe boot creates one shell-owned store and later page boots reuse it', async () => {
  const shell = makeWindow(null);
  shell.parent = shell;
  let factoryCalls = 0;
  const loadCalls = [];
  let initCalls = 0;
  const store = {
    initPromise: null,
    loadFailures: [],
    records: new Map(),
    async loadPageData(options) {
      loadCalls.push(options);
      if (options.employees) this.records.set('employees', ['fresh employee read']);
      if (options.customers) this.records.set('customers', ['fresh customer read']);
    }
  };
  store.init = function (...args) {
    initCalls += 1;
    return init.apply(this, args);
  };
  store.ensureInitialized = ensureInitialized;

  const firstPage = makeWindow(shell);
  const firstStore = getSessionStore(() => {
    factoryCalls += 1;
    return store;
  }, firstPage);
  await firstStore.ensureInitialized();
  await firstStore.loadPageData({ employees: true });

  // A route change replaces the iframe window/document, but keeps the shell.
  const secondPage = makeWindow(shell);
  const secondStore = getSessionStore(() => {
    factoryCalls += 1;
    return { unexpected: true };
  }, secondPage);
  await secondStore.ensureInitialized();
  await secondStore.loadPageData({ customers: true });

  assert.equal(firstStore, secondStore, 'both page documents should use the same AppDataStore');
  assert.equal(factoryCalls, 1, 'the store factory should run only on the first page boot');
  assert.equal(initCalls, 1, 'the full init method should run only once for the app session');
  assert.equal(loadCalls.length, 3, 'first full init plus each page’s scoped fresh read should run');
  assert.deepEqual(loadCalls[0], {
    employees: true, customers: true, shifts: true, payments: true, invoices: true,
    ledger: true, ledgerArchives: true, planned: true, settleLedgerArchives: true
  });
  assert.deepEqual(loadCalls.slice(1), [{ employees: true }, { customers: true }]);
  assert.deepEqual(secondStore.records.get('employees'), ['fresh employee read']);
  assert.deepEqual(secondStore.records.get('customers'), ['fresh customer read']);

  // A write performed through one view remains visible from the next view.
  firstStore.records.set('written-record', { value: 'saved in the shared store' });
  assert.equal(secondStore, firstStore);
  assert.deepEqual(secondStore.records.get('written-record'), { value: 'saved in the shared store' });
});

// Rebinding changes the prototype/method runtime used for Firestore calls while
// deliberately retaining data and initPromise from the existing session store.
test('a reused iframe store rebinds Firestore methods to the current page runtime', () => {
  const shell = makeWindow(null);
  shell.parent = shell;
  const firstPage = makeWindow(shell);
  const secondPage = makeWindow(shell);
  class FirstPageStore {
    readFromFirestore() { return 'first iframe runtime'; }
  }
  class SecondPageStore {
    readFromFirestore() { return 'current iframe runtime'; }
  }

  const store = getSessionStore(() => new FirstPageStore(), firstPage);
  store.cachedRecords = ['shared session data'];
  store.initPromise = Promise.resolve('already initialized');
  const sharedInitialization = store.initPromise;
  const nextPageStore = getSessionStore(
    () => new SecondPageStore(),
    secondPage,
    existingStore => Object.setPrototypeOf(existingStore, SecondPageStore.prototype)
  );

  assert.equal(nextPageStore, store, 'page navigation should keep the same session data store');
  assert.deepEqual(nextPageStore.cachedRecords, ['shared session data']);
  assert.equal(nextPageStore.initPromise, sharedInitialization, 'once-per-session initialization should remain cached');
  assert.equal(nextPageStore.readFromFirestore(), 'current iframe runtime',
    'Firestore methods must come from the current iframe instead of the navigated-away page');
});

// Initialization is cached only after a clean load. A failed first attempt must
// remain retryable, while force=true is the explicit restore/import refresh path.
test('a failed full initialization can retry, and explicit restore refresh can force a reload', async () => {
  let attempts = 0;
  const store = {
    initPromise: null,
    loadFailures: [],
    async loadPageData() {
      attempts += 1;
      this.loadFailures = attempts === 1 ? [new Error('temporary read failure')] : [];
    }
  };

  await init.call(store);
  assert.equal(store.initPromise, null, 'a failed init must not be cached as complete');
  await init.call(store);
  assert.ok(store.initPromise, 'a successful init should be cached');
  await init.call(store, { force: true });
  assert.equal(attempts, 3, 'an explicit force refresh should run the full loader again');
});

// Standalone pages own their local window, and cross-origin iframe parents are
// intentionally excluded because browser security prevents safe shared access.
test('standalone and cross-origin pages do not share another window’s store', () => {
  const standalone = makeWindow(null);
  standalone.parent = standalone;
  const standaloneStore = getSessionStore(() => ({}), standalone);
  assert.equal(getSessionStore(() => ({ unexpected: true }), standalone), standaloneStore);

  const outsideParent = makeWindow(null, 'https://other.example');
  outsideParent.parent = outsideParent;
  const embedded = makeWindow(outsideParent);
  const embeddedStore = getSessionStore(() => ({ ownedBy: 'embedded page' }), embedded);
  assert.equal(embeddedStore.ownedBy, 'embedded page');
  assert.equal(outsideParent.__timekeeperAppDataStore, undefined);
});

// Clock-out is the primary public shift write; a denied owner-only ledger
// follow-up must be surfaced separately without rejecting that saved shift.
test('clock-out keeps a saved shift when the optional ledger write fails', async () => {
  const shift = { id: 'shift-1' };
  const ledgerError = new Error('Missing or insufficient permissions.');
  const calls = [];
  const store = {
    async saveShift(savedShift) {
      calls.push(['shift', savedShift]);
    },
    async saveShiftToLedger(shiftId) {
      calls.push(['ledger', shiftId]);
      throw ledgerError;
    }
  };

  const result = await saveClockOutShift.call(store, shift);

  assert.deepEqual(calls, [['shift', shift], ['ledger', 'shift-1']]);
  assert.equal(result.ledgerError, ledgerError);
});

// A failure of the required shift write remains fatal and must not attempt the
// optional ledger action, leaving the UI's existing rollback path appropriate.
test('clock-out still rejects when the primary shift write fails', async () => {
  const saveError = new Error('Shift write failed.');
  let ledgerAttempted = false;
  const store = {
    async saveShift() { throw saveError; },
    async saveShiftToLedger() { ledgerAttempted = true; }
  };

  await assert.rejects(saveClockOutShift.call(store, { id: 'shift-2' }), error => error === saveError);
  assert.equal(ledgerAttempted, false);
});

// This source-level check protects the integration contract: the shell boots an
// iframe page, each page binds the shared store to its current runtime, and
// Settings remains the full-initializer entry point.
test('the first iframe page registers the shared store, and Settings uses the full initializer', () => {
  const markup = readProjectFile('index.html');
  const settings = readProjectFile('scripts', 'settings.js');
  const models = readProjectFile('scripts', 'models.js');

  assert.match(markup, /<iframe[^>]+name="main-content"[^>]+src="html\/home\.html"/);
  assert.match(models, /getSessionStore\(\s*\(\) => new AppDataStore\(\),\s*globalThis\.window,\s*sharedStore => Object\.setPrototypeOf\(sharedStore, AppDataStore\.prototype\)\s*\)/,
    'each iframe page should bind the shared store to its current Firestore runtime');
  assert.match(settings, /await store\.ensureInitialized\(\)/);
});
