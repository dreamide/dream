const MAX_COMMAND_OUTPUT_CHARS = 512 * 1024;

export function createCommandOutput() {
  const commandOutputs = new Map();
  return {
    append(params) {
      const delta = typeof params.delta === "string" ? params.delta : "";
      const entry = commandOutputs.get(params.itemId) ?? {
        chunks: [],
        length: 0,
      };
      entry.chunks.push(delta);
      entry.length += delta.length;
      while (
        entry.length > MAX_COMMAND_OUTPUT_CHARS &&
        entry.chunks.length > 1
      ) {
        entry.length -= entry.chunks.shift().length;
      }
      if (entry.length > MAX_COMMAND_OUTPUT_CHARS) {
        entry.chunks[0] = entry.chunks[0].slice(-MAX_COMMAND_OUTPUT_CHARS);
        entry.length = entry.chunks[0].length;
      }
      commandOutputs.set(params.itemId, entry);
    },
    take(item) {
      const bufferedOutput = commandOutputs.get(item.id);
      commandOutputs.delete(item.id);

      return item.aggregatedOutput ?? bufferedOutput?.chunks.join("") ?? "";
    },
  };
}
