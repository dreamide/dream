// A Bot's Activity tab puts its runs and what it told its user on one
// timeline: what a run said goes with the run, anything else stands alone,
// and the newest comes first.
import { expect, test } from "vitest";
import type { BotNotification, BotRun } from "@/types/ide";
import { botActivityOf } from "./bot-activity";

const run = (id: string, firedAt: string, scheduledFor: string | null = null) =>
  ({ firedAt, id, scheduledFor }) as BotRun;

const notification = (
  id: string,
  createdAt: string,
  runId: string | null = null,
) => ({ createdAt, id, runId }) as BotNotification;

test("what a listed run said goes with the run; anything else stands alone", () => {
  const entries = botActivityOf(
    [run("r1", "2026-12-01T10:00:00Z")],
    [
      notification("n1", "2026-12-01T10:05:00Z", "r1"),
      notification("n2", "2026-12-01T09:00:00Z"),
      // Its run is no longer kept.
      notification("n3", "2026-12-01T08:00:00Z", "gone"),
    ],
  );
  expect(
    entries.map((entry) =>
      entry.kind === "run"
        ? [entry.run.id, entry.notifications.map((item) => item.id)]
        : [entry.notification.id],
    ),
  ).toEqual([["r1", ["n1"]], ["n2"], ["n3"]]);
});

test("newest first, a run by when it was due", () => {
  const entries = botActivityOf(
    [
      run("late", "2026-12-01T12:00:00Z", "2026-12-01T07:00:00Z"),
      run("now", "2026-12-01T11:00:00Z"),
    ],
    [notification("n", "2026-12-01T09:00:00Z")],
  );
  expect(
    entries.map((entry) =>
      entry.kind === "run" ? entry.run.id : entry.notification.id,
    ),
  ).toEqual(["now", "n", "late"]);
});
