import type { InterviewCatalog } from "@jobctrl/contracts";
import { usePorts } from "../../../shared/providers/PortsProvider.js";
import { useTenantId } from "../../../shared/providers/TenantProvider.js";
import { getApiCapabilityAvailability, LOCAL_INSTALL_GUIDE_URL } from "../../../shared/lib/apiCapabilityAvailability.js";
import { Button } from "../../../shared/ui/button.js";
import { emptyRound, RoundDraftSchema, useRoundDetail, useRoundList, type RoundLocation } from "../rounds.js";
import { useRoundEditors } from "../stores/round-drafts.js";
import { PracticeSelect } from "./PracticeSelect.js";
import { RoundEditor } from "./RoundEditor.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../../shared/ui/tabs.js";
import { DebriefPanel } from "./DebriefPanel.js";
import { RehearsalPanel } from "./RehearsalPanel.js";
import { RoundSheets } from "./RoundSheets.js";
import { RoundTimeline } from "./RoundTimeline.js";

type WorkbookProps = { job: string; catalog: InterviewCatalog; location: RoundLocation; navigate: (next: RoundLocation) => void };

export function RoundWorkbooks(props: WorkbookProps) {
  const { featureFlags } = usePorts();
  const availability = getApiCapabilityAvailability(featureFlags, "interviewRoundWorkbooks");
  if (!availability.available) return <section className="card full" aria-label="Round workbooks">
    <h2 data-typography="section-title">Round workbooks</h2>
    <p>{availability.reason} <a href={LOCAL_INSTALL_GUIDE_URL}>Install JobCtrl</a></p>
  </section>;
  return <LocalRoundWorkbooks {...props} />;
}

function LocalRoundWorkbooks({ job, catalog, location, navigate }: WorkbookProps) {
  const index = useRoundList(job);
  const identity = location.round || index.data?.rounds[0]?.roundId || "";
  const detail = useRoundDetail(job, identity, location.edition);
  const round = detail.data?.round;
  const tenant = useTenantId();
  const { requestIdentity } = usePorts();
  const key = JSON.stringify([tenant, job]);
  const editor = useRoundEditors((state) => state.drafts[key]);
  const put = useRoundEditors((state) => state.put);
  function choose(id: string) { navigate({ round: id, edition: undefined, activity: "workbook", session: undefined }); }
  return <><RoundTimeline job={job} /><section className="card full grid gap-4 min-w-0 break-words p-4 sm:p-6" aria-label="Round workbooks">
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
        <PracticeSelect label="Workbook revision" value={String(round.revision)} onChange={(value) => navigate({ round: identity, edition: Number(value), activity: "workbook", session: undefined })}
          options={detail.data.revisions.map((rev) => ({ value: String(rev), label: `Revision ${rev}` }))} />
        <Tabs key={`${round.roundId}:${round.revision}`} value={location.activity ?? "workbook"} onValueChange={(value) => navigate({
          round: identity, edition: round.revision, activity: value as RoundLocation["activity"], session: location.session,
        })}>
          <TabsList aria-label="Round activities"><TabsTrigger value="workbook">Workbook</TabsTrigger><TabsTrigger value="rehearsal">Rehearsal</TabsTrigger><TabsTrigger value="debrief">Debrief</TabsTrigger></TabsList>
          <TabsContent value="workbook"><RoundSheets round={round} /></TabsContent>
          <TabsContent value="rehearsal"><RehearsalPanel round={round} selectedSession={location.session ?? ""} onChoose={(session) => navigate({ round: identity, edition: round.revision, activity: "rehearsal", session })} /></TabsContent>
          <TabsContent value="debrief"><DebriefPanel round={round} /></TabsContent>
        </Tabs>
      </> : null}
    </>}
  </section></>;
}
