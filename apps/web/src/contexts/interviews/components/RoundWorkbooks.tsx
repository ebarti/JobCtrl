import type { InterviewCatalog } from "@jobctrl/contracts";
import { useState } from "react";
import { usePorts } from "../../../shared/providers/PortsProvider.js";
import { useTenantId } from "../../../shared/providers/TenantProvider.js";
import { Button } from "../../../shared/ui/button.js";
import { emptyRound, RoundDraftSchema, useRoundDetail, useRoundList } from "../rounds.js";
import { useRoundEditors } from "../stores/round-drafts.js";
import { PracticeSelect } from "./PracticeSelect.js";
import { RoundEditor } from "./RoundEditor.js";
import { RoundSheets } from "./RoundSheets.js";

export function RoundWorkbooks({ job, catalog }: { job: string; catalog: InterviewCatalog }) {
  const index = useRoundList(job);
  const [selected, setSelected] = useState("");
  const [revision, setRevision] = useState<number>();
  const identity = selected || index.data?.rounds[0]?.roundId || "";
  const detail = useRoundDetail(job, identity, revision);
  const round = detail.data?.round;
  const tenant = useTenantId();
  const { requestIdentity } = usePorts();
  const key = JSON.stringify([tenant, job]);
  const editor = useRoundEditors((state) => state.drafts[key]);
  const put = useRoundEditors((state) => state.put);
  function choose(id: string) { setSelected(id); setRevision(undefined); }
  return <section className="card full grid gap-3 min-w-0 break-words" aria-label="Round workbooks">
    <h2 data-typography="section-title">Round workbooks</h2>
    {index.error || detail.error ? <div role="alert">Saved workbooks could not be refreshed. <Button variant="outline" onClick={() => void (index.error ? index.refetch() : detail.refetch())}>Retry workbooks</Button></div> : null}
    {editor ? <RoundEditor key={editor.id} job={job} draft={editor} draftKey={key} catalog={catalog}
      onClose={() => put(key)} onSaved={(id) => { put(key); choose(id); }} /> : <>
      {(index.data?.rounds.length ?? 0) > 0 ? <PracticeSelect label="Saved round" value={identity} onChange={choose}
        options={(index.data?.rounds ?? []).map((item) => ({ value: item.roundId, label: `${item.title} · ${item.itemCount} questions` }))} />
        : <p>{index.isPending ? "Loading workbooks…" : "Keep a round’s exact questions, answer cues and evidence together."}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={() => put(key, { id: requestIdentity.create(), expectedRevision: 0, value: emptyRound(), evidenceVersion: null })}>New round workbook</Button>
        {round && detail.data?.revisions[0] === round.revision ? <Button type="button" variant="outline" onClick={() => put(key, {
          id: round.roundId, expectedRevision: round.revision, value: RoundDraftSchema.parse(round), evidenceVersion: null,
        })}>Edit current revision</Button> : null}
      </div>
      {detail.data && round ? <>
        <PracticeSelect label="Workbook revision" value={String(round.revision)} onChange={(value) => setRevision(Number(value))}
          options={detail.data.revisions.map((rev) => ({ value: String(rev), label: `Revision ${rev}` }))} />
        <RoundSheets key={`${round.roundId}:${round.revision}`} round={round} />
      </> : null}
    </>}
  </section>;
}
