/**
 * DEVICE PAIRING — THE CODE IS TYPED FROM THEIR MACHINE, NOT CARRIED IN BY A LINK
 * (security audit 2026-11-13, SEC-12 client half / team note T3-01).
 *
 * `device_code_start` is unauthenticated: anyone can start a pairing, choose
 * the machine's name, and mail the owner `/settings?pair=<their code>`. The
 * approval page pre-filled the field from that `pair` value, so the attack was
 * one "Check code" and one "Approve" away from handing the stranger's machine
 * the company's CLI credential. Now `pair` only opens the page; the field
 * starts empty and the ONLY thing that writes it is their typing.
 *
 * Distinguishing observable: the code field's initial state and its writers.
 * Base: `useState(() => codeFromSearch(location.search))` — the link's code.
 * Fixed: `useState("")`, and `setCode` is called only from the input's onChange.
 *
 * Source scan, as the page's other suite (a-mac-is-approved-by-its-owner-…)
 * does: the page is JSX and no browser journey drives it. NOT MEASURED: the
 * page in a browser. The plane still accepts any code the owner types; the
 * server half (requester details, notify-on-approve) is supabase/'s.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { blankComments } from "./tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const page = blankComments(readFileSync(join(ROOT, "src/pages/ApproveMac.jsx"), "utf8"));

describe("the approval field is never filled from the URL", () => {
  it("the code starts empty", () => {
    assert.ok(page.includes("export default function ApproveMac"), "HARNESS: the page is not where this suite looks");
    assert.match(page, /const \[code, setCode\] = useState\(""\);/,
      "the code field's initial value is not empty — a link can carry a stranger's code into it");
  });

  it("only their typing writes it", () => {
    const writes = [...page.matchAll(/setCode\(([^)]*)\)/g)].map((m) => m[1]);
    assert.ok(writes.length >= 1, "HARNESS: no setCode call found — the field cannot be typed into");
    assert.deepEqual([...new Set(writes)], ["e.target.value"],
      `setCode is called with something other than what the user typed: ${writes.join(" | ")}`);
  });

  it("the page does not read the link's code at all", () => {
    assert.doesNotMatch(page, /codeFromSearch|PAIR_PARAM|URLSearchParams|get\(\s*["']pair["']\s*\)/,
      "the page reads the `pair` value from the URL");
  });

  it("the user is told to type the code from their own machine's screen", () => {
    assert.match(page, /Type the code shown on your own machine/);
  });

  it("the requester details the plane returns are all shown", () => {
    for (const field of ["machine_label", "requested_at", "expires_at", "company", "user_code", "grants"]) {
      assert.match(page, new RegExp(`waiting\\.${field}`), `the plane returns ${field} and the page hides it`);
    }
  });

  it("the machine tells them to TYPE the code, not to check that it shows", () => {
    const cli = readFileSync(join(ROOT, "packages/morning/lib/device-connect.js"), "utf8");
    assert.ok(cli.includes("s.user_code"), "HARNESS: the connect instructions are not where this suite looks");
    assert.doesNotMatch(cli, /Check the code shows/, "the machine still says the link fills the code in");
    assert.match(cli, /Type this code on that page/);
  });
});
