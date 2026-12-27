import { expect, test } from "vitest";
import { isHostAway } from "./host-away";

const homeCatalog = { loaded: true, error: null };
const ready = { error: null, status: "ready" as const };

test("a home project's host is away only while the home host is not ready", () => {
  const state = { homeCatalog };
  expect(isHostAway(state, {}, ready)).toBeNull();
  expect(
    isHostAway(state, {}, { error: null, status: "reconnecting" }),
  ).toMatchObject({ state: "reconnecting" });
  expect(
    isHostAway(state, {}, { error: "Another host.", status: "incompatible" }),
  ).toMatchObject({ error: "Another host.", state: "failed" });
  expect(
    isHostAway(
      {
        ...state,
        homeCatalog: { loaded: false, error: "Catalog unavailable" },
      },
      {},
      ready,
    ),
  ).toMatchObject({ state: "failed", error: "Catalog unavailable" });
  expect(
    isHostAway(
      { ...state, homeCatalog: { loaded: false, error: null } },
      {},
      ready,
    ),
  ).toMatchObject({ state: "connected" });
});
