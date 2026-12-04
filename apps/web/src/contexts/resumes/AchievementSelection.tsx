import type { ResumeRevision } from "./client.js";

export function AchievementSelection({ revision }: { readonly revision: ResumeRevision }) {
  const selection = revision.achievement_selection;
  if (!selection) return null;
  if (selection.status === "needs_refresh") return <p role="status">Achievement selection is being checked against the approved edits.</p>;

  const wording = new Map(revision.selected_variants.map(row => [row.achievement_id, row.text]));
  for (const source of revision.profile_snapshot?.evidence_sources ?? []) {
    if (source.kind === "authored_achievement" && source.achievement_id && source.text && !wording.has(source.achievement_id)) {
      wording.set(source.achievement_id, source.text);
    }
  }

  return <details>
    <summary>Achievement selection · {selection.selected_achievement_ids.length} included · {selection.omitted_achievement_ids.length} omitted</summary>
    {selection.selected_achievement_ids.length > 0 && <>
      <h4>Included in this résumé</h4>
      <ul>{selection.selected_achievement_ids.map(id => {
        const names = selection.requirements.filter(row => row.achievement_ids.includes(id)).map(row => row.name).filter(Boolean);
        return <li key={id}>{wording.get(id) ?? "Saved achievement"}
          {names.length > 0 && <p>Selected for {names.join(", ")}.</p>}
        </li>;
      })}</ul>
    </>}
    {selection.omitted_achievement_ids.length > 0 && <>
      <h4>Not selected for this job</h4>
      <ul>{selection.omitted_achievement_ids.map(id => {
        const names = selection.requirements.filter(row => row.candidate_achievement_ids?.includes(id)).map(row => row.name).filter(Boolean);
        return <li key={id}>{wording.get(id) ?? "Saved achievement"}
          {names.length > 0 && <p>Considered for {names.join(", ")}.</p>}
        </li>;
      })}</ul>
    </>}
  </details>;
}
