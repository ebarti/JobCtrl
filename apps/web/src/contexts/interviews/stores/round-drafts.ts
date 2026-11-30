import { create } from "zustand";
import type { RoundDraft } from "../rounds.js";

export type RoundEditorDraft = { id: string; expectedRevision: number; value: RoundDraft; evidenceVersion: number | null };
// An unfinished editor survives navigation within the app. Saved revisions live in the job's database.
export const useRoundEditors = create<{ drafts: Record<string, RoundEditorDraft | undefined>;
  put: (key: string, draft?: RoundEditorDraft) => void }>((set) => ({
  drafts: {}, put: (key, draft) => set((state) => ({ drafts: { ...state.drafts, [key]: draft } })),
}));
