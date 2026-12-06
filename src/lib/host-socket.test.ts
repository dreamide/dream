import type { HOST_SOCKET_MESSAGES } from "@dream/protocol/host-socket-messages.js";
import type {
  HostSocketToClient,
  HostSocketToHost,
} from "@dream/protocol/types/host-socket.js";
import { expect, expectTypeOf, test } from "vitest";
import { createFakeHostSocket } from "./host-socket-fake";

test("connects with a ticket only once someone retains it", async () => {
  const { api, flush, socket, transports } = createFakeHostSocket();
  await flush();
  expect(transports).toHaveLength(0);

  socket.retain();
  await flush();

  expect(api.hostSocketTicket).toHaveBeenCalledTimes(1);
  expect(transports).toHaveLength(1);
});

test("resumes every channel in one message, then sends the outbox", async () => {
  const { flush, socket, transports } = createFakeHostSocket();
  socket.register({ name: "a", cursor: () => ({ at: 1 }), receive: () => {} });
  socket.register({ name: "b", cursor: () => null, receive: () => {} });
  socket.retain();
  socket.send({ channel: "terminal", type: "discover" });
  await flush();

  transports[0].open();

  expect(transports[0].sent).toEqual([
    { channel: "host", type: "resume", cursors: { a: { at: 1 }, b: null } },
    { channel: "terminal", type: "discover" },
  ]);
});

test("hands each message to its channel", async () => {
  const { flush, socket, transports } = createFakeHostSocket();
  const received: unknown[] = [];
  socket.register({
    name: "a",
    cursor: () => null,
    receive: (message) => received.push(message),
  });
  socket.retain();
  await flush();
  transports[0].open();

  transports[0].deliver({ channel: "a", type: "x" });
  transports[0].deliver({ channel: "other", type: "y" });

  expect(received).toEqual([{ channel: "a", type: "x" }]);
});

test("reconnects while retained, and not after release", async () => {
  const { flush, socket, timers, transports } = createFakeHostSocket();
  const release = socket.retain();
  await flush();
  transports[0].open();

  transports[0].close();
  expect(timers).toHaveLength(1);
  timers[0]();
  await flush();
  expect(transports).toHaveLength(2);

  release();
  transports[1].open();
  transports[1].close();
  expect(timers).toHaveLength(1);
});

test("the Protocol's message lists and its message types name the same messages", () => {
  type Listed = typeof HOST_SOCKET_MESSAGES;
  type Channel = keyof Listed;
  type ListedAs<Side extends "toClient" | "toHost"> = {
    [Name in Channel]: `${Name} ${Listed[Name][Side][number]}`;
  }[Channel];
  type Typed<Message extends { channel: string; type: string }> =
    Message extends unknown
      ? `${Message["channel"]} ${Message["type"]}`
      : never;
  expectTypeOf<ListedAs<"toClient">>().toEqualTypeOf<
    Typed<HostSocketToClient>
  >();
  expectTypeOf<ListedAs<"toHost">>().toEqualTypeOf<Typed<HostSocketToHost>>();
});
