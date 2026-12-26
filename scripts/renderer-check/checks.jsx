import { NextIntlClientProvider } from "next-intl";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import "@/app/globals.css";
import { WriteFileChip } from "@/components/ide/assistant-message/chips/write-file-chip";
import { WorktreeComparison } from "@/components/ide/git-actions/worktree-comparison";
import messages from "@/i18n/messages/en.json";
import { apiClient } from "@/lib/api-client";

const root = createRoot(document.getElementById("root"));
const render = (child) =>
  flushSync(() =>
    root.render(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
        {child}
      </NextIntlClientProvider>,
    ),
  );

function check(ok, message) {
  if (!ok)
    throw new Error(`${document.documentElement.className} — ${message}`);
}

async function waitFor(predicate, message) {
  const deadline = performance.now() + 5000;
  while (!predicate()) {
    check(performance.now() < deadline, message);
    await new Promise((resolve) => setTimeout(resolve, 16));
  }
}

async function checkComparison() {
  const requests = [];
  apiClient.gitWorktreeCompareDiff = (_query, { signal }) => {
    const pending = Promise.withResolvers();
    requests.push({ ...pending, signal });
    return pending.promise;
  };
  const compare = {
    aheadCount: 1,
    behindCount: 0,
    baseBranch: "main",
    mainBranch: "main",
    mainClean: true,
    baseExistsLocally: true,
    commits: [],
    files: [
      { path: "demo.ts", addedLines: 1, removedLines: 0, status: "modified" },
    ],
  };
  render(
    <WorktreeComparison
      compare={compare}
      projectPath="/fixture"
      baseRef="main"
    />,
  );
  const button = document.querySelector("button[aria-expanded]");
  const toggle = () => flushSync(() => button.click());
  toggle();
  await waitFor(() => requests.length === 1, "Diff never requested");
  toggle();
  check(
    requests[0].signal.aborted,
    "Closing a pending diff should abort its request",
  );
  toggle();
  await waitFor(
    () => requests.length === 2,
    "Reopening should start a fresh request",
  );
  requests[1].reject(new Error("Fixture read failed"));
  await waitFor(
    () => document.body.innerText.includes("Fixture read failed"),
    "Missing load error",
  );
  toggle();
  toggle();
  await waitFor(() => requests.length === 3, "Reopening an error should retry");
  requests[2].resolve({ diff: "fresh response" });
  await waitFor(
    () => document.body.innerText.includes("fresh response"),
    "Missing delayed diff",
  );
  requests[0].resolve({ diff: "stale response" });
  await new Promise((resolve) => setTimeout(resolve, 32));
  check(
    document.body.innerText.includes("fresh response") &&
      !document.body.innerText.includes("stale response"),
    "Cancelled request overwrote the new diff",
  );
  toggle();
  toggle();
  await new Promise((resolve) => setTimeout(resolve, 32));
  check(
    requests.length === 3 && document.body.innerText.includes("fresh response"),
    "Successful diff should stay cached",
  );
}

const write = { type: "tool-writeFile", input: { filePath: "foo.ts" } };

function checkApproval() {
  const part = {
    ...write,
    state: "approval-requested",
    approval: { id: "sample" },
  };
  const action = (label) =>
    Array.from(document.querySelectorAll("button")).find(
      (b) => b.innerText === label,
    );
  render(<WriteFileChip part={part} />);
  check(
    !action(messages.assistant.reject),
    "Missing approval handler should hide controls",
  );
  const answers = [];
  render(
    <WriteFileChip
      part={part}
      onToolApproval={(answer) => answers.push(answer)}
    />,
  );
  action(messages.assistant.reject)?.click();
  check(
    answers.length === 1 &&
      answers[0].id === "sample" &&
      answers[0].approved === false,
    "Wrong rejection",
  );
  action(messages.assistant.approve)?.click();
  check(
    answers.length === 2 &&
      answers[1].id === "sample" &&
      answers[1].approved &&
      answers[1].scope === "once",
    "Approval should authorize only this call",
  );
}

const patch =
  "diff --git a/foo.ts b/foo.ts\n--- a/foo.ts\n+++ b/foo.ts\n@@ -1 +1 @@\n-old\n+new\n";
const added =
  "diff --git a/foo.ts b/foo.ts\nnew file mode 100644\n--- /dev/null\n+++ b/foo.ts\n@@ -0,0 +1 @@\n+new\n";

async function checkCopies() {
  let copied;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      async writeText(text) {
        copied = text;
      },
    },
  });
  for (const [name, output, expected] of [
    ["content", { content: "abc" }, "abc"],
    ["raw patch", { diff: "raw patch" }, "raw patch"],
    ["parsed patch", { diff: patch }, patch],
    ["new file", { diff: added }, "new\n"],
  ]) {
    copied = null;
    render(
      <WriteFileChip
        key={name}
        defaultExpanded
        part={{ ...write, state: "output-available", output }}
      />,
    );
    document.querySelector("svg.lucide-copy")?.closest("button")?.click();
    await waitFor(() => copied !== null, `No copy from ${name}`);
    check(
      copied === expected,
      `Wrong copy from ${name}: ${JSON.stringify(copied)}`,
    );
  }
}

window.checkRenderer = async () => {
  for (const theme of ["light", "dark"]) {
    document.documentElement.className = theme;
    await checkComparison();
    checkApproval();
    await checkCopies();
    render(null);
  }
};
