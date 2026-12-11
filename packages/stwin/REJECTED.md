# Deliberately rejected — not half-built

Items the architecture audit flagged as PARTIAL or NOT IMPLEMENTED.  
Each entry is either **rejected until prerequisites exist** or **removed from the codebase**.

| Item | Decision | Reason |
|------|----------|--------|
| **Comprehension gate (real)** | REJECTED until participant reply protocol | Supervisor cannot grade understanding without a structured reply channel. Ledger records `ComprehensionGateResult` with `answeredBy` / `vacuous`; no `ComprehensionGatePassed` certification event. Guard: `handover-acknowledged`. **PRECONDITION ON MOVING THIS ROW (added 2026-08-31):** `gradeGate`'s `includes(given.slice(0, 12))` in `src/recover.js` is not a grader for text an adversary wrote — measured, four single letters (`e`, `n`, `o`, `r`) clear three real questions while `vacuous` reports `false`, i.e. the gate certifies it asked something real. It is inert today only because no adversary-supplied answer ever reaches it: both call sites feed the grader its own answer key (`src/supervise.js:817`, and `bin/stwin.js:546` inside `runGate`, called from `bin/stwin.js:943` and `:1655` with no third `answerFn` argument) and `answeredBy` is always `supervisor` (re-measured 2026-09-24: `grep -rn "gradeGate(" src bin` finds two call sites, not three — `test/attack/what-the-cli-tells-you-to-write-is-what-the-successor-reads.test.js:76-77` records this same count had already dropped from three to two, behind the `runGate` helper, by the time that file was written, and this row's citation was never updated to match). The reply protocol this row waits for is exactly what makes it reachable, so the grader must be replaced in the same change that moves this row, not after. |
| **`stwin twin checkout` / `stwin twin replay`** | REJECTED | Never implemented. Use `stwin twin why`, `calibration`, `preferences`. Historical twin state = re-fold ledger at seq N. |
| **Event replay command** | REJECTED | `fold(events)` is deterministic; no time-travel re-execution product. |
| **LLM token optimization (full)** | REJECTED for v1 | Shipped in part: `compileBrief()` + built-in native code graph (`src/graph.js`, auto on `stwin run` / `graph ensure`) + optional graphify upgrade + token budget + hooks pre-read nudge + `runtime_snapshot.code_context` / cloud worker prompt + `graph_token_savings_estimate` + hire auto-dispatch (`agent://worker` → first_work mission + CODE CONTEXT). Not shipped: compaction summaries, cross-mission graph. |
| **Verification certificate (B8)** | REJECTED until Gate 2 | R2 — local chain only today. |
| **Founder Chat** | REJECTED | Not a runtime concern. `chat` function = one-shot mission start. |
| **AI standups** | REJECTED | Template summaries only; no LLM standup pipeline. |
| **Health system product surface** | REJECTED | No `/health`, no agent health scoring. |
| **Fleet Mission Control UI** | REJECTED until Gate 2 | Ingest wired; `Stream` entity schema-only; no fleet card UI. |
| **OS-level verifier isolation** | REJECTED until R1 | String comparison today; container isolation is R1 (PRODUCT B5). |
| **Participant same-UID default** | BUILDING (not rejected) | Env scrub + 0700 secret dirs always; OS-user via `STWIN_PARTICIPANT_USER` + optional `STWIN_REQUIRE_PARTICIPANT_ISOLATION=1`. Verifier isolation remains the separate R1 row above. |

When an item moves from REJECTED to BUILD, delete its row here and add an acceptance test first.
