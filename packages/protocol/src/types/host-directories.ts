// Folders on a Host, and standalone chats' folders.

/** One folder in a host's folder listing. */
export interface HostDirectoryEntry {
  name: string;
  path: string;
  /** Its name starts with a dot. */
  hidden: boolean;
}

/** The folders in one folder of a host (`/api/host-directories`). */
export interface HostDirectoriesResponse {
  /** The folder listed, absolute on the host. */
  path: string;
  /** Its parent, or null at the root. */
  parent: string | null;
  /** The home folder of the user the host runs as. */
  home: string;
  /** The host's path separator. */
  separator: string;
  directories: HostDirectoryEntry[];
  /** More folders than were listed. */
  truncated: boolean;
}

/** A new standalone chat's folder on its host (`/api/chat-folders`). */
export interface ChatFolderResponse {
  /** Absolute on the host; created and empty. */
  path: string;
}

export interface ChatFolderConvertResponse {
  /** Where the chat folder is now: absolute on the host. */
  path: string;
  /** The Project as the host's catalog now has it, raw. */
  project: { name?: unknown };
}
