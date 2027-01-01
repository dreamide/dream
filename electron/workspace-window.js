import { HOST_VIEW_EVENTS } from "@dream/desktop-shared/desktop-channels.js";
import { BaseWindow, WebContentsView } from "electron";

// Keep the most recent workspaces mounted, with only one allowed to use
// desktop IPC. A detached view has neither a writer nor a valid edge token.
const MAX_INACTIVE = 2;

function closeView(view) {
  if (!view.webContents.isDestroyed()) view.webContents.close();
}

export class WorkspaceWindow extends BaseWindow {
  #current;
  #shown;
  #inactive = new Map();
  #timeout;
  #preferences;
  #configure;

  constructor({ webPreferences, ...options }, configure) {
    super(options);
    this.#preferences = webPreferences;
    this.#configure = configure;
    this.on("resize", () => this.#resize());
    this.on("closed", () => {
      clearTimeout(this.#timeout);
      for (const view of new Set([
        this.#current,
        this.#shown,
        ...this.#inactive.values(),
      ])) {
        if (view) closeView(view);
      }
      this.#inactive.clear();
    });
  }

  get webContents() {
    return this.#current?.webContents;
  }

  #resize() {
    const { width, height } = this.getContentBounds();
    const bounds = { x: 0, y: 0, width, height };
    this.#current?.setBounds(bounds);
    if (this.#shown !== this.#current) this.#shown?.setBounds(bounds);
  }

  suspend(workspace) {
    const view = this.#current;
    if (!view || view.webContents.isDestroyed()) return;
    view.webContents.emit("workspace-suspended");
    view.webContents.send(HOST_VIEW_EVENTS.suspend);
    view.webContents.setAudioMuted(true);
    if (workspace.host.mode === "detached") {
      view.origin = workspace.externalOrigin;
      view.layout = workspace.workspaceDatabasePath;
      this.#inactive.set(view.layout, view);
    }
  }

  forget(origin) {
    for (const [key, view] of this.#inactive) {
      if (view.origin !== origin) continue;
      this.#inactive.delete(key);
      if (view !== this.#shown) closeView(view);
    }
  }

  activate(workspace, url) {
    clearTimeout(this.#timeout);
    // Aliases of a verified Host share a layout. Never revive a stale copy
    // after opening the same layout through another address.
    const layout = workspace?.workspaceDatabasePath;
    const origin = workspace?.externalOrigin;
    const cached = this.#inactive.get(layout);
    this.#inactive.delete(layout);
    if (
      cached &&
      cached.origin === origin &&
      workspace.host.mode === "detached" &&
      !cached.webContents.isDestroyed() &&
      !cached.webContents.isCrashed()
    ) {
      this.#current = cached;
      cached.webContents.setAudioMuted(false);
      cached.webContents.send(HOST_VIEW_EVENTS.resume);
    } else {
      if (cached && cached !== this.#shown) closeView(cached);
      const view = new WebContentsView({ webPreferences: this.#preferences });
      this.#current = view;
      this.#configure(view.webContents);
      // A development reload while inactive has no preload credential.
      // Drop that document instead of resuming it later.
      view.webContents.on("did-start-navigation", (event) => {
        if (!event.isMainFrame || event.isSameDocument) return;
        if (this.#inactive.get(view.layout) !== view) return;
        this.#inactive.delete(view.layout);
        if (view !== this.#shown) closeView(view);
      });
      if (!this.#shown)
        view.webContents.once("dom-ready", () => {
          if (!this.isDestroyed()) this.show();
        });
      view.webContents.loadURL(url).catch((error) => {
        console.error("Failed to load renderer:", error);
        if (this.#current === view && !this.isDestroyed()) {
          this.reveal();
          this.show();
        }
      });
    }
    // Lay out the incoming view at the actual window size, behind the old one.
    if (this.#current !== this.#shown) {
      this.contentView.addChildView(this.#current, 0);
      this.#resize();
    }
    // Leave the outgoing UI in place until React has the new workspace.
    // A renderer error must still be visible and reloadable.
    if (this.#shown) this.#timeout = setTimeout(() => this.reveal(), 15000);
    else this.reveal();
  }

  reveal() {
    clearTimeout(this.#timeout);
    const previous = this.#shown;
    const view = this.#current;
    if (previous === view) return;
    this.#shown = view;
    if (previous) {
      this.contentView.removeChildView(previous);
      if (this.#inactive.get(previous.layout) !== previous) closeView(previous);
    }
    if (this.isFocused()) view.webContents.focus();
    while (this.#inactive.size > MAX_INACTIVE) {
      const oldest = this.#inactive.keys().next().value;
      closeView(this.#inactive.get(oldest));
      this.#inactive.delete(oldest);
    }
  }
}
