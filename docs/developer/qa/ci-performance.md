# Hosted CI and release timing

[Issue #1397](https://github.com/ebarti/JobCtrl/issues/1397) tracks a reduction to
one-third of comparable PR and release elapsed time, with a 30% improvement target
for individual suites. The December 1, 2026 audit found no evidence that either
elapsed-time target has been met. The historical 50.2-minute PR median included
different checks and a heavily queued burst before the Python application
transformation.

## PR verification

All runs below are successful first attempts of the CI workflow. Each passed all
11 contexts in the [strict main ruleset](https://github.com/ebarti/JobCtrl/rules/24750226)
and all browser shards. Each six-shard run executed 18 jobs and each eight-shard
run executed 20. Both sets include the three native lifecycle shards, whole
candidate privacy admission, backend/frontend/support checks, native credentials,
and Windows Gmail token ACL proof. GitHub requires two individual native
lifecycle contexts. The third appears in the measured CI workflow. The required
browser result depends on every shard succeeding.

The comparison uses production, test-proof and dependency PRs. Checkout
logs identify the tested merge's exact head and base, including merged PRs whose
workflow API no longer returns a PR association. Browser jobs use hosted
Ubuntu 24.04 with two Playwright workers per shard. The six- and eight-shard
runs have the same required contexts and runner labels. The product revisions,
case inventories, caches and scheduling conditions can differ.

An expanded lookup compared the Git trees of 24 successful six-shard run heads
and 20 successful eight-shard run heads. None shared identical tracked inputs
across the layouts, even after excluding documentation and the browser workflow
file. This was a head-tree screen. A potential match would still need
verification against the actual merged candidate and checked-out base.

| Cohort | Runs | Wall | Required | Queue median / max | Browser setup / slowest build-and-run | Browser / all runner time |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Six shards, less queued | 7 | 15:02 | 14:50 | 0:16 / 2:35 | 1:16 / 11:48 | 63:27 / 96:03 |
| Eight shards, less queued product and proof | 2 | 12:21 | 12:20 | 0:03 / 2:36 | 1:10 / 10:10 | 71:26 / 103:31 |
| Eight shards, less queued dependency updates | 2 | 16:17 | 16:05 | 2:50 / 5:07 | 1:22 / 10:34 | 72:39 / 107:51 |
| Six shards, November 29 20:00 UTC burst | 4 | 93:09 | 91:55 | 26:23 / 58:50 | 1:15 / 11:56 | 67:06 / 99:42 |
| Eight shards, November 29 21:40 UTC burst | 8 | 64:22 | 64:19 | 14:48 / 49:03 | 1:17 / 11:17 | 73:49 / 107:27 |

Each cell is the median of the per-run metric, displayed as minutes and seconds.
Wall starts at workflow creation and required elapsed starts at the earliest
required job's creation. Both end when the last required job completes.
Queue measures job creation to start, which can include GitHub scheduling
or other orchestration. Setup measures the browser job start to its
build-and-run step. Browser runner time sums shard durations, and total runner
time sums all CI jobs from start to completion. The two burst windows saw
28 and 15 PR CI arrivals respectively, counting all conclusions in their
two-minute creation windows. Account-wide occupancy and runner/cache equivalence
are unavailable. Less-queued samples have maximum per-run job waits under eight
minutes.

The less-queued product comparison showed 18% lower wall time and 14% lower
slowest browser build-and-run time. Browser runner occupancy increased about 13%
and all-job occupancy increased about 8%. The burst comparison showed 31% lower
wall time, with lower measured waits and different arrival volume. These are
observations across workloads. The valid comparison scope is topology and cost
under the observed conditions. A causal estimate needs a fixed workload and load.

For the closest same-PR examples, #1550 reported 267 browser cases across both
candidates and its slowest Playwright shard moved from 683.0 to 647.0 seconds
(5.3%). #1547 reported 264 cases across both candidates, with 686.4 to 633.3
seconds (7.7%). Their heads and bases changed and the eight-shard samples joined
the later burst. Equal case counts establish volume and the changing revisions
leave exact case and workload equivalence unproven. Across these four runs,
median per-run browser build time was 16.6–18.1 seconds. Moving only that build
off the slowest shard cannot deliver a 30% saving on the observed six-shard
browser baseline. For quieter runs, the six-shard required median would need
to fall to about 4:57 to meet the one-third target. Every cited quieter
eight-shard sample still has a single browser build-and-run step of at least 9:40.

For other gates, the less-queued product/proof cohorts give these job-duration
medians from six and two runs respectively. Each gate uses the slowest job in
its group for each run. These figures include setup and cleanup. Static
routing depends on the changed paths, so the active durations cannot establish
a speedup for an individual static command.

| Gate | Six shards | Eight shards |
| --- | ---: | ---: |
| Privacy admission | 0:09 | 0:12 |
| Backend | 1:05 | 0:53 |
| Frontend | 1:31 | 1:20 |
| Support | 4:44 | 4:42 |
| Native lifecycle | 7:51 | 8:04 |
| Native credentials | 1:35 | 1:23 |
| Gmail token ACL | 0:35 | 0:35 |

<details>
<summary>PR timing inputs and exact candidate identities</summary>

| Workflow run | PR | Head / base | Shards | Wall | Required | Queue median | Queue max | Browser setup median | Slowest build-and-run | Browser runner | Total runner |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [46465431459](https://github.com/ebarti/JobCtrl/actions/runs/46465431459) | #1554 | [`67bbf35d8`](https://github.com/ebarti/JobCtrl/commit/67bbf35d8277e2266474045def5192eccd06f3e0) / [`c3f2f36b4`](https://github.com/ebarti/JobCtrl/commit/c3f2f36b43c1504c40897f707431fb6574f3efa1) | 8 | 13:25 | 13:24 | 0:04 | 5:05 | 1:05 | 10:40 | 74:38 | 106:17 |
| [46403040368](https://github.com/ebarti/JobCtrl/actions/runs/46403040368) | #1553 | [`39ac17ef5`](https://github.com/ebarti/JobCtrl/commit/39ac17ef5cdafd2cff8a25107d4946001323cdcf) / [`cdc0d7816`](https://github.com/ebarti/JobCtrl/commit/cdc0d78160826a9ad166ec07e15a3793ad80e93b) | 8 | 11:17 | 11:16 | 0:03 | 0:07 | 1:15 | 9:40 | 68:14 | 100:46 |
| [46313504560](https://github.com/ebarti/JobCtrl/actions/runs/46313504560) | #1550 | [`be64459b6`](https://github.com/ebarti/JobCtrl/commit/be64459b66c051edf6a69777ba3c360f62a9b1c3) / [`e8ecf8209`](https://github.com/ebarti/JobCtrl/commit/e8ecf82097350d8ab40fb00d299c6b88b46aa497) | 8 | 77:02 | 75:03 | 36:22 | 52:23 | 1:15 | 11:16 | 73:46 | 109:00 |
| [46313494097](https://github.com/ebarti/JobCtrl/actions/runs/46313494097) | #1541 | [`c47d47aa3`](https://github.com/ebarti/JobCtrl/commit/c47d47aa35cabafb1f1dbe0753fabf17d677f349) / [`a01c868fb`](https://github.com/ebarti/JobCtrl/commit/a01c868fb05e1bba25b18c564fa295ed88fbdb94) | 8 | 73:32 | 71:53 | 14:06 | 52:07 | 1:19 | 9:41 | 72:19 | 105:54 |
| [46313492905](https://github.com/ebarti/JobCtrl/actions/runs/46313492905) | #1543 | [`918317f68`](https://github.com/ebarti/JobCtrl/commit/918317f68dc75af9319a2290c9794f51e0b8a527) / [`5c9fb66c1`](https://github.com/ebarti/JobCtrl/commit/5c9fb66c16e770e55b5f4ccdd543e06654b9d43a) | 8 | 68:04 | 68:02 | 26:09 | 52:51 | 1:15 | 12:19 | 73:01 | 108:22 |
| [46313480648](https://github.com/ebarti/JobCtrl/actions/runs/46313480648) | #1552 | [`12c03e2b4`](https://github.com/ebarti/JobCtrl/commit/12c03e2b41b894ed288744e27be8d3ed93bd1263) / [`03450129f`](https://github.com/ebarti/JobCtrl/commit/03450129fbb661e67ddc1e676c1c6a8b81d18101) | 8 | 60:40 | 60:36 | 14:35 | 41:44 | 1:10 | 12:34 | 79:41 | 115:56 |
| [46313480683](https://github.com/ebarti/JobCtrl/actions/runs/46313480683) | #1548 | [`2c1d71786`](https://github.com/ebarti/JobCtrl/commit/2c1d717866acc1e14b2984932c597548d33f4326) / [`73a27f282`](https://github.com/ebarti/JobCtrl/commit/73a27f282be30f0c6e7ecae906da35c8acb7ae6c) | 8 | 55:54 | 55:52 | 8:32 | 42:03 | 1:23 | 11:19 | 75:58 | 107:38 |
| [46313476320](https://github.com/ebarti/JobCtrl/actions/runs/46313476320) | #1546 | [`d6c01ef47`](https://github.com/ebarti/JobCtrl/commit/d6c01ef475e8cb55e179a844d4a5e50cbd984e3b) / [`e30c2f46d`](https://github.com/ebarti/JobCtrl/commit/e30c2f46d8b162f5fa492bb724d5f5fd783a85f6) | 8 | 56:59 | 56:58 | 9:20 | 24:54 | 1:19 | 12:08 | 74:30 | 107:17 |
| [46313439914](https://github.com/ebarti/JobCtrl/actions/runs/46313439914) | #1542 | [`4a1313a1f`](https://github.com/ebarti/JobCtrl/commit/4a1313a1fa1b8d4778f8e0c946aefa0d94dc4979) / [`c665a881f`](https://github.com/ebarti/JobCtrl/commit/c665a881f1749e1a80ed4cf7374d531a95ac5bf4) | 8 | 69:28 | 69:13 | 42:48 | 60:09 | 1:19 | 9:08 | 69:32 | 97:56 |
| [46313437561](https://github.com/ebarti/JobCtrl/actions/runs/46313437561) | #1547 | [`5397c03da`](https://github.com/ebarti/JobCtrl/commit/5397c03daabfe7666817e5729ab7ad531bb9f59a) / [`c68af8ce1`](https://github.com/ebarti/JobCtrl/commit/c68af8ce174f2f98f2d1fd841373aaa64c50369a) | 8 | 56:26 | 56:24 | 15:00 | 46:00 | 1:14 | 11:07 | 73:53 | 103:55 |
| [46567354302](https://github.com/ebarti/JobCtrl/actions/runs/46567354302) | #1561 | [`588f01e73`](https://github.com/ebarti/JobCtrl/commit/588f01e73139a0d085bbca303b9b36976b6c84bc) / [`cdc0d7816`](https://github.com/ebarti/JobCtrl/commit/cdc0d78160826a9ad166ec07e15a3793ad80e93b) | 8 | 19:16 | 19:15 | 4:45 | 7:58 | 1:26 | 11:05 | 73:44 | 111:00 |
| [46566934137](https://github.com/ebarti/JobCtrl/actions/runs/46566934137) | #1520 | [`3a090e0de`](https://github.com/ebarti/JobCtrl/commit/3a090e0dec765d5c4dbe13ea71838a7a227d014f) / [`cdc0d7816`](https://github.com/ebarti/JobCtrl/commit/cdc0d78160826a9ad166ec07e15a3793ad80e93b) | 8 | 13:19 | 12:55 | 0:55 | 2:16 | 1:19 | 10:04 | 71:34 | 104:43 |
| [46188473884](https://github.com/ebarti/JobCtrl/actions/runs/46188473884) | #1550 | [`3ead2578a`](https://github.com/ebarti/JobCtrl/commit/3ead2578a23fb18b9652867b9938df0892269c4c) / [`70ccb2fc5`](https://github.com/ebarti/JobCtrl/commit/70ccb2fc5ada7856ae631fca83d33b09e2558bc6) | 6 | 16:22 | 16:22 | 0:16 | 2:35 | 1:32 | 11:48 | 65:13 | 98:19 |
| [46184645689](https://github.com/ebarti/JobCtrl/actions/runs/46184645689) | #1547 | [`0d7bc1a0d`](https://github.com/ebarti/JobCtrl/commit/0d7bc1a0d8ccaa08b70c144a6d47d553dca050db) / [`f83935722`](https://github.com/ebarti/JobCtrl/commit/f83935722741a4faee7f3cb7ed7d7122ff6f7647) | 6 | 20:05 | 20:04 | 2:04 | 7:35 | 1:22 | 11:52 | 63:56 | 96:38 |
| [46183898823](https://github.com/ebarti/JobCtrl/actions/runs/46183898823) | #1546 | [`f83935722`](https://github.com/ebarti/JobCtrl/commit/f83935722741a4faee7f3cb7ed7d7122ff6f7647) / [`585a70a04`](https://github.com/ebarti/JobCtrl/commit/585a70a04ea3fe5a8649b7e5b028c6fa0e2897d7) | 6 | 19:35 | 19:34 | 4:29 | 6:08 | 1:14 | 11:49 | 63:27 | 96:03 |
| [46068520070](https://github.com/ebarti/JobCtrl/actions/runs/46068520070) | #1539 | [`59d42e88f`](https://github.com/ebarti/JobCtrl/commit/59d42e88f451c65145a4c419c3d4872a4d9f2b71) / [`664bb3fd9`](https://github.com/ebarti/JobCtrl/commit/664bb3fd9dd202cf0dd9fa53f63bb9a0d902cf77) | 6 | 15:02 | 14:50 | 0:42 | 5:48 | 1:17 | 12:07 | 64:46 | 95:35 |
| [46068490866](https://github.com/ebarti/JobCtrl/actions/runs/46068490866) | #1538 | [`27353aaa6`](https://github.com/ebarti/JobCtrl/commit/27353aaa66ef60174b53e4347d9fefb3a0cfd6b7) / [`7ff06f43f`](https://github.com/ebarti/JobCtrl/commit/7ff06f43f4ac8b42cef627ee0ec2ae12e00df299) | 6 | 13:14 | 13:13 | 0:03 | 0:04 | 1:11 | 11:33 | 62:53 | 95:07 |
| [46061435896](https://github.com/ebarti/JobCtrl/actions/runs/46061435896) | #1536 | [`bf9e0bc5b`](https://github.com/ebarti/JobCtrl/commit/bf9e0bc5b385c3207f815352c189def4c0f31573) / [`a7e04ff6f`](https://github.com/ebarti/JobCtrl/commit/a7e04ff6f2dafb7bf98eed5ecff9913c3559da01) | 6 | 12:24 | 12:23 | 0:03 | 0:05 | 1:14 | 10:45 | 61:49 | 96:45 |
| [46060119650](https://github.com/ebarti/JobCtrl/actions/runs/46060119650) | #1535 | [`a7e04ff6f`](https://github.com/ebarti/JobCtrl/commit/a7e04ff6f2dafb7bf98eed5ecff9913c3559da01) / [`9a9baa49d`](https://github.com/ebarti/JobCtrl/commit/9a9baa49dd5c8308879868f0d054e97c05a9e338) | 6 | 12:54 | 12:54 | 0:03 | 0:04 | 1:16 | 11:10 | 59:18 | 93:12 |
| [46304084496](https://github.com/ebarti/JobCtrl/actions/runs/46304084496) | #1539 | [`e5927976f`](https://github.com/ebarti/JobCtrl/commit/e5927976f86999788ea9e0d1db484259bf69f047) / [`21972440b`](https://github.com/ebarti/JobCtrl/commit/21972440b942e0b142450142e9d50f8a682dbeaa) | 6 | 93:22 | 93:22 | 26:07 | 54:32 | 1:10 | 12:21 | 69:32 | 101:53 |
| [46304074097](https://github.com/ebarti/JobCtrl/actions/runs/46304074097) | #1549 | [`e9d00c5d7`](https://github.com/ebarti/JobCtrl/commit/e9d00c5d77a8e2f68325a635b3ebf98343041429) / [`effedb0c3`](https://github.com/ebarti/JobCtrl/commit/effedb0c308d38e25764b8bae34ba33c52550867) | 6 | 93:38 | 93:07 | 16:33 | 63:08 | 1:24 | 11:47 | 68:44 | 100:13 |
| [46304059358](https://github.com/ebarti/JobCtrl/actions/runs/46304059358) | #1535 | [`538591f4a`](https://github.com/ebarti/JobCtrl/commit/538591f4ab1ef1239b7537bf5bc7479022a14543) / [`26aa4e8e4`](https://github.com/ebarti/JobCtrl/commit/26aa4e8e4764d6e2eb6f911835cd6f7f8f279bc2) | 6 | 92:57 | 90:43 | 28:55 | 45:18 | 1:12 | 11:52 | 63:51 | 94:54 |
| [46304054264](https://github.com/ebarti/JobCtrl/actions/runs/46304054264) | #1544 | [`f108d2968`](https://github.com/ebarti/JobCtrl/commit/f108d2968d9ffe4741015f4bb6d8614388775e56) / [`138dfa6d0`](https://github.com/ebarti/JobCtrl/commit/138dfa6d0c3b199a719672967999822e23f004f4) | 6 | 77:55 | 77:54 | 26:39 | 67:13 | 1:19 | 12:01 | 65:29 | 99:11 |

</details>

For the next causal comparison, hold the product tree, full browser inventory,
worker count and required contexts fixed. Run the shard layouts on the same
hosted image with interleaved repetitions and record cache hits, overlap and
exact test identifiers. Retain the per-job and per-step timestamps and the
browser timings and results before the seven-day artifact expiry. Stratify by
job-start delay and report execution and occupancy alongside wall time.
Measure any static, native or release optimization with its own unchanged
command and scope. The present browser data do not establish a 30% improvement
for those gates.

### Fixed-source browser comparison

Two simultaneous standalone browser workflow dispatches compare the four- and
eight-shard layouts on standard GitHub-hosted Ubuntu 24.04 runners with two
Playwright workers per shard. The eight-shard run used main revision
`875b5886b9d051c6e5dd2c72ec09e25f150a045c`. The four-shard run used its direct
child `3e388ade22898431e39f09c60a3f6181519cbf0c`. The complete Git tree diff
changes only the shard matrix list in `.github/workflows/ci-e2e.yml`. Both runs
retain the same lockfiles, predecessor revisions, test configuration and install
steps. A Playwright 1.64.1 listing on the fixed source matched the full inventory
of 275 cases exactly once for each layout.

| Cases assigned | Shards in order |
| --- | --- |
| [Four shards](https://github.com/ebarti/JobCtrl/actions/runs/46647251450) | 78, 62, 69, 66 |
| [Eight shards](https://github.com/ebarti/JobCtrl/actions/runs/46647250627) | 35, 43, 32, 30, 35, 34, 34, 32 |

All 12 shard logs identify image `20261122.23.1` and pnpm and uv cache hits.
Retained reports and job metadata show the following first-attempt results.

| Metric | Four shards | Eight shards |
| --- | ---: | ---: |
| Workflow creation through terminal browser gate | 26:35 | 26:30 |
| Shard queue, median / maximum | 9:54 / 11:24 | 8:54 / 16:23 |
| Successful preparation to build-and-run step, median / maximum | 1:26 / 2:36 | 1:43 / 2:16 |
| Median web build in retained shard reports | 22.9s | 22.9s |
| Playwright elapsed, median / maximum in retained reports | 12:01.3 / 12:01.7 | 7:49.8 / 9:34.4 |
| Total runner occupancy including browser gate | 57:10 | 80:24 |
| Passed / incomplete cases | 206 / 69 | 232 / 43 |

All four shards reached the 720-second Playwright deadline. Their four
reports list 275 unique case identities and zero unexpected test outcomes.
Seven eight-shard reports contain 232 unique passing cases, all in the
four-shard inventory. The eighth job's browser/PDF preparation timed out
after eight minutes. It did not start its 43 assigned cases or emit a
Playwright artifact. That job spent 9:01 from job start through the
failed setup. Both browser gates failed. The pair measures four-shard
capacity exhaustion and eight-shard execution where setup succeeded.
It provides no whole-suite speedup estimate or all-green PR timing.

The [browser setup failure](https://github.com/ebarti/JobCtrl/actions/runs/46647250627/job/142641660352)
and a separate [Linux Secret Service setup failure](https://github.com/ebarti/JobCtrl/actions/runs/46649466803/job/142652620254)
showed the same transport pattern. The Azure mirror's metadata probe succeeded
while the archive and security HTTPS probes timed out. APT kept the accepted
mirror configuration, then spent minutes retrying archive requests. Both jobs
hit their independent setup deadlines during package fetches. The point probe
and intermittent Azure metadata responses do not establish package-level
availability. Keep setup failures distinct from suite capacity and product
assertions.

The standalone workflow measures the browser gate in isolation. It omits the
other PR admission and required workflows. Concurrent submission permits
queue observation under the same time window, while the two arms can compete
for the same runner capacity. A repository snapshot at 12:38:44 UTC showed
12 unrelated Ubuntu browser jobs and two macOS native jobs running.
Account-wide occupancy remains unknown. The two temporary source refs were
deleted after the runs finished, and the workflow and artifact links remain.

### Discovery shard capacity

[Profile PR #1562](https://github.com/ebarti/JobCtrl/actions/runs/46646381268)
hit the 720-second Playwright deadline in shard 2 of 8. The report recorded 39
passes, zero unexpected assertions and four incomplete cases. The original
main, Profile and Models candidates assigned the same 43 case identities to
that shard. The added Profile cases run in shard 5. The three persisted
LinkedIn retry cases consumed 190.8s in recorded case time in the failed
Profile run, spanning 224.1s on one worker. Six throttle continuation cases
consumed another 170.1s. The separate [Models cancellation assertion](https://github.com/ebarti/JobCtrl/actions/runs/46646580803/job/142639445435)
is behavioral evidence outside the shard timeout.

An unchanged-file rename to `persisted-linkedin-retry-progress.spec.ts`
separates those two bundles with the existing eight shards and two workers.
The shard listings compare case identity by project, source location, and
title after mapping the one renamed path. The file's Git blob and all three
case bodies are identical. The full-stack candidate
`aef80fbe3af5c3c97a4329dd5c9e0b328fd09d42` lists all 283 cases exactly once.
Only the three renamed cases move, from shard 2 to shard 4. The resulting
counts are 39, 40, 32, 32, 36, 34, 38, and 32. Main
(`875b5886b`, 275 cases) and the later Profile head (`161abab5f`, 277 cases)
also keep complete and unique inventories. On both, the same three cases
move from shard 2 (43 to 40 cases) to shard 4 (30 to 33).
The two-tick opt-in schedule journey was still in shard 1 at that point.
A ten-shard listing of the original full stack kept both heavy retry files
together.

The fixed-source benchmark recorded 390.2 seconds of Playwright execution
for shard 4 before the regrouping. Adding the 224.1-second observed retry
file span in series would leave about 106 seconds under the 720-second cap,
before differences in candidate content, setup or runner conditions. This
supports placement on shard 4 and still requires hosted requalification of
the regrouped candidate. Full-stack shard 4 changes two Models cases and
three title-pay cases relative to the main benchmark.

[The final Discovery candidate's shard 1](https://github.com/ebarti/JobCtrl/actions/runs/46652788248/job/142668614247)
at `200f54fc9` hit the 720-second deadline with 36 passes, three incomplete
cases and zero unexpected assertions. The opt-in schedule case started 616
seconds into the run, leaving 104 seconds for two real UTC tick boundaries.
The [standalone schedule journey](../../../apps/web/e2e/journeys/jobstreaming-scheduler.spec.ts)
keeps the original test body, provider fixtures and both UTC boundaries. Its
extraction moves only that case from shard 1 to shard 3. All 283 case identities
appear exactly once after normalizing the one changed file path. The eight
counts are 38, 40, 33, 32, 36, 34, 38, and 32. The destination shard's original
cases passed in 318.7 seconds. Adding the full 220-second schedule-case time
budget serially would leave about 181 seconds under the shard cap, before
runner variation. Hosted results for the new assignment remain pending.

### Healthy Ubuntu mirror priority

The old script assigned HTTPS priority before looking at reachability. In the
[Linux credentials setup](https://github.com/ebarti/JobCtrl/actions/runs/46660527021/job/142688961398)
and a [browser tools setup](https://github.com/ebarti/JobCtrl/actions/runs/46659885617/job/142686690678)
on a separate candidate, Azure responded while both HTTPS Ubuntu probes timed
out. APT then attempted the unreachable HTTPS mirrors first and exhausted the
independent five- and eight-minute setup windows. Neither job reached the suite.

The shared preflight now orders the three existing mirrors after the same
concurrent probes. Usable mirrors come first, with HTTPS first among mirrors
with the same outcome. Indeterminate input leaves the image list alone.
The fixed fallback still requires three confirmed failures and its own HTTP
200. Local controls verified the priority decisions and refusal paths. A
metadata response cannot guarantee a successful package fetch, so hosted
package installation on the revised ordering remains to be observed.

### Current 18-shard PR cohort

Ten distinct non-Dependabot heads each passed all 31 jobs, including 18 browser
shards, on the first attempt. The median wall time from workflow creation to the
last job completing was **19:19**. The median setup time across runs was **1:34**
and the median slowest browser job was **11:00**. Browser jobs used **161:33**
of runner time and all jobs used **200:12**, measured as medians per run.
Job queue time includes GitHub scheduling. The median of each run's median
queue time was **0:04**, and the median of each run's longest wait was **10:09**.

| Workflow run | Head | Wall | Longest queue | Slowest browser job |
| --- | --- | ---: | ---: | ---: |
| [48212412725](https://github.com/ebarti/JobCtrl/actions/runs/48212412725) | `1037c9044` | 15:44 | 5:43 | 9:30 |
| [48192523401](https://github.com/ebarti/JobCtrl/actions/runs/48192523401) | `f0049bbc2` | 23:17 | 8:47 | 9:23 |
| [48192074558](https://github.com/ebarti/JobCtrl/actions/runs/48192074558) | `82e7ffea8` | 16:12 | 7:01 | 11:59 |
| [48179403030](https://github.com/ebarti/JobCtrl/actions/runs/48179403030) | `171d43720` | 19:24 | 11:30 | 11:01 |
| [48170813809](https://github.com/ebarti/JobCtrl/actions/runs/48170813809) | `db002cf10` | 14:39 | 5:17 | 10:59 |
| [47952272174](https://github.com/ebarti/JobCtrl/actions/runs/47952272174) | `9dd3d16de` | 19:13 | 7:22 | 11:21 |
| [47921929746](https://github.com/ebarti/JobCtrl/actions/runs/47921929746) | `769eeba80` | 20:50 | 13:30 | 11:17 |
| [47888008838](https://github.com/ebarti/JobCtrl/actions/runs/47888008838) | `1c1e75f54` | 19:11 | 12:44 | 11:11 |
| [47826796681](https://github.com/ebarti/JobCtrl/actions/runs/47826796681) | `c0e0fcf74` | 3h 52m 52s | 3h 45m 34s | 6:15 |
| [47814391735](https://github.com/ebarti/JobCtrl/actions/runs/47814391735) | `490ee0d9e` | 1h 13m 20s | 55:01 | 7:11 |

The two longest runs spent most of their elapsed time waiting for a job to
start. These observations measure the current workload. Attribution of
a 30% suite improvement or a one-third wall-time result requires a matched
base, head, case inventory and runner load.

## Release publication

[v0.5.0](https://github.com/ebarti/JobCtrl/releases/tag/v0.5.0) is the
pre-parallel-qualification baseline.
Its [distribution run](https://github.com/ebarti/JobCtrl/actions/runs/44547661945)
took **2h 58m 53s** from dispatch through workflow success across two attempts.
GitHub marked the immutable release published after **2h 56m 37s** and the
workflow then finished PyPI verification and publication.

| Phase | Observed time |
| --- | --- |
| First attempt to failure / time until successful rerun started | 43:08 / 4:26 |
| Successful attempt, start to terminal update | 2:11:19 |
| Unsigned candidate build job, first / successful attempt | 37:28 / 38:50 active, after 5:04 / 5:05 pre-start delay |
| Protected signing wait / scheduling after approval | 29:07 environment waiting to queued, then 10:05 queued to in progress |
| Signing job / signing, notarization and stapling step | 10:03 / 7:01 |
| Stable transition qualification | 10:05 pre-start and 5:04 active |
| Public download, native and Homebrew smoke | 10:08 pre-start and 7:22 active |
| Stable promotion, Homebrew, GitHub and PyPI chain after public smoke | 3:26 until PyPI publication job completion, including handoffs |
| Runner time, initial attempt / additional in rerun | 38:07 / 66:07, or 104:14 combined |

The [signing deployment timeline](https://github.com/ebarti/JobCtrl/deployments/activity_log?environment=release-signing)
records waiting at 16:19:31 UTC, queued at 16:48:38 UTC and in progress at
16:58:43 UTC. The approval endpoint confirms approval and exposes no timestamp,
so the waiting-to-queued transition is the observable approval boundary.
The rerun reused two successful jobs from attempt one. The occupancy calculation
counts each execution once and excludes skipped jobs. The first attempt failed
inside the unsigned build before any protected job executed.

[PR #1506](https://github.com/ebarti/JobCtrl/pull/1506) merged after v0.5.0
and moved installed qualification to four macOS jobs on one prepared archive.
The protected signer needs the complete archive-bound reports, and the
distribution, stable transition and public verification gates still apply.

### Published v0.6.0 with parallel installed qualification

[v0.6.0](https://github.com/ebarti/JobCtrl/releases/tag/v0.6.0) took
**6h 37m 58s** from the first captured distribution dispatch to successful
publication. The final signed candidate took **2h 11m 21s**, including the
public smoke failure, repair and recovery with the same signed archive.
Both times end at the successful publication workflow's terminal update.

| Milestone | Observed time |
| --- | ---: |
| [Earlier bundle failure](https://github.com/ebarti/JobCtrl/actions/runs/48174012862) | 24:20 overall across attempts |
| [Earlier installed journey failure](https://github.com/ebarti/JobCtrl/actions/runs/48183137465) | 53:26 |
| [Earlier upgrade harness failure](https://github.com/ebarti/JobCtrl/actions/runs/48196557391) | 1:47:15 overall, 48:08 in its final attempt |
| [Final candidate through Homebrew audit failure](https://github.com/ebarti/JobCtrl/actions/runs/48214910670) | 1:14:58 |
| Final candidate dispatch to unsigned build completion | 12:29, including 4:12 before the job started and 8:17 on its runner |
| Unsigned build completion to last installed shard completion | 41:32, including runner scheduling. The slowest shard ran for 38:33 |
| Protected environment waiting to queued / queued to in progress | 2:58 / 0:04 |
| Protected signing job | 6:58 |
| Signed stable transition / publish immutable candidate | 5:09 / 1:17 on their runners |
| Public smoke failure to [resumed publication dispatch](https://github.com/ebarti/JobCtrl/actions/runs/48229683404) | 40:52, including the Homebrew repair and verification |
| Resumed public smoke, promotion and publication | 15:31 |
| Stable pointer promotion through PyPI completion | 3:13 including handoffs |
| Runner occupancy, final candidate / resumed publication | 175:13 / 9:21 |
| Runner occupancy across the captured distribution runs and their attempts | 12h 00m 48s |

The [signing deployment timeline](https://github.com/ebarti/JobCtrl/deployments/activity_log?environment=release-signing)
records waiting at 03:34:09 UTC, queued at 03:37:07 UTC and in progress at
03:37:11 UTC. Its waiting-to-queued transition is the observable approval
boundary. Runner occupancy sums jobs with start and completion times on each
attempt, including failed jobs and excluding skipped or reused jobs.

The earlier attempts and final candidate exercised PostgreSQL/DBOS, with
558 installed Chromium cases on the final candidate and a signed migration
from the previous release. The v0.5.0 wall-time targets are 59:38 across both
attempts and 43:46 for its successful attempt. The revised path exceeded both
targets, even when measured from the dispatch of the final candidate.
