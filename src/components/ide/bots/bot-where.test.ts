// Where a Bot runs, as the window says it.
import { expect, test } from "vitest";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import { botWhereOf } from "./bot-where";

const hosts = [
  { id: "box", label: "Build box", target: "me@box" },
  { id: "paired", label: "Studio Mac", target: "" },
];

test("the home host is this computer in the desktop, and the serving computer in a browser", () => {
  expect(botWhereOf(LOCAL_HOST_ID, hosts, true)).toEqual({ kind: "desktop" });
  expect(botWhereOf(LOCAL_HOST_ID, hosts, false)).toEqual({ kind: "served" });
});

test("a host reached over SSH and a paired host are named by their labels", () => {
  expect(botWhereOf("box", hosts, true)).toEqual({
    kind: "ssh",
    label: "Build box",
  });
  expect(botWhereOf("paired", hosts, true)).toEqual({
    kind: "paired",
    label: "Studio Mac",
  });
  // A host this window no longer lists is named by its id.
  expect(botWhereOf("gone", hosts, true)).toEqual({
    kind: "paired",
    label: "gone",
  });
});
