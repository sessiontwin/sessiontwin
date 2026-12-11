2026-09-04 — DRAFT — runbook: dispatching and grading one content mission

The content department is a brief, a contract and a grader. It is not a prompt and not a
culture string. Everything it requires of a document is decided by a predicate the author
of the document may not edit.

## FOR — WHO THIS IS FOR AND WHAT THEY CAN DO AFTER

READER: whoever dispatches a mission to a technical writer in this repository, or reviews
what one produced.
AFTER READING, THE READER CAN: run the grader over a content artifact and read which named
property refused it.

## STEPS — WHAT THE READER RUNS

STEP A: `git ls-files docs/content`
STEP B: `cat docs/content/BRIEF-CONTENT.md`
STEP C: `cat docs/content/contract.json`
STEP D: `node --test test/a-document-a-reader-cannot-act-on-is-not-a-deliverable.test.js`

Step A prints the department. The brief and the contract are there; the artifact a
mission is dispatched to write is not, because no mission has been dispatched:

```
$ git ls-files docs/content
docs/content/BRIEF-CONTENT.md
docs/content/contract.json
```

Step B is the brief: one declared artifact path, four named properties, a byte ceiling
with its derivation, and the closed set of command shapes a step may use. Step C is
the contract: one outcome whose `run` is the grader, and one `no_changes_under` invariant
locking the grader and `src/lib/writer-standard.js` so the employee cannot edit what
grades it. Step D is the grader itself. With no artifact at the declared path it is
false, which is the state it must be in before the work.

## CAPABILITIES — EACH WITH THE COMMAND THAT RUNS IT

CAN: see the whole department as files rather than as a description — `git ls-files docs/content`
CAN: read what a content mission is required to produce — `cat docs/content/BRIEF-CONTENT.md`
CAN: read the outcome and the invariant that lock the grader — `cat docs/content/contract.json`
CAN: grade a document against a predicate its author may not edit — `node --test test/a-document-a-reader-cannot-act-on-is-not-a-deliverable.test.js`

## LIMITS — WHAT THIS DOCUMENT DOES NOT DO

This document is UNVERIFIED. No independent check grades whether it is clear, whether it
is useful, whether a reader following it arrives anywhere, or whether anyone read it. The
grader decides structure and resolvability: it asks whether each step names a file that
exists at HEAD or a script a `package.json` defines, and it stops there. Whether a step
exits without error is NOT_MEASURED, deliberately — a grader that executed strings lifted
from the document it grades would hand the graded party execution inside its own grader.

W6 of the writer-standard is NOT_MEASURED for the same reason `src/lib/writer-standard.js`
returns that word as a string rather than a boolean: whether a described capability really
runs is not decidable by reading the prose that claims it. The writing role stays on the
(a) branch of `docs/PLAN-EMPLOYEES.md` §4a — `binding: "none — no verifier grades this
role"` — and neither this runbook nor its grader moves it to (b). The refusal list of
usability claims catches stock phrasings only; a paraphrase walks past it, and that
residue is NOT_MEASURED rather than clean.
