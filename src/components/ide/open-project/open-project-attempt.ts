type OpenAttemptResult =
  | { status: "opened" | "cancelled" | "unavailable" }
  | { status: "failed"; error: unknown };

/** Owns the lifetime of a dialog's typed and native Project opens. */
export const createOpenProjectAttempt = ({
  connect,
  resolveFolder,
  pickFolder,
  openProject,
}: {
  connect: () => Promise<boolean>;
  resolveFolder: (path: string, signal: AbortSignal) => Promise<string>;
  pickFolder: () => Promise<string | null | undefined>;
  openProject: (path: string, signal: AbortSignal) => Promise<boolean>;
}) => {
  let active: AbortController | null = null;
  const cancel = () => {
    active?.abort();
    active = null;
  };

  const run = async (
    folder: (signal: AbortSignal) => Promise<string | null | undefined>,
  ): Promise<OpenAttemptResult> => {
    cancel();
    const attempt = new AbortController();
    active = attempt;
    const current = () => active === attempt && !attempt.signal.aborted;
    try {
      const path = await folder(attempt.signal);
      if (!current()) return { status: "cancelled" };
      if (!path) return { status: "unavailable" };
      const opened = await openProject(path, attempt.signal);
      if (!current()) return { status: "cancelled" };
      return { status: opened ? "opened" : "unavailable" };
    } catch (error) {
      return current() ? { status: "failed", error } : { status: "cancelled" };
    } finally {
      if (active === attempt) active = null;
    }
  };

  return {
    cancel,
    typed: (path: string) =>
      run(async (signal) => {
        if (!(await connect())) return null;
        if (signal.aborted) return null;
        return resolveFolder(path, signal);
      }),
    browse: () => run(() => pickFolder()),
  };
};
