# Interviews

This feature owns the versioned public question catalog, installed editorial practice sets and preparation playbook, job-scoped generated
preparation and its history, and independent revisioned question notes. Private workbooks own pre-interview typed rehearsal and explicitly supplied post-round debriefs.

Preparation uses public Profile and Jobs snapshots. Current Requirements, Fit
and accepted Resume references are optional inputs. Each selected question has
its own evidence selection; an explicit empty selection remains empty and
requires a clarification gap. The retained planner, per-question draft,
claim verifier and quality judge call the configured runtime model in the
`interview` lane. Model receipts and domain determination IDs are retained and
joined on accepted reads. Profile, posting, Requirements, Fit and accepted
Resume bindings are checked before publishing an accepted replacement. A
failed replacement preserves the previous accepted generation and notes.

The HTTP surface exposes the catalog and individual questions, preparation
history, the latest accepted preparation and its provenance, note reads and
compare-and-swap writes. `interviews.generate` is the durable action behind
the job-scoped preparation request. The public `get_generation` reader lets
Applications bind an optional interview reflection to an accepted or
superseded generation without reading this feature's tables. Events carry IDs
and revisions only and commit with their owning writes.

Round workbooks retain job-specific audience and criteria, immutable revisions, source-ordered questions, selected evidence snapshots, and user-authored cues. Saving a round checks its current revision in the same transaction as the Jobs existence check. Its history is independent of a generated preparation. Reviewed permanent deletion includes every workbook revision.

Rehearsal stores a revision-bound cursor and append-only turns. Debriefs retain speaker changes, source types, uncertainty and separate interpretations. Only a user-requested `interviews.review_round` action sends the bound question and saved answer, or the debrief claim and its supplied turns, to the configured model. Reads join the original sources and exact gateway receipt. The worker resolves the exact admitted prompt fingerprint during recovery. Later prompt editions retain readable accepted receipts. Failed refreshes retain the earlier review. The feature does not capture microphone audio or offer live interview assistance.

Reviewed permanent Job deletion removes that Job's preparation, notes and
Interview-owned determination records in the same transaction. Independently
retained Learning snapshots and the shared model/accounting audit remain, as
disclosed in the deletion confirmation. A late preparation attempt checks that
the Job still exists before writing even a failed history entry.
