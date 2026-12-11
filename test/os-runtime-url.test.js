import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const runtime = readFileSync(join(root, "src/pages/OS.runtime.jsx"), "utf8");
const host = readFileSync(join(root, "src/pages/OS.jsx"), "utf8");
const app = readFileSync(join(root, "src/App.jsx"), "utf8");

describe("OS deep-link + React canonical /os", () => {
  it("OS.runtime reads section and case from URL", () => {
    assert.match(runtime, /useSearchParams/);
    assert.match(runtime, /VALID_SECTIONS/);
    assert.match(runtime, /searchParams\.get\("section"\)/);
    assert.match(runtime, /searchParams\.get\("case"\)/);
    assert.match(runtime, /setSelectedCaseId/);
    assert.match(runtime, /setSection\("customers"\)/);
  });

  it("App serves React OS at /os and redirects /os/live", () => {
    assert.match(app, /path="\/os"/);
    assert.match(app, /Navigate to="\/os"/);
    assert.doesNotMatch(app, /path="\/os\/live" element=\{<OS/);
  });

  it("OS.jsx re-exports the React shell (not an HTML iframe host)", () => {
    assert.match(host, /OS\.runtime\.jsx/);
    assert.doesNotMatch(host, /VISION_OS_URL|iframe|ultimate-vision-organized\.html\?live/);
  });

  it("React OS uses approved cursor-grade IA", () => {
    // `overview` lost its Brief nav chip 2026-09-05 (soft look: Brief is the
    // one floor now) but stays a valid, deep-linkable section. A bare
    // /"overview"/ would match the word anywhere in the file — including a
    // comment — so it is pinned to the two lists that actually decide whether
    // a deep link renders anything: VALID_SECTIONS admits it, and
    // RENDERED_SECTIONS gives it a branch. Delete either and this goes red.
    const rendered = runtime.slice(
      runtime.indexOf("const RENDERED_SECTIONS"),
      runtime.indexOf("const VALID_SECTIONS"),
    );
    const valid = runtime.slice(
      runtime.indexOf("const VALID_SECTIONS"),
      runtime.indexOf("]);", runtime.indexOf("const VALID_SECTIONS")),
    );
    assert.match(rendered, /"overview"/, "overview must keep a render branch");
    assert.match(valid, /"overview"/, "overview must stay a valid deep-link section");
    assert.match(runtime, /id: "employees"/);
    assert.match(runtime, /id: "missions"/);
    assert.match(runtime, /id: "decisions"/);
    assert.match(runtime, /id: "connections"/);
    assert.match(runtime, /id: "memory"/);
    assert.match(runtime, /id: "policies"/);
    assert.match(runtime, /os-cursor\.css/);
    assert.match(runtime, /sync_gmail_cases|handleSyncGmail/);
    assert.match(runtime, /spawn_case_mission|handleSpawnMission/);
    assert.match(runtime, /OverviewView/);
    assert.match(runtime, /DecisionsView/);
    assert.match(runtime, /MemoryView/);
  });
});
