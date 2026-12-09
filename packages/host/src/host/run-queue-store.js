// Run queue & delegated-task persistence handle over the Host state bus.
// Split out of `catalog.js` so run-scheduler and delegation own their own
// queue reads/writes without bloating the core Host catalog interface.

/**
 * @param {ReturnType<typeof import("./state-bus.js").createHostStateBus>} bus
 */
export function createRunQueueStore(bus) {
  return {
    runQueue: (chatId) => bus.read("run-queue", { chatId }),
    hasDispatchableRun: (chatId) => bus.read("dispatchable-run", { chatId }),
    delegatedChatIds: (chatId) => bus.read("delegated-chat-ids", { chatId }),
    delegatedTasks: (chatId) => bus.read("delegated-tasks", { chatId }),

    async mutateRunQueue(operation) {
      const {
        chatIds,
        notifiedBotIds = [],
        result,
      } = await bus.write("run-queue", operation);
      if (operation.type === "delegate" && result && !result.duplicate) {
        const chat = await bus.read("chat", { chatId: result.childChatId });
        bus.publish({
          chats: [chat],
          kind: "changes",
          origin: "host",
          projects: [],
          removedChatIds: [],
          removedProjectIds: [],
        });
      }
      if (chatIds.length) {
        bus.publish({
          chatId: operation.chatId,
          chatIds,
          kind: "queue",
          origin: "host",
        });
      }
      for (const botId of notifiedBotIds) {
        bus.publish({ botId, kind: "botNotifications", origin: "host" });
      }
      return result;
    },
  };
}
