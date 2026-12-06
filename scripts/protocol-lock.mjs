// The Protocol lock (packages/protocol/protocol-lock.json): what a Host and
// its clients have agreed on, written down so a change to it is a decision
// rather than an accident. `pnpm protocol:lock` writes it; the test beside
// this script fails while it differs from the code.
//
// It holds the protocol version and capabilities, every route by method and
// path, every Hub API Operation (binding, scope, reach, input and output as
// JSON Schema), every request schema the Protocol exports, the catalog
// event kinds, the host socket's messages, and every type in
// packages/protocol/src/types/ (printed without comments). Descriptions and
// comments are not in it: changing them changes no contract.
//
// Comparing the lock with the code sorts each difference:
//   refused   a Hub API route or Operation removed, or changed other than by
//             accepting more (an optional input field, one no longer
//             required) or answering more (an output field, one always
//             sent), or by being offered over MCP too. Never written: add an
//             Operation instead.
//   additive  something an older peer can ignore: a route, an Operation, a
//             request schema, an event kind, a message or a type added; a
//             schema accepting or answering more, as above. Needs a
//             capability the lock does not have yet, or a raised version.
//   breaking  anything else removed or changed, or a capability dropped.
//             Needs a raised protocol version.
//   either    a type's text changed. Needs a new capability or a raised
//             version; whoever changes it says which by doing one.
//
// The lock names the zod and TypeScript that wrote it. A new version of
// either may describe the same Protocol in other words; `--tooling` records
// such a rewording, and only while those versions differ from the lock's.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import ts from "typescript";
import { z } from "zod";

const root = path.resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const protocolDir = path.join(root, "packages/protocol");
const sourceDir = path.join(protocolDir, "src");

export const LOCK_PATH = path.join(protocolDir, "protocol-lock.json");
export const LOCK_FILE = "packages/protocol/protocol-lock.json";
const VERSION_FILE = "packages/protocol/src/host-protocol.js";

const toJsonSchema = (schema, io) => {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, {
    io,
    unrepresentable: "any",
  });
  return rest;
};

/** Every file under `dir` (relative to it, with `/`) that `keep` accepts. */
const filesUnder = (dir, keep) =>
  fs
    .readdirSync(dir, { recursive: true })
    .map((file) => String(file).split(path.sep).join("/"))
    .filter(keep)
    .sort();

/**
 * Each type `file` declares, exported or not (an exported type can lean on
 * one that is not), printed without its comments and with its whitespace
 * collapsed, so only a change to the type changes its text.
 */
const typesOf = (file) => {
  const text = fs.readFileSync(file, "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const printer = ts.createPrinter({ removeComments: true });
  const types = {};
  for (const statement of source.statements) {
    if (
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement)
    ) {
      types[statement.name.text] = printer
        .printNode(ts.EmitHint.Unspecified, statement, source)
        .replace(/\s+/g, " ");
    }
  }
  return types;
};

/**
 * The versions of the tools that write a description: another zod or
 * TypeScript may describe the same Protocol in other words.
 */
const describedWith = () => ({
  typescript: ts.version,
  zod: JSON.parse(fs.readFileSync(require.resolve("zod/package.json"), "utf8"))
    .version,
});

/** The Protocol as the code has it now, in the lock's shape. */
export const describeProtocol = async () => {
  const load = (file) => import(`@dream/protocol/${file}`);
  const { HOST_CAPABILITIES, HOST_PROTOCOL_VERSION } =
    await load("host-protocol.js");
  const { HOST_ROUTES } = await load("host-routes.js");
  const { HUB_OPERATION_DEFINITIONS } = await load("hub-operations.js");
  const { CATALOG_EVENT_KINDS } = await load("catalog-events.js");
  const { HOST_SOCKET_MESSAGES } = await load("host-socket-messages.js");

  const routes = {};
  for (const route of Object.values(HOST_ROUTES)) {
    routes[`${route.method} ${route.path}`] = {
      remote: route.remote,
      ...(route.remoteViewActions
        ? { remoteViewActions: [...route.remoteViewActions] }
        : {}),
      ...(route.hub ? { hub: true } : {}),
    };
  }

  const operations = {};
  for (const operation of HUB_OPERATION_DEFINITIONS) {
    const route = HOST_ROUTES[operation.route];
    operations[operation.name] = {
      method: route.method,
      path: route.path,
      scope: operation.scope,
      reach: operation.reach,
      mcp: operation.mcp,
      makesProject: operation.makesProject === true,
      status: operation.status ?? 200,
      input: toJsonSchema(operation.input, "input"),
      output: operation.output
        ? toJsonSchema(operation.output, "output")
        : null,
    };
  }

  const requests = {};
  for (const file of filesUnder(
    sourceDir,
    (file) => file.endsWith(".js") && !file.endsWith(".test.js"),
  )) {
    const module = await load(file);
    for (const [name, value] of Object.entries(module).sort()) {
      if (value instanceof z.ZodType)
        requests[`${file}#${name}`] = toJsonSchema(value, "input");
    }
  }

  const types = {};
  for (const file of filesUnder(path.join(sourceDir, "types"), (file) =>
    file.endsWith(".ts"),
  )) {
    for (const [name, text] of Object.entries(
      typesOf(path.join(sourceDir, "types", file)),
    ))
      types[`types/${file}#${name}`] = text;
  }

  return {
    describedWith: describedWith(),
    version: HOST_PROTOCOL_VERSION,
    capabilities: [...HOST_CAPABILITIES],
    routes,
    operations,
    requests,
    events: [...CATALOG_EVENT_KINDS],
    socket: JSON.parse(JSON.stringify(HOST_SOCKET_MESSAGES)),
    types,
  };
};

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * How JSON Schema `after` relates to `before`, for a value sent the way
 * `io` says: "same"; "changed" when an older peer reading or sending the
 * `before` shape could fail on it; otherwise "additive", which a newer peer
 * may count on only where the other side says it has it. An input is
 * additive when it accepts more (a new optional field, where the object
 * allowed other fields; a field no longer required), an output when it
 * answers more (a new field; a field now always sent).
 * @param {"input" | "output"} io
 */
export const compareSchemas = (before, after, io) => {
  if (isDeepStrictEqual(before, after)) return "same";
  if (!isObject(before) || !isObject(after)) return "changed";
  let result = "same";
  const worse = (next) => {
    if (next === "changed" || result === "changed") result = "changed";
    else if (next === "additive") result = "additive";
  };
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    if (key === "properties") {
      const was = before.properties ?? {};
      const now = after.properties ?? {};
      for (const name of Object.keys(was)) {
        if (!(name in now)) worse("changed");
        else worse(compareSchemas(was[name], now[name], io));
      }
      // An older Host refuses a field its object did not allow: a strict
      // object's, or a key a record did not name before.
      const closed =
        before.additionalProperties === false ||
        (before.properties === undefined &&
          isObject(before.additionalProperties));
      for (const name of Object.keys(now)) {
        if (name in was) continue;
        const required = (after.required ?? []).includes(name);
        worse(io === "input" && (required || closed) ? "changed" : "additive");
      }
    } else if (key === "required") {
      const was = new Set(before.required ?? []);
      const now = new Set(after.required ?? []);
      const known = new Set(Object.keys(before.properties ?? {}));
      const added = [...now].filter((name) => !was.has(name));
      const dropped = [...was].filter((name) => !now.has(name));
      if (io === "input") {
        // Requiring a field breaks a caller that leaves it out; no longer
        // requiring one lets a newer caller leave it out of an older Host.
        if (added.length > 0) worse("changed");
        if (dropped.length > 0) worse("additive");
      } else {
        // Leaving a field out breaks a reader that counts on it; always
        // sending one a reader may count on only from a newer Host.
        if (dropped.length > 0) worse("changed");
        if (added.some((name) => known.has(name))) worse("additive");
      }
    } else if (Array.isArray(before[key]) || Array.isArray(after[key])) {
      const was = before[key];
      const now = after[key];
      if (
        !Array.isArray(was) ||
        !Array.isArray(now) ||
        was.length !== now.length
      )
        worse(isDeepStrictEqual(was, now) ? "same" : "changed");
      else
        for (const [i, item] of was.entries())
          worse(compareSchemas(item, now[i], io));
    } else if (isObject(before[key]) && isObject(after[key])) {
      worse(compareSchemas(before[key], after[key], io));
    } else if (!isDeepStrictEqual(before[key], after[key])) {
      worse("changed");
    }
  }
  return result;
};

/**
 * Each difference between the lock and the code, sorted, and whether the
 * code covers them: a raised version covers anything not refused, a new
 * capability what an older peer can ignore.
 */
export const compareLocks = (locked, current) => {
  const differences = [];
  const add = (sort, what) => differences.push({ sort, what });

  if (current.version < locked.version)
    add("refused", `the protocol version went down to ${current.version}`);
  const versionRaised = current.version > locked.version;
  if (versionRaised)
    add(
      "additive",
      `the protocol version is ${current.version} (was ${locked.version})`,
    );
  const addedCapabilities = current.capabilities.filter(
    (capability) => !locked.capabilities.includes(capability),
  );
  for (const capability of addedCapabilities)
    add("additive", `capability "${capability}" added`);
  for (const capability of locked.capabilities)
    if (!current.capabilities.includes(capability))
      add("breaking", `capability "${capability}" removed`);

  for (const [key, route] of Object.entries(locked.routes)) {
    const now = current.routes[key];
    if (!now) add(route.hub ? "refused" : "breaking", `route ${key} removed`);
    else if (!isDeepStrictEqual(route, now))
      add(route.hub ? "refused" : "breaking", `route ${key} changed`);
  }
  for (const key of Object.keys(current.routes))
    if (!(key in locked.routes)) add("additive", `route ${key} added`);

  for (const [name, operation] of Object.entries(locked.operations)) {
    const now = current.operations[name];
    if (!now) {
      add("refused", `Operation ${name} removed`);
      continue;
    }
    for (const field of [
      "method",
      "path",
      "scope",
      "reach",
      "makesProject",
      "status",
    ])
      if (operation[field] !== now[field])
        add("refused", `Operation ${name}: its ${field} changed`);
    if (operation.mcp !== now.mcp)
      add(
        now.mcp ? "additive" : "refused",
        `Operation ${name}: ${now.mcp ? "offered" : "no longer offered"} over MCP`,
      );
    for (const io of ["input", "output"]) {
      const was = operation[io];
      const is = now[io];
      const result =
        was === null || is === null
          ? was === is
            ? "same"
            : "changed"
          : compareSchemas(was, is, io);
      if (result === "additive")
        add("additive", `Operation ${name}: its ${io} gained a field`);
      else if (result === "changed")
        add("refused", `Operation ${name}: its ${io} changed`);
    }
  }
  for (const name of Object.keys(current.operations))
    if (!(name in locked.operations))
      add("additive", `Operation ${name} added`);

  for (const [key, schema] of Object.entries(locked.requests)) {
    const now = current.requests[key];
    if (!now) {
      add("breaking", `request schema ${key} removed`);
      continue;
    }
    const result = compareSchemas(schema, now, "input");
    if (result === "additive")
      add("additive", `request schema ${key} gained an optional field`);
    else if (result === "changed")
      add("breaking", `request schema ${key} changed`);
  }
  for (const key of Object.keys(current.requests))
    if (!(key in locked.requests))
      add("additive", `request schema ${key} added`);

  for (const kind of locked.events)
    if (!current.events.includes(kind))
      add("breaking", `event kind "${kind}" removed`);
  for (const kind of current.events)
    if (!locked.events.includes(kind))
      add("additive", `event kind "${kind}" added`);

  const messages = (socket) =>
    Object.entries(socket).flatMap(([channel, sides]) =>
      Object.entries(sides).flatMap(([side, types]) =>
        types.map((type) => `${channel} ${type} (${side})`),
      ),
    );
  const lockedMessages = messages(locked.socket);
  const currentMessages = messages(current.socket);
  for (const message of lockedMessages)
    if (!currentMessages.includes(message))
      add("breaking", `socket message ${message} removed`);
  for (const message of currentMessages)
    if (!lockedMessages.includes(message))
      add("additive", `socket message ${message} added`);

  for (const [key, text] of Object.entries(locked.types)) {
    if (!(key in current.types)) add("breaking", `type ${key} removed`);
    else if (current.types[key] !== text) add("either", `type ${key} changed`);
  }
  for (const key of Object.keys(current.types))
    if (!(key in locked.types)) add("additive", `type ${key} added`);

  const has = (sort) => differences.some((entry) => entry.sort === sort);
  const capabilityAdded = addedCapabilities.length > 0;
  const covered =
    !has("refused") &&
    (versionRaised ||
      (!has("breaking") && (capabilityAdded || differences.length === 0)));
  const toolingChanged = !isDeepStrictEqual(
    locked.describedWith,
    current.describedWith,
  );
  return {
    capabilityAdded,
    covered,
    differences,
    toolingChanged,
    versionRaised,
    describedWith: { locked: locked.describedWith, now: current.describedWith },
  };
};

/** What a comparison found, and what to decide, for a person to read. */
export const explain = ({
  covered,
  describedWith,
  differences,
  toolingChanged,
  versionRaised,
}) => {
  const tooling = toolingChanged
    ? `zod or TypeScript changed since the lock was written (${JSON.stringify(describedWith.locked)}, now ${JSON.stringify(describedWith.now)}).`
    : null;
  if (differences.length === 0)
    return tooling
      ? `${tooling} The Protocol is described the same way: run \`pnpm protocol:lock\` to record the versions.`
      : "The Protocol matches its lock.";
  const lines = [
    `The Protocol differs from its lock (${LOCK_FILE}):`,
    ...differences.map(({ sort, what }) => `  ${sort.padEnd(9)} ${what}`),
    "",
  ];
  const sorts = new Set(differences.map(({ sort }) => sort));
  if (tooling && !covered)
    lines.push(
      `${tooling} If every difference above is only how the new versions describe the same Protocol, run \`pnpm protocol:lock --tooling\` to record it; otherwise decide as below.`,
    );
  if (sorts.has("refused"))
    lines.push(
      "Refused: within /api/v1 a Hub API Operation may accept more and answer more (an optional input field, one no longer required, a new output field, one always sent, being offered over MCP too), and nothing else. Add a new Operation rather than change or remove one.",
    );
  else if (covered)
    lines.push(
      `Covered by ${versionRaised ? "the raised protocol version" : "the new capability"}: run \`pnpm protocol:lock\` to record it.`,
    );
  else if (sorts.has("breaking"))
    lines.push(
      `An older peer cannot ignore this. Raise HOST_PROTOCOL_VERSION (and SUPPORTED_HOST_PROTOCOLS) in ${VERSION_FILE}, then run \`pnpm protocol:lock\`.`,
    );
  else
    lines.push(
      `Decide whether an older peer can ignore this. If it can, add a capability naming it to HOST_CAPABILITIES in ${VERSION_FILE}; if it cannot, raise HOST_PROTOCOL_VERSION there. Then run \`pnpm protocol:lock\`.`,
    );
  return lines.join("\n");
};

export const readLock = () => JSON.parse(fs.readFileSync(LOCK_PATH, "utf8"));

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(import.meta.filename);

if (isMain) {
  const current = await describeProtocol();
  if (!fs.existsSync(LOCK_PATH)) {
    fs.writeFileSync(LOCK_PATH, `${JSON.stringify(current, null, 2)}\n`);
    console.log(`Wrote ${LOCK_FILE}.`);
  } else {
    const result = compareLocks(readLock(), current);
    // A new zod or TypeScript may word the same Protocol differently; only a
    // person can tell, and says so with --tooling.
    const reworded =
      result.toolingChanged && process.argv.includes("--tooling");
    if (!result.covered && !reworded) {
      console.error(explain(result));
      process.exit(1);
    }
    fs.writeFileSync(LOCK_PATH, `${JSON.stringify(current, null, 2)}\n`);
    console.log(
      result.differences.length
        ? `${explain(result)}\nWrote ${LOCK_FILE}.`
        : `${LOCK_FILE} already matches the Protocol.`,
    );
  }
}
