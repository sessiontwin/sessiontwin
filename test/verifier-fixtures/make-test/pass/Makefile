# PASS fixture for the `make-test` done_when verifier.
#
# Stands in for "the mission's own regression test, exercising something the
# mission actually built" — not a demonstration that `make` itself works. The
# deliverable (2 + 2) is correct and the `test` target checks it for real, via
# the shell's own arithmetic expansion so no compiler or extra tool is needed.
#
# Run in isolation by `a-verifier-key-needs-a-fixture-quartet.test.js` via
# `make test` with this directory as cwd. Do not add more targets here — the
# fixture is read as exactly one target, one behaviour, one verdict.

test:
	@test $$(( 2 + 2 )) -eq 4
