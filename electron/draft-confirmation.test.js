import { EventEmitter } from "node:events";
import { afterEach, expect, test, vi } from "vitest";
import { createDraftConfirmation } from "./draft-confirmation.js";

afterEach(() => vi.useRealTimers());
function setup(discard = false) {
  vi.useFakeTimers();
  const win = Object.assign(new EventEmitter(), {
    webContents: new EventEmitter(),
  });
  const onTimeout = vi.fn(async () => discard);
  const broker = createDraftConfirmation({ send: vi.fn(), onTimeout });
  const check = () => broker.confirm(win);
  const clean = () => {
    expect(win.webContents.listenerCount("did-start-navigation")).toBe(0);
    expect(win.listenerCount("closed")).toBe(0);
    expect(win.webContents.listenerCount("render-process-gone")).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  };
  return { answer: broker.answer, check, clean, onTimeout, win };
}
test("timeout cancels unless the user explicitly discards, stale answers are ignored", async () => {
  for (const discard of [true, false]) {
    const { answer, check, clean } = setup(discard);
    const first = check();
    await vi.advanceTimersByTimeAsync(2000);
    expect(await first).toBe(discard);
    clean();
    const retry = check();
    answer(1, true);
    answer(2, false);
    expect(await retry).toBe(false);
    clean();
  }
});
test("a slow acknowledgment protects the editor while a user decides", async () => {
  const { answer, check, clean, onTimeout } = setup();
  const first = check();
  await vi.advanceTimersByTimeAsync(650);
  answer(1, "pending");
  await vi.advanceTimersByTimeAsync(10000);
  expect(onTimeout).not.toHaveBeenCalled();
  expect(await check()).toBe(false);
  answer(1, false);
  expect(await first).toBe(false);
  clean();
});
test("a crashed renderer releases a pending close", async () => {
  const { win, check, clean } = setup();
  const first = check();
  win.webContents.emit("render-process-gone");
  expect(await first).toBe(true);
  clean();
});
test("closed windows can no longer supply webContents during cleanup", async () => {
  const { win, check } = setup();
  const contents = win.webContents;
  const first = check();
  Object.defineProperty(win, "webContents", {
    get() {
      throw new Error("Destroyed");
    },
  });
  win.emit("closed");
  expect(await first).toBe(true);
  expect(contents.listenerCount("render-process-gone")).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});
test("replacing a document cancels its acknowledged request", async () => {
  const { win, check, answer, clean } = setup();
  const first = check();
  answer(1, "pending");
  win.webContents.emit("did-start-navigation", {
    isMainFrame: true,
    isSameDocument: false,
  });
  expect(await first).toBe(false);
  clean();
});
test("approval waits for workspace persistence even after the editor decision", async () => {
  const { check, answer, onTimeout, clean } = setup();
  const first = check();
  answer(1, "pending");
  answer(1, "saving");
  await vi.advanceTimersByTimeAsync(5000);
  expect(onTimeout).not.toHaveBeenCalled();
  answer(1, true);
  expect(await first).toBe(true);
  clean();
  const retry = check();
  answer(2, "saving");
  answer(2, "save-failed");
  await vi.advanceTimersByTimeAsync(0);
  expect(await retry).toBe(false);
  expect(onTimeout).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    "save-failed",
  );
  clean();
});
