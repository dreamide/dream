// Each Bot's profile keeps the tab it showed last.
import { beforeEach, expect, test } from "vitest";
import { botProfileKey, useBotProfile } from "./bot-panels";

beforeEach(() => {
  useBotProfile.setState({ tabs: {} });
});

test("each Bot keeps its own tab", () => {
  const { setTab } = useBotProfile.getState();
  setTab("h1", "a", "memory");
  setTab("h1", "b", "schedules");
  expect(useBotProfile.getState().tabs).toEqual({
    [botProfileKey("h1", "a")]: "memory",
    [botProfileKey("h1", "b")]: "schedules",
  });
});

test("choosing the tab already shown changes nothing", () => {
  const { setTab } = useBotProfile.getState();
  setTab("h1", "a", "settings");
  const before = useBotProfile.getState().tabs;
  setTab("h1", "a", "settings");
  expect(useBotProfile.getState().tabs).toBe(before);
});
