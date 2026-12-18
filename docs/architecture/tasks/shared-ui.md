# Shared UI in the Dream renderer

The settings header is implemented. The remaining candidates are proposals,
ordered by the behavior they can protect and the number of places that
currently maintain it. Start with UI-02 for accessibility or UI-03 for a
small, independent change.

The scan covered 253 tracked TSX files and 4,544 JSX elements. It compared
element trees and repeated class strings, then compared overlapping sequences
of 62 syntax tokens in the 149 IDE files. A manual review of the strongest
matches checked event handlers, state ownership and existing primitives.
Counts below describe source locations, not how often users see a control.
Paths are relative to [src/components/ide](../../../src/components/ide/).

## UI-01 Shared layout for settings headings and actions

Status: implemented

Skills allowed the actions to move below the description. Seven settings
sections own the same heading structure with different layout rules.

Scope: share the layout in settings-shared.tsx. Preserve translated labels,
metadata, action behavior and optional controls. Keep group labels distinct.

Completion criteria:

- Skills, Prompts, MCP servers, Keyboard shortcuts, Archived chats, Connections
  and Providers use one layout. Text wraps beside right-aligned controls.
- Inspect header dimensions at normal and narrow widths and run static checks.
- Scan the renderer for other reuse opportunities and document findings
  separately. This change does not migrate those other patterns.

Validation: `pnpm typecheck`, `pnpm check:scratch` and `git diff --check`
passed. `pnpm lint` passed with an unrelated non-null assertion warning in
`chat/chat-runtime-question.test.ts`. The fixture rendered the seven header
call sites with sample data at 320, 400, 440, 560, 640 and 782 px in all 11
locales and both themes. All 924 layouts fit. Every action group was centered
beside its text and flush right. At narrow widths individual controls can
stack within the right column. At 782 px all controls fit on one line.
The fixture exercised layout and optional states with inert handlers.

## UI-02 Tool chip expansion

Status: proposed

All 12 files in [assistant-message/chips](../../../src/components/ide/assistant-message/chips/)
use `ChipButton` and `ChipContent`. Only `orchestration-chip.tsx` supplies
`aria-expanded`. Several other buttons handle missing content by ignoring
clicks. The shared button in `assistant-message/shared.tsx` already owns the
appearance, so it is the natural place to expose disclosure semantics.

Pass the current expansion state and whether details exist to the trigger.
Keep tool-specific checks for available output, approvals and default
expansion in the caller. Verify that keyboard activation and the announced
state match the visible panel before, during and after streaming. A trigger
without details should never announce a panel it cannot open.

## UI-03 Diff view selector

Status: proposed

[Git changes](../../../src/components/ide/git-panel/changes.tsx#L286) and
[pull requests](../../../src/components/ide/pull-requests/panel.tsx#L862)
repeat the same two icons, translated names, titles and guard against clearing
the active toggle. Extract a controlled `DiffViewModeToggle` beside the diff
viewer. Each panel should still own its mode and persistence. In both panels,
selecting the active mode again must leave exactly one option selected.

## UI-04 Feedback composer

Status: proposed

[Browser feedback](../../../src/components/ide/browser-element-feedback.tsx#L104)
and [inline diff feedback](../../../src/components/ide/inline-diff-feedback.tsx#L218)
already share `resolveFeedbackChatId`. They independently implement Escape,
Enter, Shift+Enter, composition handling, busy state, the send control,
the error message and the new-chat checkbox.

Share the form and keyboard behavior. Leave the browser preview, screenshot
attachment, diff selection, positioning and message construction with their
owners. Verify composition never submits, Shift+Enter inserts a newline,
Escape closes the correct surface and a retry reuses the newly created chat.

## UI-05 Tool output panels

Status: proposed

Within `assistant-message/chips/`, `skill-chip.tsx`, `task-output-chip.tsx`,
`manage-task-chip.tsx` and `run-command-chip.tsx` repeat the code block title,
copy control, scroll limits and visible-content style. Start with the paired
parameters and result blocks in Skill and Task Output. Share a titled code
block and render a divider only when both sections exist. Verify copy uses
the correct text and long output scrolls without clipping the header.

Keep the command's display text and syntax selection local. The Agent, MCP
and Web Fetch chips also repeat a heading and error panel, but their Markdown,
JSON and plain text outputs need different renderers. Share only the framing
and error presentation there.

## UI-06 Two-action confirmations

Status: proposed

Six of eight `AlertDialog` uses have the same title, description, cancel and
confirm structure. They are in `empty-project-workspace.tsx`,
`git-panel/changes.tsx`, `settings-workspace.tsx`,
`settings/provider-preferences.tsx`, `settings/relay-and-hosts-settings.tsx`
and `ssh/connections-settings-section.tsx`.

Compose the existing alert dialog primitives into a controlled confirmation.
Preserve translated action text, destructive styling where appropriate,
disabled states, focus return and cancellation without side effects. Keep the
draft guard and the file explorer's multiple choices separate.

## UI-07 Settings list placeholders

Status: proposed

`skills/skills-settings-section.tsx`, `saved-prompts/saved-prompts-settings-section.tsx`
and `settings/mcp-servers-section.tsx` each draw a 200 px minimum-height
dashed panel. Padding, radius and dark borders differ. Reuse
[`Empty` and `EmptyDescription`](../../../src/components/ui/empty.tsx) with
one settings style. Preserve Skills' loading message and available-height
behavior. Leave filtered search results in the existing detail pane.

## UI-08 Inline action errors

Status: proposed

`git-actions/dialog-layout.tsx` exports `ActionError`. Its exact presentation
appears twice in `changes/changes-row.tsx` and once each in
`file-explorer-panel.tsx` and `git-panel/changes.tsx`. Move this small display
out of Git-specific code so each can use it. Check long paths, multiline
errors and clearing after retry. Use the existing `ui/alert` semantics for
new errors that need announcing. Avoid announcing every historical error
when a list mounts. Keep dismissible chat banners separate.

## UI-09 Git removal dialogs

Status: proposed

`git-actions/delete-branch-dialog.tsx` and `git-actions/remove-worktree-dialog.tsx`
both guard closing during work, style long names, display warnings and
replace the destructive action with Close after a partial success. Put the
frame and footer in `git-actions/dialog-layout.tsx`. Keep preview fetching,
eligibility, uncommitted changes and the actual operations in each dialog.
Verify a successful removal followed by a branch deletion failure cannot
offer to remove the worktree twice.

## UI-10 Pending submit controls

Status: proposed

The new branch form in `branch-switcher.tsx` and new worktree form in
`project-status-bar.tsx` duplicate the cancel button, submit spinner and
pending label. Share the footer if both forms keep the same cancel behavior.
Preserve native form submission, a stable accessible name while pending and
separate validation rules. Avoid extending this to dialogs with a destructive
confirmation or a different close policy.

## UI-11 Browser toolbar controls

Status: proposed

The back, forward and reload/stop buttons in `browser-panel.tsx` repeat
disabled and hover styles. Zoom out, zoom in and reset repeat a second
icon-button style. Try the existing `Button` ghost icon sizes first. Verify
compact spacing, visible keyboard focus, translated accessible names and the
switch from reload to stop while navigating.

The scan found 75 native buttons in 43 files outside shared UI and fixtures.
That count includes window controls, tabs, overlay targets and custom
disclosure buttons. Preserve their specialized keyboard and pointer behavior.
The two folder selectors also already share `open-project/folder-path-field.tsx`.
Their host-aware browsing and local folder selection flows should stay local.
