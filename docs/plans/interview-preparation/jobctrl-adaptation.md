# Adapting the preparation workflow to JobCtrl

The 121 existing cards provide a base for personalized preparation. The fieldwork adds a reason to preserve the original prompt alongside its catalog family. For example, “Who pays for an exception to an IT standard?” and “When should teams follow a shared standard?” can share guidance. A candidate rehearsing the first question still needs to hear who owns the ongoing cost and risk.

[Question inventory](README.md) · [Answer and rehearsal playbook](answer-cues.md)

## Delivery record

The [workbook and rehearsal guide](../../user/materials-and-tailoring.md#round-workbooks) describes the implemented flows in this stack. The original design below identifies the field questions behind them. All 37 editorial sets are available, including the staged specialist and take-home questions. Debriefs and coach reviews are separately versioned and user-initiated. Audio capture and validated hiring assessment are outside this text workflow.

## Current foundation

| Existing owner | What the source already supports | Consequence for this proposal |
| --- | --- | --- |
| Interviews library and installed catalog | Versioned question families, probes, role adaptations, draft reflection criteria, source attribution, and browsing without a job or provider call | Use existing cards for generic competencies. Keep the immutable catalog revision 2026-10-01.1. Publish future editorial changes as a new retained revision. |
| Job-scoped preparation | Interview stage, format, responsibility lens, known criteria, ordered selection of up to 16 active cards and per-question generation | A 31-question workbook can span more than one practice or generation set. Preserve the larger list independently of the 16-card generation cap. Unknown stage remains a valid value. |
| Evidence and accepted history | Profile and job snapshots, up to eight selected accepted facts per question, explicit empty selection, audited claims and retained accepted generations | Reuse the question’s own selection and provenance. An excerpt used for question A must never become evidence for question B merely because both concern leadership. |
| Independent question notes | Revisioned, job-scoped notes with optional originating generation and conflict detection | A rehearsal recollection can remain an editable note. Candidate review through Profile is the route for accepting a new factual claim. |
| Applications and company context | A manual interview reflection can reference a preparation generation. An existing company briefing can supply dated context for a job | Bind the debrief to the right round and generation. Store the actual hiring outcome in Applications. Cite the dated company source for a strategic question. |

Implementation owners and contracts are in the [Interviews feature](../../../workers/automation/src/jobctrl/features/interviews/README.md), [preparation guide](../../user/materials-and-tailoring.md#interview-preparation), [catalog contract](../../research/interview-preparation/catalog-contract.md), [company briefings](../../user/company-briefings.md) and [outcome guide](../../user/outcomes-and-feedback.md). The delivery record above links to the current user flow. The design below preserves its original rationale and acceptance examples.

## Content decisions

The mappings below are editorial examples. The same role can need different questions at different stages. Source keys identify specific requests in the accompanying inventory. Catalog IDs refer to the installed revision.

| Field question or practice | Current family | What to port |
| --- | --- | --- |
| IT 1, 5, 6, 11 · decision rights and cohesion | G03, M03, K08 | Use a cross-functional variant. Ask who decides, what managers own, when the director intervenes and how authority returns. |
| IT 4, 12, 13, 30 · capacity and priorities | E03, B06, DL02 | Keep the method question and the historical commitment-reset question distinct. Probe displacement, time to benefit and dependencies. |
| IT 8, 19, 29, 31 · influence and audiences | B07, G03 | Offer different questions about one episode. Tie each to the actual decision owner, the candidate’s contribution and the outcome known. |
| IT 10, 20, 21, 27 · change and cutover | G08, DL04, O05, DL06 | Reuse the families. Add early discovery versus late cutover, recovery of new writes, and what resistance changed in the plan. |
| IT 14, 26 · standards exceptions and SaaS economics | TS01, P07 | Add IT-specific probes about the sponsor, support capacity, residual risk, contract renewal and realized savings. |
| IT 9, 17, 23 · green service metrics and blocked employees | E05, P02, TS03 | Add a service-management case that follows an employee to a usable outcome. Test where waiting disappears from the team dashboard. |
| MG 1, 7, 8, 15, 17, 23, 38 · leading through managers | G01, G02, M05, M09, G08 | Preserve paired follow-ups on the director’s own contribution and observable changes in the manager’s team. |
| OB 4, 5, 8 · outsource and capacity challenge | TS02, E03, HR08 | Reuse the decision families. Retain the executive follow-up and distinguish smaller inherited capacity from an actual reduction in force. |
| OB 12, 13, 14 · hands-on boundaries and entry | M02, M03, E02 | Use actual-round variants. Preserve the one-month horizon when it is the question asked. |
| RC, RP, VP · screens and questions to ask | C01–C07, C09–C10 | Keep candidate-to-panel prompts in their own shortlist. Attach an intended respondent and the decision the candidate needs to make. |
| RK, SQ, SD, TC, TG, DR, IN · risk, assurance and technical operations | O01, O07, O08, TS09, AI06 are adjacent | Author a specialist security track for risk appetite, assurance, identity and cloud, digital forensics, detection quality, exposure and security-operations leadership. Preserve technical evidence, changing constraints and operational authority. |
| ED, EV · take-home and live defense | T01, T02, TS05, AI05, AI06 | Add a defended-artifact format. Bind prompts to the submitted version, design alternatives, real entry point and a change that penalizes an inaccurate architectural claim. |
| CV · questions connected to a specific résumé claim | Existing question-bound evidence and claim review | Generate from the actual selected claim. Ask who owned it, which denominator was measured, what changed and how confidently the candidate can attribute it. Save unverified recollections separately. |
| Recorded exchange and recalled panel questions | Existing Applications reflection and Interviews notes | Add explicit source type and direction so an observed or recalled question cannot silently become a predicted employer requirement. |

The [coverage map](../../research/interview-preparation/coverage.md) explains the overlap among neighboring families. A role-specific fact such as control coverage or incident scope needs maintained technical sources. A candidate’s story requires accepted personal evidence. A field observation can justify authoring a practice variant without supplying either of those forms of proof.

## Proposed delivery order

### 1. Round workbooks and printable or readable preparation

Give each round a job, audience, optional duration, interview language, known criteria and a dated source for significant constraints. Let the candidate paste an ordered question list or select catalog cards. Retain the source wording, source number, list revision, direction and any explicit links to catalog cards. An automatic suggestion about meaning needs a source-bound determination through the configured model lane. A candidate can also create or change a link deliberately.

Offer an ordered question view, a short answer-cue view and a situation-first view. Use the same selected evidence references for all three. Keep local employer-supplied questions in the private round. Publicly reusable specialist content goes through reviewed catalog authoring with source and revision history. Store how an item entered the workbook so users can distinguish a recruiter brief, their recollection, a spoken exchange, a public source and an authored hypothesis.

**Acceptance example.** Import a 28-item list, make a separate 31-item revision and change Q14’s wording. Reopen either list and recover its own Q14. Select eight items to generate. Reopen the entire list, the three candidate questions and the answer cues without incurring another generation. Keep both old and new versions available.

### 2. One-question rehearsal and handoff

Start with text. Use an ordered list revision and stable item identity. Record the asked prompt, attempt, practice mode, feedback cue, open probe and cursor. Let the candidate pause, retry, skip, switch to questions only and resume. Voice can later use the same interaction contract, including silence while someone is thinking. Give the user control over capture, retention and any provider-bound processing of personal text or audio.

**Acceptance example.** Ask revised Q14, accept a pause and a restarted answer, and give feedback only after the agreed cue. On “next question,” ask Q15 once. After closing and reopening, the session can resume the exact active question and show what has already been attempted. A failed model call keeps the prior attempt and accepted preparation.

### 3. Specialist content and technical cases

Start with the decision families repeatedly exercised in the packets. Build modules for service ownership and exceptions, security-risk decisions and control effectiveness, incident leadership and technical evidence, and technical take-home defense. Each case should identify the question, evidence supplied, assumptions, a plausible competing explanation, one changed constraint and the evidence that would change the recommendation.

**Acceptance example.** In a cloud incident, a valid answer can favor immediate restriction or bounded validation under different stated assumptions. The follow-up should ask about evidence, ongoing harm and authorization. A quiz may explain which concrete operation a response verifies. No composite leadership score or hiring forecast follows from the exercise.

### 4. Post-interview debrief

Permit an explicitly supplied transcript, notes or panel feedback to be associated with one round. Keep source revisions, timestamped speaker turns with uncertainty, candidate recollections and reviewer interpretation distinguishable. The review should show supporting and conflicting evidence, the limit of the conclusion, and an editable improvement for the next round. Outcomes remain under Applications, and the user decides whether any newly recalled fact should go to Profile.

**Acceptance example.** The panel asks how to prioritize, the candidate gives a method and the interviewer acknowledges it. A later summary says a past example would have helped. Display both sources and distinguish the method supplied from the optional example. If reviewers disagree about who commanded an incident, link to the relevant turn and leave unresolved ownership open when the source does not settle it.

## A first workbook using existing cards

For a director-level IT stakeholder conversation, an initial selection of **G03, B07, E03, TS01, G08, DL04, E05 and E02** spans eight useful families and fits the current generation limit. Pair them, in that order, with revised **IT 1, 8, 4, 14, 20, 21, 9 and 18**. Use the field wording in rehearsal, choose evidence separately per question and reserve the candidate-to-panel list for the end. This is an editorial starter, which the candidate can reorder or replace based on the recruiter’s brief. [Revised questions](it-and-leadership.md#set-it) · [Three questions for the panel](rounds-and-panel.md#set-ip)

## Implementation boundaries

Reuse the catalog revision and generation bindings for historical reads. An unverified recollection, another card’s evidence, a public illustration and an employer’s requirement cannot support a personal claim. Respect an explicitly empty selection. A failed refresh or stale source keeps the last accepted preparation and independent notes. Literal numbering and source IDs can be parsed directly. Meaning, evidence support and semantic grouping require the source-bound model, structural validation, provenance and lane/spend preflight described by the project. Use owned synthetic workspaces for structural proof. The fieldwork bank is editorial input for questions, with no labeled candidate-response set or recorded-output replay. [Auditability checks](../../developer/qa/regression-catalog.md#auditability-checks)
