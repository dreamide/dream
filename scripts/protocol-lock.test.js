// The Protocol lock against the code, and the rule for changing it
// (protocol-lock.mjs).
import { describe, expect, test } from "vitest";
import {
  compareLocks,
  compareSchemas,
  describeProtocol,
  explain,
  readLock,
} from "./protocol-lock.mjs";

test("the lock describes the Protocol as the code has it", async () => {
  const result = compareLocks(readLock(), await describeProtocol());
  if (result.differences.length > 0 || result.toolingChanged)
    throw new Error(explain(result));
});

/** A small lock, with `change` applied to a copy of it. */
const base = () => ({
  version: 1,
  capabilities: ["host-socket"],
  routes: {
    "POST /api/catalog": { remote: "view" },
    "POST /api/v1/runs": { remote: "operate", hub: true },
  },
  operations: {
    "runs.start": {
      method: "POST",
      path: "/api/v1/runs",
      scope: "operate",
      reach: "start",
      mcp: true,
      makesProject: false,
      status: 202,
      input: {
        type: "object",
        properties: { prompt: { type: "string" } },
        required: ["prompt"],
      },
      output: {
        type: "object",
        properties: { runId: { type: "string" } },
        required: ["runId"],
      },
    },
  },
  requests: {
    "schemas/chat.js#chatRequestSchema": {
      type: "object",
      properties: { chatId: { type: "string" } },
      required: ["chatId"],
    },
  },
  events: ["changes"],
  socket: { catalog: { toClient: ["event"], toHost: [] } },
  types: { "types/catalog.ts#CatalogResponse": "export interface A {}" },
});
const changed = (change) => {
  const lock = structuredClone(base());
  change(lock);
  return lock;
};
const sortsOf = (result) => result.differences.map(({ sort }) => sort);

describe("a change to the Protocol", () => {
  test("is nothing when nothing changed", () => {
    const result = compareLocks(base(), base());
    expect(result).toMatchObject({ covered: true, differences: [] });
  });

  test("removing a Hub API Operation is refused, even with a new version", () => {
    const result = compareLocks(
      base(),
      changed((lock) => {
        delete lock.operations["runs.start"];
        lock.version = 2;
      }),
    );
    expect(sortsOf(result)).toContain("refused");
    expect(result.covered).toBe(false);
    expect(explain(result)).toMatch(/Add a new Operation/);
  });

  test("removing or moving a Hub API route is refused", () => {
    const result = compareLocks(
      base(),
      changed((lock) => {
        delete lock.routes["POST /api/v1/runs"];
        lock.routes["POST /api/v1/run"] = { remote: "operate", hub: true };
        lock.version = 2;
      }),
    );
    expect(result.differences).toContainEqual({
      sort: "refused",
      what: "route POST /api/v1/runs removed",
    });
    expect(result.covered).toBe(false);
  });

  test("a Hub API Operation may gain optional input and any output, with a capability", () => {
    const gained = changed((lock) => {
      const operation = lock.operations["runs.start"];
      operation.input.properties.title = { type: "string" };
      operation.output.properties.chatId = { type: "string" };
      operation.output.required.push("chatId");
    });
    const uncovered = compareLocks(base(), gained);
    expect(sortsOf(uncovered)).toEqual(["additive", "additive"]);
    expect(uncovered.covered).toBe(false);
    expect(explain(uncovered)).toMatch(/add a capability naming it/);

    gained.capabilities.push("run-titles");
    expect(compareLocks(base(), gained).covered).toBe(true);
  });

  test("a Hub API Operation may not gain required input or lose output", () => {
    for (const change of [
      (operation) => {
        operation.input.properties.title = { type: "string" };
        operation.input.required.push("title");
      },
      (operation) => {
        delete operation.output.properties.runId;
        operation.output.required = [];
      },
      (operation) => {
        operation.input.properties.prompt = { type: "number" };
      },
      (operation) => {
        operation.status = 200;
      },
    ]) {
      const result = compareLocks(
        base(),
        changed((lock) => {
          change(lock.operations["runs.start"]);
          lock.capabilities.push("new");
        }),
      );
      expect(sortsOf(result)).toContain("refused");
      expect(result.covered).toBe(false);
    }
  });

  test("changing a route's path outside the Hub API needs a raised version", () => {
    const moved = changed((lock) => {
      delete lock.routes["POST /api/catalog"];
      lock.routes["POST /api/catalog-list"] = { remote: "view" };
      lock.capabilities.push("catalog-list");
    });
    const result = compareLocks(base(), moved);
    expect(sortsOf(result)).toContain("breaking");
    expect(result.covered).toBe(false);
    expect(explain(result)).toMatch(/Raise HOST_PROTOCOL_VERSION/);

    moved.version = 2;
    expect(compareLocks(base(), moved).covered).toBe(true);
  });

  test("a request field: optional gained is additive, anything else breaking", () => {
    const optional = compareLocks(
      base(),
      changed((lock) => {
        lock.requests["schemas/chat.js#chatRequestSchema"].properties.title = {
          type: "string",
        };
      }),
    );
    expect(sortsOf(optional)).toEqual(["additive"]);

    const removed = compareLocks(
      base(),
      changed((lock) => {
        const schema = lock.requests["schemas/chat.js#chatRequestSchema"];
        schema.properties = {};
        schema.required = [];
        lock.capabilities.push("new");
      }),
    );
    expect(sortsOf(removed)).toContain("breaking");
    expect(removed.covered).toBe(false);
  });

  test("an event kind added needs a capability; one removed, a version", () => {
    const added = changed((lock) => {
      lock.events.push("folders");
    });
    expect(compareLocks(base(), added).covered).toBe(false);
    added.capabilities.push("folder-events");
    expect(compareLocks(base(), added).covered).toBe(true);

    const removed = changed((lock) => {
      lock.events = [];
      lock.capabilities.push("no-changes");
    });
    expect(compareLocks(base(), removed).covered).toBe(false);
  });

  test("a type's text changing is the changer's call: a capability or a version", () => {
    const retyped = changed((lock) => {
      lock.types["types/catalog.ts#CatalogResponse"] =
        "export interface A { b: string; }";
    });
    expect(sortsOf(compareLocks(base(), retyped))).toEqual(["either"]);
    expect(compareLocks(base(), retyped).covered).toBe(false);
    expect(
      compareLocks(base(), { ...retyped, capabilities: ["host-socket", "b"] })
        .covered,
    ).toBe(true);
    expect(compareLocks(base(), { ...retyped, version: 2 }).covered).toBe(true);
  });

  test("offering an Operation over MCP too is additive; withdrawing it is refused", () => {
    const offered = changed((lock) => {
      lock.operations["runs.start"].mcp = false;
    });
    expect(sortsOf(compareLocks(offered, base()))).toEqual(["additive"]);
    expect(sortsOf(compareLocks(base(), offered))).toEqual(["refused"]);
  });

  test("a socket message added needs a capability; one removed, a version", () => {
    const added = changed((lock) => {
      lock.socket.catalog.toHost.push("pause");
    });
    expect(compareLocks(base(), added).differences).toEqual([
      { sort: "additive", what: "socket message catalog pause (toHost) added" },
    ]);
    expect(sortsOf(compareLocks(added, base()))).toEqual(["breaking"]);
  });

  test("other zod or TypeScript versions may reword the lock, which a person confirms", () => {
    const before = { ...base(), describedWith: { zod: "4.6.5" } };
    const reworded = changed((lock) => {
      lock.describedWith = { zod: "4.7.0" };
      lock.requests["schemas/chat.js#chatRequestSchema"].properties.chatId = {
        type: "string",
        pattern: ".*",
      };
    });
    const result = compareLocks(before, reworded);
    expect(result).toMatchObject({ covered: false, toolingChanged: true });
    expect(explain(result)).toMatch(/pnpm protocol:lock --tooling/);

    const same = compareLocks(before, {
      ...base(),
      describedWith: { zod: "4.7.0" },
    });
    expect(same).toMatchObject({ differences: [], toolingChanged: true });
    expect(explain(same)).toMatch(/described the same way/);
  });

  test("dropping a capability or lowering the version is not covered by anything else", () => {
    const dropped = changed((lock) => {
      lock.capabilities = ["other"];
    });
    expect(sortsOf(compareLocks(base(), dropped))).toContain("breaking");
    expect(compareLocks(base(), dropped).covered).toBe(false);

    const lowered = changed((lock) => {
      lock.version = 0;
    });
    expect(sortsOf(compareLocks(base(), lowered))).toContain("refused");
  });
});

describe("comparing two JSON Schemas", () => {
  const object = (properties, required = []) => ({
    type: "object",
    properties,
    required,
  });
  const string = { type: "string" };

  test("follows nested objects and arrays", () => {
    const before = object({
      items: { type: "array", items: object({ a: string }, ["a"]) },
    });
    const gained = object({
      items: { type: "array", items: object({ a: string, b: string }, ["a"]) },
    });
    expect(compareSchemas(before, gained, "input")).toBe("additive");
    expect(compareSchemas(gained, before, "input")).toBe("changed");
  });

  test("an output may gain a required field; an input may not", () => {
    const before = object({ a: string }, ["a"]);
    const after = object({ a: string, b: string }, ["a", "b"]);
    expect(compareSchemas(before, after, "output")).toBe("additive");
    expect(compareSchemas(before, after, "input")).toBe("changed");
  });

  test("an input no longer requiring a field is additive; an output no longer sending one is not", () => {
    const before = object({ a: string }, ["a"]);
    const after = object({ a: string }, []);
    expect(compareSchemas(before, after, "input")).toBe("additive");
    expect(compareSchemas(before, after, "output")).toBe("changed");
  });

  test("an output always sending a field it used to leave out is additive; an input requiring one is not", () => {
    const before = object({ a: string }, []);
    const after = object({ a: string }, ["a"]);
    expect(compareSchemas(before, after, "output")).toBe("additive");
    expect(compareSchemas(before, after, "input")).toBe("changed");
  });

  test("a strict object or a record gaining a field refuses what an older Host would", () => {
    const strict = { ...object({ a: string }), additionalProperties: false };
    expect(
      compareSchemas(
        strict,
        { ...object({ a: string, b: string }), additionalProperties: false },
        "input",
      ),
    ).toBe("changed");
    const record = { type: "object", additionalProperties: string };
    expect(
      compareSchemas(record, { ...record, properties: { b: string } }, "input"),
    ).toBe("changed");
  });
});
