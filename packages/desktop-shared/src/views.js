// The desktop's catalog subscription and decoder must accept the same kinds.
// Custom kinds remain opaque to the Host and other clients.
import {
  BOT_KIND,
  CHAT_KIND,
  FOLDER_KIND,
} from "@dream/protocol/project-kinds.js";

export { BOT_KIND };
export const CODE_VIEW = /** @type {const} */ ({
  id: "code",
  kind: FOLDER_KIND,
  sidebar: null,
  git: true,
  split: true,
});
export const DESKTOP_VIEWS = /** @type {const} */ ([
  { id: "chats", kind: CHAT_KIND, sidebar: "chats", git: false, split: false },
  { id: "bots", kind: BOT_KIND, sidebar: "bots", git: false, split: false },
  CODE_VIEW,
]);
export const desktopKinds = DESKTOP_VIEWS.map((view) => view.kind);
