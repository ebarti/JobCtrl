import {
  INTERVIEW_ANSWER_FORMATS,
  INTERVIEW_ROLE_LENSES,
} from "@jobctrl/contracts";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useId, useMemo, type ReactNode } from "react";

import { InterviewQuestionDetail } from "../../contexts/interviews/components/InterviewQuestionDetail.js";
import { InterviewQuestionConnections } from "../../contexts/interviews/components/InterviewQuestionConnections.js";
import { InterviewJobPreparation } from "../../contexts/interviews/components/InterviewJobPreparation.js";
import { RoundWorkbooks } from "../../contexts/interviews/components/RoundWorkbooks.js";
import { PracticeLibrary, PracticePlaybook } from "../../contexts/interviews/components/PracticeLibrary.js";
import { InterviewLibraryGraph } from "../../contexts/interviews/components/InterviewLibraryGraph.js";
import { useInterviewCatalogQuery, useInterviewQuestionQuery } from "../../contexts/interviews/hooks/useInterviewQueries.js";
import { useJob } from "../../contexts/jobs/index.js";
import type { InterviewCatalog, InterviewQuestionCard } from "@jobctrl/contracts";
import type { InterviewsSearch } from "../../routes/-interviews.search.js";
import { Button, buttonVariants } from "../../shared/ui/button.js";
import { Empty } from "../../shared/ui/empty.js";
import { Input } from "../../shared/ui/input.js";
import { MarkdownDocument } from "../../shared/ui/MarkdownDocument.js";
import { PageHead } from "../../shared/ui/page-head.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../shared/ui/select.js";

function Filter({ label, value, choices, onChange }: { readonly label: string; readonly value: string; readonly choices: readonly { value: string; label: string }[]; readonly onChange: (value: string) => void }) {
  const valueId = useId();
  const selectedLabel = choices.find((choice) => choice.value === value)?.label ?? `All ${label.toLowerCase()}`;
  return <div className="grid gap-1"><span data-typography="label">{label}</span><Select value={value} onValueChange={(next) => onChange(next ?? "")}><SelectTrigger aria-label={label} aria-describedby={valueId} title={selectedLabel} className="w-full"><SelectValue id={valueId}>{selectedLabel}</SelectValue></SelectTrigger><SelectContent><SelectItem value="">All {label.toLowerCase()}</SelectItem>{choices.map((choice) => <SelectItem key={choice.value} value={choice.value}>{choice.label}</SelectItem>)}</SelectContent></Select></div>;
}

function SelectedJobPreparation({ jobId, catalog, question, unavailableQuestionId, companyBriefing }: {
  readonly jobId: string; readonly catalog: InterviewCatalog; readonly question: InterviewQuestionCard | null;
  readonly unavailableQuestionId?: string | undefined;
  readonly companyBriefing?: ((jobId: string) => ReactNode) | undefined;
}) {
  const query = useJob(jobId);
  if (!query.data) return <Empty title={query.error ? "Job unavailable. Open a canonical job from Jobs to prepare." : "Loading selected job."} />;
  return <InterviewJobPreparation job={{ jobId: query.data.job_id, title: query.data.title }} catalog={catalog} question={question}
    unavailableQuestionId={unavailableQuestionId} companyBriefing={companyBriefing?.(jobId)} />;
}

export function InterviewsView({ companyBriefing }: { readonly companyBriefing?: (jobId: string) => ReactNode } = {}) {
  const search = useSearch({ from: "/interviews" });
  const navigate = useNavigate({ from: "/interviews" });
  const query = useInterviewCatalogQuery();
  const catalog = query.data?.catalog;
  const selectedQuery = useInterviewQuestionQuery(catalog && !catalog.retiredQuestions.some((question) => question.id === search.card) ? search.card : "");
  const normalized = search.q.trim().toLowerCase();
  const questions = useMemo(() => (catalog?.questions ?? []).filter((question) =>
    (!search.topic || question.topic === search.topic || catalog?.topics.find((topic) => topic.id === search.topic)?.questionIds.includes(question.id)) &&
    (!search.role || question.roleLenses.some((role) => role === search.role)) &&
    (!search.source || question.sources.includes(search.source) || catalog?.sources.find((source) => source.id === search.source)?.questionIds.includes(question.id)) &&
    (!search.format || question.answerFormats.some((format) => format === search.format)) &&
    (!normalized || [question.id, question.title, question.intent, question.answer, question.adaptation, ...question.responsibilityTags, ...question.competencyTags].join(" ").toLowerCase().includes(normalized)),
  ), [catalog, search.topic, search.role, search.source, search.format, normalized]);
  const selected = search.card ? selectedQuery.data?.question ?? catalog?.questions.find((question) => question.id === search.card) ?? null : questions[0] ?? null;
  const retired = catalog?.retiredQuestions.find((question) => question.id === search.card);
  const unavailableQuestionId = !selected && search.card.length <= 12 && search.card.trim() && (retired || selectedQuery.error) ? search.card : undefined;
  const setSearch = (next: Partial<InterviewsSearch>) => { void navigate({ search: (previous: InterviewsSearch) => ({ ...previous, ...next }) }); };
  const selectQuestion = (card: string) => setSearch({ card });
  const clearFilters = () => setSearch({ q: "", topic: "", role: "", format: "", source: "", card: "" });
  const selectedSource = catalog?.sources.find((source) => source.id === search.source);
  return (
    <>
      <PageHead eyebrow="Library" title="Interviews" subtitle={catalog ? `${questions.length} of ${query.data?.total ?? catalog.questions.length} research questions · catalog ${catalog.catalogRevision}` : "Question guidance and grounded preparation before an interview."}
        actions={search.job ? <Link className={buttonVariants({ variant: "outline", size: "sm" })} to="/interviews" search={{ ...search, job: "" }}>Browse without job</Link> : <Link className={buttonVariants({ variant: "outline", size: "sm" })} to="/jobs">Choose a job to prepare</Link>} />
      {search.job && catalog ? <RoundWorkbooks key={search.job} job={search.job} catalog={catalog} location={search} navigate={setSearch} /> : null}
      <PracticeLibrary />
      <PracticePlaybook />
      <section className="card full interview-library" aria-label="Interview library">
        {query.error ? <p role="alert">Could not load the public interview catalog: {query.error.message}</p> : null}
        <div className="interview-library__toolbar"><div className="interview-library__filters">
          <label className="grid gap-1"><span data-typography="label">Search questions</span><Input value={search.q} placeholder="Question, responsibility or competency" onChange={(event) => setSearch({ q: event.target.value, card: "" })} /></label>
          <Filter label="Topics" value={search.topic} choices={(catalog?.topics ?? []).map((topic) => ({ value: topic.id, label: topic.name }))} onChange={(topic) => setSearch({ topic, card: "" })} />
          <Filter label="Roles" value={search.role} choices={INTERVIEW_ROLE_LENSES.map((role) => ({ value: role, label: role.replaceAll("_", " ") }))} onChange={(role) => setSearch({ role, card: "" })} />
          <Filter label="Answer formats" value={search.format} choices={INTERVIEW_ANSWER_FORMATS.map((format) => ({ value: format, label: format }))} onChange={(format) => setSearch({ format, card: "" })} />
          <Filter label="Sources" value={search.source} choices={(catalog?.sources ?? []).map((source) => ({ value: source.id, label: source.title }))} onChange={(source) => setSearch({ source, card: "" })} />
        </div>
        <div className="interview-library__modes" role="group" aria-label="Library display mode">
          <Button type="button" variant={search.mode === "list" ? "default" : "outline"} aria-pressed={search.mode === "list"} onClick={() => setSearch({ mode: "list" })}>List</Button>
          <Button type="button" variant={search.mode === "graph" ? "default" : "outline"} aria-pressed={search.mode === "graph"} onClick={() => setSearch({ mode: "graph" })}>Graph</Button>
          <Button type="button" variant="ghost" onClick={clearFilters}>Clear filters</Button>
          <span className="muted" data-typography="metadata">{questions.length} matching questions · browse without a job or provider</span>
        </div></div>
        <div className="interview-library__workspace" data-mode={search.mode}>
          {search.mode === "graph" && catalog ? <InterviewLibraryGraph catalog={catalog} questions={questions} selectedQuestionId={selected?.id ?? ""} topicId={search.topic} sourceId={search.source} onSelectQuestion={selectQuestion} onSelectTopic={(topic) => setSearch({ topic, source: "", card: "" })} onSelectSource={(source) => setSearch({ source, topic: "", card: "" })} onOverview={clearFilters} /> : <nav aria-label="Interview questions" className="interview-library__list">
            <h2 data-typography="section-title">Questions</h2>
            {query.isPending ? <Empty title="Loading interview questions." /> : !questions.length ? <Empty title="No questions match these filters." /> : <ul>{questions.map((question) => <li key={question.id}><Link to="/interviews" search={{ ...search, card: question.id }} aria-current={selected?.id === question.id ? "page" : undefined} className="interview-library__question"><span data-typography="metadata">{question.id} · {question.defaultAnswerFormat}</span><strong data-typography="strong-body">{question.title}</strong></Link></li>)}</ul>}
          </nav>}
          <div className="interview-library__detail">
            {selectedSource ? <section className="interview-library__source-inspector" aria-label="Selected source"><span data-typography="metadata">Source attribution · {catalog?.authors.find((author) => author.id === selectedSource.authorId)?.name}</span><h2 data-typography="section-title">{selectedSource.title}</h2><p>{selectedSource.readingCoverage}</p><p className="muted">{selectedSource.note}</p><a href={selectedSource.url} target="_blank" rel="noreferrer">Read original resource ↗</a></section> : null}
            {retired ? <section role="status"><h2>{retired.id} is retired</h2><p>{retired.reason}</p><p>This identifier has no replacement and cannot be selected for generation.</p></section> : selected && catalog ? <>
              <InterviewQuestionDetail key={selected.id} question={selected} catalog={catalog} />
              <details className="interview-library__focused-connections"><summary>Connections and saved evidence</summary><InterviewQuestionConnections catalog={catalog} question={selected} jobId={search.job || undefined} onSelectQuestion={selectQuestion} /></details>
            </> : search.card && selectedQuery.error ? <Empty title="Question unavailable. This identifier cannot be selected for generation." /> : <Empty title="Select a question to inspect its guidance." />}
          </div>
        </div>
        {catalog ? <details className="interview-library__maturity"><summary>Research draft · source ledger and reading limits</summary><p>Criteria guide preparation. No readiness score or validated grading is offered; citations are guidance, never evidence of your experience.</p>{Object.entries(catalog.guidance).map(([section, text]) => <section key={section}><h3>{section.replaceAll("_", " ")}</h3><MarkdownDocument text={text} /></section>)}<p>Reviewed {catalog.reviewedAt}; {catalog.sources.length} sources; {catalog.authors.length} author groups.</p></details> : null}
      </section>
      {search.job && catalog ? <SelectedJobPreparation key={search.job} jobId={search.job} catalog={catalog} question={selected} unavailableQuestionId={unavailableQuestionId} companyBriefing={companyBriefing} /> : null}
    </>
  );
}
