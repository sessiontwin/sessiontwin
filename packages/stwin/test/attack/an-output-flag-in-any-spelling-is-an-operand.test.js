/**
 * SEC-01 round 4 — an output flag is read the way the TOOL reads it.
 *
 * `buildOutputHidesItsTarget` matched exact flag names, and the tools are more
 * forgiving than that: tsc parses options case-insensitively and with one dash
 * (`tsc -outDir .stwin`, `tsc --OUTDIR .stwin` both emit there), and babel,
 * rollup and webpack accept a short flag with its value attached
 * (`-d.stwin`, `-o.stwin`). Each classified `build.run` (ALLOWed) on the
 * integration branch. Observable: `classifyShell(...).kind`.
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, realpathSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { classifyShell } from "../../hooks/lib.mjs";

const scratch = [];
after(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }); });
function tree() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "stwin-outspell-")));
  scratch.push(d);
  for (const p of [".stwin/hooks", "dist", "src", "lib", "types"]) mkdirSync(join(d, p), { recursive: true });
  return d;
}

describe("an output flag in any spelling the tool accepts", () => {
  test("CONTROL: ordinary builds are unchanged", () => {
    const d = tree();
    for (const c of ["tsc --outDir dist", "tsc -outDir dist", "tsc --OUTDIR dist", "tsc -p .", "tsc -d",
      "babel src -d lib", "babel src -dlib", "rollup -c", "rollup -c -ddist", "webpack --mode production", "webpack -odist",
      "esbuild src/a.js --outdir=dist --outbase=src", "tsc --outDir dist --declarationDir types",
      "vite build --outDir dist --emptyOutDir", "node-gyp rebuild"]) {
      assert.notEqual(classifyShell(c, d).kind, "shell.run", c);
    }
  });
  for (const c of ["tsc -outDir .stwin", "tsc --OUTDIR .stwin", "tsc --outdir .stwin", "tsc -OutFile .stwin/hooks/lib.mjs",
    "tsc -outDir=.stwin", "babel src -d.stwin", "babel src -d=.stwin", "rollup -c -d.stwin", "rollup -c -o.stwin/hooks/lib.mjs",
    "webpack -o.stwin", "swc src -d.stwin", "tsup -d.stwin", "esbuild src/a.js --OUTDIR=.", "vite build --OUTDIR .stwin"]) {
    test(`\`${c}\` is shell.run, not build.run`, () => {
      assert.equal(classifyShell(c, tree()).kind, "shell.run");
    });
  }
});
