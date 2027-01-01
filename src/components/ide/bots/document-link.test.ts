import { expect, test } from "vitest";
import { resolveDocumentLink } from "./document-link";

test("a document's links start from its own folder", () => {
  expect(resolveDocumentLink("next.md", "notes/index.md")).toBe(
    "notes/next.md",
  );
  expect(resolveDocumentLink("./a/b.csv#rows", "index.md")).toBe("a/b.csv");
  expect(resolveDocumentLink("../sum.md", "notes/index.md")).toBe("sum.md");
});

test("web addresses are kept as they are", () => {
  expect(resolveDocumentLink("https://a.test/x?y#z", "index.md")).toBe(
    "https://a.test/x?y#z",
  );
});

test("a link that leaves the folder or stays in the document leads nowhere", () => {
  for (const href of [
    undefined,
    "",
    "#part",
    "../../secret.txt",
    "/etc/passwd",
    "C:/Windows/system.ini",
    "file:///etc/passwd",
    "javascript:alert(1)",
  ]) {
    expect(resolveDocumentLink(href, "notes/index.md")).toBeNull();
  }
});
