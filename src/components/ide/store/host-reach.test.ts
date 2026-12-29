import { expect, test, vi } from "vitest";
import {
  createHostReach,
  type FollowedStore,
  isHostConnected,
  isHostReady,
} from "./host-reach";

test("transport alone allows directory reads. Work also requires a catalog", async () => {
  const state = { homeCatalog: { loaded: false, error: null } };
  const home = () => ({ status: "ready" as const, error: null });
  const reach = createHostReach(() => state, { home });
  expect(isHostConnected(state, home())).toBe(true);
  expect(await reach.reach()).toBe(false);
  state.homeCatalog.loaded = true;
  expect(await reach.reach()).toBe(true);
  expect(isHostReady(state, { status: "offline", error: null })).toBe(false);
});
test("only a detached Local host borrows the desktop browser", () => {
  for (const externalOrigin of [null, "https://example.org"]) {
    const stopCatalog = vi.fn(),
      stopBrowser = vi.fn();
    const reach = createHostReach(
      () => ({ homeCatalog: { loaded: true, error: null } }),
      {
        watchCatalog: () => stopCatalog,
        watchBrowser: () => stopBrowser,
        desktop: () => ({
          hostMode: "detached",
          externalOrigin: externalOrigin ?? undefined,
        }),
      },
    );
    const stop = reach.follow({} as FollowedStore);
    stop();
    expect(stopCatalog).toHaveBeenCalledOnce();
    expect(stopBrowser).toHaveBeenCalledTimes(externalOrigin ? 0 : 1);
  }
});
