import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  applyGrantCeiling,
  canCreateProject,
  canManageHost,
  canOfferOperation,
  canUseRoute,
  capByCeiling,
  grantOf,
  grantReaches,
  lowerCeiling,
  parseCeiling,
  parseReach,
} from "./grants.js";

const appGrant = (overrides = {}) =>
  grantOf({
    ceiling: "auto-accept-edits",
    kind: "app",
    reach: { mode: "own" },
    scopes: ["view", "operate"],
    tokenId: "tok-1",
    ...overrides,
  });

describe("grants policy engine", () => {
  test("parses reach, ceiling, and resolves principal grants", () => {
    assert.deepEqual(parseReach("all"), { mode: "all" });
    assert.deepEqual(parseReach("own"), { mode: "own" });
    assert.deepEqual(parseReach("p1, p2, p1"), {
      mode: "projects",
      projectIds: ["p1", "p2"],
    });
    assert.equal(parseReach("bad id!"), null);
    assert.equal(parseCeiling("ask"), "ask");
    assert.equal(parseCeiling("root"), null);

    const local = grantOf({
      kind: "local",
      scopes: ["view", "operate", "manage"],
    });
    assert.equal(local.ceiling, null);
    assert.deepEqual(local.reach, { mode: "all" });
    assert.equal(local.tokenId, null);
  });

  test("enforces canManageHost consistently across all reach modes", () => {
    assert.equal(
      canManageHost(appGrant({ reach: { mode: "all" }, scopes: ["manage"] })),
      true,
    );
    assert.equal(
      canManageHost(appGrant({ reach: { mode: "own" }, scopes: ["manage"] })),
      false,
    );
    assert.equal(
      canManageHost(
        appGrant({
          reach: { mode: "projects", projectIds: ["p1"] },
          scopes: ["manage"],
        }),
      ),
      false,
    );
    assert.equal(
      canManageHost(appGrant({ reach: { mode: "all" }, scopes: ["operate"] })),
      false,
    );
  });

  test("enforces canCreateProject for all, own, and named-project reaches", () => {
    const all = appGrant({ reach: { mode: "all" } });
    const own = appGrant({ reach: { mode: "own" } });
    const named = appGrant({ reach: { mode: "projects", projectIds: ["p1"] } });

    assert.equal(canCreateProject(all, { hasPath: true }).ok, true);
    assert.equal(canCreateProject(own, { hasPath: false }).ok, true);
    assert.equal(canCreateProject(own, { hasPath: true }).ok, false);
    assert.equal(canCreateProject(named, { hasPath: false }).ok, false);
  });

  test("enforces canOfferOperation and canUseRoute", () => {
    const own = appGrant({
      reach: { mode: "own" },
      scopes: ["view", "operate"],
    });
    const named = appGrant({
      reach: { mode: "projects", projectIds: ["p1"] },
      scopes: ["view", "operate"],
    });

    assert.equal(
      canOfferOperation({ reach: "every", scope: "view" }, own),
      false,
    );
    assert.equal(
      canOfferOperation({ reach: "create", scope: "operate" }, own),
      true,
    );
    assert.equal(
      canOfferOperation({ reach: "create", scope: "operate" }, named),
      false,
    );
    assert.equal(
      canOfferOperation({ reach: "project", scope: "manage" }, own),
      false,
    );

    assert.deepEqual(canUseRoute(own, { isHub: true, scope: null }), {
      ok: false,
      reason: "not-served",
    });
    assert.deepEqual(canUseRoute(own, { isHub: true, scope: "manage" }), {
      ok: false,
      reason: "scope",
      scope: "manage",
    });
    assert.deepEqual(canUseRoute(own, { isHub: false, scope: "view" }), {
      ok: false,
      reason: "reach",
    });
    assert.deepEqual(canUseRoute(own, { isHub: true, scope: "view" }), {
      ok: true,
    });
  });

  test("reaches and caps permission ceilings", () => {
    const own = appGrant({
      ceiling: "ask",
      reach: { mode: "own" },
      tokenId: "tok-1",
    });
    assert.equal(grantReaches(own, { id: "p1", owner: "tok-1" }), true);
    assert.equal(grantReaches(own, { id: "p1", owner: "tok-2" }), false);
    assert.equal(capByCeiling("full-access", "ask"), "ask");
    assert.equal(
      lowerCeiling("full-access", "auto-accept-edits"),
      "auto-accept-edits",
    );
    assert.deepEqual(applyGrantCeiling({ chatId: "c1" }, own), {
      chatId: "c1",
      grantCeiling: "ask",
    });
    assert.deepEqual(
      applyGrantCeiling(
        { chatId: "c1" },
        grantOf({ kind: "local", scopes: [] }),
      ),
      { chatId: "c1" },
    );
  });
});
