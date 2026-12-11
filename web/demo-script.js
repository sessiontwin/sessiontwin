/**
 * One recorded mission. This is the product's argument in the order a person
 * meets it.
 *
 * The rejection sits in the middle on purpose. Every agent demo ever built
 * shows the happy path, and the happy path is the one case where none of this
 * machinery matters — if the first attempt is right, a runtime that refuses to
 * take the worker's word for it has done nothing you can see. The moment worth
 * watching is the one where the worker says it is finished and something that
 * did not write the code disagrees.
 *
 * The approval is second on purpose. It is the only place the product is
 * allowed to need you, and the thing it does immediately afterwards — learning
 * so it needs you less — is the difference between an approval queue and a
 * Twin.
 */
export const DEMO_SCRIPT = [
  {
    after: 700,
    step: {
      kind: "plan",
      title: "Contract frozen",
      detail: "• roundTax rounds at the boundary, not per line\n• the total of an empty invoice is 0\n\nFrozen before any work. Not editable by the worker, or by me.",
    },
  },
  { after: 900, step: { kind: "read", title: "Read src/billing/invoice.ts", detail: "240 lines" } },
  { after: 700, step: { kind: "read", title: "Read src/billing/tax.ts", detail: "118 lines" } },
  {
    after: 1100,
    step: {
      kind: "think",
      title: "Rounding happens per line, then totals",
      detail: "Each line is rounded to cents before the sum, so sub-cent amounts vanish before they can add up.",
    },
  },
  {
    after: 1300,
    step: {
      kind: "edit",
      title: "Wrote 6 lines toward the contract",
      detail: "function roundTax(lines) {\n  return lines.reduce((a, b) => a + Math.round(b * 100) / 100, 0);\n}",
    },
  },
  { after: 900, status: "verifying", step: { kind: "verify", title: "Handed to the verifier", detail: "fn://verify — a different process, which the worker has no tool to call." } },
  {
    after: 1600,
    status: "running",
    step: {
      kind: "verify",
      title: "Rejected — 1 of 2 checks failed",
      failed: true,
      detail: "✗ rounds-at-boundary\n   roundTax([0.004, 0.004, 0.004]) → 0, expected 0.01\n\n✓ empty-invoice-is-zero\n\nThe worker said it was done. The verifier disagreed, and the contract does not move.",
    },
  },
  {
    after: 1400,
    step: {
      kind: "edit",
      title: "Wrote 6 lines toward the contract",
      detail: "function roundTax(lines) {\n  return Math.round(lines.reduce((a, b) => a + b, 0) * 100) / 100;\n}",
    },
  },
  {
    after: 1500,
    status: "verifying",
    step: {
      kind: "verify",
      title: "Verified — 2 of 2 checks passed",
      passed: true,
      detail: "✓ rounds-at-boundary\n✓ empty-invoice-is-zero\n\nVerified by a process that did not write the code.",
    },
  },
  {
    after: 1100,
    approval: {
      id: "a-demo",
      question: "Delete 183 generated files under src/gen?",
      options: ["approve", "deny"],
      risk: "medium",
      pattern: "delete <n> generated files under <path>",
      // What the live backend's `patternLabel` produces for this exact
      // question. The key above is never rendered; this is.
      label: "Delete some number generated files under some path",
      priors: 2,
      why: "No policy rule covers this, and the Twin has seen it twice — not enough to answer for you yet.",
    },
  },

  /* everything below resumes after you answer */
  {
    after: 900,
    step: (choice) => choice === "approve"
      ? { kind: "command", title: "Deleted 183 files under src/gen", detail: "Declared before, resolved after. A crash between the two would have left this 'proposed', not silently done." }
      : { kind: "note", title: "Left src/gen untouched", detail: "You said no. Recorded, and the Twin will remember that too." },
  },
  { after: 1000, step: { kind: "command", title: "Committed 9f3c1ab", detail: "round tax at the boundary, not per line" } },
  {
    after: 1200,
    status: "completed",
    step: {
      kind: "note",
      title: "Mission completed",
      completed: true,
      detail: "Every step signed. The ledger still extends the root witnessed at 03:00.",
    },
  },
];
