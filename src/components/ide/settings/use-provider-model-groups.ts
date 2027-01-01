import { useEffect, useMemo } from "react";
import { getDesktopApi } from "@/lib/electron";
import { useIdeStore } from "../ide-store";
import { hostModelGroups } from "../store/host-preferences";
import { isCatalogLoaded } from "../store/host-reach";

export function useProviderModelGroups() {
  const local = !getDesktopApi()?.externalOrigin;
  const settings = useIdeStore((s) => s.settings);
  const providerModels = useIdeStore((s) => s.providerModels);
  const loaded = useIdeStore((s) => isCatalogLoaded(s));
  const refresh = useIdeStore((s) => s.refreshProviderModels);
  const setSettings = useIdeStore((s) => s.setSettings);
  useEffect(() => {
    if (loaded) void refresh({});
  }, [loaded, refresh]);
  const groups = useMemo(
    () => hostModelGroups(settings, providerModels, !local),
    [local, providerModels, settings],
  );
  return { groups, providerModels, settings, setSettings };
}
