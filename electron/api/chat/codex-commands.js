// Codex's Agent commands, run as app-server requests on the chat's thread
// (the catalog's entries are commands/codex-commands.js). A command either
// answers at once (`reply`: the goal's status, a goal paused or cleared, the
// usage limits, the MCP servers), is sent as an ordinary turn with a prompt
// in place of the message (`prompt`: `/init`), or starts work Codex runs
// itself:
// - `turn`: one turn (`/compact`, `/review`), followed as any turn is;
// - `goal`: Codex starts a turn itself, and the next one after each while the
//   goal is active, until it is complete, paused, blocked or out of budget.
// Goals exist only on persistent threads.

import { existsSync } from "node:fs";
import path from "node:path";

const GOAL_STATUS_LABELS = {
  active: "active",
  blocked: "blocked",
  budgetLimited: "stopped: its token budget is used up",
  complete: "complete",
  paused: "paused",
  usageLimited: "stopped: the usage limit was reached",
};

export const describeGoalStatus = (status) =>
  GOAL_STATUS_LABELS[status] ?? String(status ?? "unknown");

/** The goal as the transcript shows it. */
export const describeGoal = (goal) => {
  if (!goal) return "No goal is set.";
  const lines = [
    `Goal: ${goal.objective}`,
    `Status: ${describeGoalStatus(goal.status)}`,
  ];
  if (typeof goal.tokensUsed === "number" && goal.tokensUsed > 0) {
    const budget =
      typeof goal.tokenBudget === "number"
        ? ` of ${goal.tokenBudget.toLocaleString("en-US")}`
        : "";
    lines.push(
      `Tokens used: ${goal.tokensUsed.toLocaleString("en-US")}${budget}`,
    );
  }
  return lines.join("\n");
};

/** Whether Codex keeps starting turns for a goal in `status`. */
export const isGoalRunning = (status) => status === "active";

const RESET_FORMAT = {
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  month: "short",
};

const describeWindowLength = (minutes) => {
  if (typeof minutes !== "number" || minutes <= 0) return "Usage";
  if (minutes === 10_080) return "Weekly";
  if (minutes % 1_440 === 0) return `${minutes / 1_440}-day`;
  if (minutes % 60 === 0) return `${minutes / 60}-hour`;
  return `${minutes}-minute`;
};

const describeWindow = (window) => {
  const resets =
    typeof window.resetsAt === "number"
      ? `, resets ${new Date(window.resetsAt * 1000).toLocaleString("en-US", RESET_FORMAT)}`
      : "";
  return `${describeWindowLength(window.windowDurationMins)} limit: ${Math.round(window.usedPercent)}% used${resets}`;
};

/** The account's usage limits as `/status` shows them. */
export const describeRateLimits = (response) => {
  const snapshots = Object.values(response?.rateLimitsByLimitId ?? {}).filter(
    Boolean,
  );
  if (!snapshots.length && response?.rateLimits) {
    snapshots.push(response.rateLimits);
  }
  if (!snapshots.length) return "Codex reported no usage limits.";
  const lines = [];
  const plan = snapshots.find((snapshot) => snapshot.planType)?.planType;
  if (plan && plan !== "unknown") lines.push(`Plan: ${plan}`);
  for (const snapshot of snapshots) {
    const prefix =
      snapshots.length > 1
        ? `${snapshot.limitName ?? snapshot.limitId ?? "Codex"}: `
        : "";
    for (const window of [snapshot.primary, snapshot.secondary]) {
      if (window) lines.push(`${prefix}${describeWindow(window)}`);
    }
    if (snapshot.rateLimitReachedType) {
      lines.push(`${prefix}Limit reached`);
    }
    if (snapshot.credits?.unlimited) {
      lines.push(`${prefix}Credits: unlimited`);
    } else if (snapshot.credits?.hasCredits && snapshot.credits.balance) {
      lines.push(`${prefix}Credits: ${snapshot.credits.balance}`);
    }
  }
  const resets = response?.rateLimitResetCredits?.availableCount;
  if (typeof resets === "number" && resets > 0) {
    lines.push(`Limit resets available: ${resets}`);
  }
  return lines.join("\n");
};

const MCP_STATUS_LABELS = {
  authenticationRequired: "needs sign-in",
  cancelled: "cancelled",
  connected: "connected",
  disabled: "disabled",
  failed: "failed",
  notStarted: "not started",
  starting: "starting",
};

/** The MCP servers as `/mcp` shows them, one line each. */
export const describeMcpServers = (servers) => {
  if (!servers.length) return "Codex has no MCP servers.";
  return servers
    .map((server) => {
      const status =
        MCP_STATUS_LABELS[server.runtimeStatus] ??
        (server.toolsError ? "failed" : "unknown");
      const toolCount = Object.keys(server.tools ?? {}).length;
      const tools =
        status === "connected"
          ? `, ${toolCount} ${toolCount === 1 ? "tool" : "tools"}`
          : "";
      return `${server.name}: ${status}${tools}`;
    })
    .join("\n");
};

const MCP_PAGE_LIMIT = 20;

const listMcpServers = async (client, threadId) => {
  const servers = [];
  let cursor = null;
  for (let page = 0; page < MCP_PAGE_LIMIT; page++) {
    const response = await client.sendRequest("mcpServerStatus/list", {
      ...(cursor ? { cursor } : {}),
      detail: "toolsAndAuthOnly",
      threadId,
    });
    servers.push(...(response?.data ?? []));
    cursor = response?.nextCursor ?? null;
    if (!cursor) break;
  }
  return servers;
};

// Codex's terminal app sends a prompt like this for `/init`; the app server
// has no request for it.
export const INIT_PROMPT =
  "Create an AGENTS.md file at the root of this repository: a concise guide for contributors and coding agents. Look through the project first. Then cover, under clear headings, whatever applies: how the project is laid out; how to build, run and test it; the coding style and naming conventions; how tests are organised; and how commits and pull requests are written. Keep it short and specific to this repository, and leave out anything you could not confirm from the project itself.";

const GOAL_SUBCOMMANDS = new Set(["status", "pause", "resume", "clear"]);

/**
 * Starts `command` on `threadId`.
 *
 * @param {{
 *   client: { sendRequest: (method: string, params: object) => Promise<any> },
 *   command: { name: string, arguments: string },
 *   projectPath: string,
 *   threadId: string,
 * }} options
 * @returns {Promise<
 *   | { kind: "reply", text: string }
 *   | { kind: "prompt", text: string }
 *   | { kind: "turn", turnId: string | null }
 *   | { kind: "goal", goal: any }
 * >}
 */
export const startCodexCommand = async ({
  client,
  command,
  projectPath,
  threadId,
}) => {
  const args = command.arguments.trim();

  if (command.name === "goal") {
    const action = GOAL_SUBCOMMANDS.has(args.toLowerCase())
      ? args.toLowerCase()
      : args
        ? "set"
        : "status";
    if (action === "status") {
      const { goal } = await client.sendRequest("thread/goal/get", {
        threadId,
      });
      return { kind: "reply", text: describeGoal(goal) };
    }
    if (action === "clear") {
      await client.sendRequest("thread/goal/clear", {
        origin: "user",
        threadId,
      });
      return { kind: "reply", text: "Goal cleared." };
    }
    if (action === "pause") {
      const { goal } = await client.sendRequest("thread/goal/set", {
        origin: "user",
        status: "paused",
        threadId,
      });
      return { kind: "reply", text: describeGoal(goal) };
    }
    const { goal } = await client.sendRequest("thread/goal/set", {
      origin: "user",
      threadId,
      ...(action === "set" ? { objective: args } : {}),
      status: "active",
    });
    return { goal, kind: "goal" };
  }

  if (command.name === "compact") {
    await client.sendRequest("thread/compact/start", { threadId });
    return { kind: "turn", turnId: null };
  }

  if (command.name === "review") {
    const response = await client.sendRequest("review/start", {
      delivery: "inline",
      target: args
        ? { instructions: args, type: "custom" }
        : { type: "uncommittedChanges" },
      threadId,
    });
    return { kind: "turn", turnId: response?.turn?.id ?? null };
  }

  if (command.name === "status") {
    const response = await client.sendRequest("account/rateLimits/read", {});
    return { kind: "reply", text: describeRateLimits(response) };
  }

  if (command.name === "mcp") {
    const servers = await listMcpServers(client, threadId);
    return { kind: "reply", text: describeMcpServers(servers) };
  }

  if (command.name === "init") {
    // As in Codex's terminal app, an existing guide is left alone.
    if (projectPath && existsSync(path.join(projectPath, "AGENTS.md"))) {
      return {
        kind: "reply",
        text: "This project already has an AGENTS.md, so it was left unchanged.",
      };
    }
    return { kind: "prompt", text: INIT_PROMPT };
  }

  throw new Error(`Codex has no /${command.name} command.`);
};
