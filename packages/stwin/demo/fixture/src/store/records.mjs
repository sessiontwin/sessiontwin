// Rows as they come back from the database.
//
// A token row stores the length of its secret in an integer column; the
// secret itself lives in the vault. Nothing in this module allocates bytes,
// so a mechanical migration never touches this file — which is exactly why
// that migration is dangerous.

export function loadToken(subject = "u1") {
  return { sub: subject, secret: 16 };
}

export function loadJob(name = "nightly") {
  return { name, message: "eyJuYW1lIjoibmlnaHRseSIsImV2ZXJ5IjoiMjRoIn0=" };
}
