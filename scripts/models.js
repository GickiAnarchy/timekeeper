import {
  asValidDate,
  actualShiftHours,
  invoiceShiftIds,
  roundDown15Minutes,
  roundTo15Minutes,
  roundUp15Minutes,
  shiftIsAttachedElsewhere,
  makeShiftLedgerEntryData,
  ledgerBalanceCents,
  planLedgerEntryDeletion,
  repriceInvoiceShiftItems,
  createInvoiceItem,
  invoiceTotal,
  normalizeShiftRecord,
  normalizeShiftRecords
} from './domain.mjs';
import { DAILY_QUOTES, normalizeDailyQuotes } from './daily-quotes.mjs';
import { getSessionStore } from './session-store.mjs';

// The invoice entity belongs with the app's other persisted models. This keeps
// the public Invoice export intact without a separate single-class module.
// INVOICE MODEL BEGIN
function todayDateString() {
  const today = new Date();
  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, '0');
  const day = String(today.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export class Invoice {
  constructor(cust, items = [], id = null, isPaid = false, date = todayDateString(), shiftIds = []) {
    this.id = id || crypto.randomUUID();
    this.customer = cust;
    this.items = items;
    this.isPaid = Boolean(isPaid);
    this.date = date || null;
    this.shiftIds = Array.isArray(shiftIds) ? [...new Set(shiftIds.map(String))] : [];
  }

  addItem(name, type = 'general', value = undefined) {
    this.items.push(createInvoiceItem(name, type, value));
  }

  deleteItem(name, value) {
    const dItem = this.items.find(i => i.name === name && i.value === value);
    this.items = this.items.filter(i => i !== dItem);
  }

  totalBill() {
    return invoiceTotal(this.items);
  }
}
// INVOICE MODEL END

/*
  Firebase Setup
*/

// 1. Import Firebase & Firestore Modular SDKs (CDN Links)
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import {
  getFirestore,
  collection,
  setDoc as firestoreSetDoc,
  getDoc as firestoreGetDoc,
  getDocs as firestoreGetDocs,
  doc,
  updateDoc as firestoreUpdateDoc,
  deleteDoc as firestoreDeleteDoc,
  writeBatch
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";

// 2. Your web app's Firebase configuration
const firebaseConfig = {
  apiKey: "AIzaSyDn_y846YGhK689a3-2S6VvO46uElD1JXw",
  authDomain: "timekeeper-ad253.firebaseapp.com",
  projectId: "timekeeper-ad253",
  storageBucket: "timekeeper-ad253.firebasestorage.app",
  messagingSenderId: "516577372091",
  appId: "1:516577372091:web:3bb56f8017058ffcd9869e"
};

// 3. Initialize Firebase & Firestore
const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
export { app };

function showFirestoreError(message, retryOperation) {
  if (!globalThis.document?.body) return;
  let banner = document.getElementById('firestore-error-banner');
  if (!banner) {
    banner = document.createElement('section');
    banner.id = 'firestore-error-banner';
    banner.setAttribute('role', 'alert');
    banner.setAttribute('aria-live', 'assertive');
    Object.assign(banner.style, {
      position: 'fixed',
      inset: '12px 12px auto',
      zIndex: '2147483647',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: '12px',
      padding: '12px 16px',
      color: '#521b1b',
      background: '#fff0ee',
      border: '1px solid #d98b83',
      borderRadius: '10px',
      boxShadow: '0 8px 24px rgba(0,0,0,.18)',
      font: '600 14px/1.4 system-ui, sans-serif'
    });
    const text = document.createElement('span');
    text.dataset.errorMessage = 'true';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = 'Retry';
    Object.assign(retry.style, {
      padding: '8px 13px',
      color: '#fff',
      background: '#8f302b',
      border: '0',
      borderRadius: '7px',
      font: 'inherit',
      cursor: 'pointer'
    });
    retry.addEventListener('click', async () => {
      retry.disabled = true;
      retry.textContent = 'Retrying…';
      try {
        for (const operation of retry._retryOperations || []) await operation();
        banner.remove();
        globalThis.location?.reload();
      } catch (error) {
        console.error('Firestore retry failed:', error);
        text.textContent = `A retry did not succeed. Check your connection, then retry the failed Firestore operations again.`;
        retry.disabled = false;
        retry.textContent = 'Retry';
      }
    });
    banner.append(text, retry);
    document.body.appendChild(banner);
  }
  const text = banner.querySelector('[data-error-message]');
  const retry = banner.querySelector('button');
  retry._retryOperations ||= new Set();
  retry._messages ||= new Set();
  retry._retryOperations.add(retryOperation);
  retry._messages.add(message);
  text.textContent = `${[...retry._messages].join(' ')} Press Retry to repeat the failed operations and reload if they succeed.`;
}

function firestoreRequest(message, operation) {
  return operation().catch(error => {
    console.error(message, error);
    showFirestoreError(message, operation);
    throw error;
  });
}

const setDoc = (...args) => firestoreRequest('Saving data to Firestore failed.', () => firestoreSetDoc(...args));
const getDoc = (...args) => firestoreRequest('Loading data from Firestore failed.', () => firestoreGetDoc(...args));
const getDocs = (...args) => firestoreRequest('Loading data from Firestore failed.', () => firestoreGetDocs(...args));
const updateDoc = (...args) => firestoreRequest('Updating data in Firestore failed.', () => firestoreUpdateDoc(...args));
const deleteDoc = (...args) => firestoreRequest('Deleting data from Firestore failed.', () => firestoreDeleteDoc(...args));
const commitBatch = (batch, message = 'Saving this group of changes to Firestore failed.') =>
  firestoreRequest(message, () => batch.commit());

const DAILY_QUOTES_DOCUMENT = ['appSettings', 'dailyQuotes'];

export async function loadDailyQuotes() {
  const snapshot = await getDoc(doc(db, ...DAILY_QUOTES_DOCUMENT));
  if (!snapshot.exists()) return normalizeDailyQuotes(DAILY_QUOTES);
  return normalizeDailyQuotes(snapshot.data()?.quotes);
}

export async function saveDailyQuotes(quotes) {
  const normalized = normalizeDailyQuotes(quotes);
  await setDoc(doc(db, ...DAILY_QUOTES_DOCUMENT), { quotes: normalized });
  return normalized;
}


export { roundTo15Minutes, roundDown15Minutes, roundUp15Minutes };

// Names are compared case-insensitively after trimming, while original display casing is retained on the model.
const normalize = (str) => (str ? str.trim().toLowerCase() : '');

// Formats the datetime object
export const toLocalISO = (date) => {
  if (!date) return '';
  const off = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - off).toISOString().slice(0, 16);
};

export function formatTime24(date) {
  if (!date || !(date instanceof Date) || isNaN(date)) return '';
  
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  
  return `${hours}:${minutes}`;
}

/*
  DATA MODELS
*/

/* Employee is the persisted directory model: its ID links shifts/payments, and its wage feeds shift-pay calculations. */
export class Employee {
  /* Accepts an optional persisted ID; new records receive a UUID and wages are coerced to numbers for arithmetic. */
  constructor(id, name, wage = 15) {
    this.id = id || crypto.randomUUID();
    this.name = name;
    this.wage = Number(wage);
  }
  
  /* Return rounded gross pay for a duration; WorkShift.getShiftPay calls this for unpaid completed work. */
  getPay(hours) {
    return Number((this.wage * hours).toFixed(2));
  }
}

/* Customer is the persisted client/site model used by shifts, invoices, planned jobs, and the people page. */
export class Customer {
  /* Normalize the optional hourly rate to null or a non-negative finite number so callers share one invariant. */
  constructor(id, name, location, note = null, billingRate = null) {
    this.id = id || crypto.randomUUID();
    this.name = name;
    this.location = location;
    this.note = note;
    const rate = billingRate === null || billingRate === undefined || billingRate === '' ? null : Number(billingRate);
    this.billingRate = Number.isFinite(rate) && rate >= 0 ? rate : null;
  }
  
  /* Provide the compact label used by customer dropdowns; it derives display text without changing stored data. */
  customInfo() {
    const noteString = this.note ? ` - ${this.note}` : '';
    const locString = this.location ? ` - ${this.location}` : '';
    return `${this.name} - ${locString}`;
  }
}

export class WorkShift {
  constructor(employee, customer, id = null, note = null, isPaid = false, breaks = [], paidHours = null, isNotWork = false) {
    this.id = id || crypto.randomUUID();
    this.employee = employee;
    this.customer = customer;
    this.clockInTime = null;
    this.clockOutTime = null;
    this.breaks = breaks;
    this.note = note;
    this.isPaid = isPaid;
    this.isNotWork = isNotWork;
    this.paidHours = paidHours === null || paidHours === undefined || paidHours === '' ?
      null :
      Number(paidHours);
    this.plannedJobsPrompted = false;
  }
  
  startBreak() {
    const breakIn = roundTo15Minutes();
    this.breaks.push({ start: breakIn, end: null });
  }
  
  stopBreak() {
    const activeBreak = this.breaks.find(b => b.start && !b.end);
    const endTime = roundTo15Minutes();
    if (activeBreak) {
      if (formatTime24(activeBreak.start) === formatTime24(endTime)) {
        this.breaks = this.breaks.filter(b => b !== activeBreak);
      } else {
        activeBreak.end = endTime;
      }
    }
  }
  
  get isOnBreak() {
    return Boolean(this.breaks.find(b => b.start && !b.end));
  }
  
  getTotalBreakTimeMs() {
    return this.breaks.reduce((total, b) => {
      if (b.start && b.end) {
        return total + (b.end - b.start);
      }
      return total;
    }, 0);
  }
  
  startShift(clockInTime = roundTo15Minutes()) {
    this.clockInTime = clockInTime;
    this.clockOutTime = null;
  }
  
  stopShift() {
    if (!this.clockInTime) return;
    if (this.isOnBreak) {
      this.stopBreak();
    }
    this.clockOutTime = roundTo15Minutes();
    if (this.clockInTime === this.clockOutTime) {
      this.clockOutTime += 1;
    }
  }
  
  addNote(newnote) {
    if (!this.note) {
      this.note = newnote;
    } else {
      this.note = `${this.note}\n${newnote}`;
    }
  }
  
  get isComplete() {
    return Boolean(this.clockInTime && this.clockOutTime);
  }
  
  markIsNotWork() {
    if (!this.isNotWork) {
      this.isPaid = false;
      this.isNotWork = true;
    }
  }
  
  duplicateFor(employee) {
    if (!employee?.id || employee.id === this.employee?.id) {
      throw new Error('Choose a different employee for the duplicate shift.');
    }
    if (!this.isComplete || !(this.clockInTime instanceof Date) ||
        !(this.clockOutTime instanceof Date) || !Number.isFinite(this.clockInTime.getTime()) ||
        !Number.isFinite(this.clockOutTime.getTime()) || this.clockOutTime <= this.clockInTime) {
      throw new Error('Only a completed shift with valid start and end times can be duplicated.');
    }
    const breaks = this.breaks.map(item => ({
      start: item.start ? new Date(item.start.getTime()) : null,
      end: item.end ? new Date(item.end.getTime()) : null
    }));
    const duplicate = new WorkShift(employee, this.customer, null, this.note, false, breaks, this.paidHours);
    duplicate.clockInTime = new Date(this.clockInTime.getTime());
    duplicate.clockOutTime = new Date(this.clockOutTime.getTime());
    return duplicate;
  }

  getHoursWorked() {
    if (!this.isComplete || this.isNotWork) return 0;
    return actualShiftHours(this.clockInTime, this.clockOutTime, this.breaks);
  }
  
  getPaidHours() {
    if (this.isNotWork) return 0;
    return Number.isFinite(this.paidHours) ? this.paidHours : this.getHoursWorked();
  }
  
  getShiftPay() {
    if (this.isPaid || this.isNotWork) return 0;
    return this.employee ? this.employee.getPay(this.getPaidHours()) : 0;
  }
}

/*export class Payment {
  constructor(employeeId, amount, date = null, note = '', id = null) {
    this.id = id || crypto.randomUUID();
    this.employeeId = employeeId;
    this.amount = Number(amount);
    this.date = date ? new Date(date) : new Date();
    this.note = note;
  }
}*/

export class Ledger {
  constructor(initialEntries = []) {
    this.entries = [];
    if (Array.isArray(initialEntries) && initialEntries.length > 0) {
      initialEntries.forEach(data => this.addEntry(data));
    }
  }
  
  addEntry(data = {}) {
    const employeeId = data.employeeId || null;
    const nextIndex = this.entries.filter(entry => entry.employeeId === employeeId).length + 1;
    const entry = {
      id: data.id || crypto.randomUUID(),
      index: Number(data.index) > 0 ? Number(data.index) : nextIndex,
      employeeId,
      date: data.date ?? null,
      type: data.type ?? null,
      hours: data.hours ?? null,
      amount: data.amount ?? null,
      notes: data.notes ?? null,
      sourceShiftId: data.sourceShiftId ? String(data.sourceShiftId) : null
    };
    
    this.entries.push(entry);
    return entry;
  }
  
  updateEntry(id, updates = {}) {
    const entry = this.getEntry(id);
    if (!entry) return null;
    
    Object.assign(entry, updates);
    return entry;
  }
  
  deleteEntry(id) {
    const initialLength = this.entries.length;
    const entry = this.getEntry(id);
    this.entries = this.entries.filter(entry => entry.id !== id);
    
    if (this.entries.length !== initialLength) {
      this.reindex(entry?.employeeId ?? null);
      return true;
    }
    return false;
  }
  
  getEntry(id) {
    return this.entries.find(entry => entry.id === id) || null;
  }
  
  reindex(employeeId = undefined) {
    const entries = employeeId === undefined ?
      this.entries :
      this.entries.filter(entry => entry.employeeId === employeeId);
    entries.forEach((entry, i) => { entry.index = i + 1; });
  }
  
  getTotal() {
    // Keep model totals aligned with the same cents-based sign rule used by ledger views and archives.
    return ledgerBalanceCents(this.entries) / 100;
  }
  
  getHours() {
    return Number(this.entries.reduce((total, { hours = 0 }) => {
      const hrs = Number(hours) || 0;
      return total + hrs;
    }, 0).toFixed(2));
  }
  
  toJSON() {
    return this.entries;
  }
}

export class PlannedJob {
  constructor(description, scheduledDate, customer = null, isComplete = false, id = null) {
    this.description = String(description || '').trim();
    const date = scheduledDate === null || scheduledDate === undefined || scheduledDate === '' ?
      null :
      scheduledDate instanceof Date ? scheduledDate : new Date(scheduledDate);
    this.scheduledDate = date && !Number.isNaN(date.getTime()) ? date : null;
    this.customer = customer;
    this.isComplete = Boolean(isComplete);
    this.id = id || crypto.randomUUID();
  }
  
  getDate() {
    return this.scheduledDate;
  }
}


/*
  DATA STORE
*/

export class AppDataStore {
  constructor() {
    this.employees = new Map();
    this.customers = new Map();
    this.payments = [];
    this.shifts = [];
    this.invoices = [];
    this.ledger = new Ledger();
    this.ledgerArchives = [];
    this.ledgerArchiveRows = [];
    this.pendingLedgerSettlements = new Set();
    this.recentlyArchivedLedgerIds = [];
    this.plannedJobs = [];
    this.loadFailures = [];
    this.isAdmin = null;
    // Keep the full initializer stable while the shell's iframe changes pages.
    this.initPromise = null;
  }
  
  /* Load only the requested scopes. Employee/customer maps run first because shifts, invoices, and planned jobs hydrate references from them. */
  async loadPageData({
    employees = false,
    customers = false,
    shifts = false,
    payments = false,
    invoices = false,
    ledger = false,
    ledgerArchives = false,
    planned = false,
    settleLedgerArchives = false
  } = {}) {
    this.loadFailures = [];
    this.pendingLedgerSettlements.clear();
    this.recentlyArchivedLedgerIds = [];

    // Hydrated records refer to employees and customers, so load their maps first.
    const shouldLoad = {
      employees: employees || shifts || settleLedgerArchives,
      customers: customers || shifts || invoices || planned,
      shifts,
      payments,
      invoices,
      ledger: ledger || settleLedgerArchives,
      ledgerArchives: ledgerArchives || settleLedgerArchives,
      planned
    };
    const independentLoads = [];
    if (shouldLoad.employees) independentLoads.push(this.loadEmployees());
    if (shouldLoad.customers) independentLoads.push(this.loadCustomers());
    if (shouldLoad.payments) independentLoads.push(this.loadPayments());
    if (shouldLoad.ledger) independentLoads.push(this.loadLedger());
    if (shouldLoad.ledgerArchives) independentLoads.push(this.loadLedgerArchives());
    await Promise.all(independentLoads);

    // These loaders hydrate against the employee/customer maps populated above.
    const relatedLoads = [];
    if (shouldLoad.shifts) relatedLoads.push(this.loadShifts());
    if (shouldLoad.invoices) relatedLoads.push(this.loadInvoices());
    if (shouldLoad.planned) relatedLoads.push(this.loadPlanned());
    await Promise.all(relatedLoads);

    // Only callers that need ledger maintenance opt into the existing side effects.
    if (settleLedgerArchives && !this.loadFailures.length) {
      try {
        await this.resumePendingLedgerArchives();
        await this.archiveAlreadySettledLedgers();
      } catch (error) {
        console.error('Unable to finish a settled ledger archive:', error);
        this.loadFailures.push(error);
      }
    }
  }

  async init({ force = false } = {}) {
    // Keep the full-workspace path for backups and other callers that need its archive recovery.
    if (force && this.initPromise) {
      try {
        await this.initPromise;
      } catch (error) {
        // A failed prior attempt must not prevent an explicit refresh from retrying.
      }
      this.initPromise = null;
    }
    if (!this.initPromise) {
      this.initPromise = this.loadPageData({
        employees: true,
        customers: true,
        shifts: true,
        payments: true,
        invoices: true,
        ledger: true,
        ledgerArchives: true,
        planned: true,
        settleLedgerArchives: true
      });
    }

    const initialization = this.initPromise;
    try {
      const result = await initialization;
      // Failed reads remain retryable; successful full initialization is shared
      // for the rest of this app session and is not repeated on route changes.
      if (this.loadFailures.length && this.initPromise === initialization) {
        this.initPromise = null;
      }
      return result;
    } catch (error) {
      if (this.initPromise === initialization) this.initPromise = null;
      throw error;
    }
  }

  // Backup pages can be revisited without invoking the full initializer again.
  async ensureInitialized() {
    if (this.initPromise) return this.initPromise;
    return this.init();
  }
  
  // LEDGER --
  async loadLedger() {
    this.ledger = new Ledger();
    try {
      const querySnapshot = await getDocs(collection(db, "ledgerRows"));
      const loadedEntries = [];
      
      querySnapshot.forEach((docSnap) => {
        const data = docSnap.data();
        loadedEntries.push({ ...data, id: docSnap.id });
      });
      
      loadedEntries.sort((a, b) => (a.index || 0) - (b.index || 0));
      loadedEntries.forEach(data => this.ledger.addEntry(data));
      
    } catch (e) {
      console.error("Error loading Ledger from Firestore:", e);
      this.loadFailures.push(e);
    }
  }

  async loadLedgerArchives() {
    this.ledgerArchives = [];
    this.ledgerArchiveRows = [];
    try {
      const [archivesSnapshot, rowsSnapshot] = await Promise.all([
        getDocs(collection(db, 'ledgerArchives')),
        getDocs(collection(db, 'ledgerArchiveRows'))
      ]);
      archivesSnapshot.forEach(docSnap => {
        this.ledgerArchives.push({ ...docSnap.data(), id: docSnap.id });
      });
      rowsSnapshot.forEach(docSnap => {
        this.ledgerArchiveRows.push({ ...docSnap.data(), id: docSnap.id });
      });
    } catch (error) {
      console.error('Error loading archived ledger history from Firestore:', error);
      this.loadFailures.push(error);
    }
  }

  async writeLedgerArchiveRows(rows) {
    for (let offset = 0; offset < rows.length; offset += 500) {
      const batch = writeBatch(db);
      const chunk = rows.slice(offset, offset + 500);
      chunk.forEach(row => batch.set(doc(db, 'ledgerArchiveRows', row.id), row));
      await commitBatch(batch, 'Saving archived ledger history failed.');
      const savedIds = new Set(chunk.map(row => row.id));
      this.ledgerArchiveRows = [
        ...this.ledgerArchiveRows.filter(row => !savedIds.has(row.id)),
        ...chunk
      ];
    }
  }

  makeLedgerArchiveRow(archive, entry) {
    return {
      id: `${archive.id}--${entry.id}`,
      archiveId: archive.id,
      sourceEntryId: entry.id,
      employeeId: entry.employeeId,
      index: entry.index,
      date: entry.date,
      type: entry.type,
      hours: entry.hours,
      amount: entry.amount,
      notes: entry.notes,
      sourceShiftId: entry.sourceShiftId || null
    };
  }

  async completePendingLedgerArchive(archive) {
    const entryIds = (archive.entryIds || []).map(String);
    const archivedByEntryId = new Map(this.ledgerArchiveRows
      .filter(row => row.archiveId === archive.id)
      .map(row => [String(row.sourceEntryId), row]));
    const activeById = new Map(this.ledger.entries.map(entry => [String(entry.id), entry]));
    const rowsToWrite = [];
    for (const entryId of entryIds) {
      if (archivedByEntryId.has(entryId)) continue;
      const activeEntry = activeById.get(entryId);
      if (!activeEntry) {
        throw new Error(`Ledger archive ${archive.id} is missing entry ${entryId}; active data was left unchanged.`);
      }
      rowsToWrite.push(this.makeLedgerArchiveRow(archive, activeEntry));
    }

    await this.writeLedgerArchiveRows(rowsToWrite);
    for (let offset = 0; offset < entryIds.length; offset += 500) {
      const batch = writeBatch(db);
      entryIds.slice(offset, offset + 500).forEach(entryId => {
        batch.delete(doc(db, 'ledgerRows', entryId));
      });
      await commitBatch(batch, 'Clearing a settled ledger after archiving failed.');
    }

    const archivedIds = new Set(entryIds);
    this.ledger.entries = this.ledger.entries.filter(entry => !archivedIds.has(String(entry.id)));
    await updateDoc(doc(db, 'ledgerArchives', archive.id), { status: 'archived' });
    archive.status = 'archived';
    if (!this.recentlyArchivedLedgerIds.includes(archive.id)) this.recentlyArchivedLedgerIds.push(archive.id);
    this.pendingLedgerSettlements.delete(String(archive.employeeId));
    return archive;
  }

  async resumePendingLedgerArchives() {
    const pending = this.ledgerArchives.filter(archive => archive.status === 'pending');
    for (const archive of pending) await this.completePendingLedgerArchive(archive);
    return pending.length;
  }

  async archiveSettledLedger(employeeId) {
    const id = String(employeeId);
    const entries = this.ledger.entries
      .filter(entry => String(entry.employeeId || '') === id)
      .sort((a, b) => Number(a.index || 0) - Number(b.index || 0));
    if (!entries.length || ledgerBalanceCents(entries) !== 0) {
      this.pendingLedgerSettlements.delete(id);
      return null;
    }

    const entryIds = entries.map(entry => String(entry.id));
    const sameEntries = archive => archive.employeeId === id && archive.status === 'pending' &&
      Array.isArray(archive.entryIds) && archive.entryIds.length === entryIds.length &&
      archive.entryIds.every((entryId, index) => String(entryId) === entryIds[index]);
    let archive = this.ledgerArchives.find(sameEntries);
    if (!archive) {
      archive = {
        id: crypto.randomUUID(),
        employeeId: id,
        employeeName: this.employees.get(id)?.name || 'Unknown employee',
        archivedAt: new Date().toISOString(),
        balanceCents: 0,
        entryCount: entries.length,
        entryIds,
        status: 'pending'
      };
      await setDoc(doc(db, 'ledgerArchives', archive.id), archive);
      this.ledgerArchives.unshift(archive);
    }

    const result = await this.completePendingLedgerArchive(archive);
    entries.forEach(entry => {
      entry.archivedOnZero = true;
      entry.archiveId = result.id;
    });
    this.pendingLedgerSettlements.delete(id);
    return result;
  }

  async archiveAlreadySettledLedgers() {
    const employeeIds = new Set(this.ledger.entries.map(entry => String(entry.employeeId || '')).filter(Boolean));
    for (const employeeId of employeeIds) {
      const entries = this.ledger.entries.filter(entry => String(entry.employeeId || '') === employeeId);
      const hasNonZeroAmount = entries.some(entry => Number(entry.amount || 0) !== 0);
      if (hasNonZeroAmount && ledgerBalanceCents(entries) === 0) {
        await this.archiveSettledLedger(employeeId);
      }
    }
  }

  async archiveLedgerIfSettled(employeeId, previousBalanceCents, { defer = false } = {}) {
    const id = String(employeeId || '');
    const entries = this.ledger.entries.filter(entry => String(entry.employeeId || '') === id);
    if (previousBalanceCents === 0 || !entries.length || ledgerBalanceCents(entries) !== 0) {
      if (ledgerBalanceCents(entries) !== 0) this.pendingLedgerSettlements.delete(id);
      return null;
    }
    if (defer) {
      this.pendingLedgerSettlements.add(id);
      return null;
    }
    return this.archiveSettledLedger(id);
  }
  
  async saveLedgerEntry(data, { deferZeroArchive = false } = {}) {
    await this.resumePendingLedgerArchives();
    const employeeId = data.employeeId || null;
    if (!employeeId || !this.employees.has(employeeId)) {
      throw new Error("Choose an employee for this ledger entry.");
    }
    const previousBalanceCents = ledgerBalanceCents(this.ledger.entries.filter(candidate => candidate.employeeId === employeeId));
    const entry = this.ledger.addEntry({ ...data, employeeId });
    try {
      await setDoc(doc(db, "ledgerRows", entry.id), entry);
    } catch (error) {
      this.ledger.deleteEntry(entry.id);
      throw error;
    }
    try {
      const archive = await this.archiveLedgerIfSettled(employeeId, previousBalanceCents, { defer: deferZeroArchive });
      if (archive) {
        entry.archivedOnZero = true;
        entry.archiveId = archive.id;
      }
    } catch (error) {
      error.entrySaved = true;
      error.message = `Entry saved, but archiving the settled ledger is still pending. ${error.message}`;
      throw error;
    }
    return entry;
  }

  async saveShiftToLedger(shiftId) {
    await this.resumePendingLedgerArchives();
    const shift = this.shifts.find(candidate => String(candidate.id) === String(shiftId));
    if (!shift) throw new Error('The selected shift could not be found.');
    if (this.ledger.entries.some(entry => String(entry.sourceShiftId || '') === String(shift.id))) {
      throw new Error('This shift has already been added to the ledger.');
    }
    return this.saveLedgerEntry(makeShiftLedgerEntryData(shift), { deferZeroArchive: true });
  }
  
  async updateLedgerEntry(entryId, updates) {
    await this.resumePendingLedgerArchives();
    const current = this.ledger.getEntry(entryId);
    if (!current) throw new Error("Ledger entry not found.");
    const employeeId = current.employeeId;
    const previousBalanceCents = ledgerBalanceCents(this.ledger.entries.filter(candidate => candidate.employeeId === employeeId));
    const previous = { ...current };
    const entry = this.ledger.updateEntry(entryId, updates);
    try {
      // Apply only the edited fields so any unrelated Firestore data remains untouched.
      await updateDoc(doc(db, "ledgerRows", entryId), updates);
    } catch (error) {
      Object.assign(entry, previous);
      throw error;
    }
    try {
      const pendingSettlement = this.pendingLedgerSettlements.has(String(employeeId || ''));
      const balanceCents = ledgerBalanceCents(this.ledger.entries.filter(candidate => candidate.employeeId === employeeId));
      const archive = balanceCents === 0 && (previousBalanceCents !== 0 || pendingSettlement)
        ? await this.archiveSettledLedger(employeeId)
        : null;
      if (archive) {
        entry.archivedOnZero = true;
        entry.archiveId = archive.id;
      } else if (balanceCents !== 0) {
        this.pendingLedgerSettlements.delete(String(employeeId || ''));
      }
    } catch (error) {
      error.entrySaved = true;
      error.message = `Entry updated, but archiving the settled ledger is still pending. ${error.message}`;
      throw error;
    }
    return entry;
  }
  
  async deleteLedgerEntry(entryId) {
    await this.resumePendingLedgerArchives();
    const plan = planLedgerEntryDeletion(this.ledger.entries, entryId);
    if (!plan) return;
    const { employeeId, affectedEntries } = plan;
    const previousBalanceCents = ledgerBalanceCents(this.ledger.entries.filter(candidate => candidate.employeeId === employeeId));

    // Firestore batches are limited to 500 writes; fail before changing anything if atomic reindexing will not fit.
    if (affectedEntries.length + 1 > 500) {
      throw new Error('This ledger has too many entries to safely reindex in one atomic delete. No changes were saved.');
    }
    const batch = writeBatch(db);
    batch.delete(doc(db, "ledgerRows", entryId));
    affectedEntries.forEach(({ entry: candidate, index }) => {
      const ref = doc(db, "ledgerRows", candidate.id);
      batch.update(ref, { index });
    });
    // Delete and reindex together, then update memory only after the atomic commit succeeds.
    await commitBatch(batch, 'Deleting a ledger entry and updating its indexes failed.');
    this.ledger.deleteEntry(entryId);
    try {
      await this.archiveLedgerIfSettled(employeeId, previousBalanceCents);
    } catch (error) {
      error.entrySaved = true;
      error.message = `Entry deleted, but archiving the settled ledger is still pending. ${error.message}`;
      throw error;
    }
  }
  
  // INVOICE --
  async loadInvoices() {
    this.invoices = [];
    try {
      const querySnapshot = await getDocs(collection(db, "invoices"));
      querySnapshot.forEach((docSnap) => {
        const data = docSnap.data();
        const customer = (this.customers && this.customers.get(data.custId)) || new Customer(data.custId, 'Unknown');
        const items = data.items || [];
        const isPaid = data.isPaid || false;
        
        const inv = new Invoice(customer, items, docSnap.id, isPaid, data.date || null, data.shiftIds || []);
        
        this.invoices.push(inv);
      });
    } catch (e) {
      console.error("Error loading invoices from Firestore:", e);
      this.loadFailures.push(e);
    }
  }
  
  async saveInvoice(invoice) {
    const linkedShiftIds = invoiceShiftIds(invoice);
    const linkedLineIds = (invoice.items || []).filter(item => item?.shiftId).map(item => String(item.shiftId));
    if (new Set(linkedLineIds).size !== linkedLineIds.length) {
      throw new Error('This invoice contains the same work shift more than once. Remove the duplicate before saving.');
    }
    const duplicateShiftId = [...linkedShiftIds].find(shiftId =>
      shiftIsAttachedElsewhere(this.invoices, shiftId, invoice.id)
    );
    if (duplicateShiftId) {
      throw new Error(`Shift ${duplicateShiftId} is already attached to another invoice.`);
    }
    invoice.shiftIds = [...linkedShiftIds];
    await setDoc(doc(db, "invoices", invoice.id), {
      custId: invoice.customer ? invoice.customer.id : null,
      items: invoice.items,
      isPaid: Boolean(invoice.isPaid),
      date: invoice.date || null,
      shiftIds: Array.isArray(invoice.shiftIds) ? invoice.shiftIds : []
    });
  }

  // Keep paid-state corrections field-scoped so reverting an invoice does not
  // overwrite its item lines, customer, date, or linked-shift metadata.
  async updateInvoicePaidStatus(invoiceId, isPaid) {
    await updateDoc(doc(db, 'invoices', invoiceId), { isPaid: Boolean(isPaid) });
  }
  
  async deleteInvoice(invoiceId) {
    await deleteDoc(doc(db, "invoices", invoiceId));
    this.invoices = this.invoices.filter(s => s.id !== invoiceId);
  }
  
  // EMPLOYEE --
  /* Replace the in-memory map with Firestore documents; data.js calls this through loadPageData({ employees: true }). */
  async loadEmployees() {
    this.employees.clear();
    try {
      const querySnapshot = await getDocs(collection(db, "employees"));
      querySnapshot.forEach((docSnap) => {
        const data = docSnap.data();
        this.employees.set(docSnap.id, new Employee(docSnap.id, data.name, data.wage));
      });
    } catch (e) {
      console.error("Error loading employees from Firestore:", e);
      this.loadFailures.push(e);
    }
  }
  
  /* Validate and deduplicate by normalized name, persist the new Employee, then update the map used by renderers/dropdowns. */
  async addEmployee(name, wage) {
    const cleanName = normalize(name);
    if (!cleanName) throw new Error("Employee name cannot be empty.");
    
    const isDuplicate = Array.from(this.employees.values()).some(
      (emp) => normalize(emp.name) === cleanName
    );
    if (isDuplicate) return null;
    
    const emp = new Employee(null, name.trim(), wage);
    await setDoc(doc(db, "employees", emp.id), {
      name: emp.name,
      wage: emp.wage
    });
    this.employees.set(emp.id, emp);
    return emp;
  }
  
  /* Validate an existing employee and write only its directory fields before updating the in-memory instance. */
  async updateEmployee(id, name, wage) {
    const employee = this.employees.get(id);
    if (!employee) throw new Error("Employee not found.");
    
    const cleanName = String(name ?? '').trim();
    const cleanWage = Number(wage);
    if (!cleanName) throw new Error("Employee name cannot be empty.");
    if (!Number.isFinite(cleanWage) || cleanWage < 0) {
      throw new Error("Employee wage must be a non-negative number.");
    }
    const duplicate = Array.from(this.employees.values()).some(
      candidate => candidate.id !== id && normalize(candidate.name) === normalize(cleanName)
    );
    if (duplicate) throw new Error("An employee with that name already exists.");
    
    await updateDoc(doc(db, "employees", id), { name: cleanName, wage: cleanWage });
    employee.name = cleanName;
    employee.wage = cleanWage;
    return employee;
  }
  
  /* Delete the Firestore document first; only on success remove it from the map and report whether it existed. */
  async deleteEmployee(id) {
    if (this.employees.has(id)) {
      await deleteDoc(doc(db, "employees", id));
      this.employees.delete(id);
      return true;
    }
    return false;
  }
  
  // CUSTOMER --
  /* Replace the customer map from Firestore so page rendering and related models use current directory data. */
  async loadCustomers() {
    this.customers.clear();
    try {
      const querySnapshot = await getDocs(collection(db, "customers"));
      querySnapshot.forEach((docSnap) => {
        const data = docSnap.data();
        this.customers.set(docSnap.id, new Customer(docSnap.id, data.name, data.location, data.note, data.billingRate));
      });
    } catch (e) {
      console.error("Error loading customers from Firestore:", e);
      this.loadFailures.push(e);
    }
  }
  
  /* Validate name/location/rate, reject duplicate name+location pairs, persist, and return the new Customer or null for duplicates. */
  async addCustomer(name, location, note = null, billingRate = null) {
    const cleanName = normalize(name);
    const cleanLocation = normalize(location);
    if (!cleanName) throw new Error("Customer name cannot be empty.");
    const rate = billingRate === null || billingRate === undefined || billingRate === '' ? null : Number(billingRate);
    if (rate !== null && (!Number.isFinite(rate) || rate < 0)) {
      throw new Error("Hourly billing rate must be a non-negative number.");
    }
    
    const isDuplicate = Array.from(this.customers.values()).some(
      (site) => normalize(site.name) === cleanName && normalize(site.location) === cleanLocation
    );
    if (isDuplicate) return null;
    
    const site = new Customer(null, name.trim(), location ? location.trim() : null, note, rate);
    await setDoc(doc(db, "customers", site.id), {
      name: site.name,
      location: site.location,
      note: site.note,
      billingRate: site.billingRate
    });
    this.customers.set(site.id, site);
    return site;
  }
  
  /* Update identity and optional rate fields after validation; linked invoice repricing is delegated to the atomic helper below. */
  async updateCustomer(id, name, location, note, billingRate = undefined) {
    const customer = this.customers.get(id);
    if (!customer) throw new Error("Customer not found.");
    
    const cleanName = String(name ?? '').trim();
    const cleanLocation = String(location ?? '').trim();
    const cleanNote = String(note ?? '').trim() || null;
    if (!cleanName) throw new Error("Customer name cannot be empty.");
    if (!cleanLocation) throw new Error("Customer location cannot be empty.");
    const duplicate = Array.from(this.customers.values()).some(candidate =>
      candidate.id !== id &&
      normalize(candidate.name) === normalize(cleanName) &&
      normalize(candidate.location) === normalize(cleanLocation)
    );
    if (duplicate) throw new Error("A customer with that name and location already exists.");
    
    const updates = {
      name: cleanName,
      location: cleanLocation,
      note: cleanNote
    };
    let cleanRate;
    if (billingRate !== undefined) {
      cleanRate = billingRate === null || billingRate === '' ? null : Number(billingRate);
      if (cleanRate !== null && (!Number.isFinite(cleanRate) || cleanRate < 0)) {
        throw new Error("Hourly billing rate must be a non-negative number.");
      }
      updates.billingRate = cleanRate;
    }
    
    await this.updateCustomerAndLinkedInvoices(customer, id, updates, billingRate !== undefined);
    return true;
  }
  
  /* Specialised rate-only path used when billing changes independently; it shares validation and invoice repricing. */
  async updateCustomerBillingRate(id, billingRate) {
    const customer = this.customers.get(id);
    if (!customer) throw new Error("Customer not found.");
    const rate = billingRate === null || billingRate === undefined || billingRate === '' ? null : Number(billingRate);
    if (rate !== null && (!Number.isFinite(rate) || rate < 0)) {
      throw new Error("Hourly billing rate must be a non-negative number.");
    }
    await this.updateCustomerAndLinkedInvoices(customer, id, { billingRate: rate }, true);
    return customer;
  }

  /* Atomically save customer changes and any affected invoice labor lines, then mirror the committed values in memory. */
  async updateCustomerAndLinkedInvoices(customer, id, updates, rateWasProvided) {
    const rateChanged = rateWasProvided && customer.billingRate !== updates.billingRate;
    const repricedInvoices = [];
    if (rateChanged && updates.billingRate !== null) {
      for (const invoice of this.invoices) {
        if (String(invoice.customer?.id) !== String(id)) continue;
        const items = repriceInvoiceShiftItems(invoice, updates.billingRate, this.shifts);
        if (items.some((item, index) => item !== invoice.items?.[index])) {
          repricedInvoices.push({ invoice, items });
        }
      }
    }

    if (repricedInvoices.length + 1 > 500) {
      throw new Error('This rate change affects more invoices than can be saved atomically. No changes were made; please reduce the number of linked invoices and try again.');
    }

    const batch = writeBatch(db);
    batch.update(doc(db, "customers", id), updates);
    repricedInvoices.forEach(({ invoice, items }) => {
      batch.update(doc(db, "invoices", invoice.id), { items });
    });
    await commitBatch(batch, 'Saving the customer rate and repricing linked invoice lines failed.');

    Object.assign(customer, updates);
    repricedInvoices.forEach(({ invoice, items }) => {
      invoice.items = items;
    });
  }
  
  /* Remove a customer from Firestore and the in-memory map; related historical records are intentionally not rewritten here. */
  async deleteCustomer(id) {
    if (this.customers.has(id)) {
      await deleteDoc(doc(db, "customers", id));
      this.customers.delete(id);
      return true;
    }
    return false;
  }
  
  // WORKSHIFT --
  async loadShifts() {
    this.shifts = [];
    try {
      const querySnapshot = await getDocs(collection(db, "shifts"));
      querySnapshot.forEach((docSnap) => {
        const data = docSnap.data();
        const emp = (this.employees && this.employees.get(data.employeeId)) || new Employee(data.employeeId, 'Unknown Employee', 0);
        const site = (this.customers && this.customers.get(data.custId)) || new Customer(data.custId, 'Unknown Site');
        const parsedBreaks = (data.breaks || []).map(b => ({ start: asValidDate(b.start), end: asValidDate(b.end) }));
        
        const shift = new WorkShift(emp, site, docSnap.id, data.note || null, data.isPaid, parsedBreaks, data.paidHours, data.isNotWork);
        
        // Firestore returns Timestamp objects; convert them before the calendar
        // groups completed shifts by local day.
        shift.clockInTime = asValidDate(data.clockInTime);
        shift.clockOutTime = asValidDate(data.clockOutTime);
        shift.plannedJobsPrompted = data.plannedJobsPrompted === true;
        
        this.shifts.push(shift);
      });
    } catch (e) {
      console.error("Error loading shifts from Firestore:", e);
      this.loadFailures.push(e);
    }
  }
  
  async saveShift(shift) {
    // Open work shifts (and an in-progress break) are required by clock-in/out.
    if (shift.clockInTime === shift.clockOutTime) {
      try {
        shift.clockOutTime = roundUp15Minutes(shift.clockInTime);
      } catch (error) {
        console.error("Unable to round up clock-out time for an open shift:", error);
      }
    }
    const { id, ...data } = normalizeShiftRecord(shift, { allowOpen: true });
    await setDoc(doc(db, "shifts", id), data);
  }

  // Clock-out is the primary save; the ledger write is a follow-up that may be
  // denied for non-owner users. Return that secondary error separately so the
  // caller can keep the successful clock-out and tell the user what remains.
  async saveClockOutShift(shift) {
    await this.saveShift(shift);
    try {
      await this.saveShiftToLedger(shift.id);
      return { ledgerError: null };
    } catch (ledgerError) {
      return { ledgerError };
    }
  }
  
  async saveShifts(shifts) {
    if (!Array.isArray(shifts) || shifts.length === 0) return;
    if (shifts.length > 500) throw new Error("A single clock-in batch cannot contain more than 500 shifts.");
    const normalizedShifts = normalizeShiftRecords(shifts, { allowOpen: true });
    const batch = writeBatch(db);
    normalizedShifts.forEach(({ id, ...data }) => {
      batch.set(doc(db, "shifts", id), data);
    });
    await commitBatch(batch, 'Clocking in the selected employees failed.');
  }
  
  async deleteShift(shiftId) {
    await deleteDoc(doc(db, "shifts", shiftId));
    this.shifts = this.shifts.filter(s => s.id !== shiftId);
  }
  
  async updateShift(shiftId, employee, customer, clockInTime, clockOutTime, note = null, isPaid = false, breaks = null, paidHours = undefined, isNotWork = false) {
    const shift = this.shifts.find(s => s.id === shiftId);
    if (!shift) throw new Error("Shift could not be found.");
    const sourceBreaks = breaks === null || breaks === undefined ? shift.breaks : breaks;
    const data = normalizeShiftRecord({
      id: shift.id,
      employee,
      customer,
      clockInTime,
      clockOutTime,
      note,
      isPaid,
      isNotWork,
      breaks: sourceBreaks,
      paidHours: paidHours === undefined ? shift.paidHours : paidHours,
      plannedJobsPrompted: shift.plannedJobsPrompted
    });
    const start = new Date(data.clockInTime);
    const end = new Date(data.clockOutTime);
    const normalizedBreaks = data.breaks.map(item => ({ start: new Date(item.start), end: new Date(item.end) }));

    await updateDoc(doc(db, "shifts", shiftId), {
      employeeId: data.employeeId,
      custId: data.custId,
      clockInTime: data.clockInTime,
      clockOutTime: data.clockOutTime,
      note: data.note,
      isPaid: data.isPaid,
      isNotWork: data.isNotWork,
      breaks: data.breaks,
      paidHours: data.paidHours,
      plannedJobsPrompted: data.plannedJobsPrompted
    });
    
    shift.employee = employee;
    shift.customer = customer;
    shift.clockInTime = start;
    shift.clockOutTime = end;
    shift.note = note ? String(note).trim() : null;
    shift.isPaid = Boolean(isPaid);
    shift.isNotWork = Boolean(isNotWork) || false;
    shift.breaks = normalizedBreaks;
    shift.paidHours = data.paidHours;
    return shift;
  }

  async markShiftPlannedJobsPrompted(shiftId) {
    const shift = this.shifts.find(candidate => String(candidate.id) === String(shiftId));
    if (!shift) throw new Error('Work shift could not be found.');
    if (shift.plannedJobsPrompted) return shift;
    shift.plannedJobsPrompted = true;
    try {
      await updateDoc(doc(db, "shifts", shift.id), { plannedJobsPrompted: true });
      return shift;
    } catch (error) {
      shift.plannedJobsPrompted = false;
      throw error;
    }
  }
  
  async howManyActive() {
    const activeShifts = this.shifts.filter(s => !s.isComplete);
    return activeShifts.length;
  }
  
  // PAYMENT --
  async loadPayments() {
    this.payments = [];
    try {
      const querySnapshot = await getDocs(collection(db, "payments"));
      querySnapshot.forEach((docSnap) => {
        const data = docSnap.data();
        const payment = new Payment(
          data.employeeId,
          data.amount,
          data.date,
          data.note,
          docSnap.id
        );
        this.payments.push(payment);
      });
    } catch (e) {
      console.error("Error loading payments from Firestore:", e);
      this.loadFailures.push(e);
    }
  }
  
  async addPayment(employeeId, amount, note = '') {
    const payment = new Payment(employeeId, amount, new Date(), note);
    await setDoc(doc(db, "payments", payment.id), {
      employeeId: payment.employeeId,
      amount: payment.amount,
      date: payment.date.toISOString(),
      note: payment.note
    });
    this.payments.push(payment);
    return payment;
  }
  
  async deletePayment(paymentId) {
    await deleteDoc(doc(db, "payments", paymentId));
    this.payments = this.payments.filter(p => p.id !== paymentId);
  }
  
  // CALCULATE BALANCES FOR AN EMPLOYEE
  getEmployeeLedger(employeeId) {
    const empShifts = this.shifts.filter(
      s => s.employee && s.employee.id === employeeId && s.isComplete
    );
    const empPayments = this.payments.filter(
      p => p.employeeId === employeeId
    );
    
    const totalEarned = empShifts.reduce((sum, s) => sum + Number(s.getShiftPay()), 0);
    const totalPaid = empPayments.reduce((sum, p) => sum + p.amount, 0);
    const balanceOwed = Number((totalEarned - totalPaid).toFixed(2));
    
    return {
      shifts: empShifts,
      payments: empPayments,
      totalEarned,
      totalPaid,
      balanceOwed
    };
  }
  
  // IMPORT & EXPORT
  exportDirectoryData() {
    return {
      employees: Object.fromEntries(this.employees),
      customers: Object.fromEntries(this.customers)
    };
  }
  
  async importDirectoryData(jsonString) {
    const parsed = JSON.parse(jsonString);
    if (!parsed || typeof parsed !== 'object' || !parsed.employees || !parsed.customers) {
      throw new Error("Invalid format. File must contain 'employees' and 'customers'.");
    }
    for (const [id, emp] of Object.entries(parsed.employees)) {
      await setDoc(doc(db, "employees", id), { name: emp.name, wage: emp.wage });
    }
    for (const [id, cust] of Object.entries(parsed.customers)) {
      const billingRate = Object.prototype.hasOwnProperty.call(cust, 'billingRate') ?
        cust.billingRate :
        this.customers.get(id)?.billingRate ?? null;
      await setDoc(doc(db, "customers", id), {
        name: cust.name,
        location: cust.location,
        note: cust.note,
        billingRate
      });
    }
    await this.init({ force: true });
  }
  
  exportShiftData() {
    return this.shifts.map(s => ({
      id: s.id,
      employeeId: s.employee ? s.employee.id : null,
      custId: s.customer ? s.customer.id : null,
      clockInTime: s.clockInTime ? s.clockInTime.toISOString() : null,
      clockOutTime: s.clockOutTime ? s.clockOutTime.toISOString() : null,
      note: s.note || null,
      isPaid: s.isPaid || null,
      isNotWork: Boolean(s.isNotWork),
      breaks: s.breaks.map(b => ({
        start: b.start ? new Date(b.start).toISOString() : null,
        end: b.end ? new Date(b.end).toISOString() : null
      })),
      plannedJobsPrompted: Boolean(s.plannedJobsPrompted),
      paidHours: Number.isFinite(s.paidHours) ? s.paidHours : null
    }));
  }
  
  async importShiftData(jsonString) {
    const parsed = JSON.parse(jsonString);
    if (!Array.isArray(parsed)) {
      throw new Error("Invalid format. File must be a JSON list of shifts.");
    }

    // Validate the complete file first so a later bad row cannot leave a partial import.
    const normalizedShifts = normalizeShiftRecords(parsed, {
      allowOpen: true,
      employeeIds: new Set(this.employees.keys()),
      customerIds: new Set(this.customers.keys())
    });
    for (const { id, ...data } of normalizedShifts) {
      await setDoc(doc(db, "shifts", id), data);
    }
    await this.loadShifts();
  }
  
  exportFullBackup() {
    const copy = value => JSON.parse(JSON.stringify(value));
    return {
      format: 'timekeeper-full-backup',
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      data: {
        employees: [...this.employees.values()].map(employee => ({
          id: employee.id,
          name: employee.name,
          wage: employee.wage
        })),
        customers: [...this.customers.values()].map(customer => ({
          id: customer.id,
          name: customer.name,
          location: customer.location || null,
          note: customer.note || null,
          billingRate: customer.billingRate ?? null
        })),
        shifts: this.shifts.map(shift => ({
          id: shift.id,
          employeeId: shift.employee?.id || null,
          custId: shift.customer?.id || null,
          clockInTime: shift.clockInTime?.toISOString?.() || null,
          clockOutTime: shift.clockOutTime?.toISOString?.() || null,
          note: shift.note || null,
          isPaid: Boolean(shift.isPaid),
          isNotWork: Boolean(shift.isNotWork),
          breaks: (shift.breaks || []).map(item => ({
            start: item.start?.toISOString?.() || item.start || null,
            end: item.end?.toISOString?.() || item.end || null
          })),
          plannedJobsPrompted: Boolean(shift.plannedJobsPrompted),
          paidHours: Number.isFinite(shift.paidHours) ? shift.paidHours : null
        })),
        invoices: this.invoices.map(invoice => ({
          id: invoice.id,
          custId: invoice.customer?.id || null,
          items: copy(invoice.items || []),
          isPaid: Boolean(invoice.isPaid),
          date: invoice.date || null,
          shiftIds: [...invoiceShiftIds(invoice)]
        })),
        payments: this.payments.map(payment => ({
          id: payment.id,
          employeeId: payment.employeeId || null,
          amount: payment.amount,
          date: payment.date?.toISOString?.() || null,
          note: payment.note || ''
        })),
        plannedJobs: this.plannedJobs.map(job => ({
          id: job.id,
          custId: job.customer?.id || null,
          description: job.description || '',
          isComplete: Boolean(job.isComplete),
          scheduledDate: job.scheduledDate?.toISOString?.() || null
        })),
        ledger: this.ledger.entries.map(entry => ({ ...entry })),
        ledgerArchives: this.ledgerArchives.map(archive => ({ ...archive, entryIds: [...(archive.entryIds || [])] })),
        ledgerArchiveRows: this.ledgerArchiveRows.map(row => ({ ...row }))
      }
    };
  }
  
  previewFullBackup(backup) {
    const keys = ['employees', 'customers', 'shifts', 'invoices', 'payments', 'plannedJobs', 'ledger'];
    if (!backup || typeof backup !== 'object' || backup.format !== 'timekeeper-full-backup' || backup.schemaVersion !== 1) {
      throw new Error('This is not a supported Timekeeper backup (expected schema version 1).');
    }
    if (!backup.data || typeof backup.data !== 'object' || keys.some(key => !Array.isArray(backup.data[key]))) {
      throw new Error('The backup is incomplete. It must contain employees, customers, shifts, invoices, payments, planned jobs, and ledger records.');
    }
    const hasArchiveHeaders = Object.prototype.hasOwnProperty.call(backup.data, 'ledgerArchives');
    const hasArchiveRows = Object.prototype.hasOwnProperty.call(backup.data, 'ledgerArchiveRows');
    if (hasArchiveHeaders !== hasArchiveRows ||
      (hasArchiveHeaders && (!Array.isArray(backup.data.ledgerArchives) || !Array.isArray(backup.data.ledgerArchiveRows)))) {
      throw new Error('The archived-ledger data is incomplete. Include both archive headers and archive entries.');
    }
    const archiveKeys = hasArchiveHeaders ? ['ledgerArchives', 'ledgerArchiveRows'] : [];
    const validatedKeys = [...keys, ...archiveKeys];
    for (const key of validatedKeys) {
      const ids = new Set();
      for (const [index, record] of backup.data[key].entries()) {
        if (!record || typeof record !== 'object' || typeof record.id !== 'string' || !record.id.trim() || record.id.includes('/')) {
          throw new Error(`The ${key} list has an invalid record at row ${index + 1}.`);
        }
        if (ids.has(record.id)) throw new Error(`The ${key} list contains duplicate ID ${record.id}.`);
        ids.add(record.id);
      }
    }
    
    const validDateOrNull = value => value === null || value === undefined ||
      (typeof value === 'string' && value.length > 0 && !Number.isNaN(Date.parse(value)));
    const finiteOrNull = value => value === null || value === undefined || Number.isFinite(Number(value));
    for (const employee of backup.data.employees) {
      if (typeof employee.name !== 'string' || typeof employee.wage !== 'number' || !Number.isFinite(employee.wage) || employee.wage < 0) {
        throw new Error(`Employee ${employee.id} needs a name and a non-negative wage.`);
      }
    }
    for (const customer of backup.data.customers) {
      if (typeof customer.name !== 'string' || !finiteOrNull(customer.billingRate) ||
        (customer.billingRate !== null && customer.billingRate !== undefined &&
          (typeof customer.billingRate !== 'number' || customer.billingRate < 0))) {
        throw new Error(`Customer ${customer.id} has invalid name or billing-rate data.`);
      }
    }
    for (const shift of backup.data.shifts) {
      if (!finiteOrNull(shift.paidHours) || typeof shift.isPaid !== 'boolean' ||
        (shift.plannedJobsPrompted !== undefined && typeof shift.plannedJobsPrompted !== 'boolean') ||
        (shift.paidHours !== null && shift.paidHours !== undefined && typeof shift.paidHours !== 'number') ||
        (shift.isNotWork !== undefined && typeof shift.isNotWork !== 'boolean')) {
        throw new Error(`Shift ${shift.id} has invalid date, break, or paid-hours data.`);
      }
    }
    try {
      normalizeShiftRecords(backup.data.shifts, {
        allowOpen: true,
        employeeIds: new Set(backup.data.employees.map(employee => employee.id)),
        customerIds: new Set(backup.data.customers.map(customer => customer.id))
      });
    } catch (error) {
      throw new Error(`Shift data is invalid: ${error.message}`);
    }
    for (const invoice of backup.data.invoices) {
      if (!Array.isArray(invoice.items) || !validDateOrNull(invoice.date) || typeof invoice.isPaid !== 'boolean' ||
        invoice.items.some(item => !item || typeof item.name !== 'string' || typeof item.value !== 'number' || !Number.isFinite(item.value))) {
        throw new Error(`Invoice ${invoice.id} has invalid item or date data.`);
      }
      const laborShiftIds = invoice.items.filter(item => item.shiftId).map(item => String(item.shiftId));
      if (new Set(laborShiftIds).size !== laborShiftIds.length) {
        throw new Error(`Invoice ${invoice.id} attaches the same shift more than once.`);
      }
    }
    const shiftOwners = new Map();
    for (const invoice of backup.data.invoices) {
      const linkedIds = new Set([...(Array.isArray(invoice.shiftIds) ? invoice.shiftIds : []),
        ...invoice.items.filter(item => item.shiftId).map(item => String(item.shiftId))
      ].map(String));
      for (const shiftId of linkedIds) {
        const owner = shiftOwners.get(shiftId);
        if (owner && owner !== invoice.id) throw new Error(`Shift ${shiftId} is attached to more than one invoice in this backup.`);
        shiftOwners.set(shiftId, invoice.id);
      }
    }
    for (const payment of backup.data.payments) {
      if (typeof payment.amount !== 'number' || !Number.isFinite(payment.amount) || !validDateOrNull(payment.date)) {
        throw new Error(`Payment ${payment.id} has invalid amount or date data.`);
      }
    }
    for (const job of backup.data.plannedJobs) {
      if (typeof job.description !== 'string' || !validDateOrNull(job.scheduledDate) || typeof job.isComplete !== 'boolean') {
        throw new Error(`Planned job ${job.id} has invalid description or date data.`);
      }
    }

    if (hasArchiveHeaders) {
      const archiveById = new Map();
      for (const archive of backup.data.ledgerArchives) {
        if (typeof archive.employeeId !== 'string' || typeof archive.employeeName !== 'string' ||
          !validDateOrNull(archive.archivedAt) || typeof archive.balanceCents !== 'number' ||
          !Number.isFinite(archive.balanceCents) || archive.balanceCents !== 0 || !Number.isInteger(archive.entryCount) ||
          archive.entryCount < 1 || !Array.isArray(archive.entryIds) ||
          !['pending', 'archived'].includes(archive.status) || archive.entryIds.length !== archive.entryCount ||
          new Set(archive.entryIds.map(String)).size !== archive.entryIds.length) {
          throw new Error(`Ledger archive ${archive.id} has invalid summary data.`);
        }
        archiveById.set(archive.id, archive);
      }
      const entryIdsByArchive = new Map([...archiveById].map(([id, archive]) => [id, new Set(archive.entryIds.map(String))]));
      const archivedEntryIds = new Map();
      for (const row of backup.data.ledgerArchiveRows) {
        const archive = archiveById.get(row.archiveId);
        if (!archive || typeof row.sourceEntryId !== 'string' || row.employeeId !== archive.employeeId ||
          !entryIdsByArchive.get(row.archiveId).has(row.sourceEntryId) || !Number.isFinite(Number(row.amount)) ||
          !Number.isFinite(Number(row.hours))) {
          throw new Error(`Archived ledger entry ${row.id} has invalid or unmatched data.`);
        }
        const key = `${row.archiveId}:${row.sourceEntryId}`;
        if (archivedEntryIds.has(key)) throw new Error(`Ledger archive ${row.archiveId} contains duplicate entry ${row.sourceEntryId}.`);
        archivedEntryIds.set(key, true);
      }
      for (const archive of backup.data.ledgerArchives) {
        const storedCount = archive.entryIds.filter(entryId => archivedEntryIds.has(`${archive.id}:${String(entryId)}`)).length;
        if (archive.status === 'archived' && storedCount !== archive.entryCount) {
          throw new Error(`Ledger archive ${archive.id} is missing archived entries.`);
        }
      }
    }
    
    return {
      format: backup.format,
      schemaVersion: backup.schemaVersion,
      exportedAt: validDateOrNull(backup.exportedAt) ? backup.exportedAt : null,
      counts: Object.fromEntries(validatedKeys.map(key => [key, backup.data[key].length])),
      archiveHistoryIncluded: hasArchiveHeaders
    };
  }
  
  async restoreFullBackup(backup) {
    const preview = this.previewFullBackup(backup);
    const normalizedShiftRecords = normalizeShiftRecords(backup.data.shifts, {
      allowOpen: true,
      employeeIds: new Set(backup.data.employees.map(employee => employee.id)),
      customerIds: new Set(backup.data.customers.map(customer => customer.id))
    });
    const collectionByKey = {
      employees: 'employees',
      customers: 'customers',
      shifts: 'shifts',
      invoices: 'invoices',
      payments: 'payments',
      plannedJobs: 'planned',
      ledger: 'ledgerRows'
    };
    if (preview.archiveHistoryIncluded) {
      collectionByKey.ledgerArchives = 'ledgerArchives';
      collectionByKey.ledgerArchiveRows = 'ledgerArchiveRows';
    }
    const snapshots = await Promise.all(Object.values(collectionByKey).map(name => getDocs(collection(db, name))));
    const batch = writeBatch(db);
    let operationCount = 0;
    
    Object.entries(collectionByKey).forEach(([key, collectionName], index) => {
      const savedRecords = key === 'shifts' ? normalizedShiftRecords : backup.data[key];
      const savedIds = new Set(savedRecords.map(record => record.id));
      snapshots[index].forEach(docSnap => {
        if (!savedIds.has(docSnap.id)) {
          batch.delete(doc(db, collectionName, docSnap.id));
          operationCount += 1;
        }
      });
      savedRecords.forEach(record => {
        const { id, ...documentData } = record;
        batch.set(doc(db, collectionName, id), documentData);
        operationCount += 1;
      });
    });
    
    if (operationCount > 500) {
      throw new Error(`This restore needs ${operationCount} Firestore writes; one atomic restore is limited to 500. No data was changed.`);
    }
    if (operationCount) await commitBatch(batch, 'Restoring the selected backup failed.');
    await this.init({ force: true });
  }
  
  
  // PLANNED JOBS
  async loadPlanned() {
    this.plannedJobs = [];
    try {
      const querySnapshot = await getDocs(collection(db, "planned"));
      querySnapshot.forEach((docSnap) => {
        const data = docSnap.data();
        const customer = (data.custId && this.customers.get(data.custId)) ||
          (data.custId ? new Customer(data.custId, 'Unknown Site') : null);
        const storedDate = data.scheduledDate?.toDate?.() || data.scheduledDate || null;
        const planned = new PlannedJob(data.description, storedDate, customer, data.isComplete, docSnap.id);
        this.plannedJobs.push(planned);
      });
      this.plannedJobs.sort((a, b) => {
        const dateA = a.scheduledDate?.getTime() ?? null;
        const dateB = b.scheduledDate?.getTime() ?? null;
        if (dateA === null && dateB !== null) return 1;
        if (dateA !== null && dateB === null) return -1;
        return (dateA ?? 0) - (dateB ?? 0);
      });
    } catch (e) {
      console.error("Error loading planned jobs from Firestore:", e);
      this.loadFailures.push(e);
    }
  }
  
  async savePlanned(planned) {
    let scheduledDate = null;
    if (planned.scheduledDate !== null && planned.scheduledDate !== undefined && planned.scheduledDate !== '') {
      scheduledDate = planned.scheduledDate instanceof Date ? planned.scheduledDate : new Date(planned.scheduledDate);
      if (Number.isNaN(scheduledDate.getTime())) {
        throw new Error("Planned job needs a valid scheduled date or no date.");
      }
    }
    await setDoc(doc(db, "planned", planned.id), {
      custId: planned.customer ? planned.customer.id : null,
      description: planned.description || '',
      isComplete: Boolean(planned.isComplete),
      scheduledDate
    });
    return planned;
  }
  
  async setPlannedComplete(plannedId, isComplete) {
    const planned = this.plannedJobs.find(job => job.id === plannedId);
    if (!planned) throw new Error("Planned job not found.");
    const previousValue = planned.isComplete;
    planned.isComplete = Boolean(isComplete);
    try {
      await this.savePlanned(planned);
      return planned;
    } catch (error) {
      planned.isComplete = previousValue;
      throw error;
    }
  }
  
  async updatePlanned(plannedId, description, scheduledDate, customer) {
    const planned = this.plannedJobs.find(job => job.id === plannedId);
    if (!planned) throw new Error("Planned job not found.");
    const cleanDescription = String(description || '').trim();
    const nextDate = scheduledDate === null || scheduledDate === undefined || scheduledDate === '' ?
      null :
      scheduledDate instanceof Date ? scheduledDate : new Date(scheduledDate);
    if (!cleanDescription) throw new Error("Add a job description before saving.");
    if (nextDate && Number.isNaN(nextDate.getTime())) throw new Error("Planned job needs a valid scheduled date or no date.");
    if (!customer) throw new Error("Choose a customer before saving this job.");
    
    const previous = {
      description: planned.description,
      scheduledDate: planned.scheduledDate,
      customer: planned.customer
    };
    planned.description = cleanDescription;
    planned.scheduledDate = nextDate;
    planned.customer = customer;
    try {
      await this.savePlanned(planned);
      return planned;
    } catch (error) {
      Object.assign(planned, previous);
      throw error;
    }
  }
  
  async deletePlanned(plannedId) {
    await deleteDoc(doc(db, "planned", plannedId));
    this.plannedJobs = this.plannedJobs.filter(job => job.id !== plannedId);
  }
  
}

// The shell owns one store for the lifetime of its document; iframe pages reuse
// it while their scoped loaders continue to refresh whichever records they need.
export const store = getSessionStore(
  () => new AppDataStore(),
  globalThis.window,
  sharedStore => Object.setPrototypeOf(sharedStore, AppDataStore.prototype)
);

const nameCollator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

export function compareByFirstName(a, b) {
  const nameA = String(a?.name || '').trim();
  const nameB = String(b?.name || '').trim();
  const firstA = nameA.split(/\s+/)[0] || '';
  const firstB = nameB.split(/\s+/)[0] || '';
  return nameCollator.compare(firstA, firstB) || nameCollator.compare(nameA, nameB);
}

/* Rebuild a select from the shared employee map; callers use this after store data is loaded or refreshed. */
export function populateEmployeeDropdowns(empDropdownElement) {
  if (!empDropdownElement) return;
  empDropdownElement.innerHTML = '<option value="">--Employee--</option>';
  [...store.employees.values()].sort(compareByFirstName).forEach((emp) => {
    const opt = document.createElement('option');
    opt.value = emp.id;
    opt.textContent = `${emp.name} -- ($${emp.wage}/hr)`;
    empDropdownElement.appendChild(opt);
  });
}

/* Rebuild a select from the shared customer map, using Customer.customInfo for its user-facing label. */
export function populateCustomerDropdowns(custDropdownElement) {
  if (!custDropdownElement) return;
  custDropdownElement.innerHTML = '<option value="">--Customer--</option>';
  [...store.customers.values()].sort(compareByFirstName).forEach((cust) => {
    const opt = document.createElement('option');
    opt.value = cust.id;
    opt.textContent = cust.customInfo();
    custDropdownElement.appendChild(opt);
  });
}
