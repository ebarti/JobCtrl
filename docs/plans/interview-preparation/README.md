# Interview preparation from prior rounds

This is a source-ordered question bank and a product handoff for JobCtrl. It covers recruiter screens, director-level IT and security panels, managing managers, technical security, engineering take-home defenses, candidate questions, voice rehearsal and post-interview review. The recurring need was to keep **the exact round question, its answer type and the candidate’s evidence together** from preparation through practice.

**Implementation.** The Interviews source now exposes the complete practice-set library, all six preparation playbook sections, revisioned round workbooks, question and situation sheets, text rehearsal, optional source-bound coaching and post-round debriefs. See the [user guide](../../user/materials-and-tailoring.md#round-workbooks) for current controls. The product recommendation below records the rationale.

**Start with a round workbook.** JobCtrl already has question selection, answer outlines and question-specific evidence. The first product addition should let a candidate keep a supplied list in its original order, attach panel context and open a one-page sheet of answer cues. That would address the observed failure where asking for “Q14” surfaced a different question. One-question rehearsal could then resume the same version of the workbook.

- [Answer cues and rehearsal methods](answer-cues.md) reconstructs the working process, the cue map for all 31 IT questions, the seven situation types, and the transcript-based feedback method.
- [JobCtrl adaptation and acceptance examples](jobctrl-adaptation.md) maps existing cards to the question sets, identifies new content and proposes a delivery order.

## Question inventory

| Bank | Entries | Attached probes or variants | What it contains |
| --- | ---: | ---: | --- |
| [Rounds and panel questions](rounds-and-panel.md) | 126 | 11 | Recorded interviewer and candidate turns, questions recalled from another panel, recruiter screens and questions to ask stakeholders |
| [IT leadership and managing managers](it-and-leadership.md) | 187 | 137 | Original 28 and revised 31, the IT workbook, leadership lists, 42 manager questions with two follow-ups apiece, and spoken follow-ups |
| [Multi-round workbooks](multi-round-workbooks.md) | 146 | 30 | Earlier three-round guide and subsequent joint IT/security workbook with its original numbering |
| [Security leadership and risk](security-and-risk.md) | 155 | 59 | Risk, governance, SecOps decisions, concise leadership review and reusable questions for probing a résumé claim |
| [Technical security cases](technical-security.md) | 125 | 123 | Controls, cloud, operations, organizational scale, technical cases, progressive incident and pressure questions |
| [Technical knowledge checks](technical-knowledge-checks.md) | 60 | 0 | Diagnostic, module and capstone questions from the earlier course, with enough scenario context to answer outside the course |
| [Engineering design defense](engineering-design-defense.md) | 27 | 14 | The 15-question take-home forecast, its technical follow-ups, live demo and ownership drills |
| [Rehearsal lists from the full briefs](worked-briefs.md) | 49 | 35 | The recruiter’s two question lists, a ten-question technical rehearsal and the technical peer’s two lists, including their closing questions |
| **Total** | **875** | **409** | **42 source sets** |

An entry is one row of a source list. Some entries are follow-ups in the original conversation and some contain a multipart question. The companion column contains separately authored probes or alternate phrasings. There are **827 distinct main-prompt strings** after the edits in this packet. The same competency appears under several wordings. These counts describe what was recovered and provide a check on the compilation. They are unsuitable as counts of new catalog cards.

## Choose a starting point

| Round | Start with | What to prepare |
| --- | --- | --- |
| Recruiter or hiring manager | [Recruiter screen](rounds-and-panel.md#set-rc) and [questions for the recruiter](rounds-and-panel.md#set-rp) | A short opening, genuine motivation and constraints, the limits of the candidate’s scope, and what the candidate needs to learn |
| IT stakeholder panel | [Revised IT list](it-and-leadership.md#set-it), [answer cue map](answer-cues.md#revised-it-question-map) and [recorded questions](rounds-and-panel.md#set-ob) | A direct prioritization method, a story in which another function held the decision, a service journey and a decision to move or stop work |
| Manager-of-managers panel | [Managing-managers workbook](it-and-leadership.md#set-mg) and [leadership rehearsal](it-and-leadership.md#set-lr) | One manager who improved or failed to improve, one real disagreement, an example of delegation, and evidence of results through managers |
| Security director or technical peer | [SecOps decisions](security-and-risk.md#set-sd), [technical cases](technical-security.md#set-dr) and [candidate questions](rounds-and-panel.md#set-vp) | A containment decision with incomplete evidence, the business impact, who has authority, what would change the decision and one forward-looking question |
| Engineering take-home | [Design defense](engineering-design-defense.md#set-ed) and [live demonstration](engineering-design-defense.md#set-ev) | A thirty-second architecture explanation, one end-to-end trace, a competing design, an honest limit in the evidence and a recoverable demo path |
| After the interview | [Recorded exchange](rounds-and-panel.md#set-ob) and [debrief method](answer-cues.md#teach-and-debrief) | Reconstruct the question, answer, probe and feedback before deciding what to change |

## Reading the sources

The inventory combines local Codex conversations and workbooks, accessible ChatGPT conversations, an earlier technical PDF and a reconciled panel transcript. The first 28 and revised 31 IT questions retain their own wording and numbering. Other sections generalize personal references, convert private claim challenges into reusable prompts and restore exercise facts originally displayed separately. Field keys such as **IT 14** and **MG 14** refer to rows in these sources. Installed IDs such as **TS01** refer to the public JobCtrl catalog.

**Observed** means a substantive turn was present in the reconciled recording. **Recalled** means the candidate reported a prior question. **Practice** covers authored questions, scenarios, follow-ups and role-specific variants. **Candidate to panel** indicates the direction of the question. A recruiter-confirmed theme gives a reason to prepare without establishing that the interviewer used any particular wording. Source kind and direction are identified at each section.

The compilation covers identifiable preparation packets and substantive interview questions recovered from the available conversations. Repeated voice attempts, administrative exchanges, generic assistant prompts for another task and repeated PDF exports are consolidated. Personal answers, recordings, email and individual metrics stay with their private sources. For the pre-existing public research, use the [121-family coverage map](../../research/interview-preparation/coverage.md) and [catalog authoring contract](../../research/interview-preparation/catalog-contract.md).

The [three full briefs](worked-briefs.md) were checked in their original conversations alongside the companion workbooks. For example, the spoken technical list moves from EDR selection directly to a silent SIEM rule. The longer workbook puts endpoint isolation, sensor coverage and SIEM design between those questions. The separate lists preserve the order a candidate would hear.

## Portable question bank

The [exporter](export_questions.py) reads these Markdown tables and writes JSON to standard output. Run it from the repository root.

```sh
python3 docs/plans/interview-preparation/export_questions.py > interview-question-bank.json
```

Each distinct main prompt retains all its source-set and source-key occurrences, their ordered follow-ups or variants, and the eight proposed starter-card links where applicable. The portable export includes the six-section preparation playbook. The source-set index records instructions, direction, origin and a link back to the human-readable section. Grouping is by exact text. Sort occurrences within a set by `sourceOrdinal` to recover the original workbook order. This export is a research interchange format. Installing new runtime cards requires the versioned catalog workflow.
