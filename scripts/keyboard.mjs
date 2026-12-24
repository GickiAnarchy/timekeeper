/* Keyboard/focus infrastructure is shared by pages loaded in the workspace.
   Weak collections keep per-document/dialog state without preventing removed
   DOM objects from being garbage-collected. */
const registeredDocuments = new WeakSet();
const FOCUSABLE_TAGS = new Set([
  'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'IFRAME', 'OBJECT', 'EMBED', 'SUMMARY', 'AUDIO', 'VIDEO'
]);
const NON_TEXT_INPUT_TYPES = new Set([
  'button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'
]);
const constrainedDialogs = new WeakMap();
const watchedDialogs = new WeakSet();
const DIALOG_VIEWPORT_PROPERTIES = [
  'position', 'inset-block-start', 'inset-block-end', 'max-height', 'margin-block'
];
const VIEWPORT_GUTTER = 8;

/* Attribute helper tolerant of lightweight DOM test doubles. It supports both
   real Element.hasAttribute and objects exposing only getAttribute. */
function hasAttribute(target, name) {
  if (typeof target?.hasAttribute === 'function') return target.hasAttribute(name);
  return typeof target?.getAttribute === 'function' && target.getAttribute(name) != null;
}

/* Decide whether a target can receive meaningful keyboard focus. This predicate
   is used by focus listeners to ignore disabled/hidden controls while retaining
   links, native controls, editable content, and explicit tabindex elements. */
export function isFocusableElement(target) {
  if (!target || target.disabled || target.hidden || target.inert || target.isConnected === false) return false;
  const tagName = String(target.tagName || '').toUpperCase();
  if (tagName === 'INPUT' && String(target.type || 'text').toLowerCase() === 'hidden') return false;
  if (tagName === 'A' || tagName === 'AREA') return hasAttribute(target, 'href') || hasAttribute(target, 'tabindex');
  if (FOCUSABLE_TAGS.has(tagName)) return true;
  if (target.isContentEditable || String(target.contentEditable || '').toLowerCase() === 'true') return true;
  return hasAttribute(target, 'tabindex') || Number(target.tabIndex) >= 0;
}

/* Identify controls whose focus is expected to summon an on-screen keyboard.
   This deliberately excludes buttons and other non-text input types so viewport
   resizing is attributed to text entry rather than ordinary focus movement. */
function isKeyboardInput(target) {
  if (!target || target.disabled || target.readOnly) return false;
  const tagName = String(target.tagName || '').toUpperCase();
  if (tagName === 'TEXTAREA' || tagName === 'SELECT') return true;
  if (tagName !== 'INPUT') return false;
  return !NON_TEXT_INPUT_TYPES.has(String(target.type || 'text').toLowerCase());
}

/* Walk from a focused target to its nearest open dialog. A closed dialog is not
   constrained because it should not participate in the visible viewport. */
function findOpenDialog(target) {
  for (let element = target; element; element = element.parentElement) {
    if (String(element.tagName || '').toUpperCase() === 'DIALOG') {
      return element.open ? element : null;
    }
  }
  return null;
}

/* Restore every inline viewport property saved before temporary keyboard
   constraints were applied, then discard the saved snapshot for this dialog. */
function resetDialogViewport(dialog) {
  if (!dialog?.style) return;
  const original = constrainedDialogs.get(dialog);
  if (!original) return;
  for (const [property, saved] of original) {
    if (saved.value) dialog.style.setProperty(property, saved.value, saved.priority);
    else dialog.style.removeProperty(property);
  }
  constrainedDialogs.delete(dialog);
}

/* Temporarily fit an open dialog between the visual viewport's top and bottom.
   The first call snapshots existing inline styles; later calls update geometry.
   A close listener removes the temporary styles when the dialog closes. */
function constrainDialogToViewport(dialog, layoutHeight, visibleTop, visibleBottom) {
  if (!dialog?.style) return;
  let original = constrainedDialogs.get(dialog);
  if (!original) {
    original = new Map(DIALOG_VIEWPORT_PROPERTIES.map(property => [property, {
      value: dialog.style.getPropertyValue(property),
      priority: dialog.style.getPropertyPriority(property)
    }]));
    constrainedDialogs.set(dialog, original);
  }
  const availableHeight = Math.max(1, visibleBottom - visibleTop - VIEWPORT_GUTTER * 2);
  const bottomInset = Math.max(VIEWPORT_GUTTER, layoutHeight - visibleBottom + VIEWPORT_GUTTER);
  dialog.style.setProperty('position', 'fixed');
  dialog.style.setProperty('inset-block-start', `${visibleTop + VIEWPORT_GUTTER}px`);
  dialog.style.setProperty('inset-block-end', `${bottomInset}px`);
  dialog.style.setProperty('max-height', `${availableHeight}px`);
  dialog.style.setProperty('margin-block', 'auto');
  if (!watchedDialogs.has(dialog) && typeof dialog.addEventListener === 'function') {
    watchedDialogs.add(dialog);
    dialog.addEventListener('close', () => {
      if (!dialog.open) resetDialogViewport(dialog);
    });
  }
}

/* Install one set of focus/viewport listeners for a document. Focus changes
   trigger reveal and dialog sizing; resize, visualViewport, and virtual-keyboard
   events repeat those calculations after mobile browser chrome settles. */
export function enableAutoScrollOnFocus(doc = globalThis.document) {
  if (!doc || typeof doc.addEventListener !== 'function' || registeredDocuments.has(doc)) return;
  registeredDocuments.add(doc);
  const view = doc.defaultView;
  let focusedControl = null;
  let constrainedDialog = null;

  /* Normalize layout and visual viewport measurements, including mobile browser
     offsets and the Virtual Keyboard API when available. Returning bounded
     edges lets the caller compare element rectangles without browser-specific
     branches. */
  function viewportMetrics() {
    const documentHeight = Number(doc.documentElement?.clientHeight);
    const windowHeight = Number(view?.innerHeight);
    const layoutHeight = [windowHeight, documentHeight].find(value => Number.isFinite(value) && value > 0) || 0;
    const documentWidth = Number(doc.documentElement?.clientWidth);
    const windowWidth = Number(view?.innerWidth);
    const layoutWidth = [windowWidth, documentWidth].find(value => Number.isFinite(value) && value > 0) || 0;
    const reportedHeight = Number(view?.visualViewport?.height);
    const visibleHeight = Number.isFinite(reportedHeight) && reportedHeight > 0
      ? Math.min(layoutHeight || reportedHeight, reportedHeight)
      : layoutHeight;
    const reportedWidth = Number(view?.visualViewport?.width);
    const visibleWidth = Number.isFinite(reportedWidth) && reportedWidth > 0
      ? Math.min(layoutWidth || reportedWidth, reportedWidth)
      : layoutWidth;
    const reportedTop = Number(view?.visualViewport?.offsetTop);
    const visibleTop = Math.max(0, Math.min(layoutHeight, Number.isFinite(reportedTop) ? reportedTop : 0));
    const reportedLeft = Number(view?.visualViewport?.offsetLeft);
    const visibleLeft = Math.max(0, Math.min(layoutWidth, Number.isFinite(reportedLeft) ? reportedLeft : 0));
    const visibleBottom = Math.max(visibleTop, Math.min(layoutHeight || visibleTop + visibleHeight, visibleTop + visibleHeight));
    const visibleRight = Math.max(visibleLeft, Math.min(layoutWidth || visibleLeft + visibleWidth, visibleLeft + visibleWidth));
    const overlayKeyboardHeight = Number(view?.navigator?.virtualKeyboard?.boundingRect?.height) || 0;
    return { layoutHeight, layoutWidth, visibleHeight, visibleWidth, visibleTop, visibleBottom, visibleLeft, visibleRight, overlayKeyboardHeight };
  }

  let baselineViewportHeight = (() => {
    const metrics = viewportMetrics();
    return Math.max(metrics.layoutHeight, metrics.visibleHeight);
  })();

  /* Scroll the focused control into the currently visible rectangle only when
     it is actually outside that rectangle. This avoids disruptive scrolling for
     already-visible fields and works for both axes where metrics are available. */
  function revealIfNeeded(target = focusedControl) {
    if (!isFocusableElement(target) || doc.activeElement !== target) return;
    const metrics = viewportMetrics();
    if (!Number.isFinite(metrics.visibleTop) || !Number.isFinite(metrics.visibleBottom) || metrics.visibleBottom <= metrics.visibleTop) return;
    const rect = target.getBoundingClientRect();
    const outsideVerticalArea = rect.top < metrics.visibleTop || rect.bottom > metrics.visibleBottom;
    const hasHorizontalViewport = metrics.visibleRight > metrics.visibleLeft &&
      Number.isFinite(rect.left) && Number.isFinite(rect.right);
    const outsideHorizontalArea = hasHorizontalViewport &&
      (rect.left < metrics.visibleLeft || rect.right > metrics.visibleRight);
    const outsideVisibleArea = outsideVerticalArea || outsideHorizontalArea;
    if (outsideVisibleArea) {
      target.scrollIntoView?.({ behavior: 'auto', block: 'nearest', inline: 'nearest' });
    }
  }

  /* Detect a keyboard-induced viewport reduction and constrain the focused
     control's open dialog accordingly. Baseline height is refreshed when focus
     is not in a text input, so ordinary resizes do not look like keyboards. */
  function syncDialogViewport(target = focusedControl) {
    const metrics = viewportMetrics();
    const keyboardControlFocused = Boolean(target && isKeyboardInput(target) && doc.activeElement === target);
    if (!keyboardControlFocused) {
      baselineViewportHeight = Math.max(metrics.layoutHeight, metrics.visibleHeight);
    }
    const resizeThreshold = Math.max(100, baselineViewportHeight * 0.15);
    const keyboardIsVisible = keyboardControlFocused && (
      baselineViewportHeight - metrics.visibleHeight > resizeThreshold
      || metrics.overlayKeyboardHeight > resizeThreshold
    );
    const dialog = keyboardIsVisible ? findOpenDialog(target) : null;
    if (constrainedDialog && constrainedDialog !== dialog) {
      resetDialogViewport(constrainedDialog);
      constrainedDialog = null;
    }
    if (dialog && metrics.layoutHeight > 0 && metrics.visibleBottom > metrics.visibleTop) {
      constrainDialogToViewport(dialog, metrics.layoutHeight, metrics.visibleTop, metrics.visibleBottom);
      constrainedDialog = dialog;
    }
  }

  /* Defer the visibility check to the next animation frame when possible. The
     delay allows focus styles and mobile viewport geometry to be applied first. */
  function scheduleReveal(target = focusedControl) {
    if (!target) return;
    const requestFrame = view?.requestAnimationFrame?.bind(view) || (callback => setTimeout(callback, 0));
    requestFrame(() => revealIfNeeded(target));
  }

  /* Common handler for all viewport signals: first recompute dialog bounds,
     then schedule a focused-control visibility check. */
  function handleViewportChange() {
    syncDialogViewport();
    scheduleReveal();
  }

  /* Capture focus entering any descendant so dynamically created controls are
     covered. Text controls receive several delayed checks because virtual
     keyboards often resize the viewport after focusin dispatches. */
  doc.addEventListener('focusin', event => {
    if (!isFocusableElement(event.target)) return;
    focusedControl = event.target;
    syncDialogViewport(focusedControl);
    scheduleReveal(focusedControl);
    // The keyboard and its viewport resize can arrive after the initial focus event.
    if (isKeyboardInput(focusedControl)) {
      const setDelay = view?.setTimeout?.bind(view) || setTimeout;
      for (const delay of [150, 350, 700]) {
        setDelay(() => scheduleReveal(focusedControl), delay);
      }
    }
  }, true);

  /* Re-evaluate after focus leaves: the next active element is available only
     after the browser completes the focus transition. */
  doc.addEventListener('focusout', () => {
    const requestFrame = view?.requestAnimationFrame?.bind(view) || (callback => setTimeout(callback, 0));
    requestFrame(() => {
      focusedControl = isFocusableElement(doc.activeElement) ? doc.activeElement : null;
      syncDialogViewport(focusedControl);
    });
  }, true);

  view?.addEventListener('resize', handleViewportChange);
  view?.visualViewport?.addEventListener('resize', handleViewportChange);
  view?.visualViewport?.addEventListener('scroll', handleViewportChange);
  view?.navigator?.virtualKeyboard?.addEventListener?.('geometrychange', handleViewportChange);
}

// This module is also loaded directly by every page in the workspace iframe.
enableAutoScrollOnFocus();
