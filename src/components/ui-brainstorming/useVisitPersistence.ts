import { useCallback, useEffect, useRef, useState } from 'react';
import {
  clearVisitState,
  collectBlobUrlsFromSnapshot,
  formatStorageErrorMessage,
  loadVisitState,
  saveVisitState,
  type StudioVisitSnapshot,
} from './visitStateStore';

export type UseVisitPersistenceOptions = {
  /**
   * Plain snapshot of all state that should survive a reload.
   *
   * Adding a new field when merging another branch:
   *   1. Add the field to `StudioVisitSnapshot` in `visitStateStore.ts`.
   *   2. Pass it in `snapshot` here.
   *   3. Restore it inside `apply(restored)` below.
   *   Change detection compares all keys on `snapshot` automatically.
   */
  snapshot: StudioVisitSnapshot;
  /** Called once on mount if a valid persisted snapshot exists in IndexedDB. */
  apply: (restored: StudioVisitSnapshot) => void;
  /** Called once when IndexedDB persistence fails (e.g. quota exceeded). */
  onStorageError?: (message: string) => void;
  /** Debounce delay in ms before writing updates (default: 250). */
  debounceMs?: number;
};

export type UseVisitPersistenceResult = {
  /** False until the initial IndexedDB restore finishes (prevents demo flash and premature overwrite). */
  ready: boolean;
  /** Clears stored visit state, revokes object URLs, prevents re-saving, and reloads to initial state. */
  clearAndReset: () => Promise<void>;
};

const RESTORE_SAFETY_TIMEOUT_MS = 1500;

function cloneSnapshotRefs(snapshot: StudioVisitSnapshot): StudioVisitSnapshot {
  return {
    ...snapshot,
    visitStates: { ...snapshot.visitStates },
  };
}

function hasSnapshotChanged(prev: StudioVisitSnapshot, next: StudioVisitSnapshot): boolean {
  const prevKeys = Object.keys(prev);
  const nextKeys = Object.keys(next);
  if (prevKeys.length !== nextKeys.length) return true;

  for (const key of nextKeys) {
    if (key === 'visitStates') {
      const prevStates = prev.visitStates;
      const nextStates = next.visitStates;
      const prevIds = Object.keys(prevStates);
      const nextIds = Object.keys(nextStates);
      if (prevIds.length !== nextIds.length) return true;
      for (const id of nextIds) {
        if (prevStates[id] !== nextStates[id]) return true;
      }
      continue;
    }

    if (
      !Object.is(
        (prev as unknown as Record<string, unknown>)[key],
        (next as unknown as Record<string, unknown>)[key],
      )
    ) {
      return true;
    }
  }
  return false;
}

export function useVisitPersistence({
  snapshot,
  apply,
  onStorageError,
  debounceMs = 250,
}: UseVisitPersistenceOptions): UseVisitPersistenceResult {
  const [ready, setReady] = useState(false);

  const latestSnapshotRef = useRef<StudioVisitSnapshot>(snapshot);
  latestSnapshotRef.current = snapshot;
  const applyRef = useRef(apply);
  applyRef.current = apply;
  const onStorageErrorRef = useRef(onStorageError);
  onStorageErrorRef.current = onStorageError;

  const hydratedRef = useRef(false);
  const prevSnapshotRef = useRef<StudioVisitSnapshot | null>(null);
  const dirtyRef = useRef(false);
  const resettingRef = useRef(false);
  const errorNotifiedRef = useRef(false);
  const debounceTimerRef = useRef<number | null>(null);
  const restoredUrlsRef = useRef<string[]>([]);

  const revokeAllTrackedUrls = useCallback(() => {
    const urls = new Set<string>([
      ...restoredUrlsRef.current,
      ...collectBlobUrlsFromSnapshot(latestSnapshotRef.current),
    ]);
    restoredUrlsRef.current = [];
    for (const url of urls) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore already-revoked or invalid URLs
      }
    }
  }, []);

  const flushSave = useCallback(() => {
    if (!hydratedRef.current || resettingRef.current) return;
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    dirtyRef.current = false;
    void saveVisitState(latestSnapshotRef.current).then(
      () => {
        errorNotifiedRef.current = false;
      },
      (err) => {
        if (!errorNotifiedRef.current) {
          errorNotifiedRef.current = true;
          onStorageErrorRef.current?.(formatStorageErrorMessage(err));
        }
      },
    );
  }, []);

  // 1. Restore on mount before any save can run; revoke all object URLs on unmount.
  useEffect(() => {
    let cancelled = false;
    let settled = false;

    const finishHydration = () => {
      if (cancelled || settled) return;
      settled = true;
      hydratedRef.current = true;
      setReady(true);
    };

    const safetyTimer = window.setTimeout(finishHydration, RESTORE_SAFETY_TIMEOUT_MS);

    void loadVisitState()
      .then((restored) => {
        if (cancelled) {
          if (restored) {
            for (const url of restored.createdObjectUrls) {
              try {
                URL.revokeObjectURL(url);
              } catch {
                // ignore
              }
            }
          }
          return;
        }
        window.clearTimeout(safetyTimer);
        if (restored && !settled) {
          restoredUrlsRef.current = restored.createdObjectUrls;
          applyRef.current(restored.snapshot);
        }
        finishHydration();
      })
      .catch(() => {
        window.clearTimeout(safetyTimer);
        finishHydration();
      });

    return () => {
      cancelled = true;
      window.clearTimeout(safetyTimer);
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      revokeAllTrackedUrls();
    };
  }, [revokeAllTrackedUrls]);

  // 2. Debounced save whenever any persisted snapshot field actually changes.
  useEffect(() => {
    if (!ready || !hydratedRef.current || resettingRef.current) return;

    if (!prevSnapshotRef.current) {
      prevSnapshotRef.current = cloneSnapshotRefs(snapshot);
      return;
    }

    if (!hasSnapshotChanged(prevSnapshotRef.current, snapshot)) return;

    prevSnapshotRef.current = cloneSnapshotRefs(snapshot);
    dirtyRef.current = true;

    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      flushSave();
    }, debounceMs);
  });

  // 3. Flush unsaved changes immediately when the tab hides or reloads.
  useEffect(() => {
    const onPageHide = () => {
      if (dirtyRef.current) flushSave();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden' && dirtyRef.current) {
        flushSave();
      }
    };
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [flushSave]);

  const clearAndReset = useCallback(async () => {
    resettingRef.current = true;
    dirtyRef.current = false;
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    revokeAllTrackedUrls();
    try {
      await clearVisitState();
    } catch (err) {
      resettingRef.current = false;
      onStorageErrorRef.current?.(formatStorageErrorMessage(err));
      return;
    }
    window.location.reload();
  }, [revokeAllTrackedUrls]);

  return { ready, clearAndReset };
}
