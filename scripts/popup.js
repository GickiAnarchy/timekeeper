

// Show a native modal confirmation and resolve true only for the confirm button. The dialog
// is removed after close, and the element that launched it regains focus for keyboard users.
export function confirmDialog(message = 'Are you sure?', confirmText = 'Yes', cancelText = 'Cancel') {
  const returnFocus = document.activeElement;
  const dialog = document.createElement('dialog');
  dialog.className = 'confirm-dialog';
  const text = document.createElement('p');
  text.textContent = message;
  const form = document.createElement('form');
  form.method = 'dialog';
  const cancel = document.createElement('button');
  cancel.type = 'submit';
  cancel.value = 'cancel';
  cancel.textContent = cancelText;
  const confirm = document.createElement('button');
  confirm.type = 'submit';
  confirm.value = 'confirm';
  confirm.textContent = confirmText;
  form.append(cancel, confirm);
  dialog.append(text, form);
  // The dialog/form close protocol supplies returnValue; callers await this Promise before
  // destructive work, while the once listener prevents duplicate resolution.
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      const accepted = dialog.returnValue === 'confirm';
      dialog.remove();
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
      resolve(accepted);
    }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
    cancel.focus();
  });
}


