// Keep the store, provider polling and translations in the IDE's React tree.
// The new window only supplies a document for the Usage portal.
export function openUsageWindow(dialog: HTMLElement) {
  // Leave room for the scrollbar so it can't push a column onto a new row.
  const width = Math.min(dialog.offsetWidth + 12, screen.availWidth);
  const height = Math.min(
    Math.max(240, dialog.offsetHeight),
    screen.availHeight,
  );
  const popup = window.open(
    "about:blank",
    "dream-usage",
    `popup,width=${width},height=${height}`,
  );
  if (!popup) return null;

  const target = popup.document;
  for (const style of document.head.querySelectorAll(
    'style, link[rel="stylesheet"]',
  )) {
    target.head.append(style.cloneNode(true));
  }

  const root = document.documentElement;
  const attributes = ["class", "lang", "data-base-color", "data-accent-color"];
  const syncTheme = () => {
    for (const name of attributes) {
      const value = root.getAttribute(name);
      if (value === null) target.documentElement.removeAttribute(name);
      else target.documentElement.setAttribute(name, value);
    }
    target.documentElement.style.colorScheme = root.style.colorScheme;
  };
  syncTheme();
  const observer = new MutationObserver(syncTheme);
  observer.observe(root, { attributeFilter: [...attributes, "style"] });
  popup.addEventListener("pagehide", () => observer.disconnect(), {
    once: true,
  });
  return popup;
}
