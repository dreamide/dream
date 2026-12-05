// A Bot's right-panel views in rail order, and which views belong to a Bot.
import { expect, test } from "vitest";
import { isBotPanelView } from "../project-kind";
import { BOT_PANEL_VIEWS } from "./bot-panels";

test("Bot right-panel views are activity, schedules and identity", () => {
  expect(BOT_PANEL_VIEWS).toEqual([
    "botActivity",
    "botSchedules",
    "botIdentity",
  ]);
  for (const view of BOT_PANEL_VIEWS) {
    expect(isBotPanelView(view)).toBe(true);
  }
  for (const view of [
    "explorer",
    "browser",
    "terminal",
    "git",
    "stash",
  ] as const) {
    expect(isBotPanelView(view)).toBe(false);
  }
});
