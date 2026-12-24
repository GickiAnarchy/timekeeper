import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Resolve all artifacts from the repository root, independent of the process's
// current working directory. The test compares release metadata across build inputs.
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// package.json and package-lock.json are strict JSON, so parsing (rather than
// searching text) verifies the actual version fields consumed by npm tooling.
const packageJson = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8'));
const packageLock = JSON.parse(readFileSync(join(projectRoot, 'package-lock.json'), 'utf8'));
// The web badge and Android Gradle file are text formats; their version values are
// extracted by the assertions below to model what users see and what Gradle builds.
const appMarkup = readFileSync(join(projectRoot, 'index.html'), 'utf8');
const androidGradle = readFileSync(join(projectRoot, 'android', 'app', 'build.gradle'), 'utf8');

// This is the versionCode read from the manifest of the APK linked by the app
// before this update (release v1.5, artifact versionName 1.5.1).
const previousReleasedVersionCode = 10501;

// This test follows the release version from npm metadata to the lockfile, visible
// web badge, and Android versionName. A mismatch would produce inconsistent builds.
test('web, npm, and Android source versions stay aligned', () => {
  const appBadge = appMarkup.match(/<span\b[^>]*id="version-badge"[^>]*>([^<]+)<\/span>/)?.[1];
  const androidVersionName = androidGradle.match(/\bversionName\s+"([^"]+)"/)?.[1];

  assert.equal(packageJson.version, '1.8.8');
  assert.equal(packageLock.version, packageJson.version);
  assert.equal(packageLock.packages[''].version, packageJson.version);
  assert.equal(appBadge, `v${packageJson.version}`);
  assert.equal(androidVersionName, packageJson.version);
});

// versionCode is a separate Android upgrade signal: unlike versionName, it must
// increase numerically so devices accept the new APK as an upgrade.
test('Android versionCode is safely higher than the previously released APK', () => {
  const versionCode = Number(androidGradle.match(/\bversionCode\s+(\d+)/)?.[1]);

  // Android versionCode encodes this 1.8.8 release as 10808.
  assert.equal(versionCode, 10808);
  assert.ok(versionCode > previousReleasedVersionCode);
});
