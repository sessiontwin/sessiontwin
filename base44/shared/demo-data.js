/**
 * A written script, with real cryptography over it. Not a run that happened.
 *
 * Be exact about which half is which, because the difference is the product:
 *
 *   the events   are invented. The ten rows below were typed by a person. No
 *                mission ever produced this sequence.
 *   the crypto   is real. Keys, signatures, leaf hashes and the Merkle root are
 *                computed at load time by the same modules the backend runs, so
 *                a visitor can edit a byte in the console and watch the verdict
 *                follow the data rather than a flag.
 *
 * This docstring previously said "one real overnight run". That was false —
 * no overnight run has ever happened, and the longest real mission to date is
 * seconds long. In a product whose entire thesis is that unverifiable claims
 * are the problem, that sentence was the worst line in the repository.
 *
 * Real ledgers live on the backend and are exhibited by `app.html`. This exists
 * only so the tamper demo works with no network and no account.
 */
import { stepMessage, stepLeaf } from "./steps.js";
import { generateIdentity, sign, fingerprint } from "./sign.js";
import { root } from "./merkle.js";

const MISSION = "m-demo";

const SCRIPT = [
  ["plan", "Contract frozen", "• roundTax rounds at the boundary, not per line\n• the total of an empty invoice is 0"],
  ["read", "Read src/billing/invoice.ts", "240 lines"],
  ["read", "Read src/billing/tax.ts", "118 lines"],
  ["edit", "Wrote 6 lines toward the contract", "function roundTax(lines){ return lines.reduce((a,b)=>a+Math.round(b*100)/100,0); }"],
  ["verify", "Rejected — 1 of 2 checks failed", "✗ rounds-at-boundary\n   roundTax([0.004,0.004,0.004]) → 0, expected 0.01"],
  ["edit", "Wrote 6 lines toward the contract", "function roundTax(lines){ return Math.round(lines.reduce((a,b)=>a+b,0)*100)/100; }"],
  ["verify", "Verified — 2/2 checks passed", "✓ rounds-at-boundary\n✓ empty-invoice-is-zero"],
  ["approval", "You answered: approve", "Delete 183 generated files under src/gen?"],
  ["command", "Committed 9f3c1ab", "round tax at the boundary, not per line"],
  ["note", "Mission completed", "9 steps, 2 attempts, verified by a process that did not write the code."],
];

/**
 * @param {number} [checkpointAt] size at which the witness recorded a root
 */
export async function demoLedger(checkpointAt = 7) {
  const { publicJwk, privateKey } = await generateIdentity();
  const signer = await fingerprint(publicJwk);

  const steps = [];
  for (let seq = 0; seq < SCRIPT.length; seq++) {
    const [kind, title, detail] = SCRIPT[seq];
    const base = { seq, mission_id: MISSION, kind, title, detail, state: "done", payload: {} };
    steps.push({ id: `demo-${seq}`, ...base, signer, signature: await sign(privateKey, stepMessage(base)) });
  }
  for (const s of steps) s.leaf_hash = await stepLeaf(s);

  const witnessed = [];
  for (const s of steps.slice(0, checkpointAt)) witnessed.push(await stepLeaf(s));

  return {
    mission_id: MISSION,
    steps,
    identities: [{ fingerprint: signer, public_jwk: publicJwk, label: "sessiontwin runtime" }],
    checkpoints: [{ mission_id: MISSION, size: checkpointAt, root: await root(witnessed), note: "nightly witness" }],
    privateKey,
  };
}
