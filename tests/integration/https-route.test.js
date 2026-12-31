import { execFile, execFileSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createGzip } from "node:zlib";
import {
  decodePersistedState,
  mergeWorkspaceAndCatalog,
} from "@dream/desktop-shared/persisted-state-codec.js";
import { expect, test, vi } from "vitest";
import { createDeviceCredentials } from "../../electron/connections/device-credentials.js";
import { createHttpsRoutes } from "../../electron/connections/https-route.js";
import { openExternal } from "../../electron/external-host.js";

vi.mock("../../packages/host/src/api/providers/registry.js", async () => {
  const { streamAgentTurn } = await import(
    "../../packages/host/src/api/chat/agent-turn.js"
  );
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

async function tlsProxy(onTestFinished) {
  const home = mkdtempSync(path.join(os.tmpdir(), "dream-native-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  });
  const key = path.join(home, "key.pem"),
    cert = path.join(home, "cert.pem");
  const config = path.join(home, "tls.cnf");
  writeFileSync(
    config,
    "[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=IP:127.0.0.1\n",
  );
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-config",
      config,
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "1",
    ],
    { stdio: "ignore" },
  );
  const ca = readFileSync(cert);
  let port;
  const waitingForHeaders = Promise.withResolvers();
  const proxy = https.createServer(
    { cert: ca, key: readFileSync(key) },
    (req, res) => {
      if (!port) {
        res.writeHead(503);
        res.end();
        return;
      }
      if (req.url === "/api/pending") {
        waitingForHeaders.resolve();
        return;
      }
      const upstream = http.request(
        {
          hostname: "127.0.0.1",
          port,
          path: req.url,
          headers: req.headers,
          method: req.method,
        },
        (reply) => {
          reply.on("aborted", () => res.destroy());
          // Compresses JSON for a client that accepts it, as Cloudflare does.
          if (
            /gzip/.test(req.headers["accept-encoding"] ?? "") &&
            /json/.test(reply.headers["content-type"] ?? "")
          ) {
            const { "content-length": _length, ...headers } = reply.headers;
            res.writeHead(reply.statusCode, {
              ...headers,
              "content-encoding": "gzip",
            });
            reply.pipe(createGzip()).pipe(res);
            return;
          }
          res.writeHead(reply.statusCode, reply.headers);
          reply.pipe(res);
        },
      );
      upstream.on("error", () => res.destroy());
      res.on("close", () => upstream.destroy());
      req.pipe(upstream);
    },
  );
  proxy.on("upgrade", (req, client, head) => {
    const upstream = http.request({
      hostname: "127.0.0.1",
      port,
      path: req.url,
      headers: req.headers,
    });
    upstream.on("upgrade", (res, server, rest) => {
      client.write(
        [
          "HTTP/1.1 101 Switching Protocols",
          ...Object.entries(res.headers).map(
            ([key, value]) => `${key}: ${value}`,
          ),
          "",
          "",
        ].join("\r\n"),
      );
      client.write(rest);
      server.write(head);
      server.on("error", () => client.destroy());
      client.on("error", () => server.destroy());
      server.pipe(client).pipe(server);
    });
    upstream.on("error", () => client.destroy());
    upstream.end();
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    proxy.closeAllConnections();
    return new Promise((resolve) => proxy.close(resolve));
  });
  const address = `https://127.0.0.1:${proxy.address().port}`;
  return {
    home,
    ca,
    address,
    waitingForHeaders,
    forward(value) {
      port = value;
    },
  };
}

test("a paired desktop follows local work over verified TLS and revocation leaves the Host running", {
  timeout: 30000,
}, async ({ onTestFinished }) => {
  const { home, ca, address, waitingForHeaders, forward } =
    await tlsProxy(onTestFinished);
  const { createHost } = await import("@dream/host");
  const host = createHost({
    dataDirectory: home,
    remoteOverride: {
      origins: [address],
      port: 0,
      sources: { remotePort: "--remote-port" },
      trustForwardedHost: false,
    },
  });
  const local = await host.listen({ apiToken: "test", port: 0 });
  onTestFinished(() => host.close());
  forward((await host.startRemoteAccess()).port);
  const admin = async (route, body) =>
    fetch(`http://127.0.0.1:${local}/api/${route}`, {
      method: body ? "POST" : "GET",
      headers: {
        authorization: "Bearer test",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    }).then((r) => r.json());
  const credentials = createDeviceCredentials({
    file: path.join(home, "devices"),
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(s),
      decryptString: (b) => b.toString(),
    },
  });
  const routes = createHttpsRoutes({ ca, credentials });
  const signal = new AbortController().signal;
  const connect = async (deviceName) => {
    const { code } = await admin("remote/pairings", {
      scopes: ["view", "operate"],
    });
    const paired = await routes.pairWithCode({
      address,
      code,
      deviceName,
      signal,
    });
    const onLost = vi.fn();
    const link = await routes.open(paired, {
      expectedIdentity: paired.host,
      signal,
      onLost,
    });
    onTestFinished(() => link.close());
    const renewal = await link.authorize(signal);
    expect(renewal.status).toBe(200);
    const { session } = await renewal.json();
    return { link, session, onLost };
  };
  const { link, session, onLost } = await connect("Laptop");
  const second = await connect("Second");
  const open = vi.spyOn(routes, "open");
  const resume = await openExternal({
    profile: {
      read: () => ({ kind: "external", origin: address }),
      save: vi.fn(),
    },
    routes,
    requestCode: vi.fn(),
    recover: vi.fn(),
  });
  expect(resume.identity.hostId).toBe(link.endpoint.hostId);
  const edge = resume.host;
  onTestFinished(() => edge.close());
  const edgePort = await edge.listen({ port: 0, apiToken: "edge" });
  const throughEdge = async (path, body, signal) =>
    fetch(`http://127.0.0.1:${edgePort}/api/${path}`, {
      signal,
      headers: {
        "x-dream-api-token": "edge",
        "content-type": "application/json",
      },
      method: body ? "POST" : "GET",
      body: JSON.stringify(body),
    });
  expect((await throughEdge("hosts/box/catalog", {})).status).toBe(404);
  expect((await (await throughEdge("host-info")).json()).hostId).toBe(
    link.endpoint.hostId,
  );
  expect((await throughEdge("catalog", {})).status).toBe(200);
  const { ticket } = await (await throughEdge("host-socket-ticket", {})).json();
  const socket = new WebSocket(
    `ws://127.0.0.1:${edgePort}/api/host-socket?ticket=${ticket}`,
  );
  const updates = [];
  socket.onmessage = (e) => updates.push(e.data);
  onTestFinished(() => socket.close());
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  socket.send(
    JSON.stringify({
      channel: "host",
      type: "resume",
      cursors: { terminal: [], catalog: null },
    }),
  );
  const observe = async (connection) => {
    const response = await connection.request(`${address}/api/v1/events`);
    expect(response.status).toBe(200);
    const reader = response.body.getReader();
    expect((await reader.read()).done).toBe(false);
    return reader;
  };
  const receives = async (reader, id) => {
    let seen = "";
    const decoder = new TextDecoder();
    while (!seen.includes(id)) {
      const { value, done } = await reader.read();
      expect(done).toBe(false);
      seen += decoder.decode(value, { stream: true });
    }
  };
  const remote = async (route, body) =>
    link
      .request(`${address}/api/${route}`, {
        method: body ? "POST" : "GET",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
      .then((r) => r.json());
  const first = await remote("v1/runs", {
    project: { kind: "chat" },
    prompt: "From Laptop",
  });
  expect((await admin(`v1/runs/${first.runId}?wait=10`)).status).toBe(
    "finished",
  );
  expect((await throughEdge("browser-tools/call", {})).status).toBe(404);
  const edgeReader = (await throughEdge("v1/events")).body.getReader();
  expect((await edgeReader.read()).done).toBe(false);
  const controller = new AbortController();
  const cancelled = throughEdge("pending", undefined, controller.signal).catch(
    (error) => error.name,
  );
  await waitingForHeaders.promise;
  controller.abort();
  expect(await cancelled).toBe("AbortError");
  const reader = await observe(link);
  const surviving = await observe(second.link);
  const forbidden = await link.request(`${address}/api/remote/app-tokens`, {
    method: "POST",
    body: "{}",
    headers: { "content-type": "application/json" },
  });
  expect(forbidden.status).toBe(403);
  expect(onLost).not.toHaveBeenCalled();
  const run = await admin("v1/runs", {
    chatId: first.chatId,
    prompt: "ask first",
  });
  const waiting = await remote(`v1/runs/${run.runId}?wait=10`);
  expect(waiting.approvals).toHaveLength(1);
  const other = await admin("v1/projects", { kind: "chat" });
  const view = (catalog, activeProjectId) =>
    decodePersistedState(
      mergeWorkspaceAndCatalog({
        catalog,
        workspace: {
          activeProjectId,
          workspaceProjects: [run.projectId, other.project.id].map(
            (projectId, sortOrder) => ({
              projectId,
              hostId: "local",
              status: "open",
              sortOrder,
            }),
          ),
        },
      }),
    );
  const laptop = view(await remote("catalog", {}), run.projectId);
  const desktop = view(await admin("catalog", {}), other.project.id);
  expect(laptop.activeProjectId).toBe(run.projectId);
  expect(desktop.activeProjectId).toBe(other.project.id);
  expect(laptop.chats.map((chat) => chat.id)).toContain(run.chatId);
  expect(desktop.chats.map((chat) => chat.id)).toContain(run.chatId);
  expect(JSON.stringify(await remote(`v1/chats/${run.chatId}`))).toContain(
    "ask first",
  );
  await vi.waitFor(() => expect(updates.join("")).toContain(run.chatId), {
    timeout: 3000,
  });
  socket.close();
  await receives(edgeReader, run.chatId);
  await edgeReader.cancel();
  expect((await throughEdge("catalog", {})).status).toBe(200);
  expect(open).toHaveBeenCalledOnce();
  await receives(reader, run.chatId);
  await receives(surviving, run.chatId);
  await admin("remote/sessions/revoke", { sessionId: session.id });
  const closed = vi.fn();
  reader.closed.then(closed, closed);
  await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce(), {
    timeout: 3000,
  });
  expect((await link.request(`${address}/api/v1/projects`)).status).toBe(401);
  expect(onLost).toHaveBeenCalled();
  expect((await admin(`v1/runs/${run.runId}`)).approvals).toHaveLength(1);
  const created = await admin("v1/projects", { kind: "chat" });
  await receives(surviving, created.project.id);
  await surviving.cancel();
  const follow = await fetch(
    `http://127.0.0.1:${local}/api/v1/runs/${run.runId}/events`,
    { headers: { authorization: "Bearer test" } },
  );
  expect(follow.status).toBe(200);
  await admin(`v1/runs/${run.runId}/stop`, {});
  expect(await follow.text()).toContain("tool-approval-request");
});

// The release workflow supplies the built runtime. CI can exercise a packaged
// daemon with its own Node binary and no access to checkout dependencies.
const runtime = process.env.DREAM_TEST_HOST_RUNTIME;
if (runtime)
  test("standalone archive pairs native clients, isolates apps and preserves data across restarts", {
    timeout: 60000,
  }, async ({ onTestFinished }) => {
    const { home, ca, address, forward } = await tlsProxy(onTestFinished);
    const program = path.resolve(
      runtime,
      "node",
      process.platform === "win32" ? "dream-host.exe" : "node",
    );
    const entry = path.resolve(runtime, "lib/dream-host.js");
    const cli = async (...args) => {
      const { stdout } = await promisify(execFile)(
        program,
        [entry, ...args, "--home", home, "--json"],
        {
          cwd: home,
          env: {
            HOME: home,
            USERPROFILE: home,
            PATH: process.env.PATH,
            SystemRoot: process.env.SystemRoot,
            NODE_EXTRA_CA_CERTS: path.join(home, "cert.pem"),
          },
        },
      );
      return JSON.parse(stdout);
    };
    const first = await cli("ensure", "--idle-timeout", "0");
    onTestFinished(async () => {
      await cli("stop").catch((error) => {
        if (error.code !== 3) throw error;
      });
    });
    expect(first.remotePort).toBeNull();
    const local = async (host, route, body) => {
      const r = await fetch(`http://127.0.0.1:${host.port}/api/${route}`, {
        method: body ? "POST" : "GET",
        headers: {
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${host.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
      expect(r.status).toBe(200);
      return r.json();
    };
    const { project } = await local(first, "v1/projects", { kind: "chat" });
    await cli("stop");
    const shared = await cli(
      "ensure",
      "--idle-timeout",
      "0",
      "--remote-port",
      "0",
      "--remote-origin",
      address,
    );
    expect(shared.hostId).toBe(first.hostId);
    expect(shared.remotePort).toBeGreaterThan(0);
    forward(shared.remotePort);
    expect((await cli("remote", "check")).phase).toBe("ready");
    const signal = AbortSignal.timeout(20000);
    const routes = createHttpsRoutes({
      ca,
      credentials: createDeviceCredentials({
        file: path.join(home, "device"),
        safeStorage: {
          isEncryptionAvailable: () => true,
          encryptString: (s) => Buffer.from(s),
          decryptString: (b) => b.toString(),
        },
      }),
    });
    const { code } = await cli("pair");
    const paired = await routes.pairWithCode({
      address,
      code,
      deviceName: "Laptop",
      signal,
    });
    const link = await routes.open(paired, {
      expectedIdentity: paired.host,
      signal,
      onLost: vi.fn(),
    });
    onTestFinished(() => link.close());
    const renewed = await (await link.authorize(signal)).json();
    expect(await cli("devices")).toHaveLength(1);
    const post = async (route) =>
      (
        await link.request(`${address}/api/${route}`, {
          method: "POST",
          body: "{}",
          headers: { "content-type": "application/json" },
        })
      ).json();
    expect((await post("catalog")).projects.map((p) => p.id)).toContain(
      project.id,
    );
    expect((await post("host-socket-ticket")).ticket).toBeTruthy();
    expect((await link.request(`${address}/`)).status).toBe(404);
    const stream = await link.request(`${address}/api/v1/events`);
    const reader = stream.body.getReader();
    expect((await reader.read()).done).toBe(false);
    const { token, appToken } = await cli(
      "token",
      "create",
      "--name",
      "Studio",
      "--reach",
      "own",
    );
    const app = { ...shared, token };
    const studio = await local(app, "v1/projects", {
      kind: "studio.animation",
      app: { studio: { fps: 24 } },
    });
    const listed = await local(app, "v1/projects");
    expect(listed.projects).toMatchObject([
      { id: studio.project.id, app: { studio: { fps: 24 } } },
    ]);
    const mcp = await local(app, "v1/mcp", {
      id: 1,
      jsonrpc: "2.0",
      method: "tools/call",
      params: { name: "projects_list", arguments: {} },
    });
    expect(JSON.parse(mcp.result.content[0].text).projects).toEqual(
      listed.projects,
    );
    expect((await post("catalog")).projects.map((p) => p.id)).not.toContain(
      studio.project.id,
    );
    await cli("token", "revoke", appToken.id);
    await cli("revoke", renewed.session.id);
    await reader.closed.catch(() => {});
    expect((await link.request(`${address}/api/v1/projects`)).status).toBe(401);
    expect(
      (await local(shared, "catalog", {})).projects.map((p) => p.id),
    ).toContain(project.id);

    // Rehearse restoring a complete backup, with the only writer stopped.
    await cli("stop");
    const restoredData = path.join(home, "restored");
    cpSync(path.join(home, "data"), restoredData, { recursive: true });
    const restored = await cli(
      "ensure",
      "--data-dir",
      restoredData,
      "--idle-timeout",
      "0",
    );
    expect(restored.hostId).toBe(first.hostId);
    expect(restored.fingerprint).toBe(first.fingerprint);
    expect(restored.remotePort).toBeNull();
    expect(
      (await local(restored, "catalog", {})).projects.map((p) => p.id),
    ).toContain(project.id);
  });
