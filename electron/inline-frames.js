// A sandboxed srcdoc can still navigate itself. Keep the renderer's
// subframes local, including redirects through links and meta refresh.
// The Browser panel's guests have separate webContents and a partition.
const protectedContents = new Set();
const configured = new WeakSet();
export function secureInlineFrames(contents) {
  contents.on("will-frame-navigate", (event) => {
    if (
      (!event.isMainFrame && event.url !== "about:srcdoc") ||
      (event.initiator && event.initiator !== contents.mainFrame)
    )
      event.preventDefault();
  });
  const id = contents.id;
  protectedContents.add(id);
  contents.once("destroyed", () => protectedContents.delete(id));
  // Electron allows only one request listener per session.
  if (configured.has(contents.session)) return;
  configured.add(contents.session);
  contents.session.webRequest.onBeforeRequest((details, respond) => {
    if (!protectedContents.has(details.webContentsId)) return respond({});
    if (details.resourceType === "subFrame")
      return respond({ cancel: details.url !== "about:srcdoc" });
    respond({
      cancel:
        Boolean(details.frame?.parent) && !details.url.startsWith("data:"),
    });
  });
}
