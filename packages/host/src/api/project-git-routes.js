import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import { isImageFile } from "@dream/protocol/image-files.js";
import {
  collectionHistoryRequestSchema,
  deleteCollectionImageRequestSchema,
  projectDirectoryRequestSchema,
  projectFileRequestSchema,
  projectFilesRequestSchema,
  projectFileWriteRequestSchema,
  projectGitBranchDeletePreviewRequestSchema,
  projectGitBranchDeleteRequestSchema,
  projectGitBranchesRequestSchema,
  projectGitCheckoutRequestSchema,
  projectGitCommitMessageRequestSchema,
  projectGitCommitRequestSchema,
  projectGitCreatePullRequestSchema,
  projectGitCreateWorktreeRequestSchema,
  projectGitDiffRequestSchema,
  projectGitFetchRequestSchema,
  projectGitLogRequestSchema,
  projectGitPullRequestDetailsRequestSchema,
  projectGitPullRequestSchema,
  projectGitPushPreviewRequestSchema,
  projectGitPushRequestSchema,
  projectGitRemoteUrlRequestSchema,
  projectGitRevertAllRequestSchema,
  projectGitRevertFileRequestSchema,
  projectGitStatusRequestSchema,
  projectGitWorktreeCleanupRequestSchema,
  projectGitWorktreeCompareDiffRequestSchema,
  projectGitWorktreeCompareRequestSchema,
  projectGitWorktreeMergeRequestSchema,
  projectGitWorktreesRequestSchema,
  projectIconRequestSchema,
  projectSearchRequestSchema,
} from "@dream/protocol/schemas/project-git.js";
import { verifyCollectionFolder } from "../host/managed-folders.js";
import { forgetImage, readImageHistory } from "./chat/image-history.js";
import {
  commitProjectGitChanges,
  createProjectPullRequest,
  fetchProjectGitChanges,
  getProjectGitLog,
  getProjectGitPushPreview,
  getProjectGitRemoteUrl,
  pullProjectGitChanges,
  pushProjectGitChanges,
} from "./project-git/actions.js";
import {
  deleteProjectGitBranch,
  previewProjectGitBranchDelete,
} from "./project-git/branches.js";
import {
  checkoutProjectGitBranch,
  getProjectGitDiff,
  getProjectGitFileAtHead,
  listProjectGitBranches,
  listProjectGitChanges,
  revertAllProjectGitChanges,
  revertProjectGitFile,
} from "./project-git/core.js";
import {
  ensureProjectDirectory,
  listProjectDirectory,
  listProjectFiles,
  MIME_TYPES,
  newestFilesFirst,
  resolveRealProjectDirectory,
} from "./project-git/files.js";
import { generatedGitText } from "./project-git/generated-text.js";
import { detectProjectIcon } from "./project-git/icons.js";
import { searchProjectFiles } from "./project-git/search.js";
import {
  compareProjectGitWorktree,
  createProjectGitWorktree,
  forgetProjectGitWorktree,
  getProjectGitWorktreeCompareDiff,
  listProjectGitWorktrees,
  mergeProjectGitWorktree,
} from "./project-git/worktree-lifecycle.js";
import {
  readProjectTextFile,
  resolveRealProjectFilePath,
  writeProjectFile,
} from "./project-text.js";
import {
  handleJsonRoute,
  RouteError,
  registerProjectRoute,
} from "./shared/json-route.js";
import { registerRoute } from "./shared/register-route.js";

export const registerProjectGitRoutes = (app) => {
  registerProjectRoute(
    app,
    HOST_ROUTES.projectDirectory,
    projectDirectoryRequestSchema,
    ({ directory, projectPath }) =>
      listProjectDirectory(projectPath, directory),
    { errorMessage: "Unable to list directory." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.projectFiles,
    projectFilesRequestSchema,
    async ({ directory, maxResults, order, projectPath }, c) => {
      const files = await listProjectFiles(
        projectPath,
        directory,
        maxResults,
        c.req.raw.signal,
      );
      return {
        count: files.length,
        files:
          order === "newest"
            ? await newestFilesFirst(projectPath, files)
            : files,
      };
    },
    { errorMessage: "Unable to list files." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.readProjectFile,
    projectFileRequestSchema,
    readProjectTextFile,
    { errorMessage: "Unable to read file." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.searchProjectFiles,
    projectSearchRequestSchema,
    (request, c) => searchProjectFiles(request, c.req.raw.signal),
    { errorMessage: "Unable to search files." },
  );

  registerRoute(app, HOST_ROUTES.writeProjectFile, (c) =>
    handleJsonRoute(c, projectFileWriteRequestSchema, writeProjectFile, {
      errorMessage: "Unable to save file.",
    }),
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.collectionHistory,
    collectionHistoryRequestSchema,
    async ({ projectId, projectPath }) => {
      const root = await verifyCollectionFolder(projectPath, projectId);
      if (!root) throw new RouteError("Invalid collection folder.", 400);
      return { images: await readImageHistory(root) };
    },
    { errorMessage: "Unable to read image history." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.deleteCollectionImage,
    deleteCollectionImageRequestSchema,
    async ({ filePath, projectId, projectPath }) => {
      const root = await verifyCollectionFolder(projectPath, projectId);
      if (!root) throw new RouteError("Invalid collection folder.", 400);
      // Gallery paths are relative, with forward slashes even on Windows.
      if (
        !isImageFile(filePath) ||
        (process.platform === "win32" && /[\\:]/.test(filePath)) ||
        filePath
          .split("/")
          .some((part) => !part || part === "." || part === "..")
      ) {
        throw new RouteError("Invalid image path.", 400);
      }
      const { realDirectory } = await resolveRealProjectDirectory(
        root,
        path.dirname(filePath),
      );
      const file = path.join(realDirectory, path.basename(filePath));
      if (!(await fs.lstat(file)).isFile()) {
        throw new RouteError("Not an image file.", 400);
      }
      await fs.unlink(file);
      await forgetImage(root, filePath).catch((error) => {
        // The image is gone all the same.
        console.warn("[images] Updating the image history failed.", error);
      });
      return { ok: true };
    },
    { errorMessage: "Unable to delete image." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.projectIcon,
    projectIconRequestSchema,
    async ({ projectPath }) => ({
      icon: await detectProjectIcon(projectPath),
    }),
    { errorMessage: "Unable to detect icon." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.gitStatus,
    projectGitStatusRequestSchema,
    ({ detail, projectPath }) =>
      listProjectGitChanges(projectPath, {
        includeMetadata: detail === "full",
        includeStats: detail === "full",
        includeUntracked: detail === "full",
      }),
    { errorMessage: "Unable to read Git status." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.gitBranches,
    projectGitBranchesRequestSchema,
    ({ projectPath }) => listProjectGitBranches(projectPath),
    { errorMessage: "Unable to read Git branches." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.gitCheckout,
    projectGitCheckoutRequestSchema,
    ({ branchName, create, projectPath }) =>
      checkoutProjectGitBranch(projectPath, branchName, create),
    { errorMessage: "Unable to switch Git branches." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.gitBranchDeletePreview,
    projectGitBranchDeletePreviewRequestSchema,
    ({ projectPath, ...options }) =>
      previewProjectGitBranchDelete(projectPath, options),
    { errorMessage: "Unable to check this branch." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.gitBranchDelete,
    projectGitBranchDeleteRequestSchema,
    ({ projectPath, ...options }) =>
      deleteProjectGitBranch(projectPath, options),
    { errorMessage: "Unable to delete branch." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.gitWorktrees,
    projectGitWorktreesRequestSchema,
    ({ projectPath }) => listProjectGitWorktrees(projectPath),
    { errorMessage: "Unable to read worktrees." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.gitWorktreeCreate,
    projectGitCreateWorktreeRequestSchema,
    ({ projectPath, ...options }) =>
      createProjectGitWorktree(projectPath, options),
    { errorMessage: "Unable to create worktree." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.gitCommit,
    projectGitCommitRequestSchema,
    ({ projectPath, ...options }) =>
      commitProjectGitChanges(projectPath, options),
    { errorMessage: "Unable to commit changes." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.gitCommitMessage,
    projectGitCommitMessageRequestSchema,
    async ({ projectPath, ...options }) => ({
      commitMessage: await generatedGitText.commitMessage(projectPath, {
        ...options,
        throwOnError: true,
      }),
    }),
    { errorMessage: "Unable to generate commit message." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.gitPush,
    projectGitPushRequestSchema,
    ({ projectPath, ...options }) =>
      pushProjectGitChanges(projectPath, options),
    { errorMessage: "Unable to push changes." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.gitFetch,
    projectGitFetchRequestSchema,
    ({ projectPath }) => fetchProjectGitChanges(projectPath),
    { errorMessage: "Unable to fetch changes." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.gitPull,
    projectGitPullRequestSchema,
    ({ projectPath, strategy }) =>
      pullProjectGitChanges(projectPath, { strategy }),
    { errorMessage: "Unable to pull changes." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.gitRemoteUrl,
    projectGitRemoteUrlRequestSchema,
    ({ projectPath }) => getProjectGitRemoteUrl(projectPath),
    { errorMessage: "Unable to open repository." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.gitPushPreview,
    projectGitPushPreviewRequestSchema,
    ({ branch, projectPath }) =>
      getProjectGitPushPreview(projectPath, { branch }),
    { errorMessage: "Unable to preview push." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.gitLog,
    projectGitLogRequestSchema,
    ({ limit, projectPath, skip }) =>
      getProjectGitLog(projectPath, { limit, skip }),
    { errorMessage: "Unable to read Git history." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.gitCreatePullRequest,
    projectGitCreatePullRequestSchema,
    ({ projectPath, ...options }) =>
      createProjectPullRequest(projectPath, options),
    { errorMessage: "Unable to create a pull request." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.gitPullRequestDetails,
    projectGitPullRequestDetailsRequestSchema,
    ({ projectPath, ...options }) =>
      generatedGitText.pullRequestDetails(projectPath, options),
    { errorMessage: "Unable to generate pull request details." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.gitWorktreeCompare,
    projectGitWorktreeCompareRequestSchema,
    ({ projectPath, ...options }) =>
      compareProjectGitWorktree(projectPath, options),
    { errorMessage: "Unable to compare worktree." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.gitWorktreeCompareDiff,
    projectGitWorktreeCompareDiffRequestSchema,
    ({ projectPath, ...options }) =>
      getProjectGitWorktreeCompareDiff(projectPath, options),
    { errorMessage: "Unable to read worktree diff." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.gitWorktreeMerge,
    projectGitWorktreeMergeRequestSchema,
    ({ projectPath, ...options }) =>
      mergeProjectGitWorktree(projectPath, options),
    { errorMessage: "Unable to merge worktree." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.gitWorktreeCleanup,
    projectGitWorktreeCleanupRequestSchema,
    ({ projectPath, ...options }) =>
      forgetProjectGitWorktree(projectPath, options),
    { errorMessage: "Unable to remove worktree." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.gitDiff,
    projectGitDiffRequestSchema,
    ({ filePath, previousPath, projectPath, status }) =>
      getProjectGitDiff(projectPath, filePath, { previousPath, status }),
    { errorMessage: "Unable to read Git diff." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.gitRevertFile,
    projectGitRevertFileRequestSchema,
    ({ filePath, previousPath, projectPath, status }) =>
      revertProjectGitFile(projectPath, filePath, { previousPath, status }),
    { errorMessage: "Unable to revert file." },
  );

  registerProjectRoute(
    app,
    HOST_ROUTES.gitRevertAll,
    projectGitRevertAllRequestSchema,
    ({ projectPath }) => revertAllProjectGitChanges(projectPath),
    { errorMessage: "Unable to revert changes." },
  );

  registerRoute(app, HOST_ROUTES.projectFileRaw, async (c) => {
    const projectPath = c.req.query("projectPath");
    const filePath = c.req.query("filePath");

    if (!projectPath || !filePath) {
      return c.text("Missing projectPath or filePath query parameter.", 400);
    }

    try {
      await ensureProjectDirectory(projectPath);
      const absolutePath = await resolveRealProjectFilePath(
        projectPath,
        filePath,
      );
      const stats = await fs.stat(absolutePath);
      if (!stats.isFile()) {
        return c.text(`Not a file: ${filePath}`, 400);
      }

      const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
      const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
      const stream = Readable.toWeb(createReadStream(absolutePath));

      return new Response(/** @type {ReadableStream} */ (stream), {
        headers: {
          "Content-Length": String(stats.size),
          "Content-Type": contentType,
        },
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unable to read file.";
      return c.text(message, 400);
    }
  });

  registerRoute(app, HOST_ROUTES.gitFileAtHeadRaw, async (c) => {
    const projectPath = c.req.query("projectPath");
    const filePath = c.req.query("filePath");

    if (!projectPath || !filePath) {
      return c.text("Missing projectPath or filePath query parameter.", 400);
    }

    try {
      await ensureProjectDirectory(projectPath);
      const { data } = await getProjectGitFileAtHead(projectPath, filePath);
      const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
      const contentType = MIME_TYPES[ext] ?? "application/octet-stream";

      return new Response(data, {
        headers: {
          "Cache-Control": "no-store",
          "Content-Type": contentType,
        },
      });
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Unable to read the file from Git history.";
      return c.text(message, 400);
    }
  });
};
