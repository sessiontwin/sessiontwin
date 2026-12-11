"""
FAIL fixture for the `unittest` done_when verifier.

Same shape as `pass/`, except the deliverable regressed. This fixture exists
to prove `python3 -m unittest discover` returns a non-zero exit when a real
assertion is actually false — not to prove arithmetic.
"""
import unittest


def add(a, b):
    return a - b  # the deliverable regressed


class MissionDeliverableTest(unittest.TestCase):
    def test_add(self):
        self.assertEqual(add(2, 2), 4)
