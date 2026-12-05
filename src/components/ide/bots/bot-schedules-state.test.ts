// A Bot's schedules and activity re-read its schedules and runs when its
// Host says they changed, and everything from a Host whose events may have
// been missed.
import { beforeEach, expect, test } from "vitest";
import {
  botSchedulesVersionOf,
  useBotSchedulesState,
} from "./bot-schedules-state";

beforeEach(() => {
  useBotSchedulesState.setState({ resets: {}, versions: {} });
});

const version = (hostId: string, botId: string) =>
  botSchedulesVersionOf(useBotSchedulesState.getState(), hostId, botId);

test("a Bot's change re-reads that Bot alone", () => {
  const before = { a: version("h1", "a"), b: version("h1", "b") };
  useBotSchedulesState.getState().changed("h1", "a");
  expect(version("h1", "a")).not.toBe(before.a);
  expect(version("h1", "b")).toBe(before.b);
});

test("a reset re-reads every Bot of that Host, one never changed included, and no other Host's", () => {
  useBotSchedulesState.getState().changed("h1", "a");
  const before = {
    h1a: version("h1", "a"),
    h1open: version("h1", "open"),
    h2a: version("h2", "a"),
  };
  useBotSchedulesState.getState().hostReset("h1");
  expect(version("h1", "a")).not.toBe(before.h1a);
  expect(version("h1", "open")).not.toBe(before.h1open);
  expect(version("h2", "a")).toBe(before.h2a);
});
