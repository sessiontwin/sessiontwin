/**
 * DOES THIS TEXT SAY THAT SOMEONE OTHER THAN THE WORKER CHECKED THE WORK?
 *
 * One claim, many wordings. The guards that refused it each matched the word
 * their author had just removed — /verif/i over the Twin's heading,
 * /independent/i over the Brief's FAIL sentence, /independen/ over the base44
 * memory row — and the verifier on 2c4e7ac reworded each one past its guard
 * with the suite green (rule 9):
 *
 *   M20  "Independently checked work"
 *   M23  "A checker separate from the worker found the work did not pass."
 *   M29  "…was achieved and checked by a separate verifier"
 *
 * So the guards share this one reading of the CLAIM: a party apart from the
 * worker — independent, separate, distinct, third-party, external,
 * impartial, someone else, another checker, not the worker — and the two old
 * forms that said it without any of those words ("confirmed the work", "not
 * the worker's own"). Whitespace, line breaks and markdown emphasis are
 * removed before matching, the three ways a prose guard here was defeated.
 *
 * It is a reader of meaning only as far as its list reaches, and that is why
 * every guard that uses it ALSO pins its sentence exactly: this catches the
 * claim reaching a sentence nobody pinned; the pin catches a rewording this
 * list has not met. `test/a-claim-of-a-separate-checker-is-caught-however-it-is-worded.test.js`
 * proves it against each restatement above and against the honest sentences
 * it must leave alone.
 *
 * A NEGATED claim ("nothing shows that a credential separate from the
 * worker's checked the work") matches too. That is deliberate: the guards ask
 * it only of sentences that must not touch the subject at all — a FAIL line, a
 * heading, a memory row.
 */

const CLAIMS = [
  /\bindependen/i,
  /\bseparate(ly)?\b/i,
  /\bdistinct\b/i,
  /\bthird[\s-]*part(y|ies)\b/i,
  /\bexternal(ly)?\b/i,
  /\bimpartial/i,
  /\bunbiased\b/i,
  /\bneutral\s+(party|checker|reviewer|verifier|grader)\b/i,
  /\bsomeone\s+else\b/i,
  /\bsomebody\s+else\b/i,
  /\banother\s+(party|agent|credential|checker|reviewer|verifier|grader|machine)\b/i,
  /\b(other\s+than|apart\s+from|outside(\s+of)?|not|never)\s+(by\s+)?the\s+workers?\b/i,
  /\bconfirmed\s+the\s+work\b/i,
];

/** The text as a reader sees it: one line, single spaces, no emphasis marks. */
export function asRead(text) {
  return String(text ?? "").replace(/[*_`~]+/g, "").replace(/\s+/g, " ").trim();
}

/** The first pattern the text matches, or null when it claims no separate checker. */
export function separateCheckerClaim(text) {
  const read = asRead(text);
  const hit = CLAIMS.find((re) => re.test(read));
  return hit ? String(hit) : null;
}
