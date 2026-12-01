// The launch ping's opt-out: the `DO_NOT_TRACK` convention, where any value
// but empty, `0` or `false` turns the ping off.
import { describe, expect, it } from "vitest";
import { isHelloDisabled } from "./hello.js";

describe("isHelloDisabled", () => {
  it("leaves the ping on when DO_NOT_TRACK is unset", () => {
    expect(isHelloDisabled({})).toBe(false);
  });

  it.each([
    "1",
    "true",
    "yes",
    " TRUE ",
  ])("turns the ping off with DO_NOT_TRACK=%j", (value) => {
    expect(isHelloDisabled({ DO_NOT_TRACK: value })).toBe(true);
  });

  it.each([
    "",
    "0",
    "false",
    " False ",
  ])("leaves the ping on with DO_NOT_TRACK=%j", (value) => {
    expect(isHelloDisabled({ DO_NOT_TRACK: value })).toBe(false);
  });
});
