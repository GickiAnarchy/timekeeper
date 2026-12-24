import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import assert from 'node:assert/strict';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment
} from '@firebase/rules-unit-testing';

// The rules use one explicitly approved Firebase UID for protected writes. Keeping
// this fixture beside the rules-loading code makes the authorization boundary clear
// to readers: the owner client below should succeed where anonymous and other-user
// clients fail.
const ownerUid = 'N9fh9kr98neSYBSNdyDHBZn9IGv1';
// Load the real deployed rules rather than duplicating a policy in the test. This
// top-level await makes every assertion exercise the repository's current rules file.
const rules = await readFile(new URL('../firestore.rules', import.meta.url), 'utf8');
// The Firebase rules emulator is an external test dependency. Without its host
// variable, skip this integration test instead of making the normal unit-test run
// fail merely because no emulator process was started.
const emulatorIsRunning = Boolean(process.env.FIRESTORE_EMULATOR_HOST);

// Keep this suite discoverable by the ordinary test command, but require an
// actual emulator for Firestore assertions; the dedicated npm target starts it.
test('Firestore rules allow public reads, restrict ledger and daily quote writes to the owner, and keep shifts public', {
  skip: !emulatorIsRunning
}, async () => {
  // The environment installs the loaded rules into an isolated demo project. All
  // authenticated contexts created below therefore share policy but not identity.
  const environment = await initializeTestEnvironment({
    projectId: 'demo-timekeeper',
    firestore: { rules }
  });

  try {
    // These documents represent every owner-only write surface currently covered by
    // the rules. The path arrays are spread into Firestore's doc() helper below.
    const protectedDocuments = [
      { label: 'ledgerRows', path: ['ledgerRows', 'row-1'] },
      { label: 'ledgerArchives', path: ['ledgerArchives', 'archive-1'] },
      { label: 'ledgerArchiveRows', path: ['ledgerArchiveRows', 'archive-row-1'] },
      { label: 'appSettings/dailyQuotes', path: ['appSettings', 'dailyQuotes'] }
    ];

    // Seed public records without letting the rules under test influence setup.
    await environment.withSecurityRulesDisabled(async context => {
      const firestore = context.firestore();
      for (const { path } of protectedDocuments) {
        await setDoc(doc(firestore, ...path), { seededForTest: true });
      }
      await setDoc(doc(firestore, 'shifts', 'saved-shift'), { seededForTest: true });
    });

    // Build three clients to compare the policy's identity branches: no auth, a
    // signed-in non-owner, and the approved owner. Reads are intentionally checked
    // for both public identities before write permissions are tested.
    const anonymousDb = environment.unauthenticatedContext().firestore();
    const otherUserDb = environment.authenticatedContext('not-the-owner').firestore();
    const ownerDb = environment.authenticatedContext(ownerUid).firestore();

    // Public reads stay available, but neither anonymous nor other signed-in
    // users may write to protected ledger collections or the daily quote list.
    // Each iteration performs the same read/write matrix for one protected path;
    // assertFails/assertSucceeds turn the security rule's allow/deny result into a
    // deterministic test failure with the document label available for diagnosis.
    for (const { label, path } of protectedDocuments) {
      const anonymousRef = doc(anonymousDb, ...path);
      const otherUserRef = doc(otherUserDb, ...path);
      const ownerRef = doc(ownerDb, ...path);
      const anonymousSnapshot = await assertSucceeds(getDoc(anonymousRef));
      const otherUserSnapshot = await assertSucceeds(getDoc(otherUserRef));
      assert.equal(anonymousSnapshot.exists(), true, `${label} should be publicly readable`);
      assert.equal(otherUserSnapshot.exists(), true, `${label} should be readable to signed-in users`);
      await assertFails(setDoc(anonymousRef, { writtenBy: 'anonymous' }));
      await assertFails(setDoc(otherUserRef, { writtenBy: 'other-user' }));
      await assertSucceeds(setDoc(ownerRef, { writtenBy: 'owner' }));
    }

    // The /shifts exception is intentional: clock-in/out must remain usable
    // without an owner session, including both reads and writes.
    await assertSucceeds(getDoc(doc(anonymousDb, 'shifts', 'saved-shift')));
    await assertSucceeds(setDoc(doc(anonymousDb, 'shifts', 'anonymous-shift'), { createdBy: 'anonymous' }));
    await assertSucceeds(getDoc(doc(otherUserDb, 'shifts', 'anonymous-shift')));
    await assertSucceeds(setDoc(doc(otherUserDb, 'shifts', 'anonymous-shift'), { updatedBy: 'other-user' }));
  } finally {
    // Cleanup is required even when an assertion fails so emulator resources and
    // listeners do not leak into later tests or keep the Node process alive.
    await environment.cleanup();
  }
});
