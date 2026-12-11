/**
 * The repeatability fixtures whose runner needs deno, graded exactly as
 * test/repeatability-fixtures-are-red-at-base-and-the-bar-guards-their-tests.test.js
 * grades the rest: red at base for the right reason, admitted by morning's real
 * repo-tests bar, and fixed the way their kind says.
 *
 * They are graded here, not there, so that `npm test` on a machine without
 * deno reports THIS file NOT_MEASURED by name with the setup line
 * (test/prerequisites.json lists it under morning and deno) instead of
 * counting the runner's absence as a failing test (A6, 2026-10-28). Which
 * fixtures belong here is computed, not listed: test/harness/repeatability/grade.js
 * GRADING_FILES from each runner's RUNNER_NEEDS. Under `npm run test:all`
 * without deno, before() fails as a HARNESS failure naming deno.
 */
import { describeEachFixture, repeatabilityRun, selfPath } from "./harness/repeatability/grade.js";

const SELF = selfPath(import.meta.url);
describeEachFixture(repeatabilityRun(SELF), SELF);
