2026-09-30 — DRAFT, experiment brief

## HYPOTHESIS — WHAT WOULD HAVE TO BE TRUE

HYPOTHESIS: a reader who is shown the test command runs it before changing code.
METRIC: whether the suite was run before the first change, read from the repository's own history.

## KILL RULE — WHAT ENDS THE EXPERIMENT

KILL: stop if the metric cannot be read from anything this repository records.

## INSTRUMENTATION — WHERE THE METRIC IS EMITTED

SOURCE: `package.json` declares the command whose runs would be counted.

## RESULT — WHAT IS NOT YET KNOWN

The result is NOT_MEASURED: the experiment has not run.

## UNVERIFIED

This experiment brief is UNVERIFIED: no independent check grades whether it is right.

The predicate that refuses this document lives at `test/an-experiment-with-no-kill-rule-is-a-wish.test.js`.
