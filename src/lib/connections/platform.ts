import type { DesktopApi } from "@/types/ide";
import { getDesktopApi } from "../electron";
import {
  createDesktopWorkspaceStorage,
  type WorkspaceStorage,
} from "./workspace-storage";

let cache: { desktop: DesktopApi; workspace: WorkspaceStorage } | undefined;
export const getClientPlatform = () => {
  const desktop = getDesktopApi();
  if (desktop && cache?.desktop !== desktop)
    cache = { desktop, workspace: createDesktopWorkspaceStorage(desktop) };
  return {
    desktop,
    kind: "desktop" as const,
    homeLabel: desktop?.externalOrigin ?? "This computer",
    get workspace(): WorkspaceStorage {
      if (!desktop || !cache)
        throw new Error("The desktop workspace is unavailable.");
      return cache.workspace;
    },
  };
};
export type ClientPlatform = ReturnType<typeof getClientPlatform>;
