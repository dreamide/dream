/**
 * The bots' schedules as this window last read them. The Host keeps the
 * schedules and starts their chats (packages/host/src/host/schedules.js);
 * every change there answers the bot's whole list.
 */
import type { SchedulesResponse } from "@dream/protocol/types/schedules.js";
import { useEffect } from "react";
import { create } from "zustand";
import { apiClient } from "@/lib/api-client";
import { getCatalogEventsClient } from "@/lib/catalog-events";
import { useIdeStore } from "../ide-store";
import { hostHasCapability } from "../store/host-capabilities";

type Schedules = SchedulesResponse["schedules"];

interface SchedulesState {
  /** By Project; absent until first read. */
  byProject: Record<string, Schedules>;
}

export const useSchedulesStore = create<SchedulesState>(() => ({
  byProject: {},
}));

export const hostKeepsSchedules = () => hostHasCapability("schedules");

const setList = (projectId: string, schedules: Schedules) =>
  useSchedulesStore.setState(({ byProject }) => ({
    byProject: { ...byProject, [projectId]: schedules },
  }));

// Answers can arrive out of order: an older question's is not used once a
// newer one's was.
let asked = 0;
const answered = new Map<string, number>();
const ask = async (
  projectId: string,
  request: () => Promise<SchedulesResponse>,
) => {
  const mine = ++asked;
  const { schedules } = await request();
  if (mine < (answered.get(projectId) ?? 0)) return;
  answered.set(projectId, mine);
  setList(projectId, schedules);
};

const inFlight = new Map<string, Promise<void>>();

const load = (projectId: string): Promise<void> => {
  const existing = inFlight.get(projectId);
  if (existing) return existing;
  const promise = (async () => {
    if (hostKeepsSchedules()) {
      try {
        await ask(projectId, () => apiClient.schedules({ projectId }));
        return;
      } catch (error) {
        console.warn("Unable to read a bot's schedules.", error);
      }
    }
    // With no list to go by, every chat is an ordinary one.
    if (!useSchedulesStore.getState().byProject[projectId])
      setList(projectId, []);
  })().finally(() => {
    if (inFlight.get(projectId) === promise) inFlight.delete(projectId);
  });
  inFlight.set(projectId, promise);
  return promise;
};

/** Reads `projectId`'s schedules, sharing any in-flight read for that bot. */
export const loadProjectSchedules = load;

/** A change to `projectId`'s schedules, and its list afterwards. */
export const changeSchedules = ask;

/** Keeps these bots' schedules current while the Bots view is on screen. */
export const useSchedulesOf = (projectIds: string[]) => {
  // Replaced whenever the Host's catalog, and what the Host can do, is read.
  const catalog = useIdeStore((s) => s.homeCatalog);
  const key = projectIds.toSorted().join("\n");
  useEffect(() => {
    if (!catalog.loaded || !key) return;
    const ids = new Set(key.split("\n"));
    const loadAll = () => {
      for (const id of ids) void load(id);
    };
    loadAll();
    const events = getCatalogEventsClient();
    const stopEvents = events.onEvent((event) => {
      if (event.kind === "schedules" && ids.has(event.projectId))
        void load(event.projectId);
    });
    const stopResets = events.onReset(loadAll);
    return () => {
      stopEvents();
      stopResets();
    };
  }, [catalog, key]);
};
