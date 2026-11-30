# Engineering take-home and design defense

In the source exercise a voice assistant navigates a changing catalog, obtains consent and writes a booking. For another role, substitute the actual domain, source of truth and irreversible action. Separate submitted behavior from subsequent improvements.

[Preparation playbook and product map](README.md)

| Question set | Entries | Attached probes or variants |
| --- | ---: | ---: |
| [Fifteen take-home defense questions](#set-ed) | 15 | 10 |
| [Live demonstration and ownership drills](#set-ev) | 12 | 4 |

<a id="set-ed"></a>

## Fifteen take-home defense questions

The ten leading questions have pressure probes. Original forecast ranks are only the source order. Ask for evidence from the submitted revision, the actual runtime path and the stated time budget.

| Source key | Prompt | Follow-ups or variants |
| --- | --- | --- |
| ED 1 | Walk us end to end through the system. Who has authority at each step? | If the model never calls the tool, is the system correct? |
| ED 2 | Why this deterministic context architecture instead of full prompting, RAG, or embeddings? | If the packet already contains the answer, what useful work is left for the LLM? |
| ED 3 | The catalog and transaction history each grow by an order of magnitude. What breaks first in correctness, performance or concurrency? | What do you migrate first? |
| ED 4 | What does the measured difference between two prototype designs actually prove? Why might the benchmark favor one by construction? | Design an evaluation that could falsify your preferred approach. |
| ED 5 | Where do enforcement and detection live, and what can replay never catch? | The agent makes an incorrect promise aloud without calling a tool. Can the detector see it? |
| ED 6 | The brief gave you a fixed time budget. What did you build, inherit, omit and overbuild? | Is the overbuild a choice or a habit? |
| ED 7 | Trace consent through to the booking write. Which preconditions need rechecking, and what authority does a model have? | Yes, but Thursday instead—what happens and what evidence supports it? |
| ED 8 | Why did the tests miss a time-dependent failure? What did the post-submission repair actually change? | What does this say about your test suite? |
| ED 9 | Several service providers have the same name. How do you disambiguate without guessing? | Why ask a question that narrows eligible options before asking the user to select a person? |
| ED 10 | What prevents double booking across workers, and where would tenancy live? | What do you do if the external scheduler commits but your local event append fails? |
| ED 11 | Turn an ambiguous policy into a rule. Demonstrate what prevents stale or unsafe approval. | — |
| ED 12 | What happens when the voice path is safe but unusable—STT, LLM, TTS, WebRTC, or consent failure? | — |
| ED 13 | Why change the starter agent format and introduce a trusted tool registry? | — |
| ED 14 | Where could semantic retrieval help with an imprecise request while preserving the authoritative set of valid options? | — |
| ED 15 | What must change to integrate a real scheduling source of truth? | — |

<a id="set-ev"></a>

## Live demonstration and ownership drills

Have the candidate demonstrate one normal path and one ambiguity, then change an input or assumption. A later repair must be named when it appears in the demo.

| Source key | Prompt | Follow-ups or variants |
| --- | --- | --- |
| EV 1 | Describe the architecture in thirty seconds. What problem makes this design necessary? | Explain it again in two minutes and show one request end to end. |
| EV 2 | Which part of this implementation did you design, what did AI generate and how did you verify it? | Open an unfamiliar-looking file and demonstrate that boundary. |
| EV 3 | Show the exact context the model receives at each step. | Which system owns facts, which component selects options and who authorizes a write? |
| EV 4 | If you had to cut the solution to the original time budget, which capabilities would you keep and which would you remove? | — |
| EV 5 | Demonstrate a straightforward request, then one with two plausible matches. | What prevents a plausible guess from becoming a committed choice? |
| EV 6 | A user corrects a detail while appearing to consent. Show what happens before any write. | — |
| EV 7 | The state changes between review and approval. How does the system surface it and recover? | — |
| EV 8 | Demonstrate an ambiguous rule from authoring to review, approval, application and later inspection. | — |
| EV 9 | Your live demo fails. Which verified fallback can you show, and what limitation must you disclose? | — |
| EV 10 | What belongs to the submitted version and what was repaired only afterward? | — |
| EV 11 | What happens when a policy changes or disappears, and who can publish, withdraw or roll it back? | — |
| EV 12 | What is the first production change you would make, what failure does it address, and why before optimizing retrieval? | — |
