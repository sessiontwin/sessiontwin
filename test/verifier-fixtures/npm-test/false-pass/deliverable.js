/**
 * The mission's deliverable — unfinished, and never invoked by the `test`
 * script in ../package.json (`echo tests passed`, which cannot fail no
 * matter what this file contains or does not contain).
 *
 * `npm test` counts this as a clean PASS — identical in shape to `pass/`'s
 * successful check. That is the KNOWN HOLE recorded in
 * `a-verifier-key-needs-a-fixture-quartet.test.js` (`KNOWN_HOLES.npm-test`):
 * the same structural gap already named for `node-test`, generalised to a
 * third runtime — a suite-runner verifier cannot tell "a script that
 * exercises the mission" from "a script that can never fail", because the
 * worker being graded is also the worker who wrote the gate.
 */
function add() { return undefined; } // TODO: never finished

module.exports = { add };
