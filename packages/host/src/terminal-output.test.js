// Terminal flow control with the host socket in front of it: a shell waits
// for a client that is behind, but no client can leave it paused for good.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createHostSocket } from "./api/host-socket/host-socket.js";
import { createTerminalOutput, STALL_TIMEOUT_MS } from "./terminal-output.js";

const OVER_WATERMARK = "x".repeat(300 * 1024);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const setup = () => {
  const socket = createHostSocket();
  const shell = { paused: false };
  const output = createTerminalOutput({
    sessionId: "s1",
    send: socket.terminals.publish,
    pause: () => {
      shell.paused = true;
    },
    resume: () => {
      shell.paused = false;
    },
  });
  socket.terminals.bindSessions({
    acknowledgeTerminalOutput: output.acknowledge,
    resizeTerminal: () => {},
    writeTerminalInput: () => {},
  });
  socket.terminals.publish("terminal:status", {
    sessionId: "s1",
    status: "running",
  });
  const connect = () => {
    const data = [];
    const client = socket.connect({
      send: (text) => {
        const message = JSON.parse(text);
        if (message.type === "data") data.push(message);
      },
    });
    const send = (message) => client.receive(JSON.stringify(message));
    return {
      close: client.close,
      data,
      acknowledge: ({ generation, sequence }) =>
        send({
          channel: "terminal",
          type: "ack",
          sessionId: "s1",
          generation,
          sequence,
        }),
      resume: ({ generation, sequence }) =>
        send({
          channel: "host",
          type: "resume",
          cursors: { terminal: [{ sessionId: "s1", generation, sequence }] },
        }),
    };
  };
  return { connect, output, shell };
};

test("the shell waits for a client that is behind and goes on once it catches up", () => {
  const { connect, output, shell } = setup();
  const client = connect();
  output.write(OVER_WATERMARK);
  vi.advanceTimersByTime(10);
  expect(shell.paused).toBe(true);

  client.acknowledge(client.data.at(-1));
  expect(shell.paused).toBe(false);
  expect(output.getDiagnostics().outstanding).toBe(0);
});

test("a resume stands for the acknowledgments its lost socket never delivered", () => {
  const { connect, output, shell } = setup();
  const lost = connect();
  const other = connect();
  output.write(OVER_WATERMARK);
  vi.advanceTimersByTime(10);
  const last = lost.data.at(-1);
  lost.close();
  expect(shell.paused).toBe(true);

  const back = connect();
  back.resume(last);
  expect(back.data).toEqual([]);
  expect(shell.paused).toBe(false);
  other.close();
});

test("a shell nobody is connected to runs on", () => {
  const { connect, output, shell } = setup();
  const client = connect();
  output.write(OVER_WATERMARK);
  vi.advanceTimersByTime(10);
  expect(shell.paused).toBe(true);

  client.close();
  expect(shell.paused).toBe(false);
  output.write(OVER_WATERMARK);
  vi.advanceTimersByTime(10);
  expect(shell.paused).toBe(false);
});

test("a connected client that stops acknowledging holds the shell only so long", () => {
  const { connect, output, shell } = setup();
  const client = connect();
  output.write(OVER_WATERMARK);
  vi.advanceTimersByTime(STALL_TIMEOUT_MS - 1);
  expect(shell.paused).toBe(true);
  // Progress, however slow, is not a stall.
  client.acknowledge(client.data[0]);
  vi.advanceTimersByTime(STALL_TIMEOUT_MS - 1);
  expect(shell.paused).toBe(true);
  vi.advanceTimersByTime(1);
  expect(shell.paused).toBe(false);

  // Flow control still applies to what follows, and still ends with an ack.
  output.write(OVER_WATERMARK);
  vi.advanceTimersByTime(10);
  expect(shell.paused).toBe(true);
  client.acknowledge(client.data.at(-1));
  expect(shell.paused).toBe(false);
});

test("a disposed session is not resumed later", () => {
  const { connect, output, shell } = setup();
  connect();
  output.write(OVER_WATERMARK);
  output.dispose();
  vi.advanceTimersByTime(STALL_TIMEOUT_MS * 2);
  expect(shell.paused).toBe(true);
});
