import test from 'node:test';
import assert from 'node:assert/strict';
import { setAdminAuthPersistence } from '../scripts/admin.js';

/* The fake auth object lets tests verify that the persistence helper passes through the exact Firebase auth instance. */
const auth = { name: 'Timekeeper Auth' };

/* Builds a minimal Firebase Auth API double that records fallback order and can reject selected backends. */
function makeApi({ fail = [] } = {}) {
  const attempts = [];
  const api = {
    browserLocalPersistence: { name: 'browser-local' },
    indexedDBLocalPersistence: { name: 'indexeddb-local' },
    browserSessionPersistence: { name: 'browser-session' },
    async setPersistence(receivedAuth, persistence) {
      assert.equal(receivedAuth, auth);
      attempts.push(persistence.name);
      if (fail.includes(persistence.name)) {
        const error = new Error(`${persistence.name} is unavailable`);
        error.code = 'auth/persistence-unavailable';
        throw error;
      }
    }
  };
  return { api, attempts };
}

/* The following cases specify the intended durable-first, graceful-fallback contract. */
test('admin auth prefers browser-local persistence when it is available', async () => {
  const { api, attempts } = makeApi();
  const selected = await setAdminAuthPersistence(api, auth, () => {});
  assert.equal(selected, api.browserLocalPersistence);
  assert.deepEqual(attempts, ['browser-local']);
});

test('admin auth falls back to IndexedDB local persistence if browser storage is unavailable', async () => {
  const { api, attempts } = makeApi({ fail: ['browser-local'] });
  const selected = await setAdminAuthPersistence(api, auth, () => {});
  assert.equal(selected, api.indexedDBLocalPersistence);
  assert.deepEqual(attempts, ['browser-local', 'indexeddb-local']);
});

test('admin auth falls back to browser-session persistence if local backends are unavailable', async () => {
  const { api, attempts } = makeApi({ fail: ['browser-local', 'indexeddb-local'] });
  const selected = await setAdminAuthPersistence(api, auth, () => {});
  assert.equal(selected, api.browserSessionPersistence);
  assert.deepEqual(attempts, ['browser-local', 'indexeddb-local', 'browser-session']);
});

test('admin auth reports the actual Firebase error if every persistence option fails', async () => {
  const { api } = makeApi({ fail: ['browser-local', 'indexeddb-local', 'browser-session'] });
  await assert.rejects(
    setAdminAuthPersistence(api, auth, () => {}),
    /auth\/persistence-unavailable: browser-session is unavailable/
  );
});
