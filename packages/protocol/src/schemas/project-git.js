import { z } from "zod";
import { MODEL_SPEEDS, REASONING_EFFORTS } from "../model-selection.js";
import { PROVIDER_IDS } from "../provider-capabilities.js";

/**
 * Effort/speed for the text generation model. `null` effort means the model's
 * default (medium); omitted keeps the legacy low-effort behavior.
 */
const gitGenerationReasoningEffortSchema = z
  .enum(REASONING_EFFORTS)
  .nullable()
  .optional();
const gitGenerationModelSpeedSchema = z.enum(MODEL_SPEEDS).default("standard");
const gitGenerationProviderSchema = z.enum(PROVIDER_IDS).default("openai");

export const projectFilesRequestSchema = z.object({
  directory: z.string().min(1).default("."),
  maxResults: z.number().int().min(1).max(50_000).default(2000),
  /** `newest` puts the file changed last first; otherwise by path. */
  order: z.enum(["path", "newest"]).default("path"),
  projectPath: z.string().min(1),
});

export const projectDirectoryRequestSchema = z.object({
  directory: z.string().min(1).default("."),
  projectPath: z.string().min(1),
});

export const projectFileRequestSchema = z.object({
  endLine: z.number().int().min(1).optional(),
  filePath: z.string().min(1),
  projectPath: z.string().min(1),
  startLine: z.number().int().min(1).optional(),
});

export const projectSearchRequestSchema = z.object({
  caseSensitive: z.boolean().default(false),
  /** Comma-separated gitignore-style patterns; matching files are skipped. */
  exclude: z.string().max(2000).default(""),
  /** Comma-separated gitignore-style patterns; only matching files are searched. */
  include: z.string().max(2000).default(""),
  /** Maximum individual matches retained, including within a single line. */
  maxResults: z.number().int().min(1).max(10_000).default(2000),
  projectPath: z.string().min(1),
  query: z.string().min(1).max(1000),
  regexp: z.boolean().default(false),
  wholeWord: z.boolean().default(false),
});

export const collectionHistoryRequestSchema = z.object({
  projectId: z.string().min(1),
  projectPath: z.string().min(1),
});

export const deleteCollectionImageRequestSchema = z.object({
  filePath: z.string().min(1),
  projectId: z.string().min(1),
  projectPath: z.string().min(1),
});

export const projectFileWriteRequestSchema = z.object({
  content: z.string(),
  expectedContent: z.string(),
  filePath: z.string().min(1),
  projectPath: z.string().min(1),
});

export const projectIconRequestSchema = z.object({
  projectPath: z.string().min(1),
});

export const projectGitStatusRequestSchema = z.object({
  detail: z.enum(["full", "summary"]).default("full"),
  projectPath: z.string().min(1),
});

export const projectGitBranchesRequestSchema = z.object({
  projectPath: z.string().min(1),
});

export const projectGitFetchRequestSchema = projectGitBranchesRequestSchema;
/** How a pull joins diverged work; see `pullProjectGitChanges`. */
export const projectGitPullStrategySchema = z.enum([
  "merge",
  "ours",
  "theirs",
  "rebase",
]);

export const projectGitPullRequestSchema = z.object({
  projectPath: z.string().min(1),
  strategy: projectGitPullStrategySchema.default("merge"),
});
export const projectGitRemoteUrlRequestSchema = projectGitBranchesRequestSchema;

export const projectGitCheckoutRequestSchema = z.object({
  branchName: z.string().min(1),
  create: z.boolean().default(false),
  projectPath: z.string().min(1),
});

export const projectGitWorktreesRequestSchema = z.object({
  projectPath: z.string().min(1),
});

export const projectGitCreateWorktreeRequestSchema = z.object({
  baseRef: z.string().trim().optional().nullable(),
  branchName: z.string().min(1),
  projectPath: z.string().min(1),
});

export const projectGitDiffRequestSchema = z.object({
  filePath: z.string().min(1),
  previousPath: z.string().min(1).nullable(),
  projectPath: z.string().min(1),
  status: z.enum([
    "modified",
    "added",
    "renamed",
    "copied",
    "deleted",
    "untracked",
  ]),
});

export const projectGitRevertFileRequestSchema = projectGitDiffRequestSchema;

export const projectGitRevertAllRequestSchema = z.object({
  projectPath: z.string().min(1),
});

const nullableTrimmedStringSchema = z
  .string()
  .transform((value) => value.trim())
  .optional()
  .nullable();

export const projectGitCommitRequestSchema = z.object({
  customInstructions: nullableTrimmedStringSchema,
  includeUnstaged: z.boolean().default(true),
  message: nullableTrimmedStringSchema,
  projectPath: z.string().min(1),
});

export const projectGitCommitMessageRequestSchema = z.object({
  includeUnstaged: z.boolean().default(true),
  model: nullableTrimmedStringSchema,
  modelSpeed: gitGenerationModelSpeedSchema,
  projectPath: z.string().min(1),
  provider: gitGenerationProviderSchema,
  reasoningEffort: gitGenerationReasoningEffortSchema,
});

export const projectGitPushRequestSchema = z.object({
  /** Pushes this branch by name; the checked-out branch when omitted. */
  branch: nullableTrimmedStringSchema,
  commitMessage: nullableTrimmedStringSchema,
  customInstructions: nullableTrimmedStringSchema,
  includeUnstaged: z.boolean().default(true),
  nextStep: z.enum(["push", "commit-push"]).default("push"),
  projectPath: z.string().min(1),
});

export const projectGitPushPreviewRequestSchema = z.object({
  /** Previews this branch; the checked-out branch when omitted. */
  branch: nullableTrimmedStringSchema,
  projectPath: z.string().min(1),
});

export const projectGitLogRequestSchema = z.object({
  limit: z.number().int().min(1).max(500).optional().default(100),
  projectPath: z.string().min(1),
  skip: z.number().int().min(0).optional().default(0),
});

export const projectGitCreatePullRequestSchema = z.object({
  baseBranch: nullableTrimmedStringSchema,
  commitMessage: nullableTrimmedStringSchema,
  customInstructions: nullableTrimmedStringSchema,
  description: nullableTrimmedStringSchema,
  draft: z.boolean().default(true),
  includeUnstaged: z.boolean().default(true),
  nextStep: z
    .enum(["create", "push-create", "commit-push-create"])
    .default("create"),
  openPrPage: z.boolean().default(false),
  projectPath: z.string().min(1),
  title: nullableTrimmedStringSchema,
});

export const projectGitPullRequestDetailsRequestSchema = z.object({
  baseBranch: nullableTrimmedStringSchema,
  customInstructions: nullableTrimmedStringSchema,
  includeUnstaged: z.boolean().default(true),
  model: nullableTrimmedStringSchema,
  modelSpeed: gitGenerationModelSpeedSchema,
  nextStep: z
    .enum(["create", "push-create", "commit-push-create"])
    .default("create"),
  projectPath: z.string().min(1),
  provider: gitGenerationProviderSchema,
  reasoningEffort: gitGenerationReasoningEffortSchema,
});

export const projectGitBranchDeletePreviewRequestSchema = z.object({
  branchName: z.string().min(1),
  projectPath: z.string().min(1),
  /** Asks on behalf of removing this worktree, which has the branch open. */
  removingWorktreePath: z.string().min(1).nullable().default(null),
});

/** The branch head someone saw when they agreed to lose its unmerged work. */
const confirmedBranchHeadSchema = z
  .string()
  .regex(/^[0-9a-f]{40,64}$/i)
  .nullable()
  .default(null);

export const projectGitBranchDeleteRequestSchema = z.object({
  branchName: z.string().min(1),
  confirmedHead: confirmedBranchHeadSchema,
  projectPath: z.string().min(1),
});

export const projectGitWorktreeCompareRequestSchema = z.object({
  baseRef: nullableTrimmedStringSchema,
  projectPath: z.string().min(1),
});

export const projectGitWorktreeCompareDiffRequestSchema =
  projectGitWorktreeCompareRequestSchema.extend({
    filePath: z.string().min(1),
    previousPath: z.string().min(1).nullable(),
    status: z.enum([
      "modified",
      "added",
      "renamed",
      "copied",
      "deleted",
      "untracked",
    ]),
  });

export const projectGitWorktreeMergeRequestSchema = z.object({
  acknowledgeUncommitted: z.boolean().default(false),
  baseRef: nullableTrimmedStringSchema,
  projectPath: z.string().min(1),
});

export const projectGitWorktreeCleanupRequestSchema = z.object({
  /**
   * The worktree's branch as the app knows it. Lets the branch still be
   * deleted when git has already forgotten the worktree itself.
   */
  branch: nullableTrimmedStringSchema,
  confirmedBranchHead: confirmedBranchHeadSchema,
  deleteBranch: z.boolean().default(false),
  force: z.boolean().default(false),
  projectPath: z.string().min(1),
  worktreePath: z.string().min(1),
});
