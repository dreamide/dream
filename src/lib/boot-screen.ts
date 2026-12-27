/**
 * The static boot screen (index.html) covers the page until the first
 * IDE is ready. The renderer removes it from outside the React root.
 */
export const dismissBootScreen = () => {
  document.querySelector(".boot-loading")?.remove();
};
