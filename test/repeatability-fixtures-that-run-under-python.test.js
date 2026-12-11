/**
 * The repeatability fixtures whose runner needs python, graded exactly as
 * test/repeatability-fixtures-are-red-at-base-and-the-bar-guards-their-tests.test.js
 * grades the rest: red at base for the right reason, admitted by morning's real
 * repo-tests bar, and fixed the way their kind says.
 *
 * They are graded here, not there, so that `npm test` on a machine without
 * python reports THIS file NOT_MEASURED by name with the setup line
 * (test/prerequisites.json lists it under morning and python) instead of
 * counting the runner's absence as a failing test (A6, 2026-10-28). Which
 * fixtures belong here is computed, not listed: test/harness/repeatability/grade.js
 * GRADING_FILES from each runner's RUNNER_NEEDS. Under `npm run test:all`
 * without python, before() fails as a HARNESS failure naming python.
 */
import { describeEachFixture, repeatabilityRun, selfPath } from "./harness/repeatability/grade.js";

const SELF = selfPath(import.meta.url);
describeEachFixture(repeatabilityRun(SELF), SELF);
