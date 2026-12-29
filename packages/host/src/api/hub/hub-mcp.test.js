// The Hub API's MCP binding: an MCP client given only the endpoint and a
// credential lists the tools, starts a run in a new Managed folder, waits
// for it, and reads its answer and a file its agent wrote, on a real Host;
// a token is offered only the tools its Grant allows; and, over the whole
// Operation table, the MCP binding answers an input exactly as HTTP does.
// The Provider is a fake that writes a file and answers at once.
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { HOST_ROUTES, routePath } from "@dream/protocol/host-routes.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Hono } from "hono";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { LOCAL_PRINCIPAL } from "../../host/auth/host-auth.js";
import { hubToolName, registerHubMcp } from "./hub-mcp.js";
import { registerHubRoutes } from "./hub-routes.js";
import { HUB_OPERATIONS } from "./operations.js";

vi.mock("../providers/registry.js", async () => {
  const { streamAgentTurn } = await import("../chat/agent-turn.js");
  const provider = (id) => ({
    browserTools: "none",
    checkReady: async () => null,
    generateText: async () => "",
    id,
    modelSwitchInSession: true,
    stream: ({
      abortSignal,
      messages,
      model,
      permissionMode,
      projectPath,
      responseMessageMetadata,
    }) =>
      streamAgentTurn({
        abortSignal,
        execute: async (turn) => {
          const prompt = messages
            .at(-1)
            .parts.filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("");
          // What an agent's tools leave in the Project folder.
          writeFileSync(
            path.join(projectPath, "notes.md"),
            `Notes on: ${prompt}\n`,
          );
          turn.text(
            prompt.includes("mode?")
              ? `mode=${permissionMode}`
              : `Answer to: ${prompt}`,
            "t",
          );
          turn.endText("t");
        },
        label: "Test",
        messages,
        model,
        projectPath,
        provider: id,
        responseMessageMetadata,
      }),
    titleModel: () => null,
  });
  return {
    getProvider: provider,
    listProviders: () => [provider("openai")],
  };
});

// A real Host per file: slow on a loaded machine.
vi.setConfig({ testTimeout: 30_000 });

const { createHost } = await import("../../host/index.js");

const TOKEN = "hub-mcp-test-launch";
const previousHome = {
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
};
const MCP_SECRET = "hub-mcp-secret-51c2";
let host = null;
let base = "";
let remoteBase = "";

beforeAll(async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "dream-hub-mcp-home-"));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  host = createHost({
    dataDirectory: mkdtempSync(path.join(os.tmpdir(), "dream-hub-mcp-")),
    remoteOverride: {
      origins: ["https://127.0.0.1:1"],
      port: 0,
      sources: { remotePort: "--remote-port" },
      trustForwardedHost: false,
    },
  });
  const port = await host.listen({ apiToken: TOKEN, port: 0 });
  base = `http://127.0.0.1:${port}`;
  remoteBase = `http://127.0.0.1:${(await host.startRemoteAccess()).port}`;
  // A Host MCP server with a secret no partial reach may read.
  await fetch(`${base}/api/v1/settings`, {
    body: JSON.stringify({
      mcpServers: [
        {
          args: [],
          command: "docs-mcp",
          enabled: false,
          env: { DOCS_TOKEN: MCP_SECRET },
          headers: {},
          id: "docs",
          name: "docs",
          transport: "stdio",
          url: "",
        },
      ],
    }),
    headers: {
      authorization: `Bearer ${TOKEN}`,
      "content-type": "application/json",
    },
    method: "POST",
  });
});

afterAll(async () => {
  await host?.close();
  process.env.HOME = previousHome.HOME;
  process.env.USERPROFILE = previousHome.USERPROFILE;
});

/** An MCP client of a listener's endpoint, sending `credential`. */
const connect = async (credential, listener = base) => {
  const client = new Client({ name: "hub-mcp-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${listener}/api/v1/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${credential}` } },
    }),
  );
  return client;
};

/** A tool's answer, as the JSON it carries. */
const call = async (client, name, args = {}) => {
  const answer = await client.callTool({ arguments: args, name });
  const text = answer.content?.[0]?.text ?? "null";
  return { isError: Boolean(answer.isError), value: JSON.parse(text) };
};

const createToken = async (grant) => {
  const response = await fetch(`${base}/api/remote/app-tokens/create`, {
    body: JSON.stringify(grant),
    headers: {
      authorization: `Bearer ${TOKEN}`,
      "content-type": "application/json",
    },
    method: "POST",
  });
  return (await response.json()).token;
};

test("an MCP client with the endpoint and a token runs an agent in a new folder and reads what it wrote", async () => {
  const client = await connect(await createToken({ reach: "own" }));
  const { tools } = await client.listTools();
  const names = tools.map((tool) => tool.name);
  expect(names).toEqual(
    expect.arrayContaining(["runs_start", "runs_get", "files_read"]),
  );
  const start = tools.find((tool) => tool.name === "runs_start");
  expect(start.description).toContain("Starts an agent run");
  expect(start.inputSchema.properties).toHaveProperty("prompt");

  const started = await call(client, "runs_start", {
    project: { kind: "example.mcp" },
    prompt: "Summarize the folder",
  });
  expect(started.isError).toBe(false);
  expect(started.value).toMatchObject({ runId: expect.any(String) });
  const finished = await call(client, "runs_get", {
    runId: started.value.runId,
    wait: 30,
  });
  expect(finished.value).toMatchObject({
    status: "finished",
    text: "Answer to: Summarize the folder",
  });
  const file = await call(client, "files_read", {
    path: "notes.md",
    projectId: started.value.projectId,
  });
  expect(file.value.content).toBe("Notes on: Summarize the folder\n");

  // Its Grant holds as over HTTP: the operator's Project does not exist
  // to it.
  const theirs = await fetch(`${base}/api/v1/projects`, {
    body: JSON.stringify({ kind: "example.private" }),
    headers: {
      authorization: `Bearer ${TOKEN}`,
      "content-type": "application/json",
    },
    method: "POST",
  }).then((response) => response.json());
  const listed = await call(client, "projects_list");
  expect(listed.value.projects.map((project) => project.id)).toEqual([
    started.value.projectId,
  ]);
  expect(
    await call(client, "projects_get", { projectId: theirs.project.id }),
  ).toMatchObject({ isError: true });

  // A refusal is an error the client can read.
  const missing = await call(client, "runs_get", { runId: "no-such-run" });
  expect(missing).toMatchObject({
    isError: true,
    value: { error: expect.stringContaining("not found") },
  });
  await client.close();
});

test("a token is offered only the tools its scope and reach allow", async () => {
  const toolsOf = async (credential) => {
    const client = await connect(credential);
    const { tools } = await client.listTools();
    await client.close();
    return tools.map((tool) => tool.name);
  };
  const viewer = await toolsOf(
    await createToken({ reach: "all", scopes: ["view"] }),
  );
  expect(viewer).toContain("runs_get");
  expect(viewer).not.toContain("runs_start");
  expect(viewer).not.toContain("files_write");

  const operator = await toolsOf(await createToken({ reach: "own" }));
  expect(operator).toEqual(
    expect.arrayContaining(["runs_start", "files_write", "projects_create"]),
  );
  // Only a reach of its own Projects may make one.
  const named = await toolsOf(
    await createToken({ reach: ["some-project"], scopes: ["operate"] }),
  );
  expect(named).toContain("runs_start");
  expect(named).not.toContain("projects_create");
  expect(named).not.toContain("worktrees_create");

  // The launch token is offered every tool.
  const everything = await toolsOf(TOKEN);
  expect(everything.sort()).toEqual(
    HUB_OPERATIONS.filter((operation) => operation.mcp)
      .map(hubToolName)
      .sort(),
  );
  // Streams and removals stay HTTP's.
  expect(everything).not.toContain("events_subscribe");
  expect(everything).not.toContain("projects_remove");

  // The endpoint is stateless: it opens no stream.
  const stream = await fetch(`${base}/api/v1/mcp`, {
    headers: { authorization: `Bearer ${TOKEN}` },
  });
  expect(stream.status).toBe(405);
});

// An input for each Operation offered over MCP. A new one must be added
// here, so the comparison below covers the whole table.
const SAMPLES = {
  "approvals.answer": { approvalId: "a1", approved: true },
  "approvals.list": { chatId: "c1" },
  "chats.create": { projectId: "p1", title: "A chat" },
  "chats.get": { chatId: "c1", limit: 5 },
  "chats.list": { archived: true, projectId: "p1" },
  "files.list": { maxResults: 10, projectId: "p1" },
  "files.read": { endLine: 2, path: "notes.md", projectId: "p1", startLine: 1 },
  "files.write": { content: "x", path: "notes.md", projectId: "p1" },
  "host.describe": {},
  "models.list": {},
  "projects.create": { kind: "example.notes" },
  "projects.get": { projectId: "p1" },
  "projects.list": {},
  "projects.update": { name: "Renamed", projectId: "p1" },
  "runs.get": { runId: "r1", wait: 1 },
  "runs.start": { prompt: "Hello", projectId: "p1" },
  "runs.stop": { runId: "r1" },
  "settings.get": {},
  "worktrees.create": { branchName: "feature", projectId: "p1" },
  "worktrees.finish": { merge: false, projectId: "p1" },
};

test("over the whole table, MCP answers an input exactly as HTTP does", async () => {
  // A Hub that answers every call with what it was asked, the caller's
  // context included, and records each reach check.
  const calls = [];
  const plain = (value) =>
    value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value).filter(([key]) => key !== "signal"),
        )
      : value;
  const hub = new Proxy(
    {},
    {
      get: (_target, method) =>
        method === "assertReach"
          ? async (kind, input, grant) => {
              calls.push(["assertReach", kind, input, grant]);
            }
          : async (input, context) => {
              calls.push([method]);
              return { context: plain(context) ?? null, input, method };
            },
    },
  );
  // Each request as the launch token's, or an App token's of its own
  // Projects, as the test says.
  const app = new Hono();
  const PRINCIPALS = {
    app: {
      ceiling: "ask",
      kind: "app",
      origins: [],
      reach: { mode: "own" },
      scopes: ["view", "operate", "manage"],
      tokenId: "t1",
    },
    local: LOCAL_PRINCIPAL,
  };
  let caller = "local";
  app.use("*", async (c, next) => {
    c.set("principal", PRINCIPALS[caller]);
    await next();
  });
  registerHubRoutes(app, { hub });
  registerHubMcp(app, { hub });

  const offered = HUB_OPERATIONS.filter((operation) => operation.mcp);
  expect(Object.keys(SAMPLES).sort()).toEqual(
    offered.map((operation) => operation.name).sort(),
  );

  const mcp = async (name, args) => {
    const response = await app.request("/api/v1/mcp", {
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { arguments: args, name },
      }),
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "x-dream-client-id": "client-1",
      },
      method: "POST",
    });
    const { result } = await response.json();
    return JSON.parse(result.content[0].text);
  };

  for (const [who, operation] of ["local", "app"].flatMap((name) =>
    offered.map((each) => [name, each]),
  )) {
    caller = who;
    const input = SAMPLES[operation.name];
    const route = HOST_ROUTES[operation.route];
    const params = Object.fromEntries(
      [...route.path.matchAll(/:([A-Za-z]+)/g)].map(([, name]) => [
        name,
        input[name],
      ]),
    );
    const rest = Object.fromEntries(
      Object.entries(input).filter(([name]) => !(name in params)),
    );
    const url = routePath(route, params);
    const http = await app.request(
      route.method === "GET" ? `${url}?${new URLSearchParams(rest)}` : url,
      route.method === "GET"
        ? { headers: { "x-dream-client-id": "client-1" } }
        : {
            body: JSON.stringify(rest),
            headers: {
              "content-type": "application/json",
              "x-dream-client-id": "client-1",
            },
            method: route.method,
          },
    );
    const what = `${operation.name} as ${who}`;
    expect(http.status, what).toBeLessThan(300);
    const asked = calls.splice(0);
    const answer = await mcp(hubToolName(operation), input);
    expect(answer, what).toEqual(await http.json());
    // The same reach check, then the same call.
    expect(calls.splice(0), what).toEqual(asked);
    expect(asked[0][0], what).toBe("assertReach");
  }
});

test("a tool the caller is not offered cannot be called, and its Grant holds on every call", async () => {
  // Not offered: not callable.
  const viewer = await connect(
    await createToken({ reach: "all", scopes: ["view"] }),
  );
  const refused = await viewer
    .callTool({ arguments: { prompt: "x" }, name: "runs_start" })
    .then(
      (answer) => Boolean(answer.isError),
      () => true,
    );
  expect(refused).toBe(true);
  await viewer.close();

  // Its ceiling caps a run it starts over MCP, on the Remote listener too.
  const capped = await connect(
    await createToken({ ceiling: "ask", reach: "own" }),
    remoteBase,
  );
  const started = await call(capped, "runs_start", {
    permissionMode: "full-access",
    project: { kind: "example.capped" },
    prompt: "What mode?",
  });
  const finished = await call(capped, "runs_get", {
    runId: started.value.runId,
    wait: 30,
  });
  expect(finished.value.text).toBe("mode=ask");
  await capped.close();

  // A manager of only some Projects reads the settings, not their secrets.
  const manager = await connect(
    await createToken({ reach: "own", scopes: ["manage"] }),
  );
  const settings = await call(manager, "settings_get");
  expect(settings.isError).toBe(false);
  expect(JSON.stringify(settings.value)).not.toContain(MCP_SECRET);
  await manager.close();
  const everything = await connect(TOKEN);
  expect(
    JSON.stringify((await call(everything, "settings_get")).value),
  ).toContain(MCP_SECRET);
  await everything.close();

  // No credential, or an unknown one: nothing, on either listener.
  for (const listener of [base, remoteBase]) {
    const unauthorized = await fetch(`${listener}/api/v1/mcp`, {
      body: "{}",
      headers: {
        authorization: "Bearer dapp.nope.nope",
        "content-type": "application/json",
      },
      method: "POST",
    });
    expect(unauthorized.status).toBe(401);
  }
  const stream = await fetch(`${remoteBase}/api/v1/mcp`, {
    headers: { authorization: `Bearer ${await createToken({ reach: "own" })}` },
  });
  expect(stream.status).toBe(405);
});
