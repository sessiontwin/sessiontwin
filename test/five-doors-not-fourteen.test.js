/**
 * The sidebar was an org chart: six groups, fourteen entries, all of them on
 * screen at all times. It showed how the system is built rather than what the
 * founder came to do, and the cost of every destination was paid on every
 * screen whether or not it was the one the user needed.
 *
 * Five primaries first; six now (founder, 2026-09-05 soft look): Chat was
 * promoted out of People to its own door — "one screen, one conversation" —
 * and Overview lost its Brief chip because Brief itself became the one floor
 * a founder needs, the second dashboard door being the "two doors, one
 * template" complaint in miniature. `overview` keeps its section id
 * (VALID_SECTIONS/RENDERED_SECTIONS) and every old deep link that names it
 * still renders — it is just no longer a nav destination, by direct founder
 * instruction rather than an accidental drop.
 *
 * The rest still exist, keep their section ids, and are revealed under the
 * primary they belong to. This pins the shape — and, more importantly, pins
 * that no OTHER reorganisation removes anything further. A future edit that
 * quietly drops a section to make the sidebar look tidier goes red here, and
 * `every-sidebar-door-opens-on-a-phone` still derives every id from the same
 * block.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "src/pages/OS.runtime.jsx"), "utf8");
const navBlock = src.slice(src.indexOf("const NAV_GROUPS"), src.indexOf("const VALID_SECTIONS"));

const primaries = [...navBlock.matchAll(/primary: \{ id: "([a-z]+)"/g)].map((m) => m[1]);
const allIds = [...navBlock.matchAll(/\{ id: "([a-z]+)", label:/g)].map((m) => m[1]);

describe("six doors, not fourteen", () => {
  it("exactly six primaries, in the order the company runs in", () => {
    assert.deepEqual(primaries, ["brief", "decisions", "missions", "employees", "chat", "connections"]);
  });

  it("the reorganisation removed no destination it did not name", () => {
    // Every section that had a sidebar door before still has one, with the
    // one deliberate exception the soft-look pass named: `overview` lost its
    // Brief chip on purpose (see file header). If a later edit drops anything
    // ELSE to slim the nav, this names it.
    const before = [
      "brief", "objectives", "superagents", "employees", "chat",
      "missions", "customers", "social", "decisions", "connections", "memory", "policies",
    ];
    const missing = before.filter((id) => !allIds.includes(id));
    assert.deepEqual(missing, [], `these doors were dropped by the reorganisation: ${missing.join(", ")}`);
  });

  it("Hire is a standing action, reachable without opening a group", () => {
    // Hire spent one commit as a child under People. `e2e:os-browser` caught
    // what that cost — it went from one click anywhere to two behind an open
    // group — so it left the five doors and became a standing action in the
    // nav foot. It is a verb, not a place. This is a stronger guarantee than
    // the nav-child assertion it replaces: it must be outside any group.
    assert.doesNotMatch(navBlock, /action: "hire"/, "Hire is not a nav destination");
    assert.match(src, /className="nav-item nav-action"[\s\S]{0,120}openHire\(null\)/);
    // and the People page offers it where the empty state asks for it
    const people = readFileSync(join(root, "src/components/os/views/EmployeesView.jsx"), "utf8");
    assert.match(people, /onHire/);
  });

  it("Formation survived as a child, not a casualty", () => {
    assert.match(src, /to="\/formation"/);
  });

  it("children render only under the open group", () => {
    assert.match(src, /const open = navActive\(g\.primary\.id\)/);
    assert.match(src, /\{open && g\.items\.map\(/);
    // Formation is a child too — it must not outlive its group being closed.
    assert.match(src, /\{open && g\.label === "People" &&/);
  });

  it("the Needs You badge still rides the primary", () => {
    assert.match(navBlock, /primary: \{ id: "decisions", label: "Needs You", badge: true \}/);
    assert.match(src, /g\.primary\.badge && pendingCount > 0/);
  });
});
