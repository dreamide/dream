// @ts-check
// Project kinds: what a Project is for, as an open, namespaced string. A
// Project's kind is its `standalone.kind`; a Project with no `standalone`
// record is a folder the user picked. `chat` is the kind the Host has rules
// for (standalone chats); any other kind is a client's, and the Host stores
// it without interpreting it.
//
// A client names the kinds it shows when it lists the catalog or opens the
// host socket, and is sent only those Projects, their chats and the events
// about them. `folder` names Projects with no kind in that list; it is never
// a Project's own kind.
//
// Pure (no Node built-ins): the renderer and the Host both read it.

/** The name, in a client's list of kinds, of Projects with no kind. */
export const FOLDER_KIND = "folder";

/** A standalone chat's Project. */
export const CHAT_KIND = "chat";

/** Dream's Bots view uses a client kind with a dedicated folder root. */
export const BOT_KIND = "dream.bot";

/**
 * A collection of images in Dream's Imagine view, a client kind with a
 * dedicated folder root. The Host saves the images its chats create in it.
 */
export const IMAGE_KIND = "dream.image";

/**
 * What a client that names no kinds is sent: what every client released
 * before kinds were open expects.
 */
export const DEFAULT_CLIENT_KINDS = Object.freeze([CHAT_KIND, FOLDER_KIND]);

/** The longest kind, in characters. */
export const PROJECT_KIND_MAX_LENGTH = 100;

/** Lower-case dotted segments, each starting with a letter: `example.notes`. */
const KIND_PATTERN = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/;

/**
 * Whether `value` may be a Project's own kind. `folder` may not: it names
 * Projects with no kind.
 * @param {unknown} value
 * @returns {value is string}
 */
export const isProjectKind = (value) =>
  typeof value === "string" &&
  value.length <= PROJECT_KIND_MAX_LENGTH &&
  value !== FOLDER_KIND &&
  KIND_PATTERN.test(value);

/**
 * Whether `value` may be named in a client's list of kinds: any kind, or
 * `folder`.
 * @param {unknown} value
 * @returns {value is string}
 */
export const isClientKind = (value) =>
  value === FOLDER_KIND || isProjectKind(value);

/**
 * Whether `kind` is one the Host has rules of its own for, or `folder`.
 * @param {string} kind
 */
export const isBuiltInKind = (kind) =>
  kind === CHAT_KIND || kind === FOLDER_KIND;

/**
 * The kind of a Project, from its (raw) `standalone` record: `folder` for
 * none. A record with no kind, or one that is not a kind, is a standalone
 * chat's.
 * @param {unknown} standalone
 * @returns {string}
 */
export const projectKindOf = (standalone) => {
  if (
    standalone === null ||
    typeof standalone !== "object" ||
    Array.isArray(standalone)
  ) {
    return FOLDER_KIND;
  }
  const { kind } = /** @type {Record<string, unknown>} */ (standalone);
  return isProjectKind(kind) ? kind : CHAT_KIND;
};

/**
 * The kinds a client asked for, as a set: the defaults when it named none,
 * and only valid names otherwise.
 * @param {unknown} kinds
 * @returns {ReadonlySet<string>}
 */
export const clientKindsOf = (kinds) =>
  new Set(
    Array.isArray(kinds) && kinds.length > 0
      ? kinds.filter(isClientKind)
      : DEFAULT_CLIENT_KINDS,
  );
