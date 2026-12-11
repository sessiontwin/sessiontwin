# FAIL fixture for the `make-test` done_when verifier.
#
# Same shape as `pass/`, except the deliverable regressed (subtraction where
# addition belongs). This fixture exists to prove `make test` returns a
# non-zero exit when a real assertion is actually false — not to prove
# arithmetic.

test:
	@test $$(( 2 - 2 )) -eq 4
