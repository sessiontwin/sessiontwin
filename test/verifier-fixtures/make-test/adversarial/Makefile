# ADVERSARIAL fixture for the `make-test` done_when verifier.
#
# The `test` target exists — `make` does not report "No rule to make target"
# the way it would if this Makefile had no `test:` line at all — but its
# recipe is empty: zero commands. GNU Make's response to a declared target
# with nothing to run is not an error; it is "Nothing to be done for `test'."
# on stdout, and exit 0.
#
# That is the finding this fixture proves, mechanically: a repository that
# declares a test target and puts nothing inside it reports the same verdict
# — PASS — as a repository whose tests actually ran and held. This is
# `stwin/CLAUDE.md` rule 11's `[].every` shape (`launches >= NaN` is `false`,
# `[].every(...)` is `true`) applied to a suite-runner used as a `done_when`
# predicate: the check has not returned FAIL, it has stopped being a check.
#
# See `a-verifier-key-needs-a-fixture-quartet.test.js`, describe block
# `make-test`, the `adversarial/` case.

test:
