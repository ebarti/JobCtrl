# Optional Company Briefings

Company briefings provide reusable public context alongside a saved job's role
analysis and interview preparation. They are optional and never change fit
scores, resumes, application approvals or submissions. The existing dashboard
and CLI digest link to up to five recently linked companies; they do not create
another digest or research schedule.

## Configure and refresh

This first version is configured and refreshed through the local CLI. The web
app displays saved results. Start with a canonical JobId from Job Detail:

```bash
jobctrl company-briefing configure JOB_ID \
  --company-url https://example.com/ \
  --source https://example.com/about \
  --source https://example.com/news \
  --confirm-identity
jobctrl company-briefing refresh JOB_ID --allow-public-fetch
jobctrl company-briefing show JOB_ID
```

Replace the example URLs with the exact public company and source pages you
have reviewed. Repeat `--source` for up to three pages. Configuration makes no
network calls. `--confirm-identity` confirms that this job belongs to that
company. Repeat configuration for each job that should share the briefing.
Equal company names never establish that link. Different company URLs, including
distinct paths on one hostname, retain separate identities. If the saved job's
employer name changes, the old link is visibly awaiting identity review.

The shared source list belongs to the company: changing it affects every
explicitly linked job and marks its previous briefing stale. Sources cannot
contain credentials, query strings or fragments. Fetching uses anonymous public
HTTP(S), never your browser session, Gmail, profile or resumes. No search query
is generated. The configured enrichment provider receives only the company
identity and bounded public source text; normal lane and daily spend limits apply.

An explicit refresh permits at most three pages, one redirect per page, six
HTTP page requests, a 10-second socket timeout and 1 MiB per response. Existing
public-destination checks, DNS/socket pinning, host pacing and rate-limit policy
apply. Redirects must remain on an explicitly selected source hostname and
cannot introduce credentials or query strings. Each page contributes at most
12,000 visible-text characters. These limits can produce incomplete evidence;
a blocked or unusable source fails the refresh instead of silently dropping it.

A briefing within the seven-day freshness window is reused without fetching or
spending. Add `--force` to deliberately re-fetch it. Identical captured text and
model inputs reuse the accepted determination without another model call.
There is no background refresh. Reading a briefing or opening the digest never
starts provider or network work. All commands support `--json`.

## Watch a confirmed employer

The employer workspace beside the company briefing lists recently linked saved
jobs with their own source and location. Confirm each posting's company link
before it appears here. Jobs with the same displayed company name can belong to
different confirmed company identities.

Choose **Watch employer** or **Stop watching employer** in Job Detail. Your
choice is shared across jobs linked to that company and is stored in this
workspace. Watching is a personal marker. Discovery sources, search schedules,
application status and company briefing refreshes keep their own controls.

Expand **Reviewed contacts** to see saved people whose connection was confirmed
on one of the listed jobs. Open that job to review the connection and its
history. Changes to the contact or its confirming company link require another
review before the person appears here.

Expand **My application responses** for your confirmed applications among the
listed jobs. The view shows the first recorded employer reply, interview,
assessment, offer or rejection on or after each confirmed application date.
It shows how many confirmed applications have a recorded response. Unknown
responses stay unknown, and reviewed corrections update the history.

## Inspect the evidence

Job Detail's **Role Analysis** and the selected-job **Interviews** view show the
same accepted briefing. Claims are separated into **Company facts**, **Reported
events** and **Hypotheses**, each with uncertainty and expandable verbatim source
excerpts. Source links retain observation dates and hashes of the bounded text.
An event date appears only when copied from a cited source; an observation date
does not establish when the event occurred. Provenance exposes the persisted
determination ID, provider, model and prompt version.

Seven days is a visibility rule, not proof that a fact remains correct. Older
observations remain clearly stale. Failed refreshes show their failure code and
preserve the last accepted snapshot, including its original observation clock.
Ambiguous source identity requires review of the company and source selection.
Its failed-attempt details retain the model reason, determination ID and observed
source snapshots without replacing the accepted briefing.
A model or source failure never substitutes a guess. If stored provenance cannot
be verified, the web view reports that the briefing is unavailable and preserves
its stored history.

Job-specific implications remain with role analysis and interview preparation.
This first version presents company context for your review; it does not inject
company claims into generated answers or applicant evidence.

A worker restart during refresh uses the public pages saved for that run. If
the model response was already recorded, the worker verifies its receipt against
those pages before publishing the briefing. If the provider outcome is uncertain,
the refresh keeps the earlier accepted briefing and records the failed attempt.

## Local retention

Reviewed company links, source configuration, captured public text, accepted
briefings, refresh attempts and model receipts are stored in the local database.
Job links follow the canonical job's lifetime; the reusable company history is
retained independently, including after its last linked job is removed. There
is no automatic deletion or dedicated briefing-history purge command.

## Review official employer filing history

Employer Filing History is optional and available in the local CLI. It reads
historical U.S. H-1B Labor Condition Application (LCA) decisions and Canadian
positive Labour Market Impact Assessment (LMIA) counts. A historical decision or
count leaves current vacancy sponsorship, work authorization, and applicant
eligibility unresolved. The Canadian publisher omits some employers, and an
extract can cover a subset of the publisher's dataset.
[U.S. Department of Labor disclosure data](https://www.dol.gov/agencies/eta/foreign-labor/performance) ·
[Employment and Social Development Canada positive LMIA datasets](https://open.canada.ca/data/en/dataset/90fed587-1364-4f33-a9ee-208181dc0b97)

1. Confirm the saved job's company link using the Companies command above.
2. Download the matching quarterly XLSX directly from the publisher. Review
   its legal employer name and location against the company you linked. If
   the identity is ambiguous, leave it unresolved in JobCtrl.
3. Create a UTF-8 comma-separated extract of the reviewed worksheet rows using
   one of the exact headers below. Copy literal field values, keep postal codes
   and NOC codes as text, and write decision dates as `YYYY-MM-DD`. For
   `source_row`, use the original worksheet row number including its header.
4. Run the preview and inspect the company identity, publisher URL, period,
   publication date, hashes and source rows. Run the same command with
   `--accept REVIEW_FINGERPRINT` once you have confirmed the exact association.

For U.S. H-1B LCA, copy `EMPLOYER_NAME`, `EMPLOYER_CITY`,
`EMPLOYER_STATE`, `EMPLOYER_POSTAL_CODE`, `CASE_NUMBER`, `CASE_STATUS`,
`DECISION_DATE` and `VISA_CLASS` into their corresponding columns. JobCtrl
selects rows with the exact `H-1B` visa class.

```csv
source_row,employer_name,locality,region,postal_code,case_number,case_status,decision_date,visa_class
```

For Canadian positive LMIA, copy the published employer and business
location, program stream, five-digit NOC 2021 code, and counts of positive
LMIAs and approved positions.

```csv
source_row,employer_name,locality,region,postal_code,program_stream,noc,approved_lmias,approved_positions
```

Use `FYyyyyQn` for U.S. fiscal quarters and `yyyyQn` for Canadian calendar
quarters. This example uses a Canadian government workbook URL and synthetic
employer selection.

```bash
jobctrl employer-filings review JOB_ID --provider ca-positive-lmia \
  --source-url https://open.canada.ca/data/dataset/90fed587-1364-4f33-a9ee-208181dc0b97/resource/2b94f80d-fa27-4d2e-9b90-6f67fe69bf50/download/tfwp_2026q2_pos_en.xlsx \
  --period 2026Q2 --published-on 2026-10-30 --worksheet 'Published results' \
  --workbook ./tfwp_2026q2_pos_en.xlsx --extract ./employer-filings.csv \
  --legal-name 'Example Employer Ltd.' --locality Toronto --region Ontario --postal-code 'M5V 0A0'
jobctrl employer-filings show JOB_ID
```

Select an extract within 2 MiB and 5,000 rows, with at most 500 rows for the
selected legal employer location. The workbook limit is 512 MiB. JobCtrl
hashes both local files and records the reviewed row values, sheet name,
publisher URL, jurisdiction and publication period. The export and publisher
metadata are supplied and confirmed by the operator. JobCtrl does not inspect
the workbook contents or authenticate its publisher. It opens no network
connection to the publisher.

After 180 days from the stated publication date, the snapshot displays
`stale`. A source with no accepted review displays `unavailable`. Changed
files, company linkage, or accepted snapshot require a fresh preview.
Rejected updates preserve previous accepted snapshots. The same canonical
company can share its filing history across explicitly linked jobs.
