// The Operation table against the route table: every Hub row is one
// Operation's binding and every Operation has one, each needs the scope its
// row gives remote callers, and names and descriptions are there for an
// MCP binding to offer.

import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import { expect, test } from "vitest";
import { HUB_OPERATIONS, TURN_OPERATIONS } from "./operations.js";

/** The MCP binding's rows: it serves the Operations, and is none. */
const MCP_ROWS = ["hubMcp", "hubMcpStream"];

test("each Hub row is the binding of exactly one Operation", () => {
  const hubRows = Object.entries(HOST_ROUTES)
    .filter(
      ([name, row]) => "hub" in row && row.hub && !MCP_ROWS.includes(name),
    )
    .map(([name]) => name)
    .sort();
  expect(HUB_OPERATIONS.map((operation) => operation.route).sort()).toEqual(
    hubRows,
  );
  for (const name of hubRows) {
    expect(HOST_ROUTES[name].path.startsWith("/api/v1/")).toBe(true);
  }
});

test("each Operation needs its row's scope, and says what it does", () => {
  const names = new Set();
  for (const operation of HUB_OPERATIONS) {
    expect(operation.scope).toBe(HOST_ROUTES[operation.route].remote);
    expect(["view", "operate", "manage"]).toContain(operation.scope);
    expect(operation.name).toMatch(/^[a-z]+\.[a-z]+$/);
    expect(names.has(operation.name)).toBe(false);
    names.add(operation.name);
    expect(operation.description.length).toBeGreaterThan(10);
    // A stream is not a tool's answer.
    if (operation.output === null) expect(operation.mcp).toBe(false);
  }
});

test("a run needs only a prompt, and names one place at most", () => {
  const start = HUB_OPERATIONS.find(
    (operation) => operation.name === "runs.start",
  );
  expect(start?.input.safeParse({ prompt: "Hello" }).success).toBe(true);
  expect(start?.input.safeParse({ prompt: "" }).success).toBe(false);
  expect(
    start?.input.safeParse({ chatId: "c", projectId: "p", prompt: "Hello" })
      .success,
  ).toBe(false);
  expect(
    start?.input.safeParse({ project: { kind: "x", path: "/y" }, prompt: "Hi" })
      .success,
  ).toBe(false);
});

test("a turn's Operations keep the tool names agents know, and have no route", () => {
  expect(TURN_OPERATIONS.map((operation) => operation.tool)).toEqual([
    "orchestration_capabilities",
    "delegate_task",
    "task_status",
    "task_cancel",
  ]);
  const names = new Set(HUB_OPERATIONS.map((operation) => operation.name));
  for (const operation of TURN_OPERATIONS) {
    expect(operation.name).toMatch(/^[a-z]+\.[a-z]+$/);
    expect(names.has(operation.name)).toBe(false);
    names.add(operation.name);
    expect("route" in operation).toBe(false);
    expect(operation.description.length).toBeGreaterThan(10);
  }
});
