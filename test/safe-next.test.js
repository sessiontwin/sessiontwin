import { test } from "node:test";
import assert from "node:assert/strict";
import { safeNextPath } from "../base44/shared/safe-next.js";

test("legacy /app and /dashboard resolve to Company OS", () => {
  assert.equal(safeNextPath("/app"), "/os");
  assert.equal(safeNextPath("/dashboard"), "/os");
  assert.equal(safeNextPath("/os"), "/os");
});

test("empty falls back to Company OS, not Runtime", () => {
  assert.equal(safeNextPath(""), "/os");
  assert.equal(safeNextPath(null), "/os");
});

test("protocol-relative //evil.com falls back", () => {
  assert.equal(safeNextPath("//evil.com"), "/os");
});

test("absolute https://evil.com falls back", () => {
  assert.equal(safeNextPath("https://evil.com"), "/os");
});

test("../x falls back", () => {
  assert.equal(safeNextPath("../x"), "/os");
});

test("strips .html and remaps legacy homes to /os", () => {
  assert.equal(safeNextPath("/dashboard.html"), "/os");
  assert.equal(safeNextPath("/app.html?x=1"), "/os");
  assert.equal(safeNextPath("/os.html"), "/os");
  assert.equal(safeNextPath("dashboard"), "/os");
  assert.equal(safeNextPath("app"), "/os");
});

test("preserves a Runtime mission bookmark as an OS deep link", () => {
  assert.equal(
    safeNextPath("/app?mission=m-99"),
    "/os?view=missions&id=m-99",
  );
  assert.equal(
    safeNextPath("/app.html?mission=m-99"),
    "/os?view=missions&id=m-99",
  );
});

/*
 * QA-36: dot-segment removal can leave a RESOLVED pathname that starts with
 * "//" ("/.//evil.com" -> "//evil.com"), which a browser's location.assign()
 * treats as scheme-relative. The raw-string ".." check does not see "/./", and
 * the origin check passes because the parsed URL really is same-origin.
 * web/safe-url.js, public/sw.js and the site gate already re-check the resolved
 * path; this copy (imported by base44/functions/auth-link) did not.
 * Observable: the returned string. Healthy: "/os". Broken: "//evil.com".
 */
test("a resolved path that starts with // falls back (scheme-relative after dot-segment removal)", () => {
  for (const raw of ["/.//evil.com", "/%2e//evil.com", "/.//evil.com/login?x=1", "/./\\evil.com"]) {
    const out = safeNextPath(raw);
    assert.equal(out, "/os", `${JSON.stringify(raw)} -> ${JSON.stringify(out)}`);
    assert.ok(!out.startsWith("//"), `${JSON.stringify(raw)} produced a scheme-relative target`);
  }
});

/* QA-36 survivors. Each names the value that differs between healthy and broken. */

test("an unparseable next falls back instead of being returned raw (catch is fail-closed)", () => {
  // new URL throws on these; a permissive catch would hand the raw string back.
  for (const raw of ["http://[", "https://[::1"]) {
    assert.equal(safeNextPath(raw), "/os", JSON.stringify(raw));
  }
});

test("dots split by a tab or newline are caught after resolution", () => {
  // The raw string has no "..", but the URL parser strips \t and \n, so the
  // resolved search/hash does. Only the post-resolution check sees it.
  assert.equal(safeNextPath("/x?a=.\t."), "/os");
  assert.equal(safeNextPath("/x#.\n."), "/os");
});

test("a mission id cannot inject parameters into the OS deep link", () => {
  // Healthy: the id is percent-encoded, so there is exactly one `view` param.
  const out = safeNextPath("/app?mission=a%26view%3Dsettings");
  assert.equal(out, "/os?view=missions&id=a%26view%3Dsettings");
  const params = new URLSearchParams(out.split("?")[1]);
  assert.deepEqual(params.getAll("view"), ["missions"]);
});

test("next and the mission id are length-capped", () => {
  const long = safeNextPath(`/os?q=${"a".repeat(2000)}`);
  assert.equal(long.length, 500);
  const deep = safeNextPath(`/app?mission=${"m".repeat(1000)}`);
  assert.equal(deep, `/os?view=missions&id=${"m".repeat(200)}`);
});
