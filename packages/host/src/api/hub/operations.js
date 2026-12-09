// What each Hub API Operation runs on the Hub service (host/hub.js). The
// Operations themselves (name, route, scope, reach, input and output) are
// the Protocol's (@dream/protocol/hub-operations.js); hub-routes.js
// registers their HTTP binding and hub-mcp.js their MCP binding from the
// rows here, which are those with what each runs.
import { HUB_OPERATION_DEFINITIONS } from "@dream/protocol/hub-operations.js";
import { PROVIDER_IDS } from "@dream/protocol/provider-capabilities.js";
import { z } from "zod";

/**
 * @typedef {{
 *   principal: { scopes: readonly string[] },
 *   grant: ReturnType<typeof import("../../host/auth/grants.js").grantOf>,
 *   origin: string | null,
 *   signal?: AbortSignal,
 *   mayManage: boolean,
 *   streamEvents?: (options: { cursor: string | null, kinds: string[] | null }) => Response,
 * }} OperationContext
 *   `grant`: what the caller's credential allows (host/auth/grants.js).
 *   `origin`: the client that asked, named in the catalog events its
 *   writes make. `mayManage`: whether the caller may manage the Host.
 *   `streamEvents`: the catalog channel as server-sent events (HTTP only).
 */

/**
 * @typedef {import("@dream/protocol/hub-operations.js").HubOperationDefinition & {
 *   run: (hub: ReturnType<typeof import("../../host/hub.js").createHub>, input: any, context: OperationContext) => unknown,
 * }} HubOperation
 */

/**
 * Each Operation's work, by name.
 * @type {Record<string, HubOperation["run"]>}
 */
const RUNS = {
  "host.describe": (hub, _input, { grant }) => hub.describe({ grant }),
  "models.list": (hub) => hub.listModels(),
  "projects.list": (hub, input, { grant }) =>
    hub.listProjects(input, { grant }),
  "projects.get": (hub, input) => hub.getProject(input),
  "projects.create": (hub, input, { grant, origin }) =>
    hub.createProject(input, { grant, origin }),
  "projects.update": (hub, input, { origin }) =>
    hub.updateProject(input, { origin }),
  "projects.remove": (hub, input, { origin }) =>
    hub.removeProject(input, { origin }),
  "chats.list": (hub, input, { grant }) => hub.listChats(input, { grant }),
  "chats.get": (hub, input) => hub.getChat(input),
  "chats.create": (hub, input, { grant, origin }) =>
    hub.createChat(input, { grant, origin }),
  "chats.remove": (hub, input, { origin }) => hub.removeChat(input, { origin }),
  "runs.start": (hub, input, { grant, origin }) =>
    hub.startRun(input, { grant, origin }),
  "runs.get": (hub, input, { signal }) => hub.getRun(input, { signal }),
  "runs.stop": (hub, input) => hub.stopRun(input),
  "runs.events": async (hub, input) =>
    (await hub.runEvents(input)) ?? new Response(null, { status: 204 }),
  "approvals.list": (hub, input, { grant }) =>
    hub.listApprovals(input, { grant }),
  "approvals.answer": (hub, input) => hub.answerApproval(input),
  "worktrees.create": (hub, input, { grant, origin }) =>
    hub.createWorktree(input, { grant, origin }),
  "worktrees.finish": (hub, input, { grant, origin }) =>
    hub.finishWorktree(input, { grant, origin }),
  "files.list": (hub, input, { signal }) => hub.listFiles(input, { signal }),
  "files.read": (hub, input) => hub.readFile(input),
  "files.write": (hub, input) => hub.writeFile(input),
  "events.subscribe": (_hub, input, { streamEvents }) => {
    // The stream is narrowed to the caller's reach (hub-routes.js).
    if (!streamEvents) throw new Error("Events are served over HTTP.");
    return streamEvents({
      cursor: input.cursor ?? null,
      kinds: input.kinds ?? null,
    });
  },
  "settings.get": (hub, _input, { mayManage }) =>
    hub.readSettings({ secrets: mayManage }),
  "settings.update": (hub, input, { origin }) =>
    hub.updateSettings(input, { origin }),
};

for (const definition of HUB_OPERATION_DEFINITIONS) {
  if (!RUNS[definition.name])
    throw new Error(`The Hub Operation ${definition.name} runs nothing.`);
}
for (const name of Object.keys(RUNS)) {
  if (!HUB_OPERATION_DEFINITIONS.some((definition) => definition.name === name))
    throw new Error(`${name} is not a Hub Operation.`);
}

/** @type {readonly HubOperation[]} */
export const HUB_OPERATIONS = Object.freeze(
  HUB_OPERATION_DEFINITIONS.map((definition) => ({
    ...definition,
    run: RUNS[definition.name],
  })),
);

// ---------------------------------------------------------------------------
// A turn's Operations: what an agent in a Chat run may do with its own
// conversation (the orchestration tools). Offered only to that turn, over
// its own MCP scope (api/chat/delegation.js), by `tool` name, with no HTTP
// row. They run on the Host's catalog, run scheduler and Providers, for
// `turn`: the run, and `active`, which throws once the turn has ended.
// What they reach is the turn's Chat and the tasks it delegated.
// ---------------------------------------------------------------------------

/**
 * @typedef {{
 *   catalog: any,
 *   scheduler: any,
 *   providers: { get: (id: string) => any, list: () => any[] },
 * }} TurnServices
 * @typedef {{
 *   name: string,
 *   tool: string,
 *   description: string,
 *   input: z.ZodObject<any>,
 *   run: (services: TurnServices, input: any, context: { turn: { run: { id: string, chatId: string }, active: () => void } }) => unknown,
 * }} TurnOperation
 */

const providerId = z.enum(PROVIDER_IDS);

/** One of the turn's delegated tasks, or a refusal. */
const ownedTask = async (catalog, chatId, id) => {
  const task = (await catalog.runs.delegatedTasks(chatId)).find(
    (entry) => entry.id === id,
  );
  if (!task) throw new Error("Task does not belong to this conversation.");
  return task;
};

/** @type {readonly TurnOperation[]} */
export const TURN_OPERATIONS = Object.freeze([
  {
    name: "agents.capabilities",
    tool: "orchestration_capabilities",
    description:
      "List agent providers, readiness and whether they can delegate. Pass a provider to look up its available model IDs and names before delegating.",
    input: z.object({ provider: providerId.optional() }),
    run: async ({ providers }, { provider: target }) => {
      const selected = target ? [providers.get(target)] : providers.list();
      return Promise.all(
        selected.map(async (provider) => {
          const unavailable = (await provider.checkReady())?.message ?? null;
          const capabilities = {
            provider: provider.id,
            canDelegate: provider.mcp,
            unavailable,
          };
          if (!target || unavailable) return capabilities;
          const { models, error } = await provider.fetchModels();
          return {
            ...capabilities,
            models: models.map(({ id, label }) => ({ id, label })),
            modelError: error ?? null,
          };
        }),
      );
    },
  },
  {
    name: "tasks.delegate",
    tool: "delegate_task",
    description:
      "Start a durable task on another agent provider in this project. Tasks share files: give independent scopes to avoid conflicts. Returns an ID immediately; use task_status for results. Parent Stop stops children. Child permissions cannot exceed the parent.",
    input: z.object({
      key: z
        .string()
        .min(1)
        .max(200)
        .describe(
          "Stable task key. Reuse it when retrying the same delegation.",
        ),
      provider: providerId,
      model: z
        .string()
        .min(1)
        .describe(
          "Exact model ID from orchestration_capabilities with the target provider.",
        ),
      prompt: z
        .string()
        .min(1)
        .max(100_000)
        .describe(
          "Self-contained task and context. Child shares project files, not parent conversation.",
        ),
      permissionMode: z
        .enum(["ask", "auto-accept-edits", "full-access"])
        .optional(),
    }),
    run: async ({ catalog, providers, scheduler }, input, { turn }) => {
      const provider = providers.get(input.provider);
      const unavailable = await provider.checkReady();
      if (unavailable) throw new Error(unavailable.message);
      if (input.provider === "antigravity") {
        const { models } = await provider.fetchModels();
        const model = input.model.trim().toLowerCase();
        const known = models.some(
          ({ id, label }) =>
            id.toLowerCase() === model || label.toLowerCase() === model,
        );
        if (models.length > 0 && !known) {
          throw new Error(
            `Invalid Antigravity model ${JSON.stringify(input.model)}. Available model IDs: ${models.map(({ id }) => id).join(", ")}.`,
          );
        }
      }
      turn.active();
      const receipt = await catalog.runs.mutateRunQueue({
        type: "delegate",
        chatId: turn.run.chatId,
        id: turn.run.id,
        request: input,
      });
      scheduler.dispatch(receipt.childChatId);
      return receipt;
    },
  },
  {
    name: "tasks.status",
    tool: "task_status",
    description:
      "List this conversation's delegated tasks, or fetch one task and its latest assistant answer. Poll while queued/running/waiting; results remain available in future turns and after restart.",
    input: z.object({ id: z.string().min(1).optional() }),
    run: async ({ catalog }, { id }, { turn }) => {
      if (!id) return catalog.runs.delegatedTasks(turn.run.chatId);
      const task = await ownedTask(catalog, turn.run.chatId, id);
      const page = await catalog.transcriptPage({
        chatId: task.childChatId,
        limit: 40,
      });
      const answer = page.messages.findLast(
        (message) => message.role === "assistant",
      );
      const text =
        answer?.parts
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("\n") ?? "";
      return {
        ...task,
        result: text.slice(-64_000),
        truncated: text.length > 64_000,
        complete: task.status === "completed",
      };
    },
  },
  {
    name: "tasks.cancel",
    tool: "task_cancel",
    description:
      "Stop a delegated task and its descendants, cancelling work that has not started.",
    input: z.object({ id: z.string().min(1) }),
    run: async ({ catalog, scheduler }, { id }, { turn }) => {
      const task = await ownedTask(catalog, turn.run.chatId, id);
      await scheduler.cancelTask(task.childChatId);
      return ownedTask(catalog, turn.run.chatId, id);
    },
  },
]);
