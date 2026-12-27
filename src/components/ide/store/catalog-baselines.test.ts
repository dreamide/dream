import { expect, test, vi } from "vitest";
import {
  createChatConfig,
  createProjectConfig,
  DEFAULT_SETTINGS,
} from "@/lib/ide-defaults";
import { createCatalogBaselines } from "./catalog-baselines";

test("a missing catalog sends nothing and an adopted baseline sends only new drafts", async () => {
  const project = createProjectConfig("/app", DEFAULT_SETTINGS);
  const draft = createChatConfig(project, { title: "draft" });
  const shown = { projects: [project], closedProjects: [], chats: [draft] };
  const catalogChanges = vi.fn(async () => ({
    chatIds: [],
    conflicts: [],
    projectIds: [],
    removedChatIds: [],
    removedProjectIds: [],
  }));
  const baselines = createCatalogBaselines({
    onConflicts: vi.fn(),
    routesFor: () => ({ catalogChanges, saveCatalogTranscript: vi.fn() }),
  });
  baselines.push(shown, shown);
  expect(catalogChanges).not.toHaveBeenCalled();
  baselines.adopt(shown, []);
  baselines.push(shown, shown);
  await vi.waitFor(() => expect(catalogChanges).toHaveBeenCalledOnce());
  expect(catalogChanges.mock.calls[0]).toContainEqual(
    expect.objectContaining({ projects: [], chats: [draft] }),
  );
});
