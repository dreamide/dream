// A sandboxed srcdoc can still navigate itself. Keep the renderer's
// subframes local, including redirects through links and meta refresh.
// The Browser panel's guests have separate webContents and a partition.
export function secureInlineFrames(contents) {
  contents.on("will-frame-navigate", (event) => {
    if (
      (!event.isMainFrame && event.url !== "about:srcdoc") ||
      (event.initiator && event.initiator !== contents.mainFrame)
    )
      event.preventDefault();
  });
  const id = contents.id;
  contents.session.webRequest.onBeforeRequest((details, respond) => {
    if (details.webContentsId !== id) return respond({});
    if (details.resourceType === "subFrame")
      return respond({ cancel: details.url !== "about:srcdoc" });
    respond({
      cancel:
        Boolean(details.frame?.parent) && !details.url.startsWith("data:"),
    });
  });
}
