// The native navigation guard covers the frame's own location. CSP covers
// subresources, including paths relative to the embedding document.
const policy = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data:",
  "font-src data:",
  "connect-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

// Runs in an opaque origin. No parent data or URLs are interpolated here.
const bootstrap = `
(() => {
  // Peer connections are outside connect-src.
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"]) {
    Object.defineProperty(window, name, { value: undefined, configurable: false, writable: false });
  }
  const root = document.documentElement;
  let previous;
  function measure() {
    const body = document.body;
    if (!body) return;
    const height = Math.ceil(Math.max(
      root.getBoundingClientRect().height,
      body.getBoundingClientRect().top + scrollY + body.scrollHeight +
        (parseFloat(getComputedStyle(body).marginBottom) || 0)
    ));
    if (height === previous) return;
    previous = height;
    parent.postMessage({ type: "dream:height", height }, "*");
  }
  addEventListener("message", ({ source, data }) => {
    if (source !== parent || data?.type !== "dream:theme" ||
        (data.theme !== "dark" && data.theme !== "light")) return;
    root.dataset.theme = data.theme;
    root.style.colorScheme = data.theme;
    measure();
  });
  addEventListener("DOMContentLoaded", () => {
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    if (document.body) observer.observe(document.body);
    addEventListener("pagehide", () => observer.disconnect(), { once: true });
    measure();
  }, { once: true });
})();
`;

export function htmlRenderDocument(html: string) {
  return `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta http-equiv="x-dns-prefetch-control" content="off">
<meta name="referrer" content="no-referrer">
<style>:root{overflow:auto} :where(body){display:flow-root;font-family:system-ui,sans-serif}</style>
<script>${bootstrap}</script>${html}`;
}
