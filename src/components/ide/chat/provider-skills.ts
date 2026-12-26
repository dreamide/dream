import { getProviderCapabilities } from "@dream/protocol/provider-capabilities.js";
import { apiClient, getApiErrorMessage } from "@/lib/api-client";
import type { ProjectScope } from "@/lib/project-resource-cache";
import type { AiProvider, ProviderSkillsResponse } from "@/types/ide";
import {
  type ComposerDraft,
  findSkillMentions,
  hasPossibleSkillMention,
  possibleSkillPick,
  serializeComposerDraft,
} from "./composer-draft";
import { createProviderCatalog } from "./provider-catalog";

/** Providers whose CLIs load Agent Skills (see provider-capabilities.js). */
export const providerSupportsSkills = (provider: AiProvider) =>
  getProviderCapabilities(provider).skills !== null;

const skills = createProviderCatalog<ProviderSkillsResponse>(
  30_000,
  async (provider, scope, force) => {
    const empty: ProviderSkillsResponse = { errors: [], provider, skills: [] };
    if (!providerSupportsSkills(provider)) return empty;

    try {
      const payload = await apiClient.skills(
        { force, projectPath: scope.projectPath, provider },
        { hostId: scope.hostId },
      );
      return {
        errors: Array.isArray(payload.errors) ? payload.errors : [],
        provider,
        skills: Array.isArray(payload.skills) ? payload.skills : [],
      };
    } catch (error) {
      return {
        ...empty,
        errors: [
          getApiErrorMessage(error, "Reading the skill catalog failed."),
        ],
      };
    }
  },
);

export const fetchProviderSkills = skills.read;
export const getProviderSkillsSnapshot = skills.snapshot;
export const subscribeToProviderSkills = skills.subscribe;

/** The menu can be showing an empty or stale snapshot while discovery is
 * in flight. Resolve against the current catalog only for possible mentions. */
export async function serializeForProvider(
  draft: ComposerDraft,
  provider: AiProvider,
  scope: ProjectScope,
  format: "draft" | "serialized" = "draft",
) {
  const picked = format === "draft" ? possibleSkillPick(draft) : null;
  const needed =
    providerSupportsSkills(provider) &&
    (picked || hasPossibleSkillMention(draft.text));
  const cached = needed && picked ? skills.snapshot(provider, scope) : null;
  // Let an explicit retry recover immediately from a failed discovery.
  const force = Boolean(
    cached?.value?.errors.length &&
      !cached.value.skills.length &&
      !cached.pending,
  );
  const catalog = needed
    ? await fetchProviderSkills(provider, scope, { force })
    : null;
  if (picked === "pick" && catalog?.errors.length && !catalog.skills.length) {
    throw new Error(catalog.errors[0]);
  }
  const available = catalog?.skills ?? [];
  if (format === "serialized") {
    // A saved prompt or feedback can contain indented code. Only typed
    // mentions have meaning in text that did not come from the editor.
    const names = findSkillMentions(draft.text, available).map(
      (range) => range.skill.name,
    );
    return {
      text: draft.text,
      references: draft.references,
      skills: [...new Set(names)],
    };
  }
  return serializeComposerDraft(draft, available);
}
