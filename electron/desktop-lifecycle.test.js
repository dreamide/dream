import { EventEmitter } from "node:events";
import { expect, test, vi } from "vitest";
import { createDesktopLifecycle } from "./desktop-lifecycle.js";

function setup(mode = "detached") {
  const app = Object.assign(new EventEmitter(), { quit: vi.fn() });
  const window = Object.assign(new EventEmitter(), {
    close: vi.fn(),
    isDestroyed: () => false,
  });
  const confirmEditorDrafts = vi.fn(async () => true);
  const cleanup = Promise.withResolvers();
  const launch = { quit: vi.fn(() => cleanup.promise) };
  const trayMode = {
    markQuitting: vi.fn(),
    handleClose: vi.fn((event) => event.preventDefault()),
  };
  const lifecycle = createDesktopLifecycle({
    app,
    confirmEditorDrafts,
    currentHostMode: () => mode,
    trayMode,
    stopUpdates: vi.fn(),
    launch,
  });
  lifecycle.watchWindow(window);
  function request(target, event) {
    const request = {
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    target.emit(event, request);
    return request.defaultPrevented;
  }
  return {
    lifecycle,
    app,
    window,
    launch,
    cleanup,
    confirmEditorDrafts,
    close: () => request(window, "close"),
    quit: () => request(app, "before-quit"),
  };
}

test("quit can be cancelled and retries wait for cleanup once", async () => {
  const { app, quit, cleanup, launch, confirmEditorDrafts, close } = setup();
  confirmEditorDrafts.mockResolvedValueOnce(false);
  expect(quit()).toBe(true);
  await Promise.resolve();
  expect(launch.quit).not.toHaveBeenCalled();
  expect(quit()).toBe(true);
  expect(quit()).toBe(true);
  await vi.waitFor(() => expect(launch.quit).toHaveBeenCalledOnce());
  expect(app.quit).not.toHaveBeenCalled();
  cleanup.resolve();
  await vi.waitFor(() => expect(app.quit).toHaveBeenCalledOnce());
  expect(quit()).toBe(false);
  expect(close()).toBe(false);
  expect(confirmEditorDrafts).toHaveBeenCalledTimes(2);
});

test("tray close skips confirmation, approved window close does not prompt twice", async () => {
  const tray = setup("in-process");
  expect(tray.close()).toBe(true);
  expect(tray.confirmEditorDrafts).not.toHaveBeenCalled();
  const desktop = setup();
  expect(desktop.close()).toBe(true);
  await Promise.resolve();
  expect(desktop.window.close).toHaveBeenCalledOnce();
  expect(desktop.close()).toBe(false);
  expect(desktop.confirmEditorDrafts).toHaveBeenCalledOnce();
});

test("an update installs only after drafts are settled and teardown ends", async () => {
  const { app, lifecycle, quit, confirmEditorDrafts, launch, cleanup } =
    setup();
  const install = vi.fn(async () => {});
  confirmEditorDrafts.mockResolvedValueOnce(false);
  const declined = lifecycle.quitForUpdate(install);
  quit();
  expect(await declined).toBe(false);
  expect(launch.quit).not.toHaveBeenCalled();

  const approved = lifecycle.quitForUpdate(install);
  expect(await lifecycle.quitForUpdate(install)).toBe(false);
  quit();
  expect(await approved).toBe(true);
  await vi.waitFor(() => expect(launch.quit).toHaveBeenCalledOnce());
  expect(install).not.toHaveBeenCalled();
  app.quit.mockClear();
  cleanup.resolve();
  await vi.waitFor(() => expect(app.quit).toHaveBeenCalledOnce());
  expect(install).toHaveBeenCalledOnce();
  expect(quit()).toBe(false);
});

test("an update still installs when teardown fails", async () => {
  const { app, lifecycle, quit, cleanup } = setup();
  vi.spyOn(console, "error").mockImplementationOnce(() => {});
  const install = vi.fn(async () => {});
  void lifecycle.quitForUpdate(install);
  quit();
  app.quit.mockClear();
  cleanup.reject(new Error("disk full"));
  await vi.waitFor(() => expect(app.quit).toHaveBeenCalledOnce());
  expect(install).toHaveBeenCalledOnce();
});

test("cancelling a restart forgets the change and relaunch waits for teardown", async () => {
  const { app, lifecycle, quit, confirmEditorDrafts, launch, cleanup } =
    setup();
  app.relaunch = vi.fn();
  const choice = { kind: "external", origin: "https://host.example" };
  confirmEditorDrafts.mockResolvedValueOnce(false);
  lifecycle.restart(choice);
  quit();
  await Promise.resolve();
  expect(launch.quit).not.toHaveBeenCalled();
  lifecycle.restart(choice);
  quit();
  await vi.waitFor(() => expect(launch.quit).toHaveBeenCalledWith(choice));
  expect(app.relaunch).not.toHaveBeenCalled();
  cleanup.resolve();
  await vi.waitFor(() => expect(app.relaunch).toHaveBeenCalledOnce());
});
