# Refactoring review

This follows the eight tasks in the refactoring review. It overlaps SDP-03,
SDP-04 and SDP-06 through SDP-09 without replacing their broader criteria.
Each step gets tests, Gemini Neon High and Opus 5.6 High review, and a
separate commit. Keep existing public entry points and behavior except
for the reproduced incorrect Git statistics.

## RP-01 through RP-08

1. Correct Git counts for quoted and tab-containing paths in status,
   comparisons and checkpoints. Verify with real Git and parser fixtures.
2. Share Git record decoding and the four write preview headers. Retain
   checkpoint binary/copy semantics and each preview's copy source.
3. Extract remote CLI command handlers without changing exit codes or output.
4. Break the store/recovery/chat cycle and guard it with an import check.
5. Isolate provider usage and CLI strategies with cache policy shared.
6. Separate Codex output buffering, child tracking, goal and notification
   handling. Verify replay, stop and completion order.
7. Separate workspace operations and persistence codecs by responsibility.
   Preserve existing imports and workspace invariants.
8. Extract UI and Electron lifecycle responsibilities from the reviewed
   panels and main process. Check type safety, tests and available fixtures.

Validation uses focused tests per step and pnpm check across the result.
Recovery starts from the latest reviewed commit and remaining steps here.
