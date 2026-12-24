# Timekeeper

<!--
Timekeeper is Mosher Lawns Manager, a browser-based work-hour and job tracker
with an Android project. The browser application is the source of the web UI;
Capacitor packages that web UI for Android after the web assets are prepared.
The operational checklist below records the release dependencies and the
production-safety boundary, rather than performing any build or deployment.
-->
Timekeeper is Mosher Lawns Manager, a browser-based work-hour and job tracker with an Android project.

## Android release checklist

<!--
This checklist is intentionally ordered as a release path: first isolate
production work, then run automated checks, prepare the web payload, validate
the native build environment and signing, test the installed artifact, and only
then review what would be published. A passing test or build is evidence about
that step only; it does not grant production authorization.
-->

1. **Keep production separate.** Do the work and testing on `master`. Treat `live-stable` as production and get Corey’s explicit authorization before changing it.
2. **Run the project checks.** From the repository root, run `npm test`. If the Firebase emulator is available, also run `npm run test:firebase-emulator`. These checks do not replace testing the installed Android app.
3. **Resolve the missing web-assets folder.** `capacitor.config.json` sets Capacitor’s `webDir` to `www`, but this checkout currently has no `www/` directory, and there is no web build/copy script in `package.json`. Determine and approve the correct way to generate or copy the app into `www/`; make sure it contains `index.html` and all referenced scripts, styles, and images before running `npx cap sync android`. Do not assume Capacitor will create the web app for you. Until this is resolved, the Android package is not ready to build reliably.
4. **Check Android build readiness.** Confirm the Android SDK/JDK and project dependencies are available, review the application ID and SDK settings, resolve the package-ID mismatch above, and ensure the release build uses the intended signing key. Keep signing keys and passwords out of Git. Only after the web assets and signing are ready, build with Android Studio or `cd android && ./gradlew assembleRelease`.
5. **Test the actual APK.** Install it on a device or emulator, check that it opens and loads its web app, and exercise core tasks such as clocking in and out and checking saved data. Test an upgrade over the previous app when applicable.
6. **Review the artifact before publishing.** Confirm the APK is the intended signed release, its filename and version labels agree with the selected source version, and the download link points to that exact artifact. Verify the downloaded APK installs. Do not publish or update the existing asset/link as part of this source-version update.

<!--
Configuration note for learners: files such as `capacitor.config.json` are
strict JSON. JSON does not support JavaScript-style `//` or block comments, so
explanatory notes belong here or in other documentation—not inside that JSON
file. Keep the configuration machine-readable and validate it with the tools
that consume it.
-->

A successful web test or Gradle build alone is not approval to publish to production. Keep any production changes on hold until they are explicitly authorized.
