import type { ChatQueueResponse } from "@dream/protocol/types/catalog.js";
import { afterEach, expect, test, vi } from "vitest";
import {
  type ApiTransport,
  apiClient,
  createApiClient,
} from "@/lib/api-client";
import * as catalogEvents from "@/lib/catalog-events";
import { createFakeHostSocket } from "@/lib/host-socket-fake";
import {
  createChatConfig,
  createProjectConfig,
  DEFAULT_SETTINGS,
} from "@/lib/ide-defaults";
import { chatQueues, useIdeStore } from "../ide-store";
import { createCatalogActions } from "./catalog-actions";
import { watchHostCatalog } from "./host-catalog-watch";

const initial = useIdeStore.getState();
let stop = () => {};
afterEach(() => {
  stop();
  useIdeStore.setState(initial, true);
  vi.restoreAllMocks();
});

const setup = async (transport: ApiTransport) => {
  const first = {
    ...createProjectConfig("/first", DEFAULT_SETTINGS),
  };
  const second = {
    ...createProjectConfig("/second", DEFAULT_SETTINGS),
  };
  const chat = createChatConfig(first, {});
  const other = createChatConfig(second, {});
  const retry = createChatConfig(first, {});
  vi.spyOn(apiClient, "chatQueue").mockImplementation(
    createApiClient(transport).chatQueue,
  );
  useIdeStore.setState({
    projects: [first],
    closedProjects: [second],
    chats: [chat, other, retry],
    stateHydrated: true,
    refreshHostCatalog: async () => {},
  });
  const catalog = createCatalogActions(
    useIdeStore.setState,
    useIdeStore.getState,
    { persist: () => {} },
  );
  const clients = vi.spyOn(catalogEvents, "getCatalogEventsClient");
  const watch = async () => {
    const fake = createFakeHostSocket();
    clients.mockReturnValueOnce(
      catalogEvents.createCatalogEventsClient({ socket: fake.socket }),
    );
    const disconnect = watchHostCatalog(useIdeStore, catalog, chatQueues);
    await fake.flush();
    const socket = fake.transports[0];
    socket.open();
    const reset = () =>
      socket.deliver({ channel: "catalog", type: "reset", epoch: "e", seq: 0 });
    const event = (seq: number, payload: catalogEvents.CatalogEvent) =>
      socket.deliver({
        channel: "catalog",
        type: "event",
        epoch: "e",
        seq,
        event: payload,
      });
    reset();
    return { disconnect, reset, event };
  };
  const firstHost = await watch();
  stop = firstHost.disconnect;
  return { chat, other, retry, firstHost };
};

test.each([
  "success",
  "failure",
])("catalog removal retires a first read before its %s reply", async (result) => {
  const reply = Promise.withResolvers<ChatQueueResponse>();
  const transport = vi.fn<ApiTransport>().mockReturnValue(reply.promise);
  const { chat, firstHost } = await setup(transport);
  const read = chatQueues.refresh(chat.id);
  expect(transport.mock.calls[0][0]).toMatchObject({
    name: "chatQueue",

    body: { chatId: chat.id },
  });
  firstHost.event(1, {
    kind: "changes",
    projects: [],
    chats: [],
    removedProjectIds: [],
    removedChatIds: [chat.id],
    origin: "host",
  });
  expect(useIdeStore.getState().chats.some((row) => row.id === chat.id)).toBe(
    false,
  );
  firstHost.event(2, { kind: "queue", chatId: chat.id, origin: "host" });
  if (result === "success") reply.resolve({ paused: true, runs: [] });
  else reply.reject(new Error("Gone"));
  await read;
  expect(chatQueues.views.getState().has(chat.id)).toBe(false);
  expect(transport).toHaveBeenCalledTimes(1);
});

test("a Host reset refreshes its pending and failed reads and paused queues", async () => {
  const pending = Promise.withResolvers<ChatQueueResponse>();
  const resumed = { paused: false, runs: [] };
  const paused = { paused: true, runs: [] };
  const transport = vi
    .fn<ApiTransport>()
    .mockReturnValueOnce(pending.promise)
    .mockRejectedValueOnce(new Error("Retry"))
    .mockResolvedValueOnce(paused)
    .mockResolvedValue(resumed);
  const { chat, retry, other, firstHost } = await setup(transport);
  const read = chatQueues.refresh(chat.id);
  await chatQueues.refresh(retry.id);
  await chatQueues.refresh(other.id);
  expect(chatQueues.views.getState().get(retry.id)?.error).toBe("Retry");
  transport.mockClear();
  firstHost.reset();
  expect(transport.mock.calls.map(([request]) => request.body)).toEqual(
    [chat, retry, other].map((row) => ({ chatId: row.id })),
  );
  pending.resolve(paused);
  await read;
  for (const row of [chat, retry, other])
    expect(chatQueues.views.getState().get(row.id)).toEqual({ queue: resumed });
});
