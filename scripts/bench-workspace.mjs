import { performance } from "node:perf_hooks";
import {
  createDefaultChatConfig,
  decodePersistedState,
  encodePersistedState,
} from "@dream/desktop-shared/persisted-state-codec.js";
import { recordWorkspace } from "../src/components/ide/store/workspace-save.ts";

const projectCount = 20;
const chatCount = 5000;
function timings(run) {
  for (let i = 0; i < 5; i++) run();
  const samples = Array.from({ length: 40 }, () => {
    const start = performance.now();
    run();
    return performance.now() - start;
  }).sort((a, b) => a - b);
  return { medianMs: +samples[20].toFixed(3), p95Ms: +samples[37].toFixed(3) };
}

const initial = decodePersistedState({
  projects: Array.from({ length: projectCount }, (_, i) => ({
    id: `p${i}`,
    path: `/bench/${i}`,
  })),
});
const state = {
  ...initial,
  messagesByChatId: {},
  chats: Array.from({ length: chatCount }, (_, i) => ({
    ...createDefaultChatConfig(
      initial.projects[i % projectCount],
      initial.settings,
    ),
    id: `c${i}`,
    title: `Example conversation ${i}`,
    messageCount: 30,
  })),
};
const save = () => recordWorkspace(encodePersistedState(state), { rows: true });

console.log(
  JSON.stringify(
    {
      node: process.version,
      workspace: { projectCount, chatCount, ...timings(save) },
    },
    null,
    2,
  ),
);
