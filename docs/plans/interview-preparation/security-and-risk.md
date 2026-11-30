# Security leadership, risk and evidence

Use these selections for a security or mixed IT/security remit. A technology appearing in a practice case supplies a scenario assumption. Employer facts require their own source.

[Preparation playbook and product map](README.md)

| Question set | Entries | Attached probes or variants |
| --- | ---: | ---: |
| [Risk and leadership workbook, Q1–36](#set-rk) | 36 | 0 |
| [Security and governance workbook, Q1–48](#set-sq) | 48 | 5 |
| [Director-level SecOps decision list](#set-sd) | 12 | 0 |
| [Security leadership question and follow-up pairs](#set-sl) | 14 | 14 |
| [Short security-leadership review](#set-sh) | 6 | 7 |
| [Questions about the evidence behind a résumé claim](#set-cv) | 20 | 20 |
| [Security questions developed in conversation](#set-sf) | 19 | 13 |

<a id="set-rk"></a>

## Risk and leadership workbook, Q1–36

Q1–28 form the initial workbook. Q29–36 add cyber-risk governance, continuity, AI governance, quantitative assessment and risk appetite. Use the API-retry item as a follow-up for relevant responsibilities.

| Source key | Prompt |
| --- | --- |
| RK 1 | How do you prioritize when everything is important? |
| RK 2 | Tell me about a time you distinguished a consequential security risk from a finding that looked serious but mattered less. |
| RK 3 | How do you quantify cyber risk when data and time are limited? |
| RK 4 | Tell me about a time you recommended accepting or deferring a security risk. |
| RK 5 | How would you decide whether to approve a new generative-AI use case? |
| RK 6 | How do you handle a useful AI or analytics proposal that creates privacy concerns? |
| RK 7 | Tell me about a security system you personally architected or built, and the most important trade-off you made. |
| RK 8 | An attacker may have used a privileged identity. How would you determine scope and contain access? |
| RK 9 | An authorization service uses local policy caches. Why choose that design, and how should it handle stale permissions and revocation? |
| RK 10 | How do you establish that a security control is effective? |
| RK 11 | How would you improve detection quality without simply generating more alerts? |
| RK 12 | An automated response calls an external API, times out and retries. How do you prevent unsafe duplicate actions? |
| RK 13 | How would you secure an AI agent that can read internal documents and make changes in business systems? |
| RK 14 | Tell me about a serious incident where you had to make a decision before you had complete information. |
| RK 15 | How would you describe your leadership approach? |
| RK 16 | Tell me about a manager who was underperforming. How did you diagnose it, support them and decide what to do? |
| RK 17 | Tell me about someone you helped develop into a stronger manager or technical leader. |
| RK 18 | How would you handle a technically strong engineer whose behavior is damaging the team? |
| RK 19 | How do you give managers autonomy while maintaining accountability? |
| RK 20 | How do you know you are succeeding as a manager of managers? |
| RK 21 | Tell me about a significant disagreement with another leader. How did you handle it? |
| RK 22 | Tell me about a substantial organizational change you led when many people did not want it. |
| RK 23 | Tell me about a time you explained a technical or security concern to non-technical leaders and changed a decision. |
| RK 24 | How do you prevent security from becoming a bottleneck while maintaining meaningful standards? |
| RK 25 | Tell me about a leadership or technical decision you got wrong. What did you do when you realized it? |
| RK 26 | If you had to reduce the budget, how would you decide what to preserve and what to cut? |
| RK 27 | What would you focus on in your first 90 days in this role? |
| RK 28 | Tell me about a time you needed another team to act when you had no direct authority over them. |
| RK 29 | How would you establish a cyber risk management program with clear authority and effective oversight? |
| RK 30 | How would you make a risk register a reliable basis for business decisions? |
| RK 31 | What would you do if the approved security budget could not achieve the agreed risk tolerance? |
| RK 32 | How do you distinguish risk escalation from disclosure, and make both processes effective? |
| RK 33 | How would you coordinate cybersecurity, business continuity, disaster recovery and crisis management? |
| RK 34 | How would you govern an AI system’s risks and quality as it changes after deployment? |
| RK 35 | How would you turn a risk register into a rapid quantitative assessment and use it to compare controls? |
| RK 36 | How would you establish risk appetite in a way that is justified and useful for decisions? |

<a id="set-sq"></a>

## Security and governance workbook, Q1–48

Covers operating a program, risk ownership, executive communication, assurance, identity, incident decisions and cross-team accountability. The companion column contains alternative phrasings when the source supplied them.

| Source key | Prompt | Follow-ups or variants |
| --- | --- | --- |
| SQ 1 | Tell me about a time you turned fragmented security work into a company-wide program. What changed for engineering teams? | Tell me about a time you established security practices across engineering. |
| SQ 2 | Tell me about a time you had to recommend accepting or deferring a security risk. How was the decision made? | Tell me about a time you brought executives into a security-risk decision. |
| SQ 3 | Tell me about a security incident that changed your priorities. What did you personally decide afterward? | Tell me about an incident that changed your priorities. |
| SQ 4 | Tell me about a time a security requirement conflicted with product delivery. How did you resolve it? | — |
| SQ 5 | Tell me about a security capability you built or materially redesigned. Explain the architecture and its failure modes. | Tell me about a security system you designed. |
| SQ 6 | Tell me about a time you improved a security team’s effectiveness. How did you know it improved? | — |
| SQ 7 | Tell me about a time you had to establish accountability for remediation outside your own reporting line. | — |
| SQ 8 | How do you decide which risks need your intervention and which decisions should remain with the team? | — |
| SQ 9 | How did you decide which findings blocked a release? | — |
| SQ 10 | How did you handle false positives and disagreements over severity? | — |
| SQ 11 | Who owned remediation, and how did you handle an overdue item? | — |
| SQ 12 | What happened when an engineering team said it lacked capacity? | — |
| SQ 13 | How did you measure adoption and whether controls actually worked? | — |
| SQ 14 | How would you handle an executive accepting a risk you advised against? | — |
| SQ 15 | What would make you revisit a previously accepted risk? | — |
| SQ 16 | How do you distinguish compliance evidence from actual risk reduction? | — |
| SQ 17 | Tell me about a concrete decision you made with Legal or privacy stakeholders. | — |
| SQ 18 | Why build rather than buy, and what alternatives did you evaluate? | — |
| SQ 19 | How did alerts enter the system and become actionable context? | — |
| SQ 20 | What happened on duplicate events, retries, partial failures, or upstream outages? | — |
| SQ 21 | Which actions were automatic, and which required a human decision? | — |
| SQ 22 | How did you measure the reduction in triage time and check for missed detections? | — |
| SQ 23 | How would you prioritize a vulnerability backlog? | — |
| SQ 24 | How would you improve identity and privileged access? | — |
| SQ 25 | How do you know a detection program works? | — |
| SQ 26 | What did your DLP program actually achieve? | — |
| SQ 27 | How would you set the security roadmap? | — |
| SQ 28 | How would you assess AI-enabled automation? | — |
| SQ 29 | What do you personally own during an incident? | — |
| SQ 30 | How do you make executive security-risk decisions? | How do you make those decisions? |
| SQ 31 | What compliance work have you personally owned, and how deep is your PCI experience? | — |
| SQ 32 | How would you make GRC and SecOps work effectively together? | — |
| SQ 33 | How would you judge whether your GRC manager is effective? | — |
| SQ 34 | How would you lead an ISO 27001 program or prepare an organization for certification? | — |
| SQ 35 | What is the Statement of Applicability, and what would you look for in it? | — |
| SQ 36 | How would you prove that a control is operating effectively, rather than just documented? | — |
| SQ 37 | What is the difference between PCI SAQ A and SAQ A-EP? | — |
| SQ 38 | If payments are outsourced, what PCI responsibilities remain with us? | — |
| SQ 39 | How would you work with the DPO and Legal on privacy by design? | — |
| SQ 40 | What would you do if an incident might be a GDPR personal-data breach? | — |
| SQ 41 | What would NIS2 mean for an online marketplace, and how would you operationalize it? | — |
| SQ 42 | What would you do if an auditor raised a finding you disagreed with? | — |
| SQ 43 | How would you assess a critical supplier? Is an ISO certificate or SOC report enough? | — |
| SQ 44 | How would you allocate capacity between an urgent SecOps need and a compliance deadline? | — |
| SQ 45 | How would you handle a GRC manager who repeatedly misses commitments or produces weak work? | — |
| SQ 46 | How would you handle a strong SecOps engineer disagreeing with your direction? | — |
| SQ 47 | A privileged cloud identity is compromised and customer-data access is suspected. How would you lead the response? | — |
| SQ 48 | What would you report to executives, and how would you know the security organization was succeeding? | — |

<a id="set-sd"></a>

## Director-level SecOps decision list

The spoken preparation requested decision questions at the level of a director. A good answer names what loses capacity, what changes the call and who owns it.

| Source key | Prompt |
| --- | --- |
| SD 1 | How do you prioritise work when incident response, detection gaps and long-term engineering all compete for the same people? What comes off the roadmap first? |
| SD 2 | Your SIEM has hit its daily ingestion limit, and you cannot buy more capacity this quarter. How do you decide which events to monitor in real time, which to send directly to an archive, and which you can afford to drop? |
| SD 3 | When functions share a budget, what difficult trade-off have you defended to an executive, and what did you defer? |
| SD 4 | One market reports almost no security incidents. How would you establish whether its controls are effective or its visibility is poor? |
| SD 5 | Your team discovers twice as many incidents this quarter. What evidence would let you tell the board whether the organization is getting safer? |
| SD 6 | Which containment decisions should a local incident commander be able to make at 2 a.m. without calling you, and where would you draw the limit? |
| SD 7 | Fraud wants to suspend withdrawals for a group of players. Payments warns that legitimate customers will be affected. What evidence would you use to recommend a course of action, and who owns the decision? |
| SD 8 | What evidence would move a cloud exposure from the remediation backlog into an active incident? |
| SD 9 | A SOC manager asks for three more analysts because the queue keeps growing. How would you decide whether to hire, improve the detections, or change how the work is organised? |
| SD 10 | What is hard about providing around-the-clock response across subsidiaries, and how would you establish that it works? |
| SD 11 | When automating alert triage, which decisions would you leave with analysts? What would make you redraw the boundary? |
| SD 12 | As your counterpart in Offensive Security, what should I be able to count on you for when we disagree about the urgency of a finding? What would you need from me? |

<a id="set-sl"></a>

## Security leadership question and follow-up pairs

Prompts have been generalized where the source addressed an individual candidate. A hypothetical business event provides the setting for a decision.

| Source key | Prompt | Follow-ups or variants |
| --- | --- | --- |
| SL 1 | In a previous leadership role, which security decisions were actually yours? | What did your managers have the authority to do without you? |
| SL 2 | You inherit a capable SOC. What will the CISO be able to see by day 90? | What would make you change that plan in week two? |
| SL 3 | How would managers who have worked for you describe your leadership style? | Your most experienced manager chooses a different technical approach from the one you prefer. Who wins? |
| SL 4 | How would you make teams with different IT and security responsibilities effective together? | All three managers say they did their part. The player still lost money. What do you review with them? |
| SL 5 | One engineer is available. Fix missing payout audit records or tune the SOC’s noisiest rule? | The noisy rule is already delaying credible high-severity alerts. Do you still make the same call? |
| SL 6 | The board asks, “Are we safer this quarter?” Alerts fell 40%. What do you say? | You tested four of six critical services and all four passed. Would you report full coverage? |
| SL 7 | Fraud confirms unauthorised withdrawals in one market. Who makes the containment call? | The country GM wants the hold lifted before an event. What do you tell them? |
| SL 8 | An internal review shows a control failure in two markets. Engineering fixed one. Would you close the group finding? | Engineering says the second market runs the same code. Why spend more time? |
| SL 9 | An experienced manager is missing commitments. How do you decide what is yours to fix? | Would increasing ticket volume show that the manager’s team is recovering? |
| SL 10 | How do you recognise a senior detection engineer who can make the whole team better? | What if the strongest technical candidate writes brilliant rules and nobody can maintain them? |
| SL 11 | Product wants to launch with a known security gap. Who gets to say yes? | If the same director oversees IT and Security, how does an executive learn about a weakness introduced by that director’s team? |
| SL 12 | Tell me about a decision another executive owned that you persuaded them to make. | How much of the end-to-end improvement can you attribute to the single change you advocated? |
| SL 13 | The CISO wants overnight coverage with a flat budget. Which capabilities would you retain internally? | The provider guarantees a five-minute acknowledgement. What else would earn your signature? |
| SL 14 | Give me a time when your team discovered an important dependency too late. What was your part? | If I asked the engineer who restored service what you personally contributed, what would they say? |

<a id="set-sh"></a>

## Short security-leadership review

Six prompts for a time-boxed review. Each challenge changes the perspective or the evidence available.

| Source key | Prompt | Follow-ups or variants |
| --- | --- | --- |
| SH 1 | What should the rest of the business be able to count on your team for? | When would you ask me to slow a launch down? <br> Where have you already put that into practice? |
| SH 2 | What would tell you, after a week with a SecOps team, that it was good? | An analyst acted within policy, disrupted a service, and told you immediately. What happens tomorrow? |
| SH 3 | Which measures would actually change how you run the organisation? | Give me a progress update I can make a decision on. |
| SH 4 | What can I expect from you when we disagree about a risk? | I think your team is spending the quarter on the wrong thing. What would change your plan? |
| SH 5 | What proof would you want before backing a security investment? | Eight of ten labelled positive tests fired. Can I tell the CISO we catch 80% of attacks? |
| SH 6 | How do you lead when the exposure is clear and the damage is uncertain? | You removed write access. Can I tell the business the service is clean? |

<a id="set-cv"></a>

## Questions about the evidence behind a résumé claim

Each row rephrases a private claim check as a reusable question. In a real prep, choose the card only if the candidate selected relevant accepted evidence, or explicitly mark it as a hypothetical drill.

| Source key | Prompt | Follow-ups or variants |
| --- | --- | --- |
| CV 1 | What did the title on your résumé mean in practice? | Which people reported directly to you, and which budget did you actually control? |
| CV 2 | Which decision demonstrates the responsibility claimed by your title? | What effect can you substantiate and what remains unmeasured? |
| CV 3 | In an organizational redesign, what did you personally change? | How did a manager’s team experience the change? |
| CV 4 | How did you rule out changes in team composition as an explanation for better engagement or productivity? | Would the claim survive a change in how teams size their work? |
| CV 5 | Were the savings realized, forecast or avoided costs? What was the denominator? | Can you establish where the released budget went? |
| CV 6 | What proportion of requests actually finished without human intervention? | Would you apply the same target to requests involving privileged access? |
| CV 7 | What did respondents actually rate in the survey you cite? | Which other survey or population might a listener confuse it with? |
| CV 8 | In an incident, where did your role differ from the technical lead’s? | What were you accountable for before the incident? |
| CV 9 | What assurance about payments did the assessment actually support? | Would its scope justify a claim about incident response across the business? |
| CV 10 | Why move from a broad remit into a more focused role? | How would you explain the transition between roles? |
| CV 11 | How did the intelligence service change a decision or outcome? | Could it have rediscovered cases already under investigation? |
| CV 12 | What could users of the response service count on after hours? | Does meeting response targets establish that incidents were contained in time? |
| CV 13 | Why is a cost-efficiency result relevant to this role, and what portion was yours? | Can you substantiate any accompanying security benefit? |
| CV 14 | What did you personally build and which step became faster? | Did the change help difficult work as well as easy cases? |
| CV 15 | How far does a period without severe incidents support your claim? | What control evidence could you obtain before another incident occurs? |
| CV 16 | What was the denominator of the coverage figure you cite? | Could the most sensitive assets sit in the uncovered population? |
| CV 17 | Which measure of security posture improved? | What could make the score rise without reducing the risk to a critical service? |
| CV 18 | Which distributed-authorization trade-off did you personally choose? | What happens to a sensitive access check if a client cannot refresh its policies? |
| CV 19 | What decision authority, if any, did an advisory role give you? | How would you explain overlapping appointments on your timeline? |
| CV 20 | Before having formal authority, how did you make a technical decision stick across teams? | Can you give another example where the participants did not report to you? |

<a id="set-sf"></a>

## Security questions developed in conversation

Discussion variants from technical preparation, risk reading, cloud-security learning and spoken incident practice. Ask the candidate to choose an action and explain what can be established.

| Source key | Prompt | Follow-ups or variants |
| --- | --- | --- |
| SF 1 | Which security controls would you establish as a baseline before commissioning a detailed risk assessment? | How do you decide when the baseline is insufficient? |
| SF 2 | How do you establish that a security control works in practice? | Which evidence tests design, implementation, coverage and ongoing effectiveness? |
| SF 3 | When would a quantitative risk analysis change the decision? | When is it time to stop gathering more information? |
| SF 4 | What distinguishes a good security program? | What should it demonstrate, and to whom should it report? |
| SF 5 | When would you use a software-assurance maturity model, an enterprise risk framework or a SecOps capability assessment? | — |
| SF 6 | What makes a threat-intelligence hub valuable? | Which decision changed and would the evidence survive a change of vendor? |
| SF 7 | What does an EKS operator own and what does the provider operate? | Which Kubernetes security skills still matter for that division of work? |
| SF 8 | What makes a security observability design affordable at scale? | What is lost if you move evidence out of the live analytics tier? |
| SF 9 | An authorized support user opened a customer record. What would show a legitimate business reason for this particular lookup? | There is an open case assigned to someone else. Which evidence connects this user to the work? |
| SF 10 | A user was allowed to read a record without a work-related reason. Which control did you expect to prevent or detect that? | What evidence would justify dismissing the alert? |
| SF 11 | You have five minutes to decide how to contain a suspected data-access incident. What restriction do you authorize, and why? | — |
| SF 12 | An approved exercise exposes a gap. How do you tell whether a fix only catches the exact test? | — |
| SF 13 | What defensive evidence would survive replacement of a compromised pod? | How would you preserve available evidence while limiting further harm? |
| SF 14 | What can an endpoint analyst actually see on a workstation? | What does missing telemetry prevent you from concluding? |
| SF 15 | How would you change a severity rating that systematically understates local exposure? | What changes in scoring, treatment and who owns the correction? |
| SF 16 | How would you communicate an uncertain incident when a major business event is about to begin? | — |
| SF 17 | If a test found a weakness in one team, how would you know the underlying control works across teams? | — |
| SF 18 | How would you evaluate the whole EDR, SIEM, WAF and cloud-security stack? | What would make you replace an incumbent? |
| SF 19 | How would you lead your first 90 days so security engineers can see what changed for them? | — |
