import { create } from "zustand";
import type { DebriefDraftValue } from "../round-practice.js";

export type DebriefEdit = { expectedVersion: number; value: DebriefDraftValue };
export const useDebriefEditors = create<{ drafts: Record<string, DebriefEdit | undefined>;
  put: (key: string, draft?: DebriefEdit) => void }>((set) => ({
    drafts: {}, put: (key, draft) => set((state) => ({ drafts: { ...state.drafts, [key]: draft } })),
  }));
