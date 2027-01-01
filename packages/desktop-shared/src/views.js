// The desktop's catalog subscription and decoder must accept the same kinds.
// Custom kinds remain opaque to the Host and other clients.
import {
  BOT_KIND,
  CHAT_KIND,
  FOLDER_KIND,
  IMAGE_KIND,
} from "@dream/protocol/project-kinds.js";

export { BOT_KIND, IMAGE_KIND };

// `panels` is whether a view has the workspace's side panels: Files, Git,
// terminals, browser and stash. A view without them shows files its own way.
export const CODE_VIEW = /** @type {const} */ ({
  id: "code",
  kind: FOLDER_KIND,
  sidebar: null,
  git: true,
  panels: true,
  split: true,
});
export const DESKTOP_VIEWS = /** @type {const} */ ([
  {
    id: "chats",
    kind: CHAT_KIND,
    sidebar: "chats",
    git: false,
    panels: true,
    split: false,
  },
  {
    id: "bots",
    kind: BOT_KIND,
    sidebar: "bots",
    git: false,
    panels: false,
    split: false,
  },
  {
    id: "imagine",
    kind: IMAGE_KIND,
    sidebar: "imagine",
    git: false,
    panels: false,
    split: false,
  },
  CODE_VIEW,
]);
export const desktopKinds = DESKTOP_VIEWS.map((view) => view.kind);
