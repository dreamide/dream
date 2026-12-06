import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import {
  claudeSkillLinksRequestSchema,
  createSkillRequestSchema,
  readSkillRequestSchema,
  setClaudeSkillLinksRequestSchema,
  setSkillEnabledRequestSchema,
  skillsRequestSchema,
} from "@dream/protocol/schemas/skills.js";
import { handleJsonRoute } from "./shared/json-route.js";
import { registerRoute } from "./shared/register-route.js";
import {
  getClaudeSkillLinkStatus,
  setClaudeSkillLinksEnabled,
} from "./skills/claude-links.js";
import { invalidateSkillCache, listProviderSkills } from "./skills/index.js";
import { createSkill, setSkillEnabled } from "./skills/manage.js";
import { readSkillFile } from "./skills/read.js";

// A missing or non-JSON body reads as `{}`, so the schema names what is
// missing.
const SKILL_ROUTE = { missingBody: {} };

export const registerSkillsRoutes = (app) => {
  registerRoute(app, HOST_ROUTES.skills, (c) =>
    handleJsonRoute(
      c,
      skillsRequestSchema,
      (data) =>
        listProviderSkills({
          force: data.force ?? false,
          mcpServers: data.mcpServers ?? [],
          projectPath: data.projectPath?.trim() || undefined,
          provider: data.provider,
        }),
      {
        ...SKILL_ROUTE,
        errorStatus: 500,
        invalidMessage: "Invalid skills request.",
      },
    ),
  );

  registerRoute(app, HOST_ROUTES.readSkill, (c) =>
    handleJsonRoute(
      c,
      readSkillRequestSchema,
      (data) =>
        readSkillFile({
          mcpServers: data.mcpServers ?? [],
          projectPath: data.projectPath?.trim() || undefined,
          provider: data.provider,
          skillPath: data.path,
        }),
      {
        ...SKILL_ROUTE,
        errorMessage: "Reading the skill failed.",
        invalidMessage: "Invalid skill read request.",
      },
    ),
  );

  registerRoute(app, HOST_ROUTES.createSkill, (c) =>
    handleJsonRoute(
      c,
      createSkillRequestSchema,
      (data) =>
        createSkill({
          ...data,
          projectPath: data.projectPath?.trim() || undefined,
        }),
      {
        ...SKILL_ROUTE,
        errorMessage: "Creating the skill failed.",
        invalidMessage: "Invalid create skill request.",
      },
    ),
  );

  registerRoute(app, HOST_ROUTES.setSkillEnabled, (c) =>
    handleJsonRoute(
      c,
      setSkillEnabledRequestSchema,
      async (data) => ({
        ok: true,
        ...(await setSkillEnabled({
          enabled: data.enabled,
          mcpServers: data.mcpServers ?? [],
          name: data.name,
          provider: data.provider,
          skillPath: data.path?.trim() || undefined,
        })),
      }),
      {
        ...SKILL_ROUTE,
        errorMessage: "Updating the skill failed.",
        invalidMessage: "Invalid skill update request.",
      },
    ),
  );

  registerRoute(app, HOST_ROUTES.claudeSkillLinks, (c) =>
    handleJsonRoute(
      c,
      claudeSkillLinksRequestSchema,
      () => getClaudeSkillLinkStatus(),
      {
        ...SKILL_ROUTE,
        errorMessage: "Reading the Claude Code skill links failed.",
        invalidMessage: "Invalid Claude Code skill links request.",
      },
    ),
  );

  registerRoute(app, HOST_ROUTES.setClaudeSkillLinks, (c) =>
    handleJsonRoute(
      c,
      setClaudeSkillLinksRequestSchema,
      async (data) => {
        const status = await setClaudeSkillLinksEnabled(data.enabled);
        invalidateSkillCache("anthropic");
        return status;
      },
      {
        ...SKILL_ROUTE,
        errorMessage: "Updating the Claude Code skill links failed.",
        invalidMessage: "Invalid Claude Code skill links update.",
      },
    ),
  );
};
