# Technical knowledge checks

The initial technical course used these prompts for diagnostic, module and final exercises. They are retained for content coverage. Choice-dependent stems are adapted as free-response questions so they work here without a hidden answer key.

[Preparation playbook and product map](README.md)

| Question set | Entries | Attached probes or variants |
| --- | ---: | ---: |
| [Diagnostic, module and final questions](#set-kq) | 60 | 0 |

<a id="set-kq"></a>

## Diagnostic, module and final questions

Keys beginning with d- are initial diagnostics. A module name and number identify its practice question. The six final questions revisit the staged incident.

| Source key | Prompt |
| --- | --- |
| KQ d-edr | An EDR says 98% coverage. What is the most important challenge to that claim? |
| KQ d-siem | A scheduled detection runs successfully but unexpectedly returns zero. What is the best next step? |
| KQ d-waf | An AWS WAF Allow rule has higher evaluation priority than the managed protection rules. A request matches it. What happens? |
| KQ d-aws | A suspected compromised user has had their password reset and portal session ended. What remains unresolved? |
| KQ d-eks | A suspicious pod was deleted and its node cordoned. What can you safely conclude? |
| KQ d-wiz | A Wiz graph links an exposed workload, excessive permission and sensitive data. What is the right interpretation? |
| KQ d-ir | You join an ongoing incident as the senior security leader. What makes you useful first? |
| KQ d-detection | Your team reports 100% ATT&CK coverage because every technique has a mapped rule. What should you say? |
| KQ d-strategy | The board needs to decide where to invest. How would you report verified risk reduction, blind spots and the decision you need? |
| KQ edr-1 | A maintenance process launches a shell on a payments workload, then connects to an unfamiliar destination. What is observed, what is inferred, and what additional evidence matters? |
| KQ edr-2 | There are 1,000 in-scope assets in an independent inventory. EDR knows 950; 900 have healthy required telemetry. What is healthy telemetry coverage? |
| KQ edr-3 | A containment request is pending and the agent is offline. The service owner still sees traffic. What is the best response? |
| KQ edr-4 | A vendor wins on detection count but its response workflow fails on a required Linux workload. What should the scorecard do? |
| KQ edr-5 | Which three tests would you include in an endpoint vendor pilot for a mixed fleet? |
| KQ siem-1 | A five-minute event-time rule runs at 10:05 and 10:10. A 10:01 event is ingested at 10:09. Why do both runs miss it? |
| KQ siem-2 | Volume stays level after a source upgrade, but alerts disappear. What field, timestamp or parsing evidence would you examine? |
| KQ siem-3 | A vendor says “one-year retention”. What must you establish for incident readiness? |
| KQ siem-4 | How would you verify the detection path end to end and check whether the failure hid earlier activity? |
| KQ siem-5 | A proposal replaces a SIEM with cheaper object storage. What is missing from the decision? |
| KQ waf-1 | A legitimate request matches priority 10 Allow and priority 20 Block in the same AWS web ACL. What happens? |
| KQ waf-2 | A 20 KB request passes through a WAF on an application load balancer. Which parts were actually inspected and how would you verify that? |
| KQ waf-3 | After a WAF rollout, legitimate mobile checkout failures rise. What is the best initial action? |
| KQ waf-4 | A product requires a precise per-customer request quota. What can a WAF provide and where would you enforce the remaining requirement? |
| KQ waf-5 | The public hostname has a WAF, but its origin also accepts direct public traffic. What is the architectural priority? |
| KQ aws-1 | CloudTrail records a successful DescribeInstances call from an assumed support role. What does that establish about the API call, the human operator and customer-data access? |
| KQ aws-2 | A user’s Identity Center portal session is ended. Existing role credentials still work. What should you do? |
| KQ aws-3 | You search default CloudTrail Event History and find no S3 GetObject entries. What can you conclude? |
| KQ aws-4 | How do trust policies, identity and resource policies, and organization-level restrictions affect the authorization of one specific AWS request? |
| KQ aws-5 | Older sessions have been restricted by a cutoff policy, but the compromised identity can still assume the role. What is unresolved? |
| KQ eks-1 | A workload runs privileged, has a shared AWS role and uses a pinned image in its own namespace. Which independent boundaries would you inspect? |
| KQ eks-2 | Two ordinary NetworkPolicies select a pod for egress. A allows a destination; B has an empty egress list. What follows? |
| KQ eks-3 | A suspicious production pod is active. Name two immediate decisions about preserving evidence and limiting access. |
| KQ eks-4 | A proposed EKS Fargate design requires a privileged DaemonSet security sensor. What should you say? |
| KQ eks-5 | GuardDuty detected Kubernetes API activity, but your account has no EKS audit export. Are the raw audit logs necessarily retrievable there? |
| KQ wiz-1 | An isolated test image has a higher severity score than an exposed production workload with sensitive-data access and a known-exploited issue. Which would you treat first, and what assumption could change that? |
| KQ wiz-2 | An EPSS score is 0.08 and its percentile is 0.97. What does that mean? |
| KQ wiz-3 | A team uses a cloud-security platform. What would you verify before assuming it has runtime visibility? |
| KQ wiz-4 | A critical finding disappears, and the connector’s last successful scan was three days ago. What is the correct disposition? |
| KQ wiz-5 | An owner cannot patch for six months. What would make a temporary exception defensible? |
| KQ ir-1 | Evidence suggests ongoing unauthorised sensitive-data reads. The service owner wants an hour to confirm a scheduled export. What is the strongest plan? |
| KQ ir-2 | An evidence file’s hash still matches the hash recorded at collection. What does that support? |
| KQ ir-3 | Which important evidence is absent from an EBS disk snapshot alone? |
| KQ ir-4 | A recovery node is healthy but uses the same suspect image and shared credentials. What should happen? |
| KQ ir-5 | Data access is confirmed but destination and scope remain unknown. Give an executive update and specify the next decision and update time. |
| KQ detection-1 | In a synthetic exercise, 99 malicious cases alerted, one was missed and 999 benign cases alerted. What is the precision and which denominator does it use? |
| KQ detection-2 | How would you specify a detection so the next engineer can implement it and the responder can act on it? |
| KQ detection-3 | Three intelligence feeds repeat the same unverified report about a shared cloud IP. What should you do? |
| KQ detection-4 | A two-day hunt finds no malicious activity, but the key data source was unavailable for most of the period. What is a defensible conclusion? |
| KQ detection-5 | Formulate an intelligence requirement tied to a business decision. Who needs the answer, and by when? |
| KQ strategy-1 | A follow-the-sun handover has a ticket summary but no acknowledged receiving owner. What is missing? |
| KQ strategy-2 | Of 100 exposures due this month, 60 were verified closed on time, 10 late and 30 remain open overdue. What is on-time performance for the due cohort? |
| KQ strategy-3 | What is the strongest first-90-days commitment before you have a baseline? |
| KQ strategy-4 | An AI case summary is accurate, but an action recommendation names the wrong endpoint. Has the workflow passed evaluation? |
| KQ strategy-5 | A cheaper vendor improves aggregate scores but cannot meet a mandatory response requirement on a critical service. What is the sound recommendation? |
| KQ final-1 | A runtime alert flags an unexpected shell and a shared role is reading customer objects unusually. A scheduled export is possible and the service is live. What are your first decisions and parallel workstreams? |
| KQ final-2 | No approved export matches. Reads continue under a shared role after the user is disabled. What remains to contain, and how do you protect the legitimate job? |
| KQ final-3 | A network policy was accepted, but a second policy still permits egress and the controller would recreate the workload. Which restrictions do you verify next? |
| KQ final-4 | Reads have stopped, the snapshot is pending and a healthy replacement uses the same image and role. What conditions justify retiring the old workload and declaring recovery? |
| KQ final-5 | A delayed event exposed a blind spot in one analytic. A repaired rule fires in a test. Which historical investigation and engineering work remain? |
| KQ final-6 | The service is stable and suspicious reads have stopped. Some reads are confirmed but total volume and destination are unknown. Brief leadership and set the criteria for moving to follow-up work. |
