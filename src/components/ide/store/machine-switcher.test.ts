import { describe, expect, it, vi } from "vitest";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import {
  createDefaultChatConfig,
  createProjectConfig,
  DEFAULT_SETTINGS,
} from "@/lib/ide-defaults";
import {
  isProjectOnHost,
  lastUsedOrdinaryProject,
  shownStandaloneChatProject,
} from "../project-kind";
import type { IdeState } from "./ide-store-types";
import { createProjectLifecycleActions } from "./project-lifecycle-actions";

describe("Machine Switcher store scoping", () => {
  it("scopes views to activeHostId and remembers last project per machine", () => {
    const localProj = createProjectConfig("/local/app", DEFAULT_SETTINGS);
    localProj.id = "proj-local";
    const remoteProj = createProjectConfig("/srv/api", DEFAULT_SETTINGS);
    remoteProj.id = "proj-remote";
    remoteProj.hostId = "machine-linux";

    const connectHost = vi.fn(async () => true);
    let state = {
      projects: [localProj, remoteProj],
      closedProjects: [],
      chats: [
        createDefaultChatConfig(localProj, DEFAULT_SETTINGS),
        createDefaultChatConfig(remoteProj, DEFAULT_SETTINGS),
      ],
      activeProjectId: localProj.id,
      activeHostId: LOCAL_HOST_ID,
      lastActiveProjectIdByHost: {},
      hosts: {},
      settings: DEFAULT_SETTINGS,
      draftChatIdByProject: {},
      messagesByChatId: {},
      connectHost,
    } as unknown as IdeState;

    const set = (
      updater:
        | IdeState
        | Partial<IdeState>
        | ((current: IdeState) => IdeState | Partial<IdeState>),
    ) => {
      const patch = typeof updater === "function" ? updater(state) : updater;
      state = { ...state, ...patch };
    };
    const get = () => state;
    const actions = createProjectLifecycleActions(set, get, {
      persist: () => {},
      terminals: { dropProject: async () => {} },
      hosts: { reach: async () => true },
    });

    // Switch to remote machine -> activates remoteProj and triggers connectHost.
    actions.setActiveHostId("machine-linux");
    expect(state.activeHostId).toBe("machine-linux");
    expect(state.activeProjectId).toBe(remoteProj.id);
    expect(connectHost).toHaveBeenCalledWith("machine-linux");

    // Switch back to local -> restores localProj.
    actions.setActiveHostId(LOCAL_HOST_ID);
    expect(state.activeHostId).toBe(LOCAL_HOST_ID);
    expect(state.activeProjectId).toBe(localProj.id);

    // Activating a project on another host syncs activeHostId automatically.
    actions.setActiveProjectId(remoteProj.id);
    expect(state.activeHostId).toBe("machine-linux");

    // Host scoping helpers filter cleanly.
    expect(isProjectOnHost(localProj, LOCAL_HOST_ID)).toBe(true);
    expect(isProjectOnHost(remoteProj, LOCAL_HOST_ID)).toBe(false);
    expect(lastUsedOrdinaryProject(state.projects, LOCAL_HOST_ID)?.id).toBe(
      localProj.id,
    );
    expect(lastUsedOrdinaryProject(state.projects, "machine-linux")?.id).toBe(
      remoteProj.id,
    );
    expect(
      shownStandaloneChatProject(state.projects, null, "machine-linux"),
    ).toBeNull();
  });
});
