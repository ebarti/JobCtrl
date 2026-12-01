# Rehearsal lists from the full interview briefs

These are three authored preparation briefs. The recruiter and technical-peer briefs each contain questions in both directions. Each direction has its own set so a candidate can practice it in order. The technical guide contains a ten-question spoken rehearsal alongside its [35-question workbook](technical-security.md#set-tg).

[Question inventory and preparation methods](README.md)

<a id="set-ri"></a>

## Recruiter brief — candidate practice

Start with a 75-second introduction. Rehearse the nine likely questions in order, then use the three story prompts to check what your examples can support. The logistics prompt prepares your own constraints. The probes include the questions the brief used to assess the fit of each answer.

| Source key | Prompt | Follow-ups or variants |
| --- | --- | --- |
| RI 1 | Why this role and this company? | — |
| RI 2 | Tell me about your management experience. | Which managers reported directly to you, at what level, and who led the wider organization? |
| RI 3 | How would you describe your leadership style? | — |
| RI 4 | Why did you leave your previous employer? | How would you explain a shorter transition in your work history? |
| RI 5 | You moved into leadership quickly. How does your experience meet the role’s tenure requirement? | — |
| RI 6 | What experience do you have with governance and compliance? | — |
| RI 7 | How do you balance security with business priorities? | Describe a difficult investment or risk decision you made. |
| RI 8 | What have you done with AI? | — |
| RI 9 | What would your first few months look like? | — |
| RI S1 | Walk me through a change you made to a team’s operating model. | What did you change first, and why? <br> How did you involve the existing managers? <br> What resistance or trade-off did you encounter? <br> How did you define throughput and compare the periods? |
| RI S2 | Give an example of improving IT service quality or economics. | What changed in how the service operated? |
| RI S3 | Describe a foundational security improvement you chose to prioritize. | Which other work or resources did that choice displace? <br> Over what period could you observe the result? |
| RI Logistics | What working arrangements and compensation fit your needs, and when could you start? | — |

<a id="set-ra"></a>

## Recruiter brief — questions to ask

Choose the two questions whose answers will affect your decision. The first six follow the brief’s shortlist. Location and pay come from its logistics section. Use the final question to give the recruiter an opportunity to surface doubts before the call ends.

| Source key | Prompt | Follow-ups or variants |
| --- | --- | --- |
| RA 1 | What changed in the business to make this hire important now, and what does the hiring manager most need this person to improve? | — |
| RA 2 | Twelve months after the person joins, what would make the CTO say this was an excellent hire? | Which two or three outcomes would matter most? |
| RA 3 | How is the organization structured today, and which decisions will this director own? | Where do management responsibility, budget authority and major risk decisions sit? |
| RA 4 | How has leadership’s view of security changed as AI affects the business and the threat landscape? | What would you expect this director to drive over the next year? |
| RA 5 | Where do you want to build capability internally and where do you prefer strategic vendors? | Would this director have a mandate to revisit those choices and the dependencies they create? |
| RA 6 | What will the hiring manager most want to validate in the next conversation? | — |
| RA Location | Can this role be based in my preferred location, and what office attendance and travel do you expect? | Are the office days fixed? |
| RA Pay | Could you share the approved compensation range, including base salary, variable pay and equity? | — |
| RA Close | Before we finish, is there anything in my background you think the hiring manager would need clarified to feel confident moving forward? | — |

<a id="set-tw"></a>

## Ten-question technical rehearsal

Work through the ten questions in their spoken order. Give a 60–90 second first answer, then take its hard follow-up. Identify the mechanism, the evidence you would inspect, the decision and its trade-off, how to verify the result, and who owns the next action.

| Source key | Prompt | Follow-ups or variants |
| --- | --- | --- |
| TW 1 | How would you select an EDR for our environment? | The cheapest product detects the same test scenarios. Why pay more? |
| TW 2 | A SIEM rule has stopped alerting. How do you investigate? | The connector is green and the log volume is unchanged. |
| TW 3 | A WAF change is blocking legitimate customers. What do you do? | Would you disable the whole WAF to restore revenue? |
| TW 4 | A privileged AWS identity may be compromised. What are your priorities? | Revoking the shared role could stop production. |
| TW 5 | A production Kubernetes node looks compromised during a peak event. Do you isolate it? | Why not just delete the pod? |
| TW 6 | We already have Wiz. What would you add or change? | Can Wiz replace our EDR or SIEM? |
| TW 7 | How would you prove that our detection programme is effective? | We cut alert volume by 80%. Is that success? |
| TW 8 | How do you turn threat intelligence into operational value? | Three trusted feeds agree. Is that high confidence? |
| TW 9 | There are thousands of critical vulnerabilities. What gets fixed first? | Would you fix a medium finding before a critical one? |
| TW 10 | How would you run security operations across multiple brands and countries? | What would you automate first? |

<a id="set-dp"></a>

## Technical-peer brief — director practice

Take the eight panel questions in the order they were written. Prepare one real incident and a first-quarter answer from the two later sections. The duplicate-payment exercise is hypothetical. In a real incident story, distinguish what you suspected, what changed your assessment, your own decision and how the team verified recovery.

| Source key | Prompt | Follow-ups or variants |
| --- | --- | --- |
| DP 1 | Our testing team reaches a critical system during an authorized exercise and your SOC does not notice. What happens? | — |
| DP 2 | A production AWS role was used without authorization. What do you do? | What evidence would you inspect? |
| DP 3 | A production container is making suspicious outbound connections. Walk me through your response. | — |
| DP 4 | There are thousands of critical findings. A medium-rated issue can lead to account takeover. What takes priority? | — |
| DP 5 | How would you evaluate our EDR, SIEM, WAF and cloud-security stack? | Which capabilities would you retain independently of a vendor? |
| DP 6 | How do you make detection engineering and threat intelligence useful? | — |
| DP 7 | There is an incident before a major customer event. Would you disrupt production? | Duplicate payouts are confirmed, the security dashboards are quiet and the event starts in 45 minutes. What do you advise the business to do, and what evidence would justify restoration? |
| DP 8 | How has AI changed your security strategy, and where would you use agents? | — |
| DP Incident | Tell me about a real incident where you personally made a consequential decision. | What triggered the investigation and what did you initially suspect? <br> What evidence changed your assessment? <br> Which alternative did you reject, and why? <br> What did the team do, and which decision was yours? <br> How did you verify containment? <br> What did you get wrong or change, and what improvement lasted? |
| DP Quarter | What would you do in your first 90 days as security operations director? | — |

<a id="set-da"></a>

## Technical-peer brief — questions to ask

Start with the working relationship and choose another question in response to what the peer says. Ground a question about AI in an actual change the team has seen. Save the closing question for a point where there is still time to give the example the peer requests.

| Source key | Prompt | Follow-ups or variants |
| --- | --- | --- |
| DA 1 | Six months after I join, what would you want your team to be able to rely on from Security Operations that is difficult today? | — |
| DA 2 | Where have you actually seen AI change your testing or threat assumptions, and what does Security Operations need to change next? | Where is human approval now too slow, and where would automated response introduce too much risk? |
| DA 3 | Where have you established that a material weakness exists and still have limited confidence in prevention, detection or containment? | — |
| DA 4 | How do you decide when repeated findings justify a platform-level change, and who makes that investment decision? | — |
| DA 5 | As the security platform consolidates, which capabilities do you want to own independently so detection and response remain testable and adaptable? | — |
| DA 6 | How should your team and the security operations director share responsibility for prioritization, emergency mitigation and validation? | — |
| DA Close | Before we finish, where would a more concrete example of my technical depth or experience help you assess my fit? | — |
