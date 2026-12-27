// The workspace document: the projects the user has open or closed, their
// chats, and which of them is showing. Operations are pure. Transitions
// that close or purge projects or chats also report what left.
// `settle` enforces the invariants the rest of the app relies on:
//
//   every open project has a live chat, its active chat is one of them, its
//   open chats are live chats of that project (the active one among them),
//   the active project is an open project, and `activeHostId` matches the
//   active project's Host whenever one is active.
//
// The zustand actions are thin wrappers, `set(state => op(state, …))`; the
// "which chat is showing" question is answered in the workspace operations. The
// primitives (`sanitizeProjectUiForChats`, the default chat) come from the
// shared codec, so the main process settles persisted state the same way.

export {
  adoptProject,
  applyCatalogChanges,
  loadHostCatalog,
  restore,
} from "./workspace-catalog";
export {
  addChat,
  addSplitChat,
  archiveChats,
  branchChat,
  type ChatReveal,
  chatDestination,
  closeChatColumn,
  closeOtherChatColumns,
  deleteChat,
  focusChat,
  openSplitChat,
  removeChats,
  reorderChatColumns,
  restoreChats,
  revealChat,
  setChatColumnWidths,
  standaloneProjectsEmptiedBy,
} from "./workspace-chats";
export {
  type CatalogChanges,
  type HostCatalog,
  reassignHost,
  type SeededChat,
  settle,
  type WorkspaceDocument,
  type WorkspaceRemoval,
} from "./workspace-invariants";
export {
  activateProject,
  closeProject,
  cycleOrdinaryProject,
  findStandaloneDraft,
  type OpenProjectOptions,
  openProject,
  promoteStandaloneChat,
  removeHostProjects,
  removeProjects,
  reorderOrdinaryProjectsOnHost,
  setProjects,
  showCodeView,
  showProject,
  showStandaloneProject,
  switchHost,
} from "./workspace-projects";
