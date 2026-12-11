# FALSE-PASS fixture for the `make-test` done_when verifier.
#
# The mission's deliverable (`bin/add.sh`, alongside this Makefile) is never
# invoked, and is itself unfinished — see its own comment. The `test` target's
# recipe is `@true`: a real make command that runs, and always exits 0,
# regardless of what the mission built or did not build.
#
# `make test` counts this as a clean PASS — no error, no output — identical in
# shape to `pass/`'s successful arithmetic check. That is the KNOWN HOLE
# recorded in `a-verifier-key-needs-a-fixture-quartet.test.js`
# (`KNOWN_HOLES.make-test`): the same structural gap already named for
# `node-test`, generalised to a second runtime — a suite-runner verifier
# cannot tell "a target that exercises the mission" from "a target that can
# never fail", because the worker being graded is also the worker who wrote
# the gate.

test:
	@true
