// The Schedules dialog re-reads a Bot's schedules when its Host says they
// changed, and everything from a Host whose events may have been missed.
import { beforeEach, expect, test } from "vitest";
import { botSchedulesKey, useBotSchedulesState } from "./bot-schedules-state";

beforeEach(() => {
  useBotSchedulesState.setState({ target: null, versions: {} });
});

test("a reset re-reads every Bot of that Host, the open one included, and no other Host's", () => {
  const state = useBotSchedulesState.getState();
  state.changed("h1", "a");
  state.changed("h2", "a");
  state.setTarget({ botId: "open", hostId: "h1" });
  useBotSchedulesState.getState().hostReset("h1");
  expect(useBotSchedulesState.getState().versions).toEqual({
    [botSchedulesKey("h1", "a")]: 2,
    [botSchedulesKey("h1", "open")]: 1,
    [botSchedulesKey("h2", "a")]: 1,
  });
});
