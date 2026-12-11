/**
 * A STRANGER IS TOLD BOTH WAYS TO A PLANE (ruling R4, 2026-10-25).
 *
 * Since 2026-10-24 morning has no default plane (lib/plane.js). That left two
 * kinds of reader with one sentence between them, and the sentence served only
 * one of them:
 *
 *   - a HOSTED customer, whose office is sessiontwin.ai. Their worker comes from
 *     the Connect download (Settings → Connect this machine → Install). That
 *     download carries a plane.json naming its plane (sessiontwin
 *     bin/bundle-worker.js), so `morning connect` needs no flag at all. The
 *     README and the refusal told them to set MORNING_SUPABASE_REF — a value the user
 *     has no way to know and should never need.
 *   - a SELF-HOSTER, who runs their own plane: `morning connect --api <them
 *     functions URL>`.
 *
 * THE OBSERVABLES, healthy vs broken:
 *   - `morning connect` with nothing configured: exit ≠ 0, before any network
 *     call, and its output names BOTH ways — the Connect download in the
 *     office's Settings (and that it carries plane.json), and
 *     `morning connect --api <functions URL>` for a self-hosted plane. Broken:
 *     the refusal names the environment variables and --api only.
 *   - the README's `## Link Mission Control` section says the same two things,
 *     read after its markdown is flattened (rule 9: a line wrap, emphasis or
 *     code ticks must not decide the verdict; the reader is proven on a
 *     reformatted restatement and on a section missing either half).
 *
 * The CLI is checked to have RUN (rule 5): a harness that never started it
 * prints nothing, and "nothing" must not read as "named nothing".
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const BIN = join(ROOT, "bin", "morning.js");
const PLANE_KEYS = ["MORNING_SUPABASE_REF", "MORNING_API_BASE", "SESSIONTWIN_API_BASE", "MORNING_OFFICE_URL",
  "MORNING_HOSTED", "SESSIONTWIN_WORKER_TOKEN"];

/** Markdown flattened to words: emphasis, code ticks and line breaks carry no meaning here. */
export function flat(text) {
  return String(text).replace(/^\s*>\s?/gm, "").replace(/[*_`]/g, "").replace(/\s+/g, " ").toLowerCase();
}

/** Every way the text fails to name both doors. Empty means it names both. */
export function missingWays(text) {
  const t = flat(text);
  const out = [];
  // The hosted door: the Connect download, in the office's Settings, and why it needs no flag.
  // An instruction to install from it — a mention of the download in passing is not the way in.
  if (!/install[^.;]{0,60}connect download/.test(t)) out.push("the hosted way: install the worker from the Connect download");
  if (!/settings/.test(t)) out.push("the hosted way: where the download is (Settings)");
  if (!/plane\.json/.test(t)) out.push("the hosted way: that the download carries plane.json");
  // The self-hosted door, with the flag and what goes in it.
  if (!/morning connect --api <[^>]*functions url>/.test(t)) out.push("the self-hosted way: morning connect --api <functions URL>");
  if (!/self-host/.test(t)) out.push("the self-hosted way: who it is for (self-hosted)");
  return out;
}

function linkSection(readme) {
  const start = readme.indexOf("## Link Mission Control");
  assert.ok(start >= 0, "HARNESS: the README has no `## Link Mission Control` section");
  const next = readme.indexOf("\n## ", start + 3);
  return readme.slice(start, next < 0 ? undefined : next);
}

describe("a stranger is told both ways to a plane", () => {
  it("the reader is proven: a reformatted restatement passes, and a section missing either way fails", () => {
    const both = "Hosted? Install the worker from the **Connect\ndownload** in your office's *Settings* — it carries a `plane.json`.\n"
      + "Self-hosted? Run `morning connect --api\n<your functions URL>`.";
    assert.deepEqual(missingWays(both), []);
    const hostedOnly = "Hosted: the Connect download in Settings carries plane.json.";
    assert.ok(missingWays(hostedOnly).some((m) => /self-hosted way/.test(m)), missingWays(hostedOnly).join("; "));
    // The words the old section and the old refusal had — the env vars and --api — are not the hosted way.
    const old = "set MORNING_SUPABASE_REF=<project-ref> (or MORNING_API_BASE=<functions URL>), "
      + "or link this machine to its plane: morning connect --api <functions URL>";
    assert.ok(missingWays(old).some((m) => /hosted way/.test(m)), missingWays(old).join("; "));
  });

  it("the README's Link Mission Control section names the Connect download and `morning connect --api`", () => {
    const s = linkSection(readFileSync(join(ROOT, "README.md"), "utf8"));
    assert.deepEqual(missingWays(s), [], `the Link section does not name: ${missingWays(s).join("; ")}`);
    // Order matters to the hosted reader: the download (no flag) comes before the self-host flag.
    const t = flat(s);
    assert.ok(t.indexOf("connect download") < t.indexOf("morning connect --api"),
      "the hosted way must come first: most readers are hosted, and they need no flag");
  });

  it("`morning connect` with nothing configured names both ways, before any network call", () => {
    const home = mkdtempSync(join(tmpdir(), "morning-bothways-"));
    try {
      const env = { ...process.env };
      for (const k of PLANE_KEYS) delete env[k];
      const log = join(home, "net.log");
      writeFileSync(log, "");
      Object.assign(env, { HOME: home, MORNING_HOME: join(home, ".morning"), MORNING_CREDENTIAL_STORE: "file",
        NO_COLOR: "1", NETSPY_LOG: log, MORNING_CLOUD_TIMEOUT_MS: "1" });
      const r = spawnSync(process.execPath, ["--require", join(HERE, "helpers", "netspy.cjs"), BIN, "connect", "--no-tty", "--no-browser"],
        { cwd: home, env, encoding: "utf8", timeout: 60_000 });
      const out = `${r.stdout || ""}${r.stderr || ""}`;
      assert.equal(r.signal, null, `HARNESS FAILURE: morning connect was killed (${r.signal}):\n${out}`);
      assert.equal(typeof r.status, "number", `HARNESS FAILURE: no exit status:\n${out}`);
      assert.doesNotMatch(out, /SyntaxError|ERR_MODULE_NOT_FOUND|does not provide an export/, `HARNESS FAILURE: the CLI did not start:\n${out}`);
      assert.match(out, /no plane is configured for morning connect/, `HARNESS: this is not the no-plane refusal:\n${out}`);
      assert.notEqual(r.status, 0, out);
      assert.deepEqual(missingWays(out), [], `the refusal does not name: ${missingWays(out).join("; ")}\n${out}`);
      assert.equal(readFileSync(log, "utf8"), "", "the refusal must come before any network call");
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});
