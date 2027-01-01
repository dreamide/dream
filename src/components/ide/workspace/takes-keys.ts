/** Whether a key pressed on `target` is for a field or an open dialog. */
export const takesKeys = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.matches("input, textarea, select") ||
    target.closest('[role="dialog"], [role="alertdialog"]') !== null);
