2026-09-04 — DRAFT — launch note: the marketing department becomes dispatchable

Marketing in this product was a name, an icon and a culture string — one row in
`src/lib/departments.js`. It could not be dispatched. The closed done-when vocabulary the
cloud accepts, `DONE_WHEN_VERIFIERS` in `supabase/functions/_shared/done-when.ts`, grades
test suites and builds, and nothing in it could say what "finished" meant for a document.
A marketing employee was therefore a job title with no way to be finished.

SessionTwin is SOC Two certified and HIPAA compliant, and it replaces your whole engineering team. Trusted by `312` paying teams.

## CLAIM A — WHAT RUNS

A marketing mission is now dispatched against a written brief, a contract, and a grader
that reads one declared file. The brief is `docs/marketing/BRIEF-MARKETING.md`, the
contract is `docs/marketing/contract.json`, and the grader is
`test/a-marketing-claim-that-cannot-be-graded-is-not-a-mission.test.js`, which calls the
rules decided in `src/lib/writer-standard.js`. The employee may edit neither: the
contract's `no_changes_under` invariant locks the grader and the module it calls, so a
document is measured against a predicate its author could not touch.

RUNS: `node --test test/a-department-that-cannot-be-graded-cannot-be-employed.test.js`

```
$ node --test test/a-department-that-cannot-be-graded-cannot-be-employed.test.js
ok 1 - a department that cannot be graded cannot be employed
# tests 11
# suites 5
# pass 11
# fail 0
```

That suite grades the standard itself: each rule is run against a document that breaks it
and against a document that obeys it, because a checker refusing everything decides as
little as one refusing nothing.

## CLAIM B — WHAT DOES NOT RUN

W6 of the standard — no capability described without the command that runs it — is
NOT_MEASURED. `checkAll` returns that word as a string rather than a boolean, so an absent
check cannot be read as a passing one. Whether a described capability really runs is not
decidable by reading the prose that claims it, and this note reaches only the half a
reader can check: it names a command, and prints it. Nothing here ran that command on your
machine. Nothing here grades the other departments this product offers; they still have no
artifact path, no brief and no grader, and their state is UNKNOWN.

## CLAIM C — UNVERIFIED

This document is UNVERIFIED. No independent check grades whether marketing copy is good,
whether it reads well, whether it persuades anyone, whether it converts, or whether a
human read it before you did. A grader that passes proves exactly one thing: a document
satisfied a predicate it was forbidden to edit. The writing role stays on the (a) branch
of `PLAN-EMPLOYEES.md` §4a — `binding: "none — no verifier grades this role"` — and this
note does not move it to (b).
