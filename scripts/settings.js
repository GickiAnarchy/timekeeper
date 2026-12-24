import { store } from './models.js';

const themeSelect = document.getElementById('theme-select');
const fontScaleInputs = [...document.querySelectorAll('input[name="font-scale"]')];
const THEME_KEY = 'timekeeper-theme';
const FONT_SCALE_KEY = 'timekeeper-font-scale';
const themes = new Set(['forest', 'coastal', 'harvest', 'midnight', 'lavender', 'rose', 'slate', 'admin']);
const fontScales = new Set([1, 1.15, 1.3, 1.5]);

/* Applies only values from the allowlists to the controls. The shell calls this after a postMessage, while standalone pages call it after localStorage loading. */
function applySettingsState(theme, fontScale) {
  if (themeSelect && themes.has(theme)) {
    themeSelect.value = theme;
  }
  if (fontScales.has(Number(fontScale))) {
    const selected = String(Number(fontScale));
    fontScaleInputs.forEach(input => { input.checked = input.value === selected; });
  }
}

/* Loads appearance from same-origin storage when standalone; embedded settings instead ask the parent shell for its canonical state. */
function requestSettingsState() {
  if (window.parent === window) {
    let theme = 'forest';
    let fontScale = 1;
    try {
      const savedTheme = window.localStorage.getItem(THEME_KEY);
      const savedScale = Number(window.localStorage.getItem(FONT_SCALE_KEY));
      if (themes.has(savedTheme)) theme = savedTheme;
      if (fontScales.has(savedScale)) fontScale = savedScale;
    } catch (error) {
      console.warn('Unable to read appearance settings in this browser.', error);
    }
    applySettingsState(theme, fontScale);
    document.documentElement.dataset.theme = theme;
    return;
  }
  try {
    window.parent.postMessage({ type: 'timekeeper-settings-request' }, window.location.origin);
  } catch (error) {
    // Saved settings are still available directly from shared browser storage.
    console.warn('Unable to request appearance settings from the workspace shell.', error);
  }
}

/* Reads the selected controls, persists valid values locally, applies the theme immediately, and notifies the parent shell when embedded. */
function sendSettingsUpdate() {
  // Native change listeners receive an Event, not a theme string. Always read
  // the selected control, and keep appearance independent of the owner session.
  const theme = themeSelect?.value;
  if (themes.has(theme)) document.documentElement.dataset.theme = theme;
  const selectedFontScale = fontScaleInputs.find(input => input.checked)?.value;
  const numericFontScale = selectedFontScale ? Number(selectedFontScale) : undefined;
  // The iframe and shell share same-origin storage. Save here first so the
  // shell's storage listener can apply the selection even if postMessage is missed.
  try {
    if (themes.has(theme)) window.localStorage.setItem(THEME_KEY, theme);
    if (numericFontScale !== undefined && fontScales.has(numericFontScale)) {
      window.localStorage.setItem(FONT_SCALE_KEY, String(numericFontScale));
    }
  } catch (error) {
    console.warn('Unable to save appearance settings in this browser.', error);
  }
  if (window.parent === window) {
    return;
  }
  try {
    window.parent.postMessage({
      type: 'timekeeper-settings-update',
      theme,
      fontScale: numericFontScale
    }, window.location.origin);
  } catch (error) {
    // Browser storage is the fallback path for the shell's storage listener.
    console.warn('Unable to notify the workspace shell about appearance settings.', error);
  }
}

themeSelect?.addEventListener('change', sendSettingsUpdate);
fontScaleInputs.forEach(input => input.addEventListener('change', sendSettingsUpdate));
window.addEventListener('message', event => {
  if (event.origin !== window.location.origin || event.source !== window.parent) return;
  if (event.data?.type === 'timekeeper-settings-state') {
    applySettingsState(event.data.theme, event.data.fontScale);
  }
});

requestSettingsState();

const downloadBackupButton = document.getElementById('download-backup-btn');
const backupFileInput = document.getElementById('backup-file');
const backupPreview = document.getElementById('backup-preview');
const restoreBackupButton = document.getElementById('restore-backup-btn');
const backupStatus = document.getElementById('backup-status');
let pendingBackup = null;

/* Waits for the shared store to initialize before enabling export. Any collection load failure keeps export disabled to avoid producing an incomplete full backup. */
async function loadBackupWorkspace() {
  try {
    await store.ensureInitialized();
    if (store.loadFailures.length) {
      downloadBackupButton.disabled = true;
      backupStatus.textContent = 'Some workspace data could not be loaded. Retry the visible Firestore warning before downloading a full backup.';
      return;
    }
    downloadBackupButton.disabled = false;
    backupStatus.textContent = 'Workspace data is loaded and ready to back up.';
  } catch (error) {
    downloadBackupButton.disabled = true;
    backupStatus.textContent = error.message || 'Workspace data could not be loaded.';
  }
}

/* Exports the store's full versioned backup as a dated JSON download, revoking the temporary object URL afterward. */
downloadBackupButton?.addEventListener('click', () => {
  try {
    if (store.loadFailures.length) throw new Error('The workspace did not finish loading; retry before exporting.');
    const backup = store.exportFullBackup();
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `timekeeper-backup-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    backupStatus.textContent = 'Full backup downloaded. Store the file somewhere safe; it contains payroll and business records.';
  } catch (error) {
    backupStatus.textContent = error.message || 'The backup could not be created.';
  }
});

/* Parses and previews a selected backup without writing data; only a successful preview populates pendingBackup and enables restore. */
backupFileInput?.addEventListener('change', async () => {
  pendingBackup = null;
  restoreBackupButton.disabled = true;
  const file = backupFileInput.files?.[0];
  if (!file) {
    backupPreview.textContent = 'No backup selected.';
    backupStatus.textContent = '';
    return;
  }
  try {
    const parsed = JSON.parse(await file.text());
    const preview = store.previewFullBackup(parsed);
    pendingBackup = parsed;
    backupPreview.textContent = [
      `File: ${file.name}`,
      `Format: ${preview.format} · schema ${preview.schemaVersion}`,
      `Exported: ${preview.exportedAt || 'timestamp not available'}`,
      preview.archiveHistoryIncluded ? 'Archived ledger history: included' : 'Archived ledger history: not included (current archives will be preserved)',
      ...Object.entries(preview.counts).map(([name, count]) => `${name}: ${count}`)
    ].join('\n');
    restoreBackupButton.disabled = false;
    backupStatus.textContent = 'Preview only: no data has been changed.';
  } catch (error) {
    backupPreview.textContent = 'This file could not be previewed.';
    backupStatus.textContent = error.message || 'Choose a valid versioned Timekeeper backup file.';
  }
});

/* Confirms the replacement scope, performs the store's atomic restore, and reports reload or failure status while preserving the pending file on error. */
restoreBackupButton?.addEventListener('click', async () => {
  if (!pendingBackup) return;
  const preview = store.previewFullBackup(pendingBackup);
  const counts = Object.entries(preview.counts).map(([name, count]) => `${name}: ${count}`).join('\n');
  const archiveHandling = preview.archiveHistoryIncluded ?
    'This backup includes archived ledger history, which will be replaced.' :
    'This older backup has no archived ledger history; current archives will be preserved.';
  const confirmed = window.confirm(
    `Restore this Timekeeper backup? This replaces the current records in the included data groups. ${archiveHandling}\n\n${counts}\n\nThis cannot be undone unless you first download a backup of the current data.`
  );
  if (!confirmed) return;
  
  restoreBackupButton.disabled = true;
  downloadBackupButton.disabled = true;
  backupStatus.textContent = 'Restoring all workspace data…';
  try {
    await store.restoreFullBackup(pendingBackup);
    backupStatus.textContent = store.loadFailures.length ?
      'Restore was written, but the workspace could not confirm every collection after reloading. Retry the Firestore warning.' :
      'Restore completed and the workspace reloaded.';
    pendingBackup = null;
    backupFileInput.value = '';
    backupPreview.textContent = 'No backup selected.';
    downloadBackupButton.disabled = store.loadFailures.length > 0;
  } catch (error) {
    backupStatus.textContent = error.message || 'Restore failed. The current data was not confirmed as replaced.';
    restoreBackupButton.disabled = false;
    downloadBackupButton.disabled = store.loadFailures.length > 0;
  }
});

loadBackupWorkspace();
