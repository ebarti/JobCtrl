import { create } from "zustand";
import type { PersistStorage, StorageValue } from "zustand/middleware";

import { LocalStorageAdapter } from "../adapters/local/LocalStorageAdapter.js";

type SaveProblem = { label: string; retry?: () => void };
type SaveProblems = Record<string, SaveProblem>;

export const usePreferenceProblems = create<SaveProblems>()(() => ({}));

function report(name: string, issue?: SaveProblem) {
  const current = usePreferenceProblems.getState();
  if (!issue && !current[name]) return;
  const next = { ...current };
  if (issue) next[name] = issue;
  else delete next[name];
  usePreferenceProblems.setState(next, true);
}

// Zustand already holds the latest view even when the browser refuses the
// write. Retry only its persistence, never the action that created the view.
export function preferenceStorage<T>(label: string): PersistStorage<T> {
  const storage = new LocalStorageAdapter("");
  let saved: string | null | undefined;

  function write(name: string, value: StorageValue<T> | null) {
    try {
      // Don't replace unreadable settings or a different tab's newer save
      // with the local fallback after a storage failure.
      if (saved === undefined || (usePreferenceProblems.getState()[name] && storage.readRaw(name) !== saved)) {
        saved = undefined;
        report(name, { label });
        return;
      }
      if (value === null) storage.remove(name);
      else storage.set(name, value);
      saved = value === null ? null : JSON.stringify(value);
    } catch {
      report(name, { label, retry: () => write(name, value) });
      return;
    }
    report(name);
  }

  return {
    getItem(name) {
      try {
        saved = storage.readRaw(name);
        return saved === null ? null : JSON.parse(saved) as StorageValue<T>;
      } catch {
        saved = undefined;
        report(name, { label });
        return null;
      }
    },
    setItem: write,
    removeItem: (name) => write(name, null),
  };
}
