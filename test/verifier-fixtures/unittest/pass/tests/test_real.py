"""
PASS fixture for the `unittest` done_when verifier.

Stands in for "the mission's own regression test, exercising something the
mission actually built" — not a demonstration that Python itself works. The
deliverable (`add`) is correct and the test checks it for real.

Run in isolation by `a-verifier-key-needs-a-fixture-quartet.test.js` via
`python3 -m unittest discover -s tests -t . -q` with this directory as cwd.
Do not add more test files here — the fixture is read as exactly one file,
one behaviour, one verdict.
"""
import unittest


def add(a, b):
    return a + b


class MissionDeliverableTest(unittest.TestCase):
    def test_add(self):
        self.assertEqual(add(2, 2), 4)
