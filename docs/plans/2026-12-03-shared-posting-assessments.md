# Shared posting assessments and résumé preparation

## What happens after a posting is saved

| Step | Inputs and decision | Work that can be reused |
| --- | --- | --- |
| Capture the posting | Discovery obtains a full description and records its source. A listing excerpt stays in acquisition. A verified employer-scoped opening ID can connect two source records to one vacancy. | Independent vacancies can contain identical text. Each keeps its own source history and applications. |
| Extract requirements | One model call reads the full description. It returns distinct requirements, source passages, qualifications, alternatives, conditions and employer priority. Repeated mentions can cite several passages. | Use the exact text submitted to the model and the extraction contract and settings. Validate passages against each posting when attaching the result. |
| Match each extracted requirement | Look for a valid accepted mapping of the same qualified meaning. For misses, retrieve catalog candidates for each requirement and submit the comparisons together. The model decides equivalence from the source. | Reuse a still-current definition and mapping. Retain the job's own priority and quotes. Before publishing a new definition, check the full current catalog and reconcile concurrent changes. |
| Assess the Profile | Collect missing or outdated judgments for this job and assess those requirements together. Check the relevant evidence, including evidence added since an earlier gap. | Reuse accepted judgments for the same Profile, qualified requirement and relevant evidence. A change to an unrelated Profile section can leave a judgment current. |
| Calculate Fit | Calculate the score from the judgments and the employer's priorities. Meeting the core requirements earns the passing band. Preferred requirements determine the remaining points. An uncertain judgment contributes a range. | Recalculate in code when only weights or arithmetic rules change. Each search can apply its own résumé cutoff to the same effective score. |
| Prepare the résumé | An eligible job uses approved wording and the selected template. A newly proposed wording requires approval. | Reuse the current PDF when its inputs match. An approved revision can refresh dependent, unapplied drafts while retaining manual edits. An application keeps the submitted file. |

Search IDs connect sightings and outcomes to their searches. Shared work is scoped to the workspace and its actual inputs. A second search can join unfinished work, or use its result even if the two searches have different cutoffs.

## Retrieval

Exact description reuse works across vacancies. A similar description may help a person find related postings. Even a one-word change can move a requirement from preferred to required, so each distinct extractor input goes through extraction. Catalog retrieval narrows the definitions the model reads. Catalog misses, unavailable retrieval, and additions made during comparison require an authoritative fallback before creating a definition.

## How to verify delivery

1. Follow two sightings with the same full text through extraction, matching and scoring. Verify source citations on both jobs and count real model calls. Repeat with a changed condition, a different priority, and different search cutoffs.
2. Check missing descriptions, cancellation of one subscriber, interrupted work, concurrent catalog publication, and a failed refresh with an accepted score. Verify that surviving requests still receive their result.
3. Use Start search in a separate workspace. Record time to an accepted Fit and a readable PDF for eligible jobs. Check what happens when new wording is approved and when the submitted revision is frozen.
4. Compare old and new builds on the same saved postings, starting catalog, Profile, provider and reasoning setting. Separate cold results, warm repeats, source wait, provider time and elapsed wall time. Report failures and sample size alongside the timings.
