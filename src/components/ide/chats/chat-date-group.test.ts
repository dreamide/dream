import { describe, expect, it } from "vitest";
import { chatDateGroup } from "./chat-date-group";

const at = (year: number, month: number, day: number, hour = 12) =>
  new Date(year, month - 1, day, hour).getTime();

const chat = (updatedAt: string, pinned = false) => ({
  createdAt: "2026-01-01T00:00:00.000Z",
  pinned,
  updatedAt,
});

describe("chatDateGroup", () => {
  const now = at(2026, 12, 3, 9);

  it("puts pinned chats first whatever their age", () => {
    expect(
      chatDateGroup(chat(new Date(at(2020, 1, 1)).toISOString(), true), now),
    ).toBe("pinned");
  });

  it("groups by local calendar day, not by elapsed hours", () => {
    // Late last night is yesterday even though it is under 24 hours ago.
    expect(
      chatDateGroup(chat(new Date(at(2026, 12, 2, 23)).toISOString()), now),
    ).toBe("yesterday");
    expect(
      chatDateGroup(chat(new Date(at(2026, 12, 3, 0)).toISOString()), now),
    ).toBe("today");
  });

  it("buckets older chats by days", () => {
    const group = (month: number, day: number, year = 2026) =>
      chatDateGroup(chat(new Date(at(year, month, day)).toISOString()), now);
    expect(group(12, 1)).toBe("previous7Days");
    expect(group(11, 27)).toBe("previous7Days");
    expect(group(11, 26)).toBe("previous30Days");
    expect(group(11, 4)).toBe("previous30Days");
    expect(group(11, 3)).toBe("older");
  });

  it("falls back to the creation time and treats a future time as today", () => {
    expect(
      chatDateGroup(
        {
          createdAt: new Date(at(2026, 12, 2)).toISOString(),
          pinned: false,
          updatedAt: "",
        },
        now,
      ),
    ).toBe("yesterday");
    expect(
      chatDateGroup(chat(new Date(at(2026, 12, 5)).toISOString()), now),
    ).toBe("today");
    expect(chatDateGroup(chat("not a date"), now)).toBe("older");
  });
});
