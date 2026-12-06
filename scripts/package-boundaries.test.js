// What may import what, across the packages:
//
// - The Protocol (packages/protocol) is what a Host and every client run
//   unchanged: no Node built-in, no DOM or Node global, no React, nothing
//   from the repository outside itself, and no package it does not declare.
// - The renderer (src/) reaches a Host only through the Protocol: nothing it
//   ships imports from electron/. Tests that start a Host may.
// - The Host loads no client's or desktop's code: nothing in its import
//   graph is the desktop's shared code, the renderer, or the desktop's own
//   modules, except the one edge named in HOST_ALLOWED_EDGES.
import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import ts from "typescript";
import { describe, expect, test } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
const rel = (file) => path.relative(root, file).split(path.sep).join("/");

const PACKAGE_DIRS = {
  "@dream/desktop-shared": path.join(root, "packages/desktop-shared/src"),
  "@dream/protocol": path.join(root, "packages/protocol/src"),
};

/** Every source file under `dir`, recursively. */
const sourceFiles = (dir, { tests = false } = {}) =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        /\.(m?js|ts|tsx)$/.test(entry.name) &&
        !entry.name.endsWith(".d.ts") &&
        tests === /\.test\.(m?js|ts|tsx)$/.test(entry.name),
    )
    .map((entry) => path.join(entry.parentPath, entry.name));

/**
 * What a file imports: `runtime` (static, dynamic and re-exports) and
 * `types` (TypeScript type imports and JSDoc `import("...")`).
 */
const importsOf = (file) => {
  const text = fs.readFileSync(file, "utf8");
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : undefined,
  );
  const runtime = [];
  const types = [];
  const visit = (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const typeOnly = ts.isImportDeclaration(node)
        ? node.importClause?.isTypeOnly
        : node.isTypeOnly;
      (typeOnly ? types : runtime).push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require")) &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      runtime.push(node.arguments[0].text);
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      types.push(node.argument.literal.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  for (const match of text.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)) {
    if (!runtime.includes(match[1])) types.push(match[1]);
  }
  return { runtime, source, types };
};

/** The file `specifier` names from `from`, or null for an npm package. */
const resolveImport = (from, specifier) => {
  for (const [name, dir] of Object.entries(PACKAGE_DIRS)) {
    if (specifier === name || specifier.startsWith(`${name}/`))
      return resolveFile(path.join(dir, specifier.slice(name.length + 1)));
  }
  if (specifier.startsWith("@/"))
    return resolveFile(path.join(root, "src", specifier.slice(2)));
  if (!specifier.startsWith(".")) return null;
  return resolveFile(path.resolve(path.dirname(from), specifier));
};

const resolveFile = (base) => {
  for (const candidate of [
    base,
    `${base}.js`,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, "index.ts"),
    path.join(base, "index.js"),
  ]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile())
      return candidate;
  }
  return base;
};

const NODE_BUILTINS = new Set(
  builtinModules.flatMap((name) => [name, `node:${name}`]),
);
/** Globals a Host or a browser has and the other does not. */
const PLATFORM_GLOBALS = new Set([
  "Buffer",
  "__dirname",
  "__filename",
  "document",
  "global",
  "localStorage",
  "navigator",
  "process",
  "require",
  "sessionStorage",
  "window",
]);

/** Platform globals `source` reads, by name. */
const platformGlobalsOf = (source) => {
  const found = new Set();
  const visit = (node) => {
    if (ts.isIdentifier(node) && PLATFORM_GLOBALS.has(node.text)) {
      const parent = node.parent;
      const isName =
        (ts.isPropertyAccessExpression(parent) &&
          parent.name === node &&
          !(
            ts.isIdentifier(parent.expression) &&
            parent.expression.text === "globalThis"
          )) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isBindingElement(parent) && parent.propertyName === node) ||
        (ts.isVariableDeclaration(parent) && parent.name === node) ||
        (ts.isParameter(parent) && parent.name === node);
      if (!isName) found.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...found];
};

describe("the Protocol", () => {
  const dir = PACKAGE_DIRS["@dream/protocol"];
  const manifest = JSON.parse(
    fs.readFileSync(path.join(dir, "..", "package.json"), "utf8"),
  );
  const declared = new Set(Object.keys(manifest.dependencies ?? {}));
  const files = [...sourceFiles(dir), ...sourceFiles(dir, { tests: true })];

  test("imports nothing outside itself but the packages it declares", () => {
    const problems = [];
    for (const file of files) {
      const isTest = /\.test\.js$/.test(file);
      const { runtime, types } = importsOf(file);
      for (const specifier of [...runtime, ...types]) {
        if (NODE_BUILTINS.has(specifier)) {
          // Tests run under Node; the modules they test do not.
          if (!isTest)
            problems.push(`${rel(file)}: Node built-in ${specifier}`);
          continue;
        }
        const target = resolveImport(file, specifier);
        if (target) {
          if (!target.startsWith(`${dir}${path.sep}`))
            problems.push(`${rel(file)}: ${specifier} is outside the package`);
          continue;
        }
        const name = specifier.startsWith("@")
          ? specifier.split("/").slice(0, 2).join("/")
          : specifier.split("/")[0];
        if (name === "vitest" && isTest) continue;
        if (name === "react" || name === "react-dom")
          problems.push(`${rel(file)}: React`);
        else if (!declared.has(name))
          problems.push(`${rel(file)}: ${name} is not a dependency`);
      }
    }
    expect(problems).toEqual([]);
  });

  test("reads no Node or browser global", () => {
    const problems = [];
    for (const file of sourceFiles(dir)) {
      for (const name of platformGlobalsOf(importsOf(file).source))
        problems.push(`${rel(file)}: ${name}`);
    }
    expect(problems).toEqual([]);
  });
});

describe("the desktop's shared code", () => {
  test("runs in the renderer and the desktop's process alike", () => {
    const dir = PACKAGE_DIRS["@dream/desktop-shared"];
    const problems = [];
    for (const file of sourceFiles(dir)) {
      for (const specifier of importsOf(file).runtime) {
        if (NODE_BUILTINS.has(specifier) || specifier === "electron") {
          problems.push(`${rel(file)}: ${specifier}`);
          continue;
        }
        const target = resolveImport(file, specifier);
        if (
          target &&
          !target.startsWith(`${dir}${path.sep}`) &&
          !target.startsWith(`${PACKAGE_DIRS["@dream/protocol"]}${path.sep}`)
        )
          problems.push(`${rel(file)}: ${specifier}`);
      }
      for (const name of platformGlobalsOf(importsOf(file).source).filter(
        (name) => name !== "window" && name !== "navigator",
      ))
        problems.push(`${rel(file)}: ${name}`);
    }
    expect(problems).toEqual([]);
  });
});

describe("the renderer", () => {
  test("imports nothing from electron/ outside a test", () => {
    const electron = path.join(root, "electron");
    const problems = [];
    for (const file of sourceFiles(path.join(root, "src"))) {
      const { runtime, types } = importsOf(file);
      for (const specifier of [...runtime, ...types]) {
        const target = resolveImport(file, specifier);
        if (target?.startsWith(`${electron}${path.sep}`))
          problems.push(`${rel(file)}: ${specifier}`);
      }
    }
    expect(problems).toEqual([]);
  });
});

/**
 * Edges into code that is not the Host's that the Host still has, each
 * with the reason. The shared database module holds the desktop's
 * workspace rows beside the Host's catalog, and opening a database imports
 * a legacy app-state blob through the workspace codec; it goes when the
 * storage engine knows no tables.
 */
const HOST_ALLOWED_EDGES = [
  [
    "electron/persisted-state.js",
    "packages/desktop-shared/src/persisted-state-codec.js",
  ],
];

/** The Host's entry points: its process, in-process start, and workers. */
const HOST_ENTRIES = [
  "electron/host/dream-host.js",
  "electron/host/index.js",
  "electron/persisted-state-worker.js",
  "electron/persisted-state-read-worker.js",
];

/**
 * The modules at the top of electron/ the Host uses; the others there are
 * the desktop's. One the Host comes to need is added here on purpose.
 */
const HOST_TOP_LEVEL = new Set(
  [
    "persisted-state.js",
    "persisted-state-read-worker.js",
    "persisted-state-worker.js",
    "process-sessions.js",
    "process-tree.js",
    "state-read-pool.js",
    "state-save-queue.js",
    "state-writes.js",
    "terminal-output.js",
    "terminal-shells.js",
  ].map((name) => `electron/${name}`),
);

/** Code that is not the Host's: a client's, or the desktop's own. */
const isNotHost = (file) =>
  /^(src|packages\/desktop-shared)\//.test(file) ||
  /^electron\/(connections|ssh)\//.test(file) ||
  (/^electron\/[^/]+$/.test(file) && !HOST_TOP_LEVEL.has(file));

describe("the Host", () => {
  test("loads no client's or desktop's code", () => {
    const seen = new Set();
    const problems = [];
    const stack = HOST_ENTRIES.map((entry) => path.join(root, entry));
    while (stack.length > 0) {
      const file = stack.pop();
      if (seen.has(file)) continue;
      seen.add(file);
      for (const specifier of importsOf(file).runtime) {
        if (specifier === "electron") {
          problems.push(`${rel(file)} -> electron`);
          continue;
        }
        const target = resolveImport(file, specifier);
        if (!target) continue;
        if (!fs.existsSync(target)) {
          problems.push(`${rel(file)} -> ${specifier} (not found)`);
          continue;
        }
        const edge = [rel(file), rel(target)];
        if (
          HOST_ALLOWED_EDGES.some(
            ([from, to]) => from === edge[0] && to === edge[1],
          )
        )
          continue;
        if (isNotHost(edge[1])) problems.push(`${edge[0]} -> ${edge[1]}`);
        stack.push(target);
      }
    }
    expect(seen.size).toBeGreaterThan(100);
    expect(problems).toEqual([]);
  });
});
