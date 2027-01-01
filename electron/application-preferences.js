import { randomUUID } from "node:crypto";
import {
  APPLICATION_SETTINGS,
  applicationPreferences,
} from "@dream/desktop-shared/application-preferences.js";
import { normalizeSavedPrompts } from "@dream/desktop-shared/persisted-fields.js";
import { readLocalPreferences } from "./workspace-state.js";

// The renderer still loads and diffs a single workspace. Only the desktop
// profile writes the preferences shared across those workspaces.
export function createApplicationPreferences(profile) {
  let preferences;
  let imported;

  function save(next, sources = imported) {
    profile.saveApplication({ ...next, imported: sources });
    preferences = next;
    imported = sources;
  }

  function load(source, raw) {
    if (!preferences) {
      const stored = profile.application();
      if (stored) {
        preferences = applicationPreferences(stored);
        imported = Array.isArray(stored.imported) ? stored.imported : [];
      } else {
        // An unavailable Local layout must not block an External startup.
        // Leave Local unmarked so its prompts can still be imported later.
        let local = source === "local" ? raw : null;
        if (!local) {
          try {
            local = readLocalPreferences(profile.localPath);
          } catch (error) {
            console.warn("Could not import Local preferences", error);
          }
        }
        save(applicationPreferences(local ?? raw), [local ? "local" : source]);
      }
    }
    // Each layout contributes its old prompts once. Deleting a prompt in
    // the shared list must not resurrect it next time this Host opens.
    if (!imported.includes(source)) {
      const savedPrompts = [...preferences.savedPrompts];
      const byId = new Map(savedPrompts.map((prompt) => [prompt.id, prompt]));
      for (const prompt of normalizeSavedPrompts(raw.savedPrompts)) {
        const prior = byId.get(prompt.id);
        if (prior?.prompt === prompt.prompt && prior.name === prompt.name)
          continue;
        savedPrompts.push(prior ? { ...prompt, id: randomUUID() } : prompt);
      }
      save({ ...preferences, savedPrompts }, [...imported, source]);
    }
    return {
      ...raw,
      ...preferences,
      settings: { ...raw.settings, ...preferences.settings },
    };
  }

  function write(queue, changes) {
    const { savedPrompts, config, ...layout } = changes;
    const remaining = { ...config };
    const settings = {};
    for (const key of APPLICATION_SETTINGS) {
      const row = `settings.${key}`;
      if (Object.hasOwn(remaining, row)) {
        settings[key] = remaining[row];
        delete remaining[row];
      }
    }
    if (
      savedPrompts ||
      Object.hasOwn(remaining, "chatSort") ||
      Object.keys(settings).length
    ) {
      save(
        applicationPreferences({
          settings: { ...preferences.settings, ...settings },
          chatSort: remaining.chatSort ?? preferences.chatSort,
          savedPrompts: savedPrompts ?? preferences.savedPrompts,
        }),
      );
      delete remaining.chatSort;
    }
    if (Object.keys(remaining).length) layout.config = remaining;
    return Object.keys(layout).length
      ? queue.write("workspace-changes", layout)
      : true;
  }

  return { load, write, current: () => preferences };
}
