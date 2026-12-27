// App tokens end to end, on a real Host over HTTP, on both of its
// listeners: a token that reaches only its own Projects makes one of a
// kind and runs in it, and nothing else on the Host exists to it (not
// listed, not found, no events, no route outside the Hub API); its runs
// never ask for more than its ceiling; revoking it ends its streams; and a
// browser app's token is answered only from the origins it names, never
// with a cookie. The Provider is a fake that answers at once with the
// permission mode it was given, or asks first.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

vi.mock("../providers/registry.js", async () => {
  const { streamAgentTurn } = await import("../chat/agent-turn.js");
  let calls = 0;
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
          let reply = `mode=${permissionMode}`;
          if (prompt.includes("ask first")) {
            calls += 1;
            const answer = await turn.approval({
              input: { command: "ls" },
              title: "Run ls",
              toolCallId: `call-${calls}`,
              toolName: "runCommand",
            });
            reply = answer.approved ? "Approved." : "Denied.";
          }
          turn.text(reply, "t");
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
const { SESSION_COOKIE } = await import("../remote-access-routes.js");

const TOKEN = "app-token-test-launch";
const APP_ORIGIN = "https://app.example";
const MCP_SECRET = "mcp-secret-3b9e";
const previousHome = {
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
};
let host = null;
let dataDirectory = "";
const listeners = { local: "", remote: "" };

const start = async () => {
  host = createHost({
    dataDirectory,
    // The remote listener on a free loopback port, as `--remote-port` starts
    // it behind the user's own proxy.
    remoteOverride: {
      origins: ["https://127.0.0.1:1"],
      port: 0,
      sources: { remotePort: "--remote-port" },
      trustForwardedHost: false,
    },
  });
  const port = await host.listen({ apiToken: TOKEN, port: 0 });
  listeners.local = `http://127.0.0.1:${port}`;
  const remote = await host.startRemoteAccess();
  assert.ok(remote.port, "The remote listener did not start.");
  listeners.remote = `http://127.0.0.1:${remote.port}`;
};

beforeAll(async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "dream-app-token-home-"));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  dataDirectory = mkdtempSync(path.join(os.tmpdir(), "dream-app-token-"));
  await start();
  // A Host MCP server with a secret no partial reach may read.
  const saved = await admin("POST", "/api/v1/settings", {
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
  });
  assert.equal(saved.status, 200, saved.text);
});

afterAll(async () => {
  await host?.close();
  process.env.HOME = previousHome.HOME;
  process.env.USERPROFILE = previousHome.USERPROFILE;
});

/** One call to `listener` with `credential` as its bearer token. */
const request = async (
  listener,
  credential,
  method,
  route,
  body,
  headers = {},
) => {
  const response = await fetch(`${listeners[listener]}${route}`, {
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: {
      ...(credential ? { authorization: `Bearer ${credential}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    method,
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { headers: response.headers, json, status: response.status, text };
};

/** The Host's own operator, on the local listener. */
const admin = (method, route, body) =>
  request("local", TOKEN, method, route, body);

const createToken = async (grant) => {
  const created = await admin("POST", "/api/remote/app-tokens/create", grant);
  expect(created.status).toBe(200);
  expect(created.json.token).toMatch(/^dapp\./);
  return created.json;
};

/** A device paired by code on the Remote listener: its cookie or token. */
const pairDevice = async (clientKind) => {
  const pairing = await admin("POST", "/api/remote/pairings", {
    scopes: ["view", "operate"],
  });
  const redeemed = await request(
    "remote",
    null,
    "POST",
    "/api/remote/pair/code",
    {
      clientKind,
      code: pairing.json.code,
      deviceName: "Test device",
    },
  );
  expect(redeemed.status).toBe(200);
  const cookie = redeemed.headers.get("set-cookie")?.split(";")[0] ?? null;
  return { cookie, token: redeemed.json.token ?? null };
};

/** What the operator has that no own-reach token may see. */
const othersWork = async () => {
  const started = await admin("POST", "/api/v1/runs", {
    project: { kind: "example.private" },
    prompt: "Private work",
  });
  await admin("GET", `/api/v1/runs/${started.json.runId}?wait=30`);
  await admin("PUT", `/api/v1/projects/${started.json.projectId}/file`, {
    content: "secret\n",
    path: "secret.md",
  });
  return started.json;
};

/** Reads `response`'s body until `done` says so, or it ends. */
const readUntil = async (response, done, what) => {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let seen = "";
  const deadline = Date.now() + 20_000;
  while (!done(seen)) {
    if (Date.now() > deadline) assert.fail(`Never: ${what}.`);
    const { done: ended, value } = await reader.read();
    if (ended) return { ended: true, reader, seen };
    seen += decoder.decode(value, { stream: true });
  }
  return { ended: false, reader, seen };
};

describe.each(["local", "remote"])("on the %s listener", (listener) => {
  test("an own-reach token makes a Project of a kind, runs in it under its ceiling, and reaches nothing else", async () => {
    const other = await othersWork();
    const { appToken, token } = await createToken({
      ceiling: "auto-accept-edits",
      name: "Notes app",
      reach: "own",
      scopes: ["operate"],
    });
    expect(appToken).toMatchObject({
      ceiling: "auto-accept-edits",
      reach: { mode: "own" },
      // Operating includes viewing.
      scopes: ["view", "operate"],
    });
    const as = (method, route, body) =>
      request(listener, token, method, route, body);

    // Its own Project, made with its run: the run asks for more than the
    // ceiling and gets the ceiling.
    const started = await as("POST", "/api/v1/runs", {
      permissionMode: "full-access",
      project: { kind: "example.notes" },
      prompt: "What may I do?",
    });
    expect(started.status).toBe(202);
    const finished = await as(
      "GET",
      `/api/v1/runs/${started.json.runId}?wait=30`,
    );
    expect(finished.json).toMatchObject({
      status: "finished",
      text: "mode=auto-accept-edits",
    });
    // Asking for less gets less.
    const again = await as("POST", "/api/v1/runs", {
      chatId: started.json.chatId,
      permissionMode: "ask",
      prompt: "And now?",
    });
    expect(
      (await as("GET", `/api/v1/runs/${again.json.runId}?wait=30`)).json.text,
    ).toBe("mode=ask");
    const written = await as(
      "PUT",
      `/api/v1/projects/${started.json.projectId}/file`,
      { content: "mine\n", path: "mine.md" },
    );
    expect(written.status).toBe(200);

    // Listed: its own, and nothing else.
    const projects = await as("GET", "/api/v1/projects");
    expect(projects.json.projects.map((project) => project.id)).toEqual([
      started.json.projectId,
    ]);
    const chats = await as("GET", "/api/v1/chats");
    expect(
      new Set(chats.json.chats.map((chat) => chat.projectId)),
    ).toStrictEqual(new Set([started.json.projectId]));

    // Another Project, its chat, its run and its files are not found.
    for (const route of [
      `/api/v1/projects/${other.projectId}`,
      `/api/v1/projects/${other.projectId}/files`,
      `/api/v1/projects/${other.projectId}/file?path=secret.md`,
      `/api/v1/chats/${other.chatId}`,
      `/api/v1/runs/${other.runId}`,
      `/api/v1/runs/${other.runId}/events`,
    ]) {
      const refused = await as("GET", route);
      expect(refused.status, route).toBe(404);
      expect(refused.text, route).not.toContain("secret");
    }
    for (const [method, route, body] of [
      ["POST", "/api/v1/runs", { projectId: other.projectId, prompt: "x" }],
      ["POST", "/api/v1/runs", { chatId: other.chatId, prompt: "x" }],
      [
        "PUT",
        `/api/v1/projects/${other.projectId}/file`,
        { content: "x", path: "x.md" },
      ],
      ["DELETE", `/api/v1/chats/${other.chatId}`],
      ["POST", `/api/v1/runs/${other.runId}/stop`],
      [
        "POST",
        "/api/v1/worktrees",
        { branchName: "x", projectId: other.projectId },
      ],
    ]) {
      expect((await as(method, route, body)).status, `${method} ${route}`).toBe(
        404,
      );
    }
    // The other run's request id names nothing it may follow.
    const reused = await as("POST", "/api/v1/runs", {
      prompt: "x",
      requestId: other.runId,
    });
    expect(reused.status).toBe(409);
    // A Project by path is a folder it could then read: refused.
    const byPath = await as("POST", "/api/v1/projects", {
      path: os.tmpdir(),
    });
    expect(byPath.status).toBe(403);

    // Every route outside the Hub API reaches any Project by path: refused,
    // and the local listener's own routes do not exist to it.
    const catalog = await as("POST", "/api/catalog", {
      kinds: ["example.private"],
    });
    expect(catalog.status).toBe(403);
    expect(catalog.text).not.toContain(other.projectId);
    expect((await as("POST", "/api/host-socket-ticket", {})).status).toBe(403);
    expect((await as("GET", "/api/host-info")).status).toBe(404);
    // A partial reach, even with manage, may not change the Host settings
    // every Project's runs take.
    const { token: manager } = await createToken({
      reach: "own",
      scopes: ["manage"],
    });
    expect(
      (
        await request(listener, manager, "POST", "/api/v1/settings", {
          settings: { defaultPermissionMode: "full-access" },
        })
      ).status,
    ).toBe(403);
    const settings = await request(
      listener,
      manager,
      "GET",
      "/api/v1/settings",
    );
    expect(settings.status).toBe(200);
    expect(settings.text).not.toContain(MCP_SECRET);
    // Nor may it make tokens: that needs manage.
    expect((await as("POST", "/api/remote/app-tokens/create", {})).status).toBe(
      403,
    );

    // The operator still sees everything.
    const all = await admin("GET", "/api/v1/projects");
    expect(all.json.projects.map((project) => project.id)).toEqual(
      expect.arrayContaining([other.projectId, started.json.projectId]),
    );
  });

  test("its event stream carries its own Projects and never another's", async () => {
    const { token } = await createToken({ reach: "own" });
    const controller = new AbortController();
    const response = await fetch(`${listeners[listener]}/api/v1/events`, {
      headers: { authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    expect(response.status).toBe(200);
    const other = await othersWork();
    const visible = await admin("POST", "/api/v1/projects", { kind: "chat" });
    const mine = await request(listener, token, "POST", "/api/v1/projects", {
      kind: "studio.animation",
      app: { studio: { fps: 24 } },
    });
    expect(mine.status).toBe(200);
    const projectId = mine.json.project.id;
    const listed = await request(listener, token, "GET", "/api/v1/projects");
    expect(listed.json.projects).toMatchObject([
      { id: projectId, app: { studio: { fps: 24 } } },
    ]);
    const mcp = await request(
      listener,
      token,
      "POST",
      "/api/v1/mcp",
      {
        id: 1,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { name: "projects_list", arguments: {} },
      },
      { accept: "application/json, text/event-stream" },
    );
    expect(JSON.parse(mcp.json.result.content[0].text).projects).toEqual(
      listed.json.projects,
    );
    const ide = await admin("POST", "/api/catalog", {});
    expect(ide.status).toBe(200);
    expect(ide.text).toContain(visible.json.project.id);
    expect(ide.text).not.toContain(projectId);
    const started = await request(listener, token, "POST", "/api/v1/runs", {
      projectId,
      prompt: "Render",
    });
    expect(started.status).toBe(202);
    const finished = await request(
      listener,
      token,
      "GET",
      `/api/v1/runs/${started.json.runId}?wait=30`,
    );
    expect(finished.json.status).toBe("finished");
    const { seen, reader } = await readUntil(
      response,
      (text) => text.includes(started.json.chatId),
      "its own Project's event arrives",
    );
    expect(seen).not.toContain(other.projectId);
    expect(seen).not.toContain(other.chatId);
    await reader.cancel();
    controller.abort();

    // Replayed from the start of that stream: the same, and no more.
    const cursor = seen.match(/^id: ?(.+)$/m)?.[1]?.trim();
    expect(cursor).toBeTruthy();
    const resumed = await fetch(
      `${listeners[listener]}/api/v1/events?cursor=${encodeURIComponent(cursor)}`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    const replay = await readUntil(
      resumed,
      (text) => text.includes(started.json.chatId),
      "its own Project's event is replayed",
    );
    expect(replay.seen).not.toContain(other.projectId);
    await replay.reader.cancel();
  });

  test("approvals outside its reach are neither listed nor answered", async () => {
    const waiting = await admin("POST", "/api/v1/runs", {
      project: { kind: "example.private" },
      prompt: "Please ask first",
    });
    const run = await admin(
      "GET",
      `/api/v1/runs/${waiting.json.runId}?wait=30`,
    );
    const [approval] = run.json.approvals;
    expect(approval).toBeTruthy();
    const { token } = await createToken({ reach: "own" });
    const as = (method, route, body) =>
      request(listener, token, method, route, body);
    expect((await as("GET", "/api/v1/approvals")).json.approvals).toEqual([]);
    expect(
      (
        await as(
          "GET",
          `/api/v1/approvals?chatId=${encodeURIComponent(waiting.json.chatId)}`,
        )
      ).json?.approvals ?? [],
    ).toEqual([]);
    expect(
      (
        await as(
          "POST",
          `/api/v1/approvals/${encodeURIComponent(approval.id)}`,
          { approved: true },
        )
      ).status,
    ).toBe(404);
    // Still waiting, for the operator.
    expect(
      (await admin("GET", `/api/v1/runs/${waiting.json.runId}`)).json.status,
    ).toBe("waiting");
    await admin("POST", `/api/v1/runs/${waiting.json.runId}/stop`);
  });

  test("a named reach reaches its Projects and may not make one", async () => {
    const other = await othersWork();
    const named = await admin("POST", "/api/v1/projects", {
      kind: "example.named",
    });
    const { token } = await createToken({
      reach: [named.json.project.id],
    });
    const as = (method, route, body) =>
      request(listener, token, method, route, body);
    expect(
      (await as("GET", "/api/v1/projects")).json.projects.map(
        (project) => project.id,
      ),
    ).toEqual([named.json.project.id]);
    expect(
      (await as("GET", `/api/v1/projects/${named.json.project.id}`)).status,
    ).toBe(200);
    expect(
      (await as("GET", `/api/v1/projects/${other.projectId}`)).status,
    ).toBe(404);
    expect(
      (await as("POST", "/api/v1/projects", { kind: "example.more" })).status,
    ).toBe(403);
    // Nor a worktree, which is a Project too.
    expect(
      (
        await as("POST", "/api/v1/worktrees", {
          branchName: "named",
          projectId: named.json.project.id,
        })
      ).status,
    ).toBe(403);
  });

  test("an all-reach token reaches every route its scopes allow", async () => {
    const other = await othersWork();
    const { token } = await createToken({ reach: "all", scopes: ["view"] });
    const as = (method, route, body) =>
      request(listener, token, method, route, body);
    expect(
      (await as("GET", `/api/v1/projects/${other.projectId}`)).status,
    ).toBe(200);
    const catalog = await as("POST", "/api/catalog", {
      kinds: ["example.private"],
    });
    expect(catalog.status).toBe(200);
    expect(catalog.text).toContain(other.projectId);
    expect((await as("POST", "/api/host-socket-ticket", {})).status).toBe(200);
    // Its scopes still hold.
    expect((await as("POST", "/api/v1/runs", { prompt: "x" })).status).toBe(
      403,
    );
    expect((await as("GET", "/api/host-info")).status).toBe(404);
  });

  test("revoking a token ends its run stream and its event stream", async () => {
    const { appToken, token } = await createToken({ reach: "own" });
    const started = await request(listener, token, "POST", "/api/v1/runs", {
      project: { kind: "example.revoked" },
      prompt: "Please ask first",
    });
    const waiting = await request(
      listener,
      token,
      "GET",
      `/api/v1/runs/${started.json.runId}?wait=30`,
    );
    expect(waiting.json.status).toBe("waiting");
    const open = (route) =>
      fetch(`${listeners[listener]}${route}`, {
        headers: { authorization: `Bearer ${token}` },
      });
    const runStream = await open(`/api/v1/runs/${started.json.runId}/events`);
    const events = await open("/api/v1/events");
    expect(runStream.status).toBe(200);
    expect(events.status).toBe(200);
    // Both have begun.
    await readUntil(events, (text) => text.includes("event:"), "a reset");

    const revoked = await admin("POST", "/api/remote/app-tokens/revoke", {
      tokenId: appToken.id,
    });
    expect(revoked.json.appToken.revokedAt).toEqual(expect.any(String));
    for (const [stream, what] of [
      [runStream, "the run stream ends"],
      [events, "the event stream ends"],
    ]) {
      const ended = await readUntil(stream, () => false, what).catch(() => ({
        ended: true,
      }));
      expect(ended.ended, what).toBe(true);
    }
    expect(
      (await request(listener, token, "GET", "/api/v1/projects")).status,
    ).toBe(401);
    // The run it started goes on, for the operator to answer.
    const approvals = await admin("GET", "/api/v1/approvals");
    expect(
      approvals.json.approvals.some(
        (approval) => approval.chatId === started.json.chatId,
      ),
    ).toBe(true);
    await admin("POST", `/api/v1/runs/${started.json.runId}/stop`);
  });

  test("a browser app's token is answered only from the origins it names", async () => {
    const { token } = await createToken({
      origins: [APP_ORIGIN],
      reach: "own",
    });
    const from = (origin, credential = token) =>
      request(listener, credential, "GET", "/api/v1/projects", undefined, {
        origin,
      });
    const allowed = await from(APP_ORIGIN);
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(APP_ORIGIN);
    const elsewhere = await from("https://elsewhere.example");
    expect(elsewhere.status).toBe(403);
    expect(elsewhere.headers.get("access-control-allow-origin")).toBeNull();
    // A token that names no origin is not a browser app's.
    const { token: unnamed } = await createToken({ reach: "own" });
    expect((await from(APP_ORIGIN, unnamed)).status).toBe(403);
    // Without an origin (`curl`, a server) it is answered as ever.
    expect(
      (await request(listener, token, "GET", "/api/v1/projects")).status,
    ).toBe(200);

    const preflight = (origin) =>
      fetch(`${listeners[listener]}/api/v1/projects`, {
        headers: {
          "access-control-request-headers": "authorization",
          "access-control-request-method": "GET",
          origin,
        },
        method: "OPTIONS",
      });
    const answered = await preflight(APP_ORIGIN);
    expect(answered.status).toBe(204);
    expect(answered.headers.get("access-control-allow-origin")).toBe(
      APP_ORIGIN,
    );
    expect(
      (await preflight("https://elsewhere.example")).headers.get(
        "access-control-allow-origin",
      ),
    ).toBeNull();

    // Never the launch token's or a device's cookie, cross-origin, and
    // never a token as a cookie.
    if (listener === "remote") {
      const device = await pairDevice("web");
      const sameOrigin = await fetch(`${listeners.remote}/api/v1/projects`, {
        headers: { cookie: device.cookie },
      });
      expect(sameOrigin.status).toBe(200);
      const cookie = await fetch(`${listeners.remote}/api/v1/projects`, {
        headers: { cookie: device.cookie, origin: APP_ORIGIN },
      });
      expect(cookie.status).toBe(403);
      expect(cookie.headers.get("access-control-allow-origin")).toBeNull();
      const tokenCookie = await fetch(`${listeners.remote}/api/v1/projects`, {
        headers: { cookie: `${SESSION_COOKIE}=${token}` },
      });
      expect(tokenCookie.status).toBe(401);
      // A public route is not opened to a page by any bearer it sends.
      const descriptor = await fetch(
        `${listeners.remote}/api/remote/descriptor`,
        { headers: { authorization: "Bearer dapp.x.y", origin: APP_ORIGIN } },
      );
      expect(descriptor.headers.get("access-control-allow-origin")).toBeNull();
      const unknown = await fetch(`${listeners.remote}/api/v1/projects`, {
        headers: { authorization: "Bearer dapp.x.y", origin: APP_ORIGIN },
      });
      expect(unknown.status).toBe(401);
      expect(unknown.headers.get("access-control-allow-origin")).toBeNull();
    } else {
      const launch = await request(
        "local",
        TOKEN,
        "GET",
        "/api/v1/projects",
        undefined,
        { origin: APP_ORIGIN },
      );
      expect(launch.headers.get("access-control-allow-origin")).toBeNull();
    }
  });
});

test("a paired device and the launch token reach everything, as before", async () => {
  const other = await othersWork();
  const device = await pairDevice("native");
  const listed = await request(
    "remote",
    device.token,
    "GET",
    "/api/v1/projects",
  );
  expect(listed.json.projects.map((project) => project.id)).toContain(
    other.projectId,
  );
  const catalog = await request(
    "remote",
    device.token,
    "POST",
    "/api/catalog",
    {
      kinds: ["example.private"],
    },
  );
  expect(catalog.text).toContain(other.projectId);
  expect(
    (
      await request(
        "remote",
        device.token,
        "POST",
        "/api/host-socket-ticket",
        {},
      )
    ).status,
  ).toBe(200);
  // An App token cannot pair a device: a session has no ceiling.
  const { token } = await createToken({ reach: "all", scopes: ["manage"] });
  expect(
    (await request("local", token, "POST", "/api/remote/pairings", {})).status,
  ).toBe(403);
  expect((await admin("GET", "/api/host-info")).status).toBe(200);
});

test("a token is refused once it expires", async () => {
  const { token } = await createToken({
    expiresAt: new Date(Date.now() + 1500).toISOString(),
    reach: "own",
  });
  expect(
    (await request("local", token, "GET", "/api/v1/projects")).status,
  ).toBe(200);
  await new Promise((resolve) => setTimeout(resolve, 1600));
  expect(
    (await request("local", token, "GET", "/api/v1/projects")).status,
  ).toBe(401);
  // Nothing but the launch token or a token answers on either listener.
  expect((await request("local", null, "GET", "/api/v1/projects")).status).toBe(
    401,
  );
  expect(
    (await request("remote", null, "GET", "/api/v1/projects")).status,
  ).toBe(401);
  expect(
    (await request("remote", "dapp.nope.nope", "GET", "/api/v1/projects"))
      .status,
  ).toBe(401);
});

test("a token is listed without its secret, and an app pairing redeems to one", async () => {
  const created = await createToken({ name: "Listed", reach: "own" });
  const listed = await admin("POST", "/api/remote/app-tokens", {});
  const found = listed.json.tokens.find(
    (record) => record.id === created.appToken.id,
  );
  expect(found).toMatchObject({ name: "Listed", reach: { mode: "own" } });
  expect(JSON.stringify(listed.json)).not.toContain(
    created.token.split(".")[2],
  );

  // An app paired by code gets its token in the answer, never a cookie.
  const pairing = await admin("POST", "/api/remote/pairings", {
    app: { ceiling: "ask", name: "Paired app", reach: "own" },
  });
  expect(pairing.json.app).toBe(true);
  const redeemed = await request(
    "remote",
    null,
    "POST",
    "/api/remote/pair/code",
    {
      code: pairing.json.code,
    },
  );
  expect(redeemed.status).toBe(200);
  expect(redeemed.headers.get("set-cookie")).toBeNull();
  expect(redeemed.json.appToken).toMatchObject({
    ceiling: "ask",
    name: "Paired app",
    reach: { mode: "own" },
  });
  expect(
    (await request("remote", redeemed.json.token, "GET", "/api/v1/projects"))
      .json.projects,
  ).toEqual([]);
});

test("the command line makes, lists and revokes a token, and pairs an app", async () => {
  const { runRemoteCommand } = await import("../../host/remote-cli.js");
  const record = {
    port: Number(new URL(listeners.local).port),
    token: TOKEN,
  };
  const cli = async (name, args, values = {}) => {
    const printed = [];
    const written = [];
    const code = await runRemoteCommand({
      args,
      name,
      print: (line) => printed.push(line),
      record,
      values,
      write: (value) => written.push(value),
    });
    return { code, printed, written };
  };

  const created = await cli("token", ["create"], {
    ceiling: "ask",
    json: true,
    name: "From the CLI",
    origins: `${APP_ORIGIN}, https://other.example`,
    reach: "own",
    scopes: "view",
  });
  expect(created.code).toBe(0);
  const { appToken, token } = created.written[0];
  expect(appToken).toMatchObject({
    ceiling: "ask",
    name: "From the CLI",
    origins: [APP_ORIGIN, "https://other.example"],
    reach: { mode: "own" },
    scopes: ["view"],
  });
  expect(
    (await request("local", token, "GET", "/api/v1/projects")).status,
  ).toBe(200);

  const listed = await cli("token", ["list"]);
  expect(listed.printed.join("\n")).toContain(appToken.id);
  expect(listed.printed.join("\n")).not.toContain(token.split(".")[2]);

  expect((await cli("token", ["create"], { scopes: "everything" })).code).toBe(
    2,
  );
  expect((await cli("token", ["revoke"])).code).toBe(2);
  expect((await cli("token", ["revoke", appToken.id])).code).toBe(0);
  expect(
    (await request("local", token, "GET", "/api/v1/projects")).status,
  ).toBe(401);

  const paired = await cli("pair", [], {
    app: true,
    ceiling: "ask",
    json: true,
    name: "Paired from the CLI",
  });
  expect(paired.code).toBe(0);
  expect(paired.written[0]).toMatchObject({ app: true });
  const redeemed = await request(
    "remote",
    null,
    "POST",
    "/api/remote/pair/code",
    { code: paired.written[0].code },
  );
  expect(redeemed.json.appToken).toMatchObject({
    ceiling: "ask",
    name: "Paired from the CLI",
  });
});

test("a worktree an own-reach token makes of its Project is its own too", async () => {
  const { token } = await createToken({ reach: "own" });
  const as = (method, route, body) =>
    request("local", token, method, route, body);
  const made = await as("POST", "/api/v1/projects", { kind: "example.repo" });
  // Its folder becomes a repository, as the agent it runs there might make.
  const folder = made.json.project.path;
  const git = (...args) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
      { cwd: folder, stdio: "pipe" },
    );
  git("init", "-b", "main");
  writeFileSync(path.join(folder, "README.md"), "hello\n");
  git("add", ".");
  git("commit", "-m", "first");

  const worktree = await as("POST", "/api/v1/worktrees", {
    branchName: "feature/own",
    projectId: made.json.project.id,
  });
  expect(worktree.status).toBe(200);
  expect(
    (await as("GET", "/api/v1/projects")).json.projects.map(
      (project) => project.id,
    ),
  ).toEqual(
    expect.arrayContaining([made.json.project.id, worktree.json.project.id]),
  );
  const finished = await as(
    "POST",
    `/api/v1/worktrees/${worktree.json.project.id}/finish`,
    { merge: false, remove: true },
  );
  expect(finished.status).toBe(200);
});

test("a token, its Grant and the Projects it owns survive a restart", async () => {
  const { appToken, token } = await createToken({
    ceiling: "ask",
    reach: "own",
  });
  const mine = await request("local", token, "POST", "/api/v1/projects", {
    kind: "example.kept",
  });
  await host.close();
  await start();
  const listed = await request("local", token, "GET", "/api/v1/projects");
  expect(listed.json.projects.map((project) => project.id)).toEqual([
    mine.json.project.id,
  ]);
  const started = await request("remote", token, "POST", "/api/v1/runs", {
    permissionMode: "full-access",
    projectId: mine.json.project.id,
    prompt: "After a restart",
  });
  expect(
    (
      await request(
        "remote",
        token,
        "GET",
        `/api/v1/runs/${started.json.runId}?wait=30`,
      )
    ).json.text,
  ).toBe("mode=ask");
  const tokens = (await admin("POST", "/api/remote/app-tokens", {})).json
    .tokens;
  expect(tokens.find((record) => record.id === appToken.id)).toMatchObject({
    ceiling: "ask",
    reach: { mode: "own" },
  });
});
