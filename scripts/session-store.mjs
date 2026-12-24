// The property name used on a window to hold the app-wide in-memory store.
// Keeping this key private to the module avoids scattering the storage contract
// across page boot code while still allowing same-origin iframe documents to
// find the shell-owned object after navigation.
const APP_DATA_STORE_KEY = '__timekeeperAppDataStore';

// A same-origin iframe can reuse the shell's store even though navigation
// replaces the iframe document and its module scope. Standalone pages still
// keep their own store, and cross-origin contexts never share a store.
export function getSessionStore(createStore, currentWindow = globalThis.window, rebindStore = null) {
  // Resolve the store owner for one page boot. The factory supplies a new store
  // only when no reusable same-origin host exists; rebindStore updates methods
  // for a newly loaded iframe runtime without replacing the persisted records.
  if (typeof createStore !== 'function') {
    throw new TypeError('A store factory is required.');
  }

  // Non-browser callers (including tests and server-side tooling) have no
  // window on which to attach state, so they receive an ordinary local store.
  if (!currentWindow) return createStore();

  let storeHost = currentWindow;
  try {
    // The application shell remains alive while its main-content iframe is
    // replaced. Same-origin access is required before reading parent.location;
    // a cross-origin parent instead falls through to the page-local host.
    const parentWindow = currentWindow.parent;
    if (parentWindow && parentWindow !== currentWindow
      && parentWindow.location.origin === currentWindow.location.origin) {
      storeHost = parentWindow;
    }
  } catch (error) {
    // A cross-origin parent is not a shared session host; use this page instead.
  }

  try {
    // Define the property lazily so the first page owns creation and later
    // pages reuse the exact same object, including initialization promises and
    // records. Object.defineProperty makes the host attachment explicit and
    // configurable for test/window lifecycle behavior.
    if (!storeHost[APP_DATA_STORE_KEY]) {
      Object.defineProperty(storeHost, APP_DATA_STORE_KEY, {
        configurable: true,
        value: createStore(),
        writable: true
      });
    } else if (typeof rebindStore === 'function') {
      // Keep the shared record state, but let this page use methods connected
      // to its own Firestore module/runtime rather than a navigated-away iframe.
      rebindStore(storeHost[APP_DATA_STORE_KEY]);
    }
    // Callers use this return value for both initial loading and subsequent
    // page-scoped reads; no copy is made, so session mutations stay shared.
    return storeHost[APP_DATA_STORE_KEY];
  } catch (error) {
    // If a host window prevents attaching the shared object, fail safely with a
    // page-local store rather than breaking direct or embedded page use.
    return createStore();
  }
}
