import { useEffect, useRef } from "react";

/**
 * Reads something while `active`, and again whenever `refreshOn` changes.
 * An answer that arrives after a newer read began, or after `invalidate`, is
 * dropped. `read`, `onResult` and `onError` may close over anything: the
 * latest of each is used, and only `active` and `refreshOn` start a read.
 * Put in `refreshOn` everything the read depends on, plus a version that
 * moves when the source may have changed.
 */
export const useRefreshingRead = <T>({
  active = true,
  onError,
  onResult,
  read,
  refreshOn,
}: {
  active?: boolean;
  onError: (caught: unknown) => void;
  onResult: (value: T) => void;
  read: () => Promise<T>;
  refreshOn: readonly unknown[];
}) => {
  const latest = useRef(0);
  const callbacks = useRef({ onError, onResult, read });
  callbacks.current = { onError, onResult, read };

  useEffect(() => {
    if (!active) return;
    const mine = ++latest.current;
    callbacks.current.read().then(
      (value) => {
        if (mine === latest.current) callbacks.current.onResult(value);
      },
      (caught: unknown) => {
        if (mine === latest.current) callbacks.current.onError(caught);
      },
    );
    return () => {
      latest.current += 1;
    };
  }, [active, ...refreshOn]);

  return {
    /** Drops the answer to any read still under way. */
    invalidate: () => {
      latest.current += 1;
    },
  };
};
