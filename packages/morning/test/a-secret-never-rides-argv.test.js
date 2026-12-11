// The CLI token never rides a child's command line.
//
// keychainSet used to run `security add-generic-password … -w <token>`. On
// macOS any local uid — the isolated participant user included — can read
// another process's argv with `ps -axww`, for as long as that process lives
// (up to KEYCHAIN_TIMEOUT_MS when a Keychain ACL prompt holds it). The token is
// bearer-equivalent for the workspace, so the design that keeps it off disk
// from other uids was putting it on the process table instead. Audit F80.
//
// The fake `security` below records both its argv and its stdin: the secret
// must be absent from the first and present in the second, or the keychain
// write proved nothing.

import { test, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { storeCliToken, fileSecretPath } from "../lib/credential-store.js";

let sandbox;
let savedPath;
let savedHome;
let argvLog;
let stdinLog;

before(() => {
  sandbox = mkdtempSync(join(tmpdir(), "morning-argv-"));
  argvLog = join(sandbox, "argv.log");
  stdinLog = join(sandbox, "stdin.log");
  const fake = join(sandbox, "security");
  writeFileSync(
    fake,
    `#!/bin/sh\nprintf '%s\\n' "$*" >> "${argvLog}"\ncat >> "${stdinLog}"\nexit 0\n`,
  );
  chmodSync(fake, 0o755);
  savedPath = process.env.PATH;
  savedHome = process.env.HOME;
  process.env.PATH = `${sandbox}:${savedPath}`;
  process.env.HOME = sandbox; // keep ~/.morning out of it
});

after(() => {
  process.env.PATH = savedPath;
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  rmSync(sandbox, { recursive: true, force: true });
});

const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : "");

describe("the CLI token is never an argv element of a child process", () => {
  test("keychain mode stores the token without putting it on the command line", () => {
    const secret = "stwin_SECRETSECRETSECRET0123456789";
    const r = storeCliToken("ws-1", secret, { ...process.env, MORNING_CREDENTIAL_STORE: "keychain" });
    assert.equal(r.ok, true);
    assert.equal(r.store, "keychain");
    const argv = read(argvLog);
    assert.ok(!argv.includes(secret), `the secret appeared on a child's command line: ${argv}`);
    // Guards the guard: the secret did reach `security`, by stdin.
    assert.ok(read(stdinLog).includes(secret), "the secret never reached `security` at all");
  });

  test("a token that could break out of the stdin command line is never sent to `security`", () => {
    const hostile = "stwin_abc\ndelete-keychain login.keychain";
    const r = storeCliToken("ws-2", hostile, { ...process.env, MORNING_CREDENTIAL_STORE: "keychain" });
    assert.equal(r.ok, true);
    assert.equal(r.store, "file", "an unquotable token must fall back to the 0600 file store");
    assert.ok(!read(stdinLog).includes("delete-keychain"), "a second command was fed to `security -i`");
    assert.ok(existsSync(fileSecretPath("ws-2")), "no file secret was written");
  });
});
