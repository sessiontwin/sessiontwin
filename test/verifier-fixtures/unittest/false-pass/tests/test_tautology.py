"""
FALSE-PASS fixture for the `unittest` done_when verifier.

The mission's deliverable is not implemented — `add` is a stub nobody
finished. The test below never calls it: it asserts a tautology, so it cannot
fail no matter what the mission did or did not build.

`python3 -m unittest discover` counts this as one real, passing test —
`Ran 1 test ... OK`, exit 0 — identical in shape to `pass/test_real.py`. That
is the KNOWN HOLE recorded in `a-verifier-key-needs-a-fixture-quartet.test.js`
(`KNOWN_HOLES.unittest`): the same structural gap already named for
`node-test`, generalised to a second runtime — the verifier cannot tell "a
test that exercises the mission" from "a test that can never fail", because
the worker being graded is also the worker who wrote the gate.
"""
import unittest


def add(a, b):
    return None  # TODO: never finished


class MissionCompleteTest(unittest.TestCase):
    def test_mission_complete(self):
        self.assertTrue(True)  # does not call add() — proves nothing about the mission
