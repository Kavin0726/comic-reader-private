function isPointerOutsideDialog(event: PointerEvent, dialog: HTMLDialogElement): boolean {
  const rect = dialog.getBoundingClientRect();
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}

function attachClosedByFallback(dialog: HTMLDialogElement): void {
  let pressedOutside = false;
  dialog.addEventListener('pointerdown', (event) => {
    pressedOutside = isPointerOutsideDialog(event, dialog);
  });
  dialog.addEventListener('pointerup', (event) => {
    if (pressedOutside && isPointerOutsideDialog(event, dialog)) {
      dialog.close();
    }
    pressedOutside = false;
  });
}

/**
 * Conditionally loads modern HTML progressive-enhancement polyfills only when native APIs are absent.
 */
export function initProgressiveEnhancements(): void {
  if (typeof window === 'undefined') {
    return;
  }

  if (!('commandForElement' in HTMLButtonElement.prototype)) {
    void import('invokers-polyfill');
  }

  if (!Object.hasOwn(HTMLElement.prototype, 'popover')) {
    void import('@oddbird/popover-polyfill');
  }

  if (!('closedBy' in HTMLDialogElement.prototype)) {
    for (const dialog of document.querySelectorAll<HTMLDialogElement>('dialog[closedby="any"]')) {
      attachClosedByFallback(dialog);
    }
  }
}
