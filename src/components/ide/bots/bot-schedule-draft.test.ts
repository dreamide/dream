// A schedule as the dialog edits it: each preset makes the spec the Host
// stores, and reads back from it.
import { describe, expect, test } from "vitest";
import type { BotSchedule } from "@/types/ide";
import {
  changedFields,
  draftOf,
  readPreset,
  timingOf,
} from "./bot-schedule-draft";

const schedule = (fields: Partial<BotSchedule>): BotSchedule => ({
  botId: "b1",
  createdAt: "2026-12-01T10:00:00.000Z",
  createdBy: "user",
  enabled: true,
  id: "s1",
  kind: "cron",
  lastRunAt: null,
  missedPolicy: "skip",
  nextRunAt: null,
  prompt: "Digest",
  spec: "0 9 * * *",
  timezone: "Europe/Paris",
  updatedAt: "2026-12-01T10:00:00.000Z",
  ...fields,
});

describe("presets", () => {
  test.each([
    ["hourly", "0 * * * *"],
    ["daily", "30 7 * * *"],
    ["weekdays", "30 7 * * 1-5"],
    ["weekly", "30 7 * * 3"],
  ] as const)("%s makes a cron spec and reads back", (preset, spec) => {
    const draft = { ...draftOf(null), preset, time: "07:30", weekday: 3 };
    expect(timingOf(draft)).toEqual({ kind: "cron", spec });
    const read = draftOf(schedule({ spec }));
    expect(read.preset).toBe(preset);
    expect(timingOf(read)).toEqual({ kind: "cron", spec });
  });

  test("anything else is a custom cron expression", () => {
    expect(readPreset({ kind: "cron", spec: "15 */2 * * *" })).toEqual({
      preset: "cron",
    });
    expect(readPreset({ kind: "cron", spec: "0 25 * * *" })).toEqual({
      preset: "cron",
    });
  });

  test("an interval and a one-off time keep their kind", () => {
    expect(
      timingOf({ ...draftOf(null), minutes: " 90 ", preset: "interval" }),
    ).toEqual({
      kind: "interval",
      spec: "90",
    });
    expect(timingOf({ ...draftOf(null), onceAt: "", preset: "once" })).toEqual({
      kind: "once",
      spec: "",
    });
    const once = draftOf(
      schedule({ kind: "once", spec: "2026-12-24T08:00:00.000Z" }),
    );
    expect(once.preset).toBe("once");
    expect(timingOf(once)).toEqual({
      kind: "once",
      spec: "2026-12-24T08:00:00.000Z",
    });
  });

  test("an existing schedule keeps its timezone, prompt and missed policy", () => {
    const draft = draftOf(schedule({}));
    expect(draft).toMatchObject({
      missedPolicy: "skip",
      prompt: "Digest",
      timezone: "Europe/Paris",
    });
  });
});

describe("editing", () => {
  test("a one-off time left alone keeps its exact instant", () => {
    const stored = schedule({
      kind: "once",
      spec: "2026-12-24T08:00:30.500Z",
    });
    const draft = draftOf(stored);
    expect(timingOf(draft)).toEqual({
      kind: "once",
      spec: "2026-12-24T08:00:30.500Z",
    });
    const moved = { ...draft, onceAt: "2026-12-25T09:15" };
    expect(timingOf(moved).spec).toBe(
      new Date("2026-12-25T09:15").toISOString(),
    );
  });

  test("only what changed is sent", () => {
    const stored = schedule({});
    expect(
      changedFields(stored, {
        kind: "cron",
        missedPolicy: "skip",
        prompt: "New digest",
        spec: "0 9 * * *",
        timezone: "Europe/Paris",
      }),
    ).toEqual({ prompt: "New digest" });
  });
});
