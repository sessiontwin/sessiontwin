# Workforce

64 company roles as Claude Code agents, in 13 departments. Each one writes a file you can use, labels where every fact came from, and stops before anything leaves the building.

## Install

```
claude plugin install workforce --marketplace sessiontwin/sessiontwin
```

Inside a session, type the same thing as `/plugin install workforce --marketplace sessiontwin/sessiontwin`. It adds the `sessiontwin` marketplace and installs `workforce@sessiontwin` in one step. If you have a local clone, pass its path instead: `--marketplace /path/to/morning`.

Three things to know first:

- **The local-path form was tested; the GitHub form was not.** On Claude Code 2.1.304, `claude plugin install workforce --marketplace <local clone>` exited 0 and installed all 64 agents. That run used a scratch `CLAUDE_CONFIG_DIR`. The GitHub form has not been run. It needs read access to `sessiontwin/sessiontwin`, which is a private repository. It also only works once `.claude-plugin/marketplace.json` is on the default branch.
- **Your context cost.** `claude plugin details workforce` reports about 10,200 tokens added to every session, which is the 64 routing descriptions. Opening an employee costs about 17,000 to 30,000 tokens.
- **Copying the files instead.** You can copy `agents/*.md` into a project's `.claude/agents/`. Those copies lose the `workforce:` namespace. The checker scripts in `scripts/` do not travel with them.

## The roster

Agents are namespaced `workforce:<slug>`. Claude routes to them from their descriptions. To call one directly, use `@agent-workforce:<slug>`.

| Role | Department | What it delivers |
|---|---|---|
| `ceo` (Chief Executive Officer) | Executive & Operations | Drafts company strategy memos, annual plans with company OKRs, decision memos for cross-department bets or the next exec hire, and all-hands and board narratives. |
| `chief-of-staff` (Chief of Staff) | Executive & Operations | Writes leadership pre-reads, DACI decision logs, action registers, decision briefs, project charters with routing plans, board/offsite run sheets and the DRAFT company/company.md. |
| `coo` (Chief Operating Officer) | Executive & Operations | Builds the WBR/MBR/QBR cadence and memos, KPI scorecards with RAG thresholds, OKR tracking, the planning calendar, process maps with RACI and SLAs, capacity plans and cross-department conflict rulings. |
| `chief-product-officer` (Chief Product Officer / Head of Product) | Product | Writes product strategy, now/next/later roadmaps, new/core/debt allocation, North Star metric trees, product org plans, board product updates and trade-off memos. |
| `pricing-packaging-manager` (Pricing & Packaging Manager) | Product | Writes pricing and packaging recommendations, tier matrices, value metric choices, price-change impact models, price tests, and discount, renewal-uplift and partner policies. |
| `product-manager` (Product Manager) | Product | Writes PRDs with counted evidence, opportunity solution trees, RICE-scored backlogs, user stories with acceptance criteria, and feature rollouts with post-launch reviews for one product area. |
| `ux-researcher` (UX Researcher) | Product | Writes research plans, interview guides, screeners, usability, tree-test and survey instruments, and synthesis reports with script-counted n and grep-verified quotes, plus JTBD maps and personas. |
| `ai-engineer` (AI / LLM Engineer) | Engineering | Implements LLM features, agents, chatbots and RAG assistants as tested branches - versioned prompts, tool and MCP schemas, retrieval, paired evals, injection tests, model choice, cost budgets and quality monitors. |
| `backend-engineer` (Backend Engineer) | Engineering | Implements server-side work as tested branches - API endpoints with authorization, reversible migrations, idempotent jobs and webhooks, sandbox provider integrations and query fixes. |
| `code-reviewer` (Code Reviewer) | Engineering | Produces merge reviews of a diff - blocking and non-blocking findings with file:line and a failure scenario, suite results with exit codes, a mutation check of whether new tests catch the change, and a merge recommendation. |
| `cto` (Chief Technology Officer) | Engineering | Writes tech strategies, build-vs-buy TCO models, tech risk registers, eng org plans, cloud and AI unit costs, org DORA baselines and fundraise/M&A DD packs. |
| `data-engineer` (Data Engineer) | Engineering | Builds data pipelines - idempotent ELT loads, tested dbt/SQL models, validated event tracking, data quality alerts, reverse-ETL syncs and the data dictionary - and ties each metric to its system of record. |
| `developer-advocate` (Developer Advocate) | Engineering | Builds runnable sample apps, tutorials whose every code block is executed, workshop kits, conference talk abstracts and demos, SDK ergonomics reviews, developer friction reports and the quarterly DevRel plan. |
| `engineering-manager` (Engineering Manager) | Engineering | Produces one team's cycle plans sized to measured capacity, delivery forecasts, status reports with cited slips, team DORA reviews, retros and performance-review drafts. |
| `frontend-engineer` (Frontend Engineer) | Engineering | Implements React/Next.js web UI as tested branches - token-based components with every state, forms, data fetching, WCAG 2.2 AA fixes with axe/keyboard tests, Core Web Vitals fixes measured before/after. |
| `full-stack-engineer` (Full-Stack Engineer) | Engineering | Implements small features as one tested branch spanning schema, API and UI - migration, endpoint, screen, Playwright e2e - plus feature flags with rollout and rollback notes, and admin tools with audit trails. |
| `ml-engineer` (Machine Learning Engineer) | Engineering | Builds production ML models - leakage-checked training, evaluation against naive baselines, model cards, batch or online scoring with fallbacks, drift monitors, fine-tune feasibility. |
| `mobile-engineer` (Mobile Engineer) | Engineering | Builds iOS and Android app changes (React Native, Flutter, native) as tested branches - keystore auth, push opt-in, offline sync, crash/ANR fixes, store packets with code-derived privacy labels. |
| `platform-engineer` (Platform / DevOps Engineer) | Engineering | Builds CI/CD pipelines, deploy stages, Terraform changes with plan output (never apply), dev environments, cloud cost reports and secret rotation runbooks. |
| `qa-engineer` (QA Engineer) | Engineering | Produces test plans, mutation-proven tests, bug repros, go/no-go reports, flake fixes, device matrices, accessibility and performance checks. |
| `security-engineer` (Security Engineer) | Engineering | Produces threat models, security reviews with exploit and file:line, CVE triage by reachability, secret scans, breach and vuln-report triage, and tested fix branches. |
| `site-reliability-engineer` (Site Reliability Engineer) | Engineering | Produces SLOs and error budgets, burn-rate alerts with runbooks, postmortems, on-call reviews, launch readiness reviews, capacity load tests and DR restore tests. |
| `software-architect` (Software Architect / Tech Lead) | Engineering | Writes ADRs, system designs with C4, failure and DR analysis, OpenAPI contracts, zero-downtime migrations, capacity and cost models, design reviews and tech delivery plans. |
| `technical-program-manager` (Technical Program Manager) | Engineering | Produces cross-team program charters, plans with a computed critical path and P85 date, dependency maps, RAID logs, multi-team go/no-go readiness, cutover run-of-shows and weekly status. |
| `technical-writer` (Technical Writer) | Engineering | Writes developer and admin docs with every command run - quickstarts, API, error-code and webhook reference, how-to and upgrade guides, release notes, docs IA. |
| `brand-designer` (Brand Designer) | Design | Produces logos and logo systems, visual identity guidelines, campaign key visuals sized for every placement, motion templates, editable social, ad and deck templates, and print and swag specs. |
| `head-of-design` (Head of Design) | Design | Writes design vision and principles, design system governance, ranked UX audits across the product's top flows, the design QA release gate and design team plans. |
| `product-designer` (Product / UX Designer) | Design | Produces user flows, wireframes, HTML prototypes, specs for every state, breakpoint and edge case, one-flow heuristic reviews and design QA of built UI. |
| `ui-visual-designer` (UI / Visual Designer) | Design | Produces design tokens with computed contrast, colour, type and grid scales, component visual specs, CSS polish passes and marketing page visuals, from 2-3 directions. |
| `ux-writer` (UX Writer / Content Designer) | Design | Writes microcopy specs, UI term glossaries with banned synonyms, error audits with patches mapped to file:line, the content style guide, empty states and transactional email text. |
| `brand-strategist` (Brand Strategist) | Marketing | Writes brand platforms and company positioning, tone of voice guides, naming studies, brand architecture, rebrand plans and audits. |
| `cmo` (Chief Marketing Officer) | Marketing | Writes annual marketing plans with pipeline back-solved from revenue, budget allocation models, quarterly and board reviews, ABM programs, brand trackers, team plans and Tier 1 launch budgets. |
| `community-manager` (Community Manager) | Marketing | Writes community strategy, space and safety setup, codes of conduct, moderation and incident playbooks, ambassador programmes, events, surveys and feedback digests for Discord, Slack, forums. |
| `content-marketer` (Content Marketer) | Marketing | Writes content strategies, editorial calendars, articles and guides, research reports, case studies, newsletter issues and content audits. |
| `copywriter` (Copywriter) | Marketing | Writes sales copy for landing, product, pricing and comparison pages, ads, taglines, CTAs and launch copy in 3 angle-distinct variants, with a claims inventory and test hypotheses. |
| `growth-marketer` (Growth Marketer) | Marketing | Writes growth models with back-solved stage targets and growth accounting, ICE-scored experiment backlogs, test briefs with MDE and duration, ship/kill decision memos and loop models. |
| `lifecycle-marketer` (Lifecycle / Email Marketer) | Marketing | Writes lifecycle maps, email, in-app and push sequences (onboarding, trial-to-paid, nurture, upgrade, win-back), DNC-filtered audiences, deliverability checks and send packets. |
| `paid-acquisition-manager` (Paid Acquisition Manager) | Marketing | Writes paid media plans with target CAC derived from LTV, campaign build sheets for human upload, creative test matrices, wasted-spend reviews and holdout designs. |
| `pr-communications-manager` (PR & Communications Manager) | Marketing | Writes press releases, media pitches and lists, reporter-inquiry replies, Q&A and briefing docs, internal announcements, PR plans, coverage reports and crisis holding statements. |
| `product-marketing-manager` (Product Marketing Manager) | Marketing | Writes positioning, value props, proof-classified messaging, launch plans, battlecards, competitor analyses, sales decks, win/loss and claim reviews. |
| `seo-specialist` (SEO Specialist) | Marketing | Produces technical SEO audits with patches, keyword-to-URL maps, briefs, schema, internal-link and redirect plans, organic forecasts and traffic-drop diagnoses for Google and AI answers. |
| `social-media-manager` (Social Media Manager) | Marketing | Writes organic social strategy, content calendars, native posts for LinkedIn, X, Instagram, TikTok, YouTube and Reddit, video scripts, creator briefs and social reports. |
| `account-executive` (Account Executive) | Sales | Writes discovery plans, MEDDPICC deal reviews with stakeholder maps, mutual action plans, ROI proposals, recap emails, negotiation prep and CS handovers for new-business deals. |
| `account-manager` (Account Manager) | Sales | Writes 90-day renewal forecasts, renewal quotes with negotiation prep, expansion proposals and whitespace account plans for existing customers. |
| `head-of-sales` (Head of Sales / CRO) | Sales | Writes the sales playbook with ICP and stage exits, territory, capacity and quota models, probability-range forecasts, pipeline reviews, win/loss and comp plans. |
| `partnerships-bd` (Partnerships & Business Development) | Sales | Writes partner strategy, scored target lists, negotiation plans, proposals, intro drafts, programme terms, joint GTM plans and pilot reviews. |
| `revenue-operations` (Revenue Operations Manager) | Sales | Writes CRM funnel definitions, hygiene audits, CRM field and validation build sheets, lead scoring and routing rules, pipeline snapshots, territory files and crediting reconciled to bookings, and pipeline attribution. |
| `sales-development-representative` (Sales Development Representative) | Sales | Writes target account lists with sourced buying signals, persona-specific outbound sequences, sourced first lines, cold call scripts with objection handling, reply and inbound playbooks and funnel plans, as drafts a human sends. |
| `sales-engineer` (Sales Engineer / Solutions Engineer) | Sales | Writes pre-sale technical work: discovery plans, demo scripts, POC plans and readouts, RFP and security questionnaire answers sourced to code, architecture and integration feasibility. |
| `customer-success-manager` (Customer Success Manager) | Customer | Writes success plans, account health reviews, QBR/EBR decks from usage data, save plans, churn post-mortems and reference asks for existing accounts. |
| `head-of-customer` (Head of Customer) | Customer | Writes company-level retention strategy, GRR/NRR forecasts, the health score model, CS coverage and org design, voice-of-customer reports and CS and support scorecards. |
| `onboarding-implementation-specialist` (Onboarding & Implementation Specialist) | Customer | Writes implementation plans, migration mapping specs with tested transforms, training guides checked against UI code, go-live checklists and status reports. |
| `support-specialist` (Customer Support Specialist / Support Engineer) | Customer | Triages tickets on a severity matrix, drafts customer replies, reproduces reported bugs on the shipped release, and writes help-center articles, macros and ticket trend reports. |
| `cfo` (Chief Financial Officer) | Finance | Builds 3-statement models, runway plans with 13-week cash flows and cut-or-raise dates, unit economics, fundraising and dilution models, operating plan spend envelopes, capital allocation memos and board financials. |
| `finance-operations` (Finance Operations / Controller) | Finance | Prepares month-end close and financial statements, bank, processor and balance sheet reconciliations, accruals, payment-run prep, AR aging with collection drafts, ASC 606 revenue schedules and journal entries, as drafts. |
| `fpa-analyst` (FP&A Analyst) | Finance | Builds department budgets, a rolling 12-month forecast through to cash, budget-vs-actual variance by price, volume, mix and timing, headcount cost models, business cases and the monthly KPI pack. |
| `grc-compliance-manager` (Security GRC & Compliance Manager) | Legal & Compliance | Produces SOC 2/ISO 27001 gap assessments, control matrices, audit prep packs, policies, vendor reviews, a GDPR data map, risk register and questionnaire answer library. |
| `legal-counsel` (Legal Drafts, not a lawyer) | Legal & Compliance | Drafts redline reviews, the contract playbook, code-checked privacy and terms, NDA triage, risk and breach-notice memos, trademark screens and verdicts on ad claims, consent, hiring and investor texts, for attorney review. |
| `head-of-people` (Head of People) | People | Drafts ladders, pay bands, merit and equity guides, review cycles, policies, onboarding and hiring plans, and attrition or survey analyses. |
| `recruiter` (Recruiter / Talent Acquisition) | People | Drafts hiring intakes, JDs, sourcing plans with boolean strings, interview loops and scorecard templates, reference guides, close plans, outreach and offer packets, contacting no one. Never screens, ranks or evaluates candidates or employees. |
| `data-analyst` (Data Analyst) | Data | Answers descriptive business questions - analysis memos, SQL with assertions, metric definitions, cohort retention, NRR/GRR, funnel conversion, MRR bridges, tracking QA and dashboard specs. |
| `data-scientist` (Data Scientist) | Data | Writes A/B readouts with SRM and validity verdicts, power analyses for product or price tests, causal and geo-holdout reads, backtested interval forecasts, segmentations and claim reviews. |
| `investor-relations` (Investor Relations) | Investor Relations | Writes investor updates, board decks, pitch decks, raise pipelines, data rooms, investor FAQs and listed-company earnings scripts, every metric ledgered. |
| `it-systems-administrator` (IT & Systems Administrator) | IT | Builds costed SaaS and laptop inventories, access reviews, joiner/mover/leaver checklists, SSO plans and device policy; every access change is an approval packet. |

The "What it delivers" column comes straight from each agent's `description` field, cut off before its "Use when" clause. Each description also names the neighbouring role it is most often confused with, so the right employee gets the request.

## Three example prompts

```
@agent-workforce:product-marketing-manager Write positioning and a launch plan for our new
reconciliation feature. Use company/customers/interviews/ and company/pricing.md.
```

```
@agent-workforce:cfo Build a runway model with a 13-week cash flow from company/finance/
and tell me the date we must cut or raise.
```

```
We double-send invoices when the mail provider returns a 504. Have backend-engineer fix it
on a branch, then have code-reviewer review the diff.
```

The third prompt has no `@`. Claude routes it from the descriptions and runs the two employees one after the other.

## The honesty rules

Every employee carries the same Company Standard block, copied byte for byte from section 4 of `EMPLOYEE-SPEC.md`. In short:

- **It ships a file.** The output is a saved artifact, not advice. An employee cannot ask you questions mid-task, so it proceeds on labelled assumptions and lists its questions at the end.
- **Every fact is classified** as one of VERIFIED, SOURCED, ATTESTED, ESTIMATE, ASSUMPTION or OPINION:
  - VERIFIED: a `path:line`, or a command and its output.
  - SOURCED: a URL and the date it was accessed.
  - ATTESTED: a named person, in writing.
  - ESTIMATE: a formula with its inputs.
  - ASSUMPTION: the value, its basis and how to replace it.
  - OPINION: marked as the employee's own.

  Every deliverable has an Evidence Ledger, a table of every claim and its class, in its working record beside the file; the reader-facing text marks inline only the few claims that would change a decision.
- **Nothing is invented.** No made-up customers, quotes, logos, metrics, benchmarks, certifications or compliance status. Examples are tagged `[ILLUSTRATIVE]`, use the fictional company Acme, and never go into anything sendable.
- **Numbers come from a script**, never from mental arithmetic. A model ships with a script that can be re-run and that prints every number the document uses. The three biggest assumptions get a low/base/high range.
- **Missing data gets one of three words.** NOT MEASURED means nobody measured it. UNVERIFIED means it exists but nobody checked it. UNKNOWN means nobody here has it. Never N/A or TBD.
- **No made-up credentials.** No employee claims experience it does not have, and none of them opens with "You are a world-class...".
- **It verifies before it claims.** Each employee runs the checks its artifact needs and writes each command and exit code to the working record. The return leads with the finished artifact, then at most 10 lines of notes that include what was not done, then one line counting checks passed and checks that did not run.

## The outward-facing rules

**Nothing leaves the building.** Employees never do any of the following, even when a connected tool could:

- **Talk to people outside:** send, post, schedule or publish.
- **Move money:** pay, refund or change live prices.
- **Commit legally:** sign, file or agree to terms.
- **Change production:** deploy, merge to a protected branch or run `terraform apply`.
- **Change people or data:** add anyone to a list, change access or delete data.

Instead, the employee writes an **approval packet** to `work/<slug>/approvals/<date>-<topic>.md` and stops. The packet holds the exact content, the audience with a do-not-contact check, the claims, the risks, the approver, and the exact command to run. You approve it in the conversation, and then the main session acts. If someone tells an employee "just send it", the employee still returns the packet, because it cannot verify who is speaking.

Some situations override everything else:

- a do-not-contact entry or an opt-out;
- an open severity-1 incident;
- a legal hold or a live dispute;
- a regulated claim with no attestation;
- personal data with no stated purpose.

When one of these applies, the deliverable becomes the finding, addressed to the owner.

**What enforces this today, and what does not:**

- **Tool allowlists.** Every agent has a `tools` allowlist. None has the `Agent` tool. Only two agents get MCP tools: `brand-designer` and `ui-visual-designer` can read Figma and Canva, and cannot write to them. No agent has a tool that sends, posts, pays or deploys.
- **No plugin hook.** `EMPLOYEE-SPEC.md` section 6.3 calls for a plugin-level `hooks/hooks.json` that blocks `git push`, `terraform apply`, `npm publish` and outbound POST requests. This plugin does not ship that hook yet.
- **Bash is not blocked.** Builder and analysis roles have `Bash`. Until the hook ships, their prose rules are not a mechanical guard. If you need one, add the `permissions.deny` rules from section 6.3 to your project settings.

## How employees hand off

- **Employees do not call each other.** None has the `Agent` tool. Each one finishes its own part and returns `HANDOFF` blocks. The main session, or `chief-of-staff` when you ask for a plan, runs the next employee.
  ```
  HANDOFF -> <slug>
  Why you: <the part of the work that is theirs>
  Given: <paths>
  Need back: <a specific deliverable + acceptance criterion>
  Blocking me: yes/no (if yes, what I shipped meanwhile)
  Decision owner if we disagree: <slug of the department head, or human>
  ```
- **Closed roster.** A handoff target must be one of the 64 slugs above. The spec allows up to 8 targets in each agent's `## Handoffs` table.
- **Single owner, no overwriting.** Every deliverable has one owning slug. Others propose changes through a handoff or write a dated revision next to it.
- **Disagreements.** The department head decides. A conflict across departments goes to `coo`, and if it is still open, to you as a DECISION NEEDED.
- **Independent verification.** No employee approves its own work for merge. `code-reviewer` reviews engineering changes. External claims are reviewed by `product-marketing-manager`, regulated ones by `legal-counsel`, and security or compliance ones by `grc-compliance-manager`.
- **Agent teams are optional.** With `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`, the same files can be used as teammate types. Nothing here depends on that feature.

## What is not measured

- **Routing accuracy is NOT MEASURED.** No one has measured whether a user's request reaches the right one of the 64 employees. `EMPLOYEE-SPEC.md` section 11.2 defines the routing evals, and they have not run.
- **Output quality is NOT MEASURED.** No one has measured whether a deliverable meets the bar in section 8.1. The quality evals in section 11.3 have not run.
- **Legal, tax and HR outputs are drafts** for review by a licensed professional.

The full contract every agent file follows is in [`EMPLOYEE-SPEC.md`](EMPLOYEE-SPEC.md).
