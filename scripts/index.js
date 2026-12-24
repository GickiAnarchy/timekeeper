
// This module is the application-shell controller: it owns the sidebar, iframe route,
// address-bar hash, and settings synchronization between shell and workspace documents.
// Keep navigation in the shell's single asset: a missing separately deployed
// module must not prevent every click handler from being registered.
// Native buttons retain Enter/Space activation and the shared focus-visible ring.
// Categories remain grouped, but only one list is expanded at a time.
export function setupNavigationGroups(root) {
  const groups = [...(root?.querySelectorAll('.nav-group') || [])].map(group => ({
    group,
    toggle: group.querySelector('.nav-group-toggle'),
    panel: group.querySelector('.nav-group-pages')
  }));

  // Keep visual hidden state and ARIA state in lockstep. Both initial setup and later
  // group-selection paths call this small state-transition helper.
  function setExpanded(entry, expanded) {
    entry.toggle.setAttribute('aria-expanded', String(expanded));
    entry.panel.hidden = !expanded;
  }

  for (const entry of groups) {
    setExpanded(entry, entry.toggle.getAttribute('aria-expanded') === 'true');
    entry.toggle.addEventListener('click', () => {
      const expand = entry.panel.hidden;
      groups.forEach(item => setExpanded(item, item === entry && expand));
    });
  }

  // Shell page activation calls this callback to open the selected category and mark it
  // current without navigating or moving focus itself.
  return function reveal(button) {
    const activeGroup = groups.find(entry => entry.group.contains(button));
    if (!activeGroup) return;
    for (const entry of groups) {
      const isActive = entry === activeGroup;
      setExpanded(entry, isActive);
      if (isActive) entry.toggle.setAttribute('data-current', 'true');
      else entry.toggle.removeAttribute('data-current');
    }
  };
  
}

// A disclosure, not an ARIA menu: ordinary buttons keep native Tab/Enter/Space.
export function setupNavigationPicker(root) {
  const toggle = root?.querySelector('.nav-picker-toggle');
  const panel = root?.querySelector('.sidebar-nav');
  const label = root?.querySelector('.nav-picker-label');
  if (!toggle || !panel) return () => {};
  
  const doc = root.ownerDocument;

  // Escape, outside clicks, focus leaving the picker, and window blur all use this same
  // close path; Escape alone asks it to restore focus to the disclosure button.
  function close(restoreFocus = false) {
    panel.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    if (restoreFocus) toggle.focus();
  }
  
  close();
  
  toggle.addEventListener('click', () => {
    const open = panel.hidden;
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
  });
  
  root.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !panel.hidden) {
      event.preventDefault();
      close(true);
    }
  });
  
  doc?.addEventListener('pointerdown', event => {
    if (!root.contains(event.target)) close();
  });
  
  // Pointer events inside the workspace iframe do not bubble to this document.
  // Entering that frame blurs the shell window; dismiss without stealing focus.
  doc?.defaultView?.addEventListener('blur', () => close());
  
  root.addEventListener('focusout', event => {
    if (event.relatedTarget && !root.contains(event.relatedTarget)) close();
  });

  // Page-click handlers call this after selecting a route. It updates the compact picker
  // label and closes the disclosure, restoring focus only when focus came from its panel.
  return function select(button) {
    if (!button) return;
    const title = button.dataset.title || 'Timekeeper';
    if (label) label.textContent = title;
    toggle.setAttribute('aria-label', `Pages, current page: ${title}`);
    close(panel.contains(doc?.activeElement));
  };
}

const THEME_KEY = 'timekeeper-theme';
const FONT_SCALE_KEY = 'timekeeper-font-scale';
const THEMES = new Set(['forest', 'coastal', 'harvest', 'midnight', 'lavender', 'rose', 'slate']);
const FONT_SCALES = new Set([1, 1.15, 1.3, 1.5]);
const NON_TEXT_INPUT_TYPES = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);

// localStorage is optional browser persistence. Invalid or unavailable values fall back
// to the shipped forest palette so startup never depends on storage being writable.
function readSavedTheme() {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    return THEMES.has(saved) ? saved : 'forest';
  } catch (error) {
    return 'forest';
  }
}

// Convert the persisted string to a number, then accept only supported scale values so
// arbitrary CSS values cannot enter the live document.
function readSavedFontScale() {
  try {
    const saved = Number(window.localStorage.getItem(FONT_SCALE_KEY));
    return FONT_SCALES.has(saved) ? saved : 1;
  } catch (error) {
    return 1;
  }
}

const fontScaleStates = new WeakMap();

// Apply validated text scaling to either the shell document or the same-origin iframe.
// Existing inline declarations are remembered and restored; a MutationObserver reapplies
// the scale when workspace content is added after the initial pass.
function applyTextScaleToDocument(doc, scale) {
  if (!doc?.body || !doc.defaultView) return;

  let state = fontScaleStates.get(doc);
  if (!state) {
    state = { overrides: new Map(), observer: null, scheduled: false, scale: 1 };
    fontScaleStates.set(doc, state);
  }
  state.scale = scale;

  for (const [element, saved] of state.overrides) {
    if (saved.inlineFontSize) element.style.setProperty('font-size', saved.inlineFontSize, saved.inlineFontPriority);
    else element.style.removeProperty('font-size');
    if (saved.inlineLineHeight) element.style.setProperty('line-height', saved.inlineLineHeight, saved.inlineLineHeightPriority);
    else element.style.removeProperty('line-height');
  }
  state.overrides.clear();

  if (scale > 1) {
    // Direct body text needs its own override, not just the root and descendants.
    const elements = [doc.documentElement, doc.body, ...doc.body.querySelectorAll('*')];
    const baseStyles = elements.map(element => {
      const computed = doc.defaultView.getComputedStyle(element);
      return { element, fontSize: Number.parseFloat(computed.fontSize), lineHeight: computed.lineHeight };
    });

    for (const { element, fontSize, lineHeight } of baseStyles) {
      if (!Number.isFinite(fontSize)) continue;
      state.overrides.set(element, {
        inlineFontSize: element.style.getPropertyValue('font-size'),
        inlineFontPriority: element.style.getPropertyPriority('font-size'),
        inlineLineHeight: element.style.getPropertyValue('line-height'),
        inlineLineHeightPriority: element.style.getPropertyPriority('line-height')
      });
      element.style.setProperty('font-size', `${fontSize * scale}px`, 'important');
      const lineHeightPx = Number.parseFloat(lineHeight);
      if (Number.isFinite(lineHeightPx) && lineHeight !== 'normal') {
        element.style.setProperty('line-height', `${lineHeightPx * scale}px`, 'important');
      }
    }

    if (!state.observer) {
      state.observer = new doc.defaultView.MutationObserver(() => {
        if (state.scheduled || state.scale <= 1) return;
        state.scheduled = true;
        doc.defaultView.requestAnimationFrame(() => {
          state.scheduled = false;
          applyTextScaleToDocument(doc, state.scale);
        });
      });
      state.observer.observe(doc.body, { childList: true, subtree: true });
    }
  } else if (state.observer) {
    state.observer.disconnect();
    state.observer = null;
    state.scheduled = false;
  }
}

// Wire the shell after the DOM exists. Navigation clicks update history and the iframe;
// iframe loads report the reverse direction back to the shell. Theme and font settings
// travel through localStorage and a same-origin postMessage channel.
export function initializeShell() {
  const navigation = [...document.querySelectorAll('.nav-link[data-page]')];
  const revealNavigationGroup = setupNavigationGroups(document.querySelector('.sidebar-nav'));
  const selectNavigationPage = setupNavigationPicker(document.querySelector('.sidebar'));
  const mainIframe = document.querySelector('iframe[name="main-content"]');
  const title = document.getElementById('active-page-title');
  const dateLabel = document.getElementById('topbar-date');
  // Keep the less-prominent Settings links addressable without adding them to main navigation.
  const auxiliaryPages = new Map([
    ['html/admin-settings.html', 'Admin Settings'],
    ['html/basic-data.html', 'People Data']
  ]);
  const pages = new Set([...navigation.map(button => button.dataset.page), ...auxiliaryPages.keys()]);
  let baselineViewportHeight = 0;
  let currentShellPage = null;

  // Only text-entry controls are keyboard-open candidates; buttons, checkboxes, and
  // similar controls should not resize the mobile shell around a keyboard.
  function isKeyboardInput(target) {
    if (!target || target.disabled || target.readOnly) return false;
    const tagName = String(target.tagName || '').toUpperCase();
    if (tagName === 'TEXTAREA' || tagName === 'SELECT') return true;
    if (tagName !== 'INPUT') return false;
    return !NON_TEXT_INPUT_TYPES.has(String(target.type || 'text').toLowerCase());
  }

  // Compare layout and visual viewports to expose a CSS height variable and keyboard-open
  // class. Viewport events and iframe focus changes call this synchronization path.
  function syncKeyboardLayout() {
    const layoutHeight = window.innerHeight || document.documentElement.clientHeight;
    const visualHeight = window.visualViewport?.height || layoutHeight;
    const visibleHeight = Math.min(layoutHeight, visualHeight);
    document.documentElement.style.setProperty('--app-visible-height', `${Math.round(visibleHeight)}px`);

    let focusedControl = null;
    try {
      focusedControl = mainIframe?.contentDocument?.activeElement;
    } catch (error) {
      // The workspace pages are same-origin, but keep the shell usable if that ever changes.
    }
    const keyboardControlFocused = isKeyboardInput(focusedControl);
    if (!keyboardControlFocused) baselineViewportHeight = Math.max(layoutHeight, visualHeight);

    const resizeThreshold = Math.max(100, baselineViewportHeight * 0.15);
    const keyboardIsVisible = keyboardControlFocused && baselineViewportHeight - visibleHeight > resizeThreshold;
    document.body.classList.toggle('keyboard-open', keyboardIsVisible);
  }

  // Same-origin workspace forms can change mobile keyboard state without resizing the top
  // window, so the iframe document receives capture-phase focus listeners.
  function watchFrameFocus() {
    try {
      const frameDocument = mainIframe?.contentDocument;
      if (!frameDocument) return;

      const refreshLayout = () => window.requestAnimationFrame(syncKeyboardLayout);
      frameDocument.addEventListener('focusin', refreshLayout, true);
      frameDocument.addEventListener('focusout', () => window.setTimeout(refreshLayout, 0), true);
      syncKeyboardLayout();
    } catch (error) {
      console.warn('Unable to watch workspace form focus.', error);
    }
  }

  window.addEventListener('resize', syncKeyboardLayout);
  window.visualViewport?.addEventListener('resize', syncKeyboardLayout);
  window.visualViewport?.addEventListener('scroll', syncKeyboardLayout);
  syncKeyboardLayout();

  // Mark exactly one main-navigation button current and synchronize the visible title,
  // category disclosure, and compact picker label.
  function activate(button) {
    if (!button) return;
    navigation.forEach(item => {
      if (item === button) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    });
    if (title) title.textContent = button.dataset.title || 'Timekeeper';
    revealNavigationGroup(button);
    selectNavigationPage(button);
  }

  // Normalize an absolute or relative URL to one of the allow-listed workspace routes.
  // Malformed or unknown URLs return null and remain outside the shell page model.
  function pageForUrl(urlValue) {
    try {
      const url = new URL(urlValue, window.location.href);
      return [...pages].find(page => new URL(page, window.location.href).pathname === url.pathname) || null;
    } catch (error) {
      return null;
    }
  }

  // The hash is the shareable/bookmarkable shell route. Decode it defensively and accept
  // it only when it belongs to the same allow-list used for iframe navigation.
  function pageFromAddressBar() {
    try {
      const page = decodeURIComponent(window.location.hash.slice(1));
      return pages.has(page) ? page : null;
    } catch (error) {
      return null;
    }
  }

  // Write a route without reloading the shell. pushState records user navigation, while
  // replaceState repairs startup or iframe-created entries without adding a Back step.
  function setAddressBar(page, replace = false) {
    const hash = `#${page}`;
    if (window.location.hash === hash) return;
    const url = `${window.location.pathname}${window.location.search}${hash}`;
    const method = replace ? 'replaceState' : 'pushState';
    if (typeof window.history?.[method] === 'function') {
      window.history[method]({ timekeeperPage: page }, '', url);
    } else {
      window.location.hash = hash;
    }
  }

  // Central route-rendering path: update active navigation/title, then optionally replace
  // the iframe document. The flag prevents an iframe load from recursively replacing itself.
  function showPage(page, { updateFrame = true } = {}) {
    if (!pages.has(page)) return;
    const button = navigation.find(item => item.dataset.page === page);
    // Admin Settings and People Data remain out of the main menu but belong to Settings.
    const activeButton = button || navigation.find(item => item.dataset.page === 'html/settings.html');
    if (activeButton) activate(activeButton);
    if (!button && title) title.textContent = auxiliaryPages.get(page) || 'Timekeeper';
    if (currentShellPage !== page) currentShellPage = page;
    if (updateFrame && mainIframe && pageForUrl(mainIframe.contentWindow?.location?.href) !== page) {
      const targetUrl = new URL(page, window.location.href).href;
      const frameLocation = mainIframe.contentWindow?.location;
      // The shell owns route history; replace the iframe document to avoid duplicate Back steps.
      if (typeof frameLocation?.replace === 'function') frameLocation.replace(targetUrl);
      else mainIframe.src = page;
    }
  }

  // popstate and hashchange both enter here so Back, Forward, and direct hash edits converge
  // on the same validated route and iframe state.
  function restorePageFromAddressBar() {
    const page = pageFromAddressBar() || 'html/home.html';
    if (pageFromAddressBar()) showPage(page);
    else {
      setAddressBar(page, true);
      showPage(page);
    }
  }

  // Read a page selected by an in-frame link, activate matching shell controls, and replace
  // the shell hash because the iframe already performed the document navigation.
  function recordLoadedFramePage() {
    const loadedPage = pageForUrl(mainIframe?.contentWindow?.location?.href || mainIframe?.src);
    if (!loadedPage) return;
    showPage(loadedPage, { updateFrame: false });
    // The iframe already created a history entry; replace its shell URL instead of adding a duplicate.
    setAddressBar(loadedPage, true);
  }

  // Apply an allow-listed theme to both document roots. The iframe write is best-effort so
  // a future cross-origin workspace cannot break shell startup.
  function applyTheme(theme) {
    const safeTheme = THEMES.has(theme) ? theme : 'forest';
    document.documentElement.dataset.theme = safeTheme;
    try {
      const frameRoot = mainIframe?.contentDocument?.documentElement;
      if (frameRoot) frameRoot.dataset.theme = safeTheme;
    } catch (error) {
      console.warn('Unable to apply the selected theme to the workspace page.', error);
    }
    return safeTheme;
  }

  // Validate once, then scale the shell and same-origin workspace independently. Returning
  // the safe value makes this helper useful to callers while warnings preserve resilience.
  function applyFontScale(scale) {
    const safeScale = FONT_SCALES.has(Number(scale)) ? Number(scale) : 1;
    applyTextScaleToDocument(document, safeScale);
    try {
      const frameDocument = mainIframe?.contentDocument;
      if (frameDocument) applyTextScaleToDocument(frameDocument, safeScale);
    } catch (error) {
      console.warn('Unable to apply the selected text size to the workspace page.', error);
    }
    return safeScale;
  }

  // Send persisted settings only to this same-origin workspace frame. The frame requests
  // this after its settings UI initializes and receives updates after changes.
  function sendSettingsToFrame() {
    if (!mainIframe?.contentWindow) return;
    mainIframe.contentWindow.postMessage({
      type: 'timekeeper-settings-state',
      theme: readSavedTheme(),
      fontScale: readSavedFontScale()
    }, window.location.origin);
  }

  // Startup, iframe load, storage events, and settings messages all use this replay path.
  function applySavedSettings() {
    applyTheme(readSavedTheme());
    applyFontScale(readSavedFontScale());
  }

  // Button handlers let the shell own route history rather than relying on iframe targets.
  // Each click validates the route before recording and rendering it.
  navigation.forEach(button => {
    button.addEventListener('click', () => {
      const page = button.dataset.page;
      if (!pages.has(page)) return;
      setAddressBar(page);
      showPage(page);
    });
  });

  window.addEventListener('popstate', restorePageFromAddressBar);
  window.addEventListener('hashchange', restorePageFromAddressBar);
  const initialPage = pageFromAddressBar() || pageForUrl(mainIframe?.contentWindow?.location?.href || mainIframe?.src)
    || navigation.find(button => button.getAttribute('aria-current') === 'page')?.dataset.page
    || 'html/home.html';
  if (pageFromAddressBar()) showPage(initialPage);
  else {
    setAddressBar(initialPage, true);
    showPage(initialPage);
  }

  if (mainIframe) {
    mainIframe.addEventListener('load', () => {
      watchFrameFocus();
      try {
        recordLoadedFramePage();
      } catch (error) {
        console.warn('Unable to identify the active workspace page.', error);
      }
      applySavedSettings();
      sendSettingsToFrame();
    });
  }

  // The message boundary is origin- and source-checked: only this shell's iframe may
  // request or update settings. Valid updates are persisted, then echoed to both documents.
  window.addEventListener('message', event => {
    if (event.origin !== window.location.origin || event.source !== mainIframe?.contentWindow) return;
    if (event.data?.type === 'timekeeper-settings-request') {
      sendSettingsToFrame();
      return;
    }
    if (event.data?.type !== 'timekeeper-settings-update') return;

    if (THEMES.has(event.data.theme)) {
      try {
        window.localStorage.setItem(THEME_KEY, event.data.theme);
      } catch (error) {
        console.warn('Unable to save the selected theme in this browser.', error);
      }
    }
    if (FONT_SCALES.has(Number(event.data.fontScale))) {
      try {
        window.localStorage.setItem(FONT_SCALE_KEY, String(Number(event.data.fontScale)));
      } catch (error) {
        console.warn('Unable to save the selected text size in this browser.', error);
      }
    }

    applySavedSettings();
    sendSettingsToFrame();
  });

  window.addEventListener('storage', event => {
    if (event.key === THEME_KEY || event.key === FONT_SCALE_KEY || event.key === null) {
      applySavedSettings();
      sendSettingsToFrame();
    }
  });

  applySavedSettings();

  if (dateLabel) {
    dateLabel.textContent = new Intl.DateTimeFormat(undefined, {
      weekday: 'short', month: 'short', day: 'numeric'
    }).format(new Date());
  }
}

// Support normal browser loading and direct module evaluation in tests/build tooling.
// Waiting for DOMContentLoaded ensures initializeShell can query the complete markup.
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeShell, { once: true });
  } else {
    initializeShell();
  }
}
