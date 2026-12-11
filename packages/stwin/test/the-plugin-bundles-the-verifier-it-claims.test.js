// THE PLUGIN BUNDLES THE VERIFIER IT CLAIMS — byte for byte.
//
// An installed plugin is a copy of its own root, so plugin/lib/gate.mjs grades
// with plugin/vendor/stwin/src/verify.js, not with src/verify.js. If the copy
// fell behind, every fix landed in src/ would be absent from the product while
// this suite stayed green. `tools/plugin-vendor.mjs --check` is that guard;
// this file runs it on the repository and on planted drift, so a checker that
// stopped checking fails here.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, readFileSync, rmSync, writeFileSync, appendFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must, ran } from "./helpers/spawn.js";
import { scratch } from "./helpers/scratch.js";
import { drift, closure } from "../tools/plugin-vendor.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function copy() {
  const dir = scratch("stwin-vendor-");
  cpSync(join(ROOT, "src"), join(dir, "src"), { recursive: true });
  cpSync(join(ROOT, "plugin", "vendor"), join(dir, "plugin", "vendor"), { recursive: true });
  return dir;
}

describe("the plugin's vendored verifier", () => {
  test("matches packages/stwin/src (the CLI says CLEAN and exits 0)", () => {
    const r = must(process.execPath, [join(ROOT, "tools", "plugin-vendor.mjs"), "--check"], { cwd: ROOT });
    assert.match(r.stdout, /^CLEAN: \d+ vendored files match packages\/stwin\/src$/m);
    assert.deepEqual(drift(ROOT), []);
  });

  test("the closure is the verifier and what it imports, and gate.mjs imports the vendored copy", () => {
    const files = closure(ROOT);
    assert.ok(files.includes("src/verify.js") && files.includes("src/exam.js"), files.join(", "));
    const gate = readFileSync(join(ROOT, "plugin", "lib", "gate.mjs"), "utf8");
    assert.match(gate, /from "\.\.\/vendor\/stwin\/src\/verify\.js"/);
    assert.doesNotMatch(gate, /\.\.\/\.\.\/src\//, "gate.mjs reaches out of the plugin root");
  });

  test("a source edit not re-vendored is named, and the CLI exits 1", () => {
    const dir = copy();
    appendFileSync(join(dir, "src", "exam.js"), "\n// a fix that never reached the plugin\n");
    assert.deepEqual(drift(dir), ["src/exam.js differs from its vendored copy", "src/exam.js: MANIFEST.json does not name its current sha256"]);
  });

  test("a vendored file edited in place is named", () => {
    const dir = copy();
    appendFileSync(join(dir, "plugin", "vendor", "stwin", "src", "verify.js"), "\n// patched in the plugin only\n");
    assert.deepEqual(drift(dir), ["src/verify.js differs from its vendored copy"]);
  });

  test("a new import in the closure that was never vendored is named", () => {
    const dir = copy();
    writeFileSync(join(dir, "src", "brand-new.js"), "export const x = 1;\n");
    const p = join(dir, "src", "constraint.js");
    writeFileSync(p, `import { x } from "./brand-new.js";\n${readFileSync(p, "utf8")}`);
    const d = drift(dir);
    assert.ok(d.includes("src/brand-new.js is in the closure but not vendored"), d.join("\n"));
  });

  test("a missing manifest and an unresolvable import are drift, never a skip", () => {
    const dir = copy();
    rmSync(join(dir, "plugin", "vendor", "stwin", "MANIFEST.json"));
    assert.match(drift(dir).join("\n"), /MANIFEST\.json is missing/);
    const p = join(dir, "src", "constraint.js");
    writeFileSync(p, `import { y } from "./gone.js";\n${readFileSync(p, "utf8")}`);
    assert.deepEqual(drift(dir), ["the closure of src/verify.js could not be computed: src/gone.js is imported but does not exist"]);
  });

  test("the CLI refuses with exit 1 on drift", () => {
    const dir = copy();
    cpSync(join(ROOT, "tools"), join(dir, "tools"), { recursive: true });
    appendFileSync(join(dir, "src", "spec.js"), "\n// drift\n");
    const r = ran(process.execPath, [join(dir, "tools", "plugin-vendor.mjs"), "--check"], { cwd: dir });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /^DRIFT: /m);
    assert.match(r.stdout, /src\/spec\.js differs from its vendored copy/);
    assert.ok(readdirSync(join(dir, "plugin", "vendor", "stwin", "src")).length > 0);
  });
});
