// The Hub API end to end, on a real Host over HTTP with nothing but its
// launch token, as `curl` would call it: a run in a new Managed folder
// started with a prompt alone and read back with its answer; the Host's
// own title and turn-end time on its chat; approvals listed and answered,
// and gone after a restart; a worktree Project made by one call; one run
// per request id; files; and the catalog channel as server-sent events.
// The Provider is a fake that answers at once, or asks first.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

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
          let reply = `Answer to: ${prompt}`;
          if (prompt.includes("ask first")) {
            calls += 1;
            const answer = await turn.approval({
              input: { command: "ls" },
              title: "Run ls",
              toolCallId: `call-${calls}`,
              toolName: "runCommand",
            });
            reply = answer.approved ? "Approved and done." : "Denied.";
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

// A real Host, git and a restart per file: slow on a loaded machine.
vi.setConfig({ testTimeout: 30_000 });

const { createHost } = await import("../../host/index.js");

const TOKEN = "hub-test-token";
const previousHome = {
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
};
let home = "";
let dataDirectory = "";
let host = null;
let base = "";

const start = async () => {
  host = createHost({ dataDirectory });
  const port = await host.listen({ apiToken: TOKEN, port: 0 });
  base = `http://127.0.0.1:${port}`;
};

beforeAll(async () => {
  // Managed folders go under the home directory: a temporary one here.
  home = mkdtempSync(path.join(os.tmpdir(), "dream-hub-home-"));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  dataDirectory = mkdtempSync(path.join(os.tmpdir(), "dream-hub-"));
  await start();
});

afterAll(async () => {
  await host?.close();
  process.env.HOME = previousHome.HOME;
  process.env.USERPROFILE = previousHome.USERPROFILE;
});

/** One call, as `curl -H "Authorization: Bearer …"` makes it. */
const call = async (method, route, body) => {
  const response = await fetch(`${base}${route}`, {
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: {
      authorization: `Bearer ${TOKEN}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    method,
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { json, status: response.status, text };
};

const until = async (read, predicate, what) => {
  for (let attempt = 0; attempt < 400; attempt++) {
    const value = await read();
    if (predicate(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`Never: ${what}.`);
};

test("one call starts a run in a new Managed folder, a second returns its answer", async () => {
  const started = await call("POST", "/api/v1/runs", {
    project: { kind: "example.notes" },
    prompt: "Summarize the notes in this folder",
  });
  expect(started.status).toBe(202);
  expect(started.json).toMatchObject({
    chatId: expect.any(String),
    projectId: expect.any(String),
    runId: expect.any(String),
    status: "queued",
  });

  const read = await call("GET", `/api/v1/runs/${started.json.runId}?wait=30`);
  expect(read.status).toBe(200);
  expect(read.json).toMatchObject({
    approvals: [],
    error: null,
    status: "finished",
    text: "Answer to: Summarize the notes in this folder",
  });

  // The Project is a Managed folder of the kind, under the Host's home.
  const project = await call(
    "GET",
    `/api/v1/projects/${started.json.projectId}`,
  );
  expect(project.json.project.standalone).toMatchObject({
    kind: "example.notes",
  });
  expect(project.json.project.path.startsWith(home)).toBe(true);

  // The Host titles the chat from its first message, and dates it at its
  // turn's end, as Dream would.
  const chat = await until(
    async () =>
      (await call("GET", `/api/v1/chats/${started.json.chatId}`)).json,
    (body) => body.chat.title !== "New chat",
    "the chat is titled",
  );
  expect(chat.chat.title).toBe("Summarize The Notes In This Folder");
  expect(chat.transcript.messages.map((message) => message.role)).toEqual([
    "user",
    "assistant",
  ]);
  const reply = chat.transcript.messages[1];
  expect(reply.metadata.createdAt).toEqual(expect.any(String));
  await until(
    async () =>
      (await call("GET", `/api/v1/chats/${started.json.chatId}`)).json,
    (body) => body.chat.updatedAt >= reply.metadata.createdAt,
    "the chat is dated at its turn's end",
  );

  // A client writing the chat back as it read it before the title does not
  // erase the title.
  await call("POST", "/api/catalog/changes", {
    chats: [{ ...chat.chat, title: "New chat" }],
  });
  expect(
    (await call("GET", `/api/v1/chats/${started.json.chatId}`)).json.chat.title,
  ).toBe("Summarize The Notes In This Folder");
});

test("the same request id twice starts one run", async () => {
  const body = {
    prompt: "Only once",
    requestId: "hub-once-1",
  };
  const [first, second] = await Promise.all([
    call("POST", "/api/v1/runs", body),
    call("POST", "/api/v1/runs", body),
  ]);
  expect(first.json.runId).toBe("hub-once-1");
  expect(second.json).toMatchObject({
    chatId: first.json.chatId,
    projectId: first.json.projectId,
    runId: "hub-once-1",
  });
  await call("GET", "/api/v1/runs/hub-once-1?wait=30");
  const again = await call("POST", "/api/v1/runs", body);
  expect(again.json).toMatchObject({
    chatId: first.json.chatId,
    status: "finished",
  });
  const chats = await call(
    "GET",
    `/api/v1/chats?projectId=${first.json.projectId}`,
  );
  expect(chats.json.chats).toHaveLength(1);
});

test("a run in an existing chat follows on in it", async () => {
  const first = await call("POST", "/api/v1/runs", { prompt: "First" });
  await call("GET", `/api/v1/runs/${first.json.runId}?wait=30`);
  const second = await call("POST", "/api/v1/runs", {
    chatId: first.json.chatId,
    prompt: "Second",
  });
  const read = await call("GET", `/api/v1/runs/${second.json.runId}?wait=30`);
  expect(read.json).toMatchObject({
    chatId: first.json.chatId,
    status: "finished",
    text: "Answer to: Second",
  });
});

test("a refused input names what is wrong", async () => {
  const empty = await call("POST", "/api/v1/runs", { prompt: " " });
  expect(empty.status).toBe(400);
  expect(empty.text).toContain("A run needs a prompt or files.");
  const missing = await call("GET", "/api/v1/runs/no-such-run");
  expect(missing.status).toBe(404);
  const unauthorized = await fetch(`${base}/api/v1/projects`);
  expect(unauthorized.status).toBe(401);
});

test("a waiting approval is listed, answered by id, and gone after a restart", async () => {
  const started = await call("POST", "/api/v1/runs", {
    prompt: "Please ask first",
  });
  const waiting = await call(
    "GET",
    `/api/v1/runs/${started.json.runId}?wait=30`,
  );
  expect(waiting.json.status).toBe("waiting");
  expect(waiting.json.approvals).toEqual([
    {
      chatId: started.json.chatId,
      id: expect.any(String),
      input: { command: "ls" },
      provider: expect.any(String),
      title: "Run ls",
      toolName: "runCommand",
    },
  ]);
  const listed = await call("GET", "/api/v1/approvals");
  expect(listed.json.approvals.map((approval) => approval.id)).toContain(
    waiting.json.approvals[0].id,
  );

  const answered = await call(
    "POST",
    `/api/v1/approvals/${encodeURIComponent(waiting.json.approvals[0].id)}`,
    { approved: true },
  );
  expect(answered.json).toEqual({ answered: true });
  const done = await call("GET", `/api/v1/runs/${started.json.runId}?wait=30`);
  expect(done.json).toMatchObject({
    approvals: [],
    status: "finished",
    text: "Approved and done.",
  });

  // A waiting run is stopped, and its approval goes with it.
  const stopped = await call("POST", "/api/v1/runs", {
    prompt: "ask first, then stop",
    chatId: started.json.chatId,
  });
  const next = await call("GET", `/api/v1/runs/${stopped.json.runId}?wait=30`);
  expect(next.json.approvals).toHaveLength(1);
  const previous = await call("GET", `/api/v1/runs/${started.json.runId}`);
  expect(previous.json.approvals).toEqual([]);
  const chat = await call(
    "GET",
    `/api/v1/approvals?chatId=${started.json.chatId}`,
  );
  expect(chat.json.approvals).toEqual(next.json.approvals);
  const stop = await call("POST", `/api/v1/runs/${stopped.json.runId}/stop`);
  expect(stop.json).toMatchObject({ approvals: [], status: "stopped" });

  // One left waiting when the Host stops is interrupted, and nothing waits.
  const left = await call("POST", "/api/v1/runs", {
    prompt: "ask first again",
  });
  await call("GET", `/api/v1/runs/${left.json.runId}?wait=30`);
  await host.close();
  await start();
  const after = await call("GET", `/api/v1/runs/${left.json.runId}`);
  expect(after.json.status).toBe("interrupted");
  expect((await call("GET", "/api/v1/approvals")).json.approvals).toEqual([]);
});

test("a worktree made by one call is a worktree Project, and is finished by another", async () => {
  const repo = mkdtempSync(path.join(os.tmpdir(), "dream-hub-repo-"));
  const git = (...args) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
      { cwd: repo, stdio: "pipe" },
    );
  git("init", "-b", "main");
  writeFileSync(path.join(repo, "README.md"), "hello\n");
  git("add", ".");
  git("commit", "-m", "first");

  const parent = await call("POST", "/api/v1/projects", { path: repo });
  expect(parent.json.created).toBe(true);
  const again = await call("POST", "/api/v1/projects", { path: repo });
  expect(again.json).toMatchObject({
    created: false,
    project: { id: parent.json.project.id },
  });

  const created = await call("POST", "/api/v1/worktrees", {
    branchName: "feature/notes",
    projectId: parent.json.project.id,
  });
  expect(created.status).toBe(200);
  expect(created.json.project).toMatchObject({
    name: `${parent.json.project.name} / feature/notes`,
    worktree: {
      baseRef: "main",
      branch: "feature/notes",
      kind: "worktree",
      managed: true,
      parentProjectId: parent.json.project.id,
    },
  });

  const written = await call(
    "PUT",
    `/api/v1/projects/${created.json.project.id}/file`,
    { content: "from the worktree\n", path: "notes/new.md" },
  );
  expect(written.json).toMatchObject({ created: true, path: "notes/new.md" });
  const read = await call(
    "GET",
    `/api/v1/projects/${created.json.project.id}/file?path=notes/new.md`,
  );
  expect(read.json.content).toBe("from the worktree\n");
  const escaped = await call(
    "PUT",
    `/api/v1/projects/${created.json.project.id}/file`,
    { content: "no", path: "../outside.md" },
  );
  expect(escaped.status).toBe(400);
  const files = await call(
    "GET",
    `/api/v1/projects/${created.json.project.id}/files`,
  );
  expect(files.json.files.map((file) => file.path ?? file)).toEqual(
    expect.arrayContaining(["README.md", "notes/new.md"]),
  );

  // Opening a worktree by its folder: one Dream made keeps its record; one
  // made outside Dream is recorded as a worktree of its main checkout; a
  // detached one is a plain folder.
  const reopened = await call("POST", "/api/v1/projects", {
    path: created.json.project.path,
  });
  expect(reopened.json).toMatchObject({
    created: false,
    project: {
      id: created.json.project.id,
      worktree: { baseRef: "main", branch: "feature/notes" },
    },
  });
  const outside = mkdtempSync(path.join(os.tmpdir(), "dream-hub-listed-"));
  const listedPath = path.join(outside, "listed");
  const detachedPath = path.join(outside, "detached");
  git("worktree", "add", "-q", "-b", "listed", listedPath);
  git("worktree", "add", "-q", "--detach", detachedPath);
  const listed = await call("POST", "/api/v1/projects", { path: listedPath });
  expect(listed.json).toMatchObject({
    created: true,
    project: {
      worktree: {
        baseRef: null,
        branch: "listed",
        managed: false,
        parentProjectId: parent.json.project.id,
      },
    },
  });
  const detached = await call("POST", "/api/v1/projects", {
    path: detachedPath,
  });
  expect(detached.json.project.worktree).toBeNull();

  // A body that is not a JSON object is refused, not read as no options
  // (which would merge and remove).
  const malformed = await fetch(
    `${base}/api/v1/worktrees/${created.json.project.id}/finish`,
    {
      body: "{ merge: false",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "content-type": "application/json",
      },
      method: "POST",
    },
  );
  expect(malformed.status).toBe(400);

  // A link out of the Project is not written through, even one that leads
  // nowhere yet.
  const elsewhere = mkdtempSync(path.join(os.tmpdir(), "dream-hub-outside-"));
  const linked = (name, target) => {
    try {
      symlinkSync(
        target,
        path.join(created.json.project.path, name),
        "junction",
      );
      return true;
    } catch {
      return false;
    }
  };
  if (
    linked("out", elsewhere) &&
    linked("nowhere", path.join(elsewhere, "missing"))
  ) {
    for (const target of ["out/new.md", "nowhere/new.md"]) {
      const refused = await call(
        "PUT",
        `/api/v1/projects/${created.json.project.id}/file`,
        { content: "no", path: target },
      );
      expect(refused.status).toBe(400);
    }
    expect(existsSync(path.join(elsewhere, "new.md"))).toBe(false);
    expect(existsSync(path.join(elsewhere, "missing"))).toBe(false);
    rmSync(path.join(created.json.project.path, "out"));
    rmSync(path.join(created.json.project.path, "nowhere"));
  }

  // Untracked work is not removed without force...
  const refused = await call(
    "POST",
    `/api/v1/worktrees/${created.json.project.id}/finish`,
    { merge: false, remove: true },
  );
  expect(refused.status).toBe(400);
  expect(refused.text).toContain("untracked");

  // ...committed work is merged into its base, then the worktree goes.
  execFileSync("git", ["add", "."], { cwd: created.json.project.path });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-qm",
      "notes",
    ],
    { cwd: created.json.project.path, stdio: "pipe" },
  );
  const finished = await call(
    "POST",
    `/api/v1/worktrees/${created.json.project.id}/finish`,
    { deleteBranch: true },
  );
  expect(finished.text).toContain('"removed":true');
  expect(finished.json.merge.status).toBe("merged");
  expect(
    (await call("GET", `/api/v1/projects/${created.json.project.id}`)).status,
  ).toBe(404);
  expect(
    execFileSync("git", ["show", "main:notes/new.md"], { cwd: repo })
      .toString()
      .trim(),
  ).toBe("from the worktree");
});

test("changes arrive as server-sent events, resumable by cursor", async () => {
  const controller = new AbortController();
  const response = await fetch(`${base}/api/v1/events`, {
    headers: { authorization: `Bearer ${TOKEN}` },
    signal: controller.signal,
  });
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  const nextEvent = async () => {
    for (;;) {
      const end = buffered.indexOf("\n\n");
      if (end >= 0) {
        const block = buffered.slice(0, end);
        buffered = buffered.slice(end + 2);
        if (block.startsWith(":")) continue;
        const field = (name) =>
          block
            .split("\n")
            .find((line) => line.startsWith(`${name}:`))
            ?.slice(name.length + 1)
            .trim();
        return {
          data: JSON.parse(field("data")),
          event: field("event"),
          id: field("id"),
        };
      }
      const { done, value } = await reader.read();
      if (done) throw new Error("The stream ended.");
      buffered += decoder.decode(value, { stream: true });
    }
  };
  // No cursor: a reset, with the cursor to carry on from.
  const reset = await nextEvent();
  expect(reset.event).toBe("reset");

  const created = await call("POST", "/api/v1/projects", {
    kind: "example.events",
  });
  let changed;
  do changed = await nextEvent();
  while (changed.event !== "event" || changed.data.event.kind !== "changes");
  expect(changed.data.event.projects[0].id).toBe(created.json.project.id);
  controller.abort();

  // Resumed from the reset's cursor: the same change again.
  const resumed = await fetch(
    `${base}/api/v1/events?cursor=${encodeURIComponent(reset.id)}`,
    { headers: { authorization: `Bearer ${TOKEN}` } },
  );
  const text = new TextDecoder();
  const resumedReader = resumed.body.getReader();
  let seen = "";
  while (!seen.includes(created.json.project.id)) {
    const { done, value } = await resumedReader.read();
    if (done) break;
    seen += text.decode(value, { stream: true });
  }
  expect(seen).toContain(created.json.project.id);
  await resumedReader.cancel();
});
