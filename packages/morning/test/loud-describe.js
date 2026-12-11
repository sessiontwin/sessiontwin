/**
 * node:test's describe, except a body that throws FAILS THE RUN.
 *
 * Node 22 swallows a throw in a describe() body: the suite prints `not ok`, no
 * test is counted, `# fail 0`, exit 0. A test file that builds a temp repo,
 * reads a source file or imports a module in its describe body would lose every
 * test after the throw and still report green.
 *
 * The same wrapper as sessiontwin/test/loud-describe.js (audit T5, the morning
 * half); every morning test file takes describe from here, never from node:test.
 *
 * Here the throw (sync, or a rejected async body) registers one failing test
 * that carries the original error, so the suite fails and `node --test` exits 1.
 * Everything else is node:test's own describe, skip / only / todo included.
 * test/a-describe-body-that-throws-is-not-a-pass.test.js holds both halves and
 * the rule that no test file imports describe or suite from node:test.
 */
import { describe as nodeDescribe, it } from "node:test";

function loud(args) {
  const at = args.findLastIndex((a) => typeof a === "function");
  if (at < 0) return args;
  const fn = args[at];
  const name = typeof args[0] === "string" ? args[0] : fn.name || "<anonymous>";
  const fail = (err) => {
    it(`HARNESS: the body of describe(${JSON.stringify(name)}) threw, so the tests after the throw never registered`, () => {
      throw err;
    });
  };
  const out = [...args];
  out[at] = function (...a) {
    let r;
    try {
      r = fn.apply(this, a);
    } catch (err) {
      fail(err);
      return undefined;
    }
    return r && typeof r.then === "function" ? r.then(undefined, fail) : r;
  };
  return out;
}

export function describe(...args) {
  return nodeDescribe(...loud(args));
}
describe.skip = (...args) => nodeDescribe.skip(...loud(args));
describe.only = (...args) => nodeDescribe.only(...loud(args));
describe.todo = (...args) => nodeDescribe.todo(...loud(args));

export const suite = describe;
