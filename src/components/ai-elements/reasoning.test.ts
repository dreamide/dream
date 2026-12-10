import { describe, expect, test } from "vitest";
import {
  computeReasoningDurationSeconds,
  getReasoningLabelKind,
} from "./reasoning";

describe("computeReasoningDurationSeconds", () => {
  test("never returns 0 when reasoning starts and ends in the same millisecond", () => {
    expect(computeReasoningDurationSeconds(1000, 1000)).toBe(1);
    expect(computeReasoningDurationSeconds(1000, 999)).toBe(1);
  });

  test("rounds elapsed milliseconds up to whole seconds", () => {
    expect(computeReasoningDurationSeconds(1000, 1001)).toBe(1);
    expect(computeReasoningDurationSeconds(1000, 2000)).toBe(1);
    expect(computeReasoningDurationSeconds(1000, 2001)).toBe(2);
    expect(computeReasoningDurationSeconds(1000, 5400)).toBe(5);
  });
});

describe("getReasoningLabelKind", () => {
  test("shows thinking only while actively streaming", () => {
    expect(getReasoningLabelKind(true, undefined)).toBe("thinking");
    expect(getReasoningLabelKind(true, 0)).toBe("thinking");
    expect(getReasoningLabelKind(true, 3)).toBe("thinking");
  });

  test("never stays stuck on thinking after streaming ends, even if duration is 0", () => {
    expect(getReasoningLabelKind(false, 0)).toBe("fewSeconds");
    expect(getReasoningLabelKind(false, undefined)).toBe("fewSeconds");
    expect(getReasoningLabelKind(false, 1)).toBe("seconds");
    expect(getReasoningLabelKind(false, 4)).toBe("seconds");
  });
});
