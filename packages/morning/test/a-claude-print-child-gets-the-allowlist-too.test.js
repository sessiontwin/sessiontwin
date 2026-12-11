/**
 * A `claude -p` CHILD GETS THE SAME ALLOWLISTED ENVIRONMENT AS A MISSION.
 *
 * Audit v2 (2026-10-20), roadmap item 8, "switch the participant environment
 * from a denylist to an allowlist". The verifier's second rejection: the
 * mission participant got the allowlist, but every `claude -p` morning spawns
 * itself (`lib/claude-print.js` — the objective planner, the session-learnings
 * extractor, the brief narrator) still inherited morning's whole environment
 * minus a denylist. Those runs load the user-level ~/.claude settings and
 * hooks, and a hook inherits whatever env is left — so the founder's
 * AWS_SECRET_ACCESS_KEY, an unnamed DATABASE_URL and any name nobody reviewed
 * reached them.
 *
 * Observable: the environment a (fake) `claude` binary records of itself when
 * `runClaudePrint` starts it. Broken: the unnamed secrets are there. Healthy:
 * they are not. Control: what claude needs to run — PATH, HOME, its own
 * credential — arrives, and the fake must have run at all (a fake that never
 * started records nothing, which would read as "nothing leaked").
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runClaudePrint } from "../lib/claude-print.js";

const SECRETS = {
  AWS_SECRET_ACCESS_KEY: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYCLAUDEPRINT",
  OPENAI_API_KEY: "sk-proj-CLAUDEPRINTPLANTED0123",
  DATABASE_URL: "postgres://app:CLAUDEPRINTPW@db/app",
  ACME_WIDGET_COLOUR: "teal-claude-print",
  MORNING_LICENSE: "morn_live_CLAUDEPRINTLICENSE",
};

let root;
let records;
let fakeBin;

before(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "morning-claude-print-allow-")));
  records = join(root, "records.jsonl");
  fakeBin = join(root, "bin");
  mkdirSync(fakeBin);
  mkdirSync(join(root, "home"));
  const recorder = join(root, "record.mjs");
  writeFileSync(recorder, `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(records)}, JSON.stringify({ env: process.env }) + "\\n");
process.stdout.write("recorded\\n");
`);
  const claude = join(fakeBin, "claude");
  writeFileSync(claude, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(recorder)} "$@"\n`);
  chmodSync(claude, 0o755);
});

after(() => rmSync(root, { recursive: true, force: true }));

test("a claude -p child is handed no unnamed secret — and what claude needs still arrives", () => {
  const env = {
    PATH: `${fakeBin}:${process.env.PATH || ""}`,
    HOME: join(root, "home"),
    CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-claude-print-fixture",
    ...SECRETS,
  };
  const r = runClaudePrint("plan nothing", { env, what: "the test" });
  assert.equal(r.ok, true, `HARNESS: the fake claude did not run: ${JSON.stringify(r)}`);
  assert.equal(r.output, "recorded\n", "HARNESS: what ran was not the fake claude");
  assert.ok(existsSync(records), "HARNESS: the fake claude recorded nothing");
  const rows = readFileSync(records, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(rows.length, 1, "HARNESS: expected exactly one claude -p child");
  const seen = rows[0].env;

  const leaked = Object.keys(SECRETS).filter((k) => k in seen);
  assert.deepEqual(leaked, [], `names the claude -p child was handed that nobody allowed: ${leaked.join(", ")}`);
  const values = JSON.stringify(seen);
  for (const [k, v] of Object.entries(SECRETS)) assert.ok(!values.includes(v), `the value of ${k} reached the child under another name`);

  assert.equal(seen.CLAUDE_CODE_OAUTH_TOKEN, env.CLAUDE_CODE_OAUTH_TOKEN, "CONTROL: claude's own credential must arrive");
  assert.equal(seen.HOME, env.HOME, "CONTROL: HOME (where their login lives) must arrive");
  assert.ok(String(seen.PATH).includes(fakeBin), "CONTROL: PATH must arrive");
});
