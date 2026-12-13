import { LOCAL_HOST_ID } from "@dream/protocol/catalog-entries.js";
import { pickHostSettings } from "@dream/protocol/host-settings.js";
import type { ApiClient } from "@/lib/api-client";
import { CLIENT_ID } from "@/lib/client-id";
import type { AppSettings } from "@/types/ide";
import { hostHasCapability } from "./host-capabilities";
import {
  type RemoteSettings,
  remotePreferences,
  settingsForHost,
} from "./host-preferences";
import { HOST_SETTINGS_CAPABILITY } from "./host-settings-sync";
import type { IdeStoreGet, IdeStoreSet } from "./ide-store-types";

export interface RemoteSettingsActions {
  refreshRemoteSettings: (
    hostId: string,
    signal?: AbortSignal,
  ) => Promise<void>;
  changeRemoteSettings: (
    hostId: string,
    update: ((settings: AppSettings) => AppSettings) | "inherit",
  ) => Promise<void>;
}

export const createRemoteSettingsActions = (
  set: IdeStoreSet,
  get: IdeStoreGet,
  api: ApiClient,
): RemoteSettingsActions => {
  const generations = new Map<string, number>();
  const next = (id: string) => {
    const generation = (generations.get(id) ?? 0) + 1;
    generations.set(id, generation);
    return generation;
  };
  const put = (id: string, value: RemoteSettings) =>
    set((state) => ({
      remoteSettings: { ...state.remoteSettings, [id]: value },
    }));
  const writes = new Map<string, Promise<void>>();

  const refreshRemoteSettings = async (
    hostId: string,
    signal?: AbortSignal,
  ) => {
    if (
      hostId === LOCAL_HOST_ID ||
      !hostHasCapability(hostId, HOST_SETTINGS_CAPABILITY)
    )
      return;
    const writing = writes.get(hostId);
    if (writing) await writing;
    const generation = next(hostId);
    try {
      const timeout = AbortSignal.timeout(15_000);
      const result = await api.hostSettings(
        {},
        {
          hostId,
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        },
      );
      if (!signal?.aborted && generation === generations.get(hostId))
        put(hostId, remotePreferences(result));
    } catch (error) {
      if (!signal?.aborted && generation === generations.get(hostId))
        put(hostId, {
          ...(get().remoteSettings[hostId] ?? {
            // A failed initial read must not grant the home's permissions.
            overrides: { defaultPermissionMode: "ask" },
            canInherit: false,
          }),
          error: String(error),
        });
    }
  };

  return {
    refreshRemoteSettings,
    changeRemoteSettings: async (hostId, update) => {
      const current = get().remoteSettings[hostId];
      if (
        !current ||
        current.saving ||
        hostId === LOCAL_HOST_ID ||
        !get().hosts[hostId]?.loaded
      )
        return;
      const before = settingsForHost(get(), hostId);
      const inherit = update === "inherit";
      if (inherit && !current.canInherit) return;
      const previous = pickHostSettings(before);
      const changes = inherit
        ? {}
        : Object.fromEntries(
            Object.entries(pickHostSettings(update(before))).filter(
              ([key, value]) =>
                JSON.stringify(value) !== JSON.stringify(previous[key]),
            ),
          );
      if (!inherit && !Object.keys(changes).length) return;
      next(hostId);
      put(hostId, { ...current, error: undefined, saving: true });
      // Legacy hosts return a full snapshot after their first write. Seed
      // their other preferences too so they do not revert to built-in defaults.
      const firstLegacyWrite =
        !current.canInherit && !Object.keys(current.overrides).length;
      const write = api
        .updateHostSettings(
          {
            origin: CLIENT_ID,
            ...(inherit
              ? { inherit: Object.keys(current.overrides) }
              : {
                  settings: firstLegacyWrite
                    ? { ...previous, ...changes }
                    : changes,
                }),
          },
          { hostId },
        )
        .then(
          (result) => put(hostId, remotePreferences(result)),
          (error: unknown) => put(hostId, { ...current, error: String(error) }),
        )
        .finally(() => writes.delete(hostId));
      writes.set(hostId, write);
      await write;
    },
  };
};
