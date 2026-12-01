# Technical security cases and pressure follow-ups

Use a knowledge explanation before asking the corresponding practice question. Synthetic figures describe the exercise. Vendor-specific questions should be refreshed against primary documentation when authoring a course.

[Preparation playbook and product map](README.md)

| Question set | Entries | Attached probes or variants |
| --- | ---: | ---: |
| [Original technical guide, AQ through DQ](#set-tg) | 35 | 35 |
| [Twelve pressure questions from the guide](#set-pr) | 12 | 0 |
| [Technical workbook and rapid checks](#set-tc) | 31 | 32 |
| [Nine theory-module questions](#set-km) | 9 | 9 |
| [Eighteen three-stage panel cases](#set-dr) | 18 | 36 |
| [Security casebook and blind rehearsal](#set-cb) | 14 | 11 |
| [Six-stage incident exercise](#set-in) | 6 | 0 |

<a id="set-tg"></a>

## Original technical guide, AQ through DQ

The four chapters cover controls, cloud, operations and organizational scale. The second column of prompts contains the original hard follow-up, adapted where necessary.

| Source key | Prompt | Follow-ups or variants |
| --- | --- | --- |
| TG AQ1 | How would you select an EDR for a mixed operating-system fleet? | The cheaper option detects every test scenario. Why pay more? |
| TG AQ2 | An EDR flags a critical server. Would you isolate it immediately? | A service owner refuses isolation of the critical server. How do you proceed? |
| TG AQ3 | How do you know your EDR coverage is effective? | Would 99% healthy sensors satisfy you? |
| TG AQ4 | How would you design a SIEM for a global organization? | Why not ingest everything first and decide later? |
| TG AQ5 | A SIEM rule has stopped alerting. How would you investigate? | The connector says healthy. Can you rule out ingestion? |
| TG AQ6 | Should a security data lake replace the SIEM? | Can cold data still support detection? |
| TG AQ7 | How would you assess whether a WAF deployment protects the application? | We use HTTPS. How can a WAF inspect the request? |
| TG AQ8 | A WAF rule causes legitimate customers to fail. What do you do? | Would you disable the entire WAF to restore revenue? |
| TG AQ9 | How would you combine WAF rate limits, bot controls, and application controls? | Can we guarantee no client exceeds 100 requests per minute using AWS WAF? |
| TG BQ1 | How would you assess security across a large AWS estate? | Do SCPs make administrator access safe? |
| TG BQ2 | Explain IAM policy evaluation without oversimplifying it. | Is a permissions boundary a universal maximum on all resource access? |
| TG BQ3 | A privileged identity may be compromised. What do you do? | What if revoking the shared role interrupts production? |
| TG BQ4 | What evidence would you need to investigate an AWS incident? | GuardDuty alerted. Doesn’t that mean the underlying logs are retained? |
| TG BQ5 | What does managed Kubernetes remove from your security workload? | Does AWS patch all our EKS workers automatically? |
| TG BQ6 | How would you design identity for Kubernetes users and workloads? | Does a workload role stop a compromised pod affecting the node? |
| TG BQ7 | How would you harden workloads without breaking delivery? | Can we enforce Restricted everywhere tomorrow? |
| TG BQ8 | A suspicious pod is in production. How would you contain it? | Why not just restart it? |
| TG BQ9 | Secrets are encrypted. What security work remains? | Would an external secret manager solve the problem? |
| TG BQ10 | We have Wiz. What would you change or add? | Can we replace our EDR and SIEM with Wiz? |
| TG CQ1 | You join a major incident already in progress. How do you become useful immediately? | The existing commander is making poor decisions. Do you still stay out? |
| TG CQ2 | An AWS identity is reading customer data unusually, but engineering says it might be a legitimate export. What do you do? | Engineering needs another hour to investigate and refuses the restriction. |
| TG CQ3 | EDR reports suspicious behavior on a production node during a peak event. Should we isolate it immediately? | Would you ever leave the node running? |
| TG CQ4 | How would you make forensic evidence defensible without slowing the response to a crawl? | A responder accidentally altered the original system. Is the evidence worthless? |
| TG CQ5 | What does a good detection-engineering program look like? | The team cut alerts by 80%. Is that a success? |
| TG CQ6 | How would you demonstrate coverage to me and the board? | I still want one number. What do you give me? |
| TG CQ7 | How do you turn threat intelligence into something operational? | A trusted feed says block an address immediately. Why hesitate? |
| TG CQ8 | What is threat hunting, and how do you prevent it becoming expensive browsing? | We spent two days and found no incident. Was that wasted? |
| TG CQ9 | We have thousands of critical vulnerabilities. How do you decide what gets fixed first? | Would you ever fix a medium finding before a critical one? |
| TG CQ10 | A team cannot patch for six months. What does an acceptable exception look like? | The CTO accepts the risk. Is security finished? |
| TG DQ1 | How would you organise security operations across brands and countries? | What if a subsidiary refuses a group control? |
| TG DQ2 | What would you do in the first 90 days? | What if you discover a critical exposure in week one? |
| TG DQ3 | What metrics would you put in front of the CISO and the board? | Why not a single security score? |
| TG DQ4 | How would you make a vendor or budget decision with incomplete information? | Would you replace the incumbent in your first quarter? |
| TG DQ5 | How would you introduce AI into the SOC? | If a human approves every action, what have you gained? |
| TG DQ6 | How would you handle an engineering leader who disputes your priority? | What if the business accepts a risk you strongly disagree with? |

<a id="set-pr"></a>

## Twelve pressure questions from the guide

Use these to test whether an answer survives missing telemetry, operational harm, a narrow denominator or an unavailable decision maker.

| Source key | Prompt |
| --- | --- |
| PR 1 | Your investigation found nothing. Which records would exist if your hypothesis were true, and did you actually have them? |
| PR 2 | A control reports healthy. Which independent population and behavior would you check? |
| PR 3 | The API returned success but activity continues. What did that response actually acknowledge? |
| PR 4 | The credential changed. Which previously issued access might still work? |
| PR 5 | The suspicious container is gone. What other resources could still be affected? |
| PR 6 | The failover environment uses the same deployment source. What makes it safer? |
| PR 7 | Containment could interrupt revenue. Who decides, using which facts? |
| PR 8 | Alerts fell. What would show that detection quality improved? |
| PR 9 | Three intelligence feeds agree. Are they independent? |
| PR 10 | A scanner finding disappeared. What else must you establish before closure? |
| PR 11 | Teams changed the deadlines and the metric improved. Is the result comparable? |
| PR 12 | An AI recommendation is sound but names the wrong target. Has the workflow passed? |

<a id="set-tc"></a>

## Technical workbook and rapid checks

1–16 are worked case openings with two probes, R1–R12 are rapid mechanism checks and C1–C3 form a single incident briefing.

| Source key | Prompt | Follow-ups or variants |
| --- | --- | --- |
| TC 1 | A production service-account key has leaked. What do you do in the first 30 minutes, and how do you prove access is contained? | What if disabling the account stops checkout? <br> How do you verify containment without trusting a green ticket? |
| TC 2 | Design privileged access for engineers and CI/CD in GCP. What changes when the caller is a workload rather than a person? | Does a short token lifetime solve least privilege? <br> Does just-in-time access prevent privilege abuse? |
| TC 3 | An internet-facing pod is compromised. What determines its blast radius, and which controls would you inspect first? | Is a namespace a security boundary? <br> Would a NetworkPolicy stop all lateral movement? |
| TC 4 | Design a security telemetry pipeline across cloud, endpoints and SaaS. How would you know if it silently stopped working? | How would you reduce cost without creating blind spots? <br> What if the parser starts rejecting one provider’s new schema? |
| TC 5 | Design a detection for misuse of a cloud identity. How would you evaluate it without creating unmanageable noise? | Why not suppress every event from a deployment account? <br> How do you avoid a misleading detection success metric? |
| TC 6 | Your SOAR disables an account, but the API response times out. The worker retries. How do you prevent unsafe duplicate actions? | Can you guarantee exactly-once execution? <br> What if the target account changes between approval and execution? |
| TC 7 | An employee passed MFA, but an attacker is using their SaaS session. What would you investigate and revoke? | Does phishing-resistant MFA solve this attack? <br> How would you test offboarding technically? |
| TC 8 | You have a CVSS 7.5 issue actively exploited on an exposed gateway, a CVSS 9.8 dependency absent from production, and a serious internal privilege-escalation path. What comes first? | What does a high EPSS score actually tell you? <br> There is no patch. Is the team blocked? |
| TC 9 | A seller can upload documents, manage listings and change payout details. Threat-model the design and choose the first controls you would validate. | Would using UUIDs solve cross-seller data access? <br> Where do you enforce the seller boundary? |
| TC 10 | A production image is signed and passed scanning. What would you still verify before trusting the release? | What is the difference between an SBOM and provenance? <br> Where should verification happen? |
| TC 11 | A team uses Terraform with sensitive variables and a remote backend. What security properties would you challenge? | Does sensitive = true encrypt the secret? <br> Can we approve a plan and then apply a newly generated plan? |
| TC 12 | A classification program covered most of its stated scope. What does that prove, what can sampling miss, and how would you test the DLP controls? | How likely is a sample to miss rare sensitive data? <br> Why is blocking every match a bad default? |
| TC 13 | Your authorization system uses periodically refreshed local policy caches. How do you balance latency, availability and timely revocation? | Would you fail open when the policy service is down? <br> Can you promise revocation within the refresh interval? |
| TC 14 | An AI analyst reads untrusted alerts and can recommend or execute containment. Where would you enforce safety? | Would a second model approving the first model solve it? <br> How would you make human approval meaningful? |
| TC 15 | Card entry is hosted by a payment provider. How could our website still affect payment security, and which controls would you test? | Would a Content Security Policy guarantee protection? <br> What would you do when the checkout integration changes? |
| TC 16 | An endpoint is encrypting shared files. Backups exist. What do you do, and what would convince you that recovery is safe? | Would you immediately power off every affected machine? <br> What is the difference between RTO, RPO and an immutable backup? |
| TC R1 | Is authentication sufficient to authorize an API request? | — |
| TC R2 | Does key rotation terminate every session? | — |
| TC R3 | Is a private network a trusted network? | — |
| TC R4 | Does a valid signature prove an artifact is safe? | — |
| TC R5 | Does Terraform sensitive mean encrypted? | — |
| TC R6 | Can a missing alert prove an attack did not happen? | — |
| TC R7 | Is lower alert volume necessarily an improvement? | — |
| TC R8 | Does a low EPSS score cancel known exploitation? | — |
| TC R9 | Does encryption at rest stop an authorized data export? | — |
| TC R10 | Does a retry prove the original action failed? | — |
| TC R11 | Does a cache TTL alone prove timely revocation? | — |
| TC R12 | Does human approval make AI automation safe? | — |
| TC C1 | A service-account key was exposed, the key was disabled, and a later read still succeeded. What can you conclude, and what remains uncertain? | — |
| TC C2 | Checkout depends on that identity and the later read was successful. What are your next actions, in order? | — |
| TC C3 | An access restriction is in place but the extent of customer-data access is unresolved. Give a 30-second update to the director or CTO. | — |

<a id="set-km"></a>

## Nine theory-module questions

Each module offers a concise opening and a harder second question.

| Source key | Prompt | Follow-ups or variants |
| --- | --- | --- |
| KM edr | How would you choose between CrowdStrike and SentinelOne for a mixed fleet? | Both detect every test. One costs 25% less. Why choose the other? |
| KM siem | Your SIEM alerts fell by 80%. What do you check before reporting success? | The connector is green and volume is unchanged. Can ingestion still be broken? |
| KM waf | How would you prove a WAF deployment is effective? | The WAF allows a request. Does that mean it is authorised and fully inspected? |
| KM aws | A privileged cloud identity may be compromised. What are your first actions? | You revoked older sessions, but new sessions still work. Why? |
| KM eks | A suspicious production pod is active during peak traffic. What do you do? | The new NetworkPolicy has an empty egress list. Why might traffic continue? |
| KM wiz | There are thousands of critical findings. What gets fixed first? | The high-priority issue disappeared from Wiz overnight. Can you close it? |
| KM ir | You join a major incident already in progress. How do you earn trust immediately? | Engineering wants another hour to verify an unusual export. What would make you act sooner? |
| KM detection | What would a strong detection-engineering programme look like? | You have 99% accuracy. Why is the SOC still overwhelmed? |
| KM strategy | How would you organise security operations across brands and countries? | The board wants one security score. What do you show? |

<a id="set-dr"></a>

## Eighteen three-stage panel cases

Ask the opening, wait, then use the technical and pressure follow-ups in order. In a production exercise select one scenario and reveal the next fact only when the candidate is ready.

| Source key | Prompt | Follow-ups or variants |
| --- | --- | --- |
| DR edr-1 | You inherit CrowdStrike in some brands and SentinelOne in others. The CTO wants one platform. How would you decide, and what would you personally test? | Walk me through the console evidence you would expect an analyst to assemble from a suspicious process alert. Where could the product give you false confidence? <br> Both products detect all the test cases. One is 25% cheaper, but containment repeatedly fails on a critical Linux workload. What is your recommendation? |
| DR edr-2 | At 11:00, EDR alerts on an unusual process chain on a production payments server. A systems administrator is logged in, and isolating the host could interrupt transactions. Talk me through your next ten minutes. | You clicked isolate. The console says “pending”; the sensor last checked in twelve minutes ago. What do you tell the incident commander, and what do you do next? <br> The infrastructure team confirms host isolation. Cloud audit logs show the same user’s role session still accessing sensitive storage. Is the incident contained? |
| DR siem-1 | You have multiple brands, many AWS accounts, inconsistent logging and a fixed budget. What would you centralise in the SIEM first, and how would you decide what stays elsewhere? | The finance team proposes moving 80% of logs to a data lake. What would you require before approving the saving? <br> You must cut spending by 30% this quarter. What do you cut, and how do you explain the risk? |
| DR siem-2 | A privileged-access detection has been silent for two weeks. Its connector is green and the rule is enabled. How would you determine whether this is good news or a detection failure? | A rule runs at 09:05 and 09:10 and checks the preceding five minutes by event time. An event from 09:02 arrives at 09:10. Explain the miss and how you would repair it. <br> The repaired rule now fires in a test. Can you close the issue? What else needs to happen? |
| DR waf-1 | A team says, “We have a WAF in front of the platform, so application attacks are covered.” How would you evaluate that statement? | An AWS web ACL has an Allow rule at priority 10 for a partner IP range and a managed rule group at priority 20. A request matches both. What happens, and what would you inspect next? <br> The vendor shows a 99% block rate in its test. What would you need to recommend it for our environment? |
| DR waf-2 | Minutes after a managed-rule update, checkout failures rise. Security also sees increased suspicious traffic. What do you do, and how do you avoid turning a security incident into a business outage? | A rate rule uses client IP as its aggregation key. Many legitimate mobile customers share carrier egress addresses. The product manager wants the threshold doubled immediately. How do you respond? <br> The exception restores checkout. The business asks to make it permanent because the rule is noisy. What is your decision? |
| DR aws-1 | A senior engineer reports an unexpected MFA prompt. Shortly afterwards, a privileged AWS role performs unusual reads against customer storage. You are leading the response. What do you do first? | The IdP user is disabled, but the ordinary IAM role session continues to work. Explain why. What does revoking older role sessions achieve, and what does it not achieve? <br> The role is also used by a critical reporting job, and nobody can confidently distinguish its session from the suspect one yet. Do you still restrict it? |
| DR aws-2 | The CTO asks whether a customer-data bucket was accessed during an incident. The team searched CloudTrail Event History and found nothing suspicious. How would you investigate, and what can you conclude? | Would an organisation-wide SCP solve this by granting only the approved storage access? Explain the relevant policy boundaries. <br> You discover that only 40 of 70 in-scope accounts record the required data events. The dashboard still shows “CloudTrail enabled” everywhere. What do you report and fix first? |
| DR eks-1 | An engineering manager says, “It is managed Kubernetes, so AWS handles most of the security.” How do you review the actual security responsibilities and identify the first gaps? | We run some workloads on EKS Fargate. Could we just deploy our usual privileged DaemonSet and EKS Pod Identity agent everywhere? <br> A hardening rollout breaks a legitimate deployment. The platform team wants to disable the admission policy cluster-wide for a month. What do you propose? |
| DR eks-2 | A runtime alert reports an unexpected shell in a production container. The pod belongs to a deployment serving live customers and can assume a data-access role. What do you inspect and contain? | A deny-all NetworkPolicy was accepted by the API, but traffic continues. Another policy selects the same pod and allows egress. What does this tell you? <br> The team offers to cordon the node and delete the pod. The replacement will use the same image and service account. Would you sign off on recovery? |
| DR wiz-1 | Suppose a company uses Wiz and wants to retire other cloud-security tools. How would you assess overlap and gaps? | Wiz highlights an exposed workload with broad permissions and sensitive-data access. The platform owner says the network path is blocked. How do you settle the disagreement? <br> We acquire a brand next week. Its public endpoints and cloud accounts are poorly inventoried, and your existing finding backlog is already large. How do you bring its attack surface under management? |
| DR wiz-2 | A critical finding concerns an isolated test workload with no sensitive data. A lower-rated, known-exploited issue affects an internet-facing workload whose identity can read customer data. You can fix one today. Which, and what evidence could reverse your choice? | The engineer patches the internet-facing workload and closes the ticket. A new scan no longer reports that CVE, but the workload still has unnecessary access to the customer bucket. Is the risk resolved? <br> A critical patch cannot be deployed before a major event in 48 hours. What would make you accept a temporary exception? |
| DR ir-1 | Tell me about a significant security incident you personally helped handle. What was your role, what technical decision did you make, and how do you know the response worked? | What was the hardest call you made before you had all the evidence? What credible alternative did you reject? <br> What would the incident commander or platform lead say you personally contributed? What would you do differently today? |
| DR ir-2 | You join an incident call with possible data theft, three teams changing controls, and no agreed timeline. The CEO wants an update in fifteen minutes. What do you do? | The team wants to terminate the affected instance. A disk snapshot has completed, so they say forensics is covered. What is missing from that statement? <br> The CEO asks, “Can I say no customer data left the company?” There are suspicious object reads, but destination and volume are unresolved. Give your answer. |
| DR detection-1 | Design a detection for suspicious privileged cloud activity. Give me enough detail that a detection engineer could implement and test it, without writing a query on the call. | In a synthetic exercise, 18 malicious cases alerted, two were missed and 42 benign cases alerted. What are precision and recall? What would you improve first? <br> After tuning, alerts drop by 80% and analysts love it. The board asks whether security improved. What evidence do you present? |
| DR detection-2 | A threat-intelligence provider sends a high-priority report about a campaign affecting your industry. What happens next in a mature security team? | Three feeds flag the same IP. It is a shared hosting address used by a legitimate supplier. What would you do with that indicator? <br> Your hunt returns no matches. Is that intelligence irrelevant, or are we safe? |
| DR strategy-1 | Each brand has its own engineering team and priorities. You need consistent detection and incident response without becoming a central bottleneck. How do you organise it? | An MDR provider says it offers 24/7 response. What would you verify before trusting that statement? <br> During a suspected incident, a brand’s general manager refuses isolation because it could affect revenue. How do you handle it? |
| DR strategy-2 | You join next month. What would you deliver in the first ninety days, and how would you know you had improved security rather than just bought more tools? | The EDR console reports 98% coverage: 9,800 healthy agents out of 10,000 registered devices. The asset inventory lists 12,000 in-scope devices. What do you report? <br> The board offers budget for an AI security analyst instead of two hires. What would you require before recommending that trade? |

<a id="set-cb"></a>

## Security casebook and blind rehearsal

Keys refer to the originating casebook page. The companion column retains the case-page wording when the timed rehearsal used a different opening.

| Source key | Prompt | Follow-ups or variants |
| --- | --- | --- |
| CB 1 | Give the panel a reason to hire you, using one technical achievement and one leadership example. | — |
| CB 3 | Our approved exercise reached a synthetic customer record and the SOC never paged us. What do you need from me first? | In an approved exercise, my team reached a synthetic customer record. The SOC never called us. Where would you start? |
| CB 4 | A privileged role may be reading player files. Its owner says it is an export. How do you establish scope and stop harm without taking payouts down? | A production role appears to be reading identity documents. The service owner thinks it is an approved export. Disabling the role could interrupt payouts. You have fifteen minutes. |
| CB 5 | The suspicious pod was replaced before the analyst arrived. Which evidence survives, and which access would you restrict? | Wiz flags a production workload with access to sensitive data. The pod has been rescheduled. What could you establish now, and what could you still contain? |
| CB 6 | The WAF is green and withdrawals are fraudulent. What do you change before kickoff? What would make you reverse the change? | The login page is healthy and the edge dashboard is green. Fraud reports an increase in payout-destination changes followed by withdrawals. Operations wants to keep the match live. |
| CB 7 | Would you renew the EDR contract? The incumbent reports 98% coverage and its challenger offers to consolidate the SIEM. | The incumbent reports 98% coverage. Another vendor promises better detection and lower cost if we move our endpoint data into its platform. Would you switch? |
| CB 8 | A Medium finding on payments competes with a Critical on a test image. Which gets the engineer, and what new fact changes your answer? | A Medium finding sits on a live payment-support service. A Critical sits on an isolated test image. Which one gets engineering time today? |
| CB 9 | Tell me about an intelligence capability you built. What decision changed, and how would you judge an unsuccessful hunt? | We already buy feeds. How would you tell me that building a shared threat-intelligence capability will change decisions across our brands? |
| CB 10 | Two markets dispute who can contain a shared incident overnight. How do you get agreement? What if one still refuses? | Intelligence, detection engineering and incident response all hit their targets. The countries still complain that handoffs fail. What do you change as director? |
| CB 11 | Tell me about an underperforming manager. What did you change yourself, and what evidence made you act again? | An experienced manager’s team keeps missing commitments. They say they are drowning in reactive work. What did you actually do the last time that happened? |
| CB 12 | You can fund telemetry or another tool. Make the case to me as a board member. Which uncertainty matters most? | You have budget for one initiative. The SOC wants another platform, Engineering wants reliable data, and the CISO needs a recommendation for the board. |
| CB 13 | You inherit a capable security team. What can you show the CISO and the engineers by the end of your first quarter? | — |
| CB 15 | Ask two questions you genuinely want the interviewer to answer. Follow their first answer before changing subjects. | — |
| CB 16 | A queue has paused, completed data reads are visible and the destination is unclear. What can you tell leadership about data loss? | The dashboard is quiet. What evidence would justify closing the incident? |

<a id="set-in"></a>

## Six-stage incident exercise

Reveal one row at a time. The timeline develops from triage to verified containment, evidence preservation, recovery and an executive update.

| Source key | Prompt |
| --- | --- |
| IN 1 | A runtime alert flags an unexpected shell and a shared role is reading customer objects unusually. A scheduled export is possible and the service is live. What are your first decisions and parallel workstreams? |
| IN 2 | No approved export matches. Reads continue under a shared role after the user is disabled. What remains to contain, and how do you protect the legitimate job? |
| IN 3 | A network policy was accepted, but a second policy still permits egress and the controller would recreate the workload. Which restrictions do you verify next? |
| IN 4 | Reads have stopped, the snapshot is pending and a healthy replacement uses the same image and role. What conditions justify retiring the old workload and declaring recovery? |
| IN 5 | A delayed event exposed a blind spot in one analytic. A repaired rule fires in a test. Which historical investigation and engineering work remain? |
| IN 6 | The service is stable and suspicious reads have stopped. Some reads are confirmed but total volume and destination are unknown. Brief leadership and set the criteria for moving to follow-up work. |
