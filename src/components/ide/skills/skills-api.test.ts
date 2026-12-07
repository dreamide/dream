import { expect, test } from "vitest";
import {
  isValidSkillName,
  sanitizeSkillNameInput,
  toSkillName,
} from "./skills-api";

test("sanitizeSkillNameInput keeps edge hyphens while typing", () => {
  expect(sanitizeSkillNameInput("release-")).toBe("release-");
  expect(sanitizeSkillNameInput("release-checklist")).toBe("release-checklist");
  expect(sanitizeSkillNameInput("Release ")).toBe("release-");
  expect(sanitizeSkillNameInput("-checklist")).toBe("-checklist");
  expect(sanitizeSkillNameInput("foo--bar")).toBe("foo-bar");
  expect(sanitizeSkillNameInput("a".repeat(80))).toHaveLength(64);
});

test("toSkillName trims edge hyphens and produces a valid skill name", () => {
  expect(toSkillName("release-")).toBe("release");
  expect(toSkillName("-checklist")).toBe("checklist");
  expect(toSkillName("Release Checklist!")).toBe("release-checklist");
  expect(toSkillName("---")).toBe("");
  expect(isValidSkillName(toSkillName("release-checklist-"))).toBe(true);
  expect(isValidSkillName(toSkillName("---"))).toBe(false);
});
