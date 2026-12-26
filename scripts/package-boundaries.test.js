// What may import what, across the packages:
//
// - The Protocol (packages/protocol) is what a Host and every client run
//   unchanged: no Node built-in, no DOM or Node global, no React, nothing
//   from the repository outside itself, and no package it does not declare.
// - The renderer (src/) reaches a Host only through the Protocol: nothing it
//   ships imports from electron/ or the Host package. Tests that start a
//   Host may, through the Host's public entries.
// - The Host (packages/host) loads nothing but itself, the Protocol and the
//   packages it declares, none of them a renderer's or Electron's; the
//   desktop and the renderer reach it only through its public entries.
import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import ts from "typescript";
import { describe, expect, test } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
const rel = (file) => path.relative(root, file).split(path.sep).join("/");

const PACKAGE_DIRS = {
  "@dream/desktop-shared": path.join(root, "packages/desktop-shared/src"),
  "@dream/host": path.join(root, "packages/host/src"),
  "@dream/protocol": path.join(root, "packages/protocol/src"),
  "@dream/relay": path.join(root, "packages/relay/src"),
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
  test("imports nothing from electron/ or the Host outside a test", () => {
    const electron = path.join(root, "electron");
    const host = path.join(root, "packages", "host");
    const problems = [];
    for (const file of sourceFiles(path.join(root, "src"))) {
      const { runtime, types } = importsOf(file);
      for (const specifier of [...runtime, ...types]) {
        const target = resolveImport(file, specifier);
        if (
          target?.startsWith(`${electron}${path.sep}`) ||
          target?.startsWith(`${host}${path.sep}`)
        )
          problems.push(`${rel(file)}: ${specifier}`);
      }
    }
    expect(problems).toEqual([]);
  });
});

/** The Host's entry points: its process, in-process start, and workers. */
const HOST_ENTRIES = [
  "packages/host/src/host/dream-host.js",
  "packages/host/src/index.js",
  "packages/host/src/state.js",
  "packages/host/src/storage/index.js",
  "packages/host/src/host/catalog-save-worker.js",
  "packages/host/src/host/catalog-read-worker.js",
];

/** The public entries of @dream/host, as its `exports` map has them. */
const HOST_PUBLIC = new Set([
  "@dream/host",
  "@dream/host/state",
  "@dream/host/storage",
]);

describe("the Host", () => {
  const dir = PACKAGE_DIRS["@dream/host"];
  const protocol = PACKAGE_DIRS["@dream/protocol"];
  const manifest = JSON.parse(
    fs.readFileSync(path.join(dir, "..", "package.json"), "utf8"),
  );
  const declared = new Set(Object.keys(manifest.dependencies ?? {}));
  const protocolDeclared = new Set(
    Object.keys(
      JSON.parse(
        fs.readFileSync(path.join(protocol, "..", "package.json"), "utf8"),
      ).dependencies ?? {},
    ),
  );

  test("loads nothing but itself, the Protocol and the packages it declares", () => {
    const seen = new Set();
    const problems = [];
    const stack = HOST_ENTRIES.map((entry) => path.join(root, entry));
    while (stack.length > 0) {
      const file = stack.pop();
      if (seen.has(file)) continue;
      seen.add(file);
      for (const specifier of importsOf(file).runtime) {
        if (NODE_BUILTINS.has(specifier) || specifier.startsWith("node:"))
          continue;
        const target = resolveImport(file, specifier);
        if (!target) {
          const name = specifier.startsWith("@")
            ? specifier.split("/").slice(0, 2).join("/")
            : specifier.split("/")[0];
          const owner = file.startsWith(`${protocol}${path.sep}`)
            ? protocolDeclared
            : declared;
          if (!owner.has(name))
            problems.push(`${rel(file)} -> ${name} (not a dependency)`);
          continue;
        }
        if (!fs.existsSync(target)) {
          problems.push(`${rel(file)} -> ${specifier} (not found)`);
          continue;
        }
        if (
          !target.startsWith(`${dir}${path.sep}`) &&
          !target.startsWith(`${protocol}${path.sep}`)
        ) {
          problems.push(`${rel(file)} -> ${rel(target)}`);
          continue;
        }
        stack.push(target);
      }
    }
    expect(seen.size).toBeGreaterThan(200);
    expect(problems).toEqual([]);
  });

  test("lists no renderer or Electron dependency", () => {
    const client =
      /^(electron|electron-.*|react|react-dom|next-intl|sonner|@base-ui\/.*|@xterm\/.*|@codemirror\/.*|@dream\/desktop-shared)$/;
    expect(
      Object.keys({
        ...manifest.dependencies,
        ...manifest.devDependencies,
      }).filter((name) => client.test(name)),
    ).toEqual([]);
  });

  test("the desktop and the renderer reach it only through its public entries", () => {
    const problems = [];
    for (const area of ["electron", "src", "scripts"]) {
      const files = [
        ...sourceFiles(path.join(root, area)),
        ...sourceFiles(path.join(root, area), { tests: true }),
      ];
      for (const file of files) {
        const { runtime, types } = importsOf(file);
        for (const specifier of [...runtime, ...types]) {
          if (specifier.startsWith("@dream/host")) {
            if (!HOST_PUBLIC.has(specifier))
              problems.push(`${rel(file)}: ${specifier}`);
            continue;
          }
          const target = resolveImport(file, specifier);
          if (target?.startsWith(`${dir}${path.sep}`))
            problems.push(`${rel(file)}: ${specifier}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });
});

describe("the Relay", () => {
  const dir = PACKAGE_DIRS["@dream/relay"];
  const manifest = JSON.parse(
    fs.readFileSync(path.join(dir, "..", "package.json"), "utf8"),
  );
  const declared = new Set(Object.keys(manifest.dependencies ?? {}));

  test("imports nothing outside itself but Node built-ins and declared dependencies", () => {
    const problems = [];
    for (const file of sourceFiles(dir)) {
      const { runtime, types } = importsOf(file);
      for (const specifier of [...runtime, ...types]) {
        if (NODE_BUILTINS.has(specifier) || specifier.startsWith("node:"))
          continue;
        const target = resolveImport(file, specifier);
        if (target) {
          if (!target.startsWith(`${dir}${path.sep}`))
            problems.push(`${rel(file)}: ${specifier} is outside the package`);
          continue;
        }
        const name = specifier.startsWith("@")
          ? specifier.split("/").slice(0, 2).join("/")
          : specifier.split("/")[0];
        if (!declared.has(name))
          problems.push(`${rel(file)}: ${name} is not a dependency`);
      }
    }
    expect(problems).toEqual([]);
  });

  test("lists no renderer, Electron, or Host dependency", () => {
    const forbidden =
      /^(electron|electron-.*|react|react-dom|@dream\/host|@dream\/desktop-shared)$/;
    expect(
      Object.keys({
        ...manifest.dependencies,
        ...manifest.devDependencies,
      }).filter((name) => forbidden.test(name)),
    ).toEqual([]);
  });
});

test("the IDE store does not load the chat runtime through its dependencies", () => {
  const store = path.join(root, "src/components/ide/ide-store.ts");
  const chat = path.join(root, "src/components/ide/chat/chat-runtime.ts");
  const seen = new Set();
  const visit = (file, chain) => {
    if (file === chat) throw new Error([...chain, rel(file)].join(" -> "));
    if (seen.has(file) || !/\.[jt]sx?$/.test(file) || !fs.existsSync(file))
      return;
    seen.add(file);
    for (const specifier of importsOf(file).runtime) {
      const dependency = resolveImport(file, specifier);
      if (dependency) visit(dependency, [...chain, rel(file)]);
    }
  };
  expect(fs.existsSync(store)).toBe(true);
  expect(fs.existsSync(chat)).toBe(true);
  visit(store, []);
});
