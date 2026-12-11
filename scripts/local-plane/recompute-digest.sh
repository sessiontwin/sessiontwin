#!/usr/bin/env bash
# Recompute the knowledge-pack digest of a materialized `.claude/skills` tree
# WITHOUT running a line of morning's code.
#
# WHY A SECOND IMPLEMENTATION, IN A DIFFERENT LANGUAGE.
#
# `packDigest()` (morning/lib/knowledge-pack.js:155) is cited by a Verdict as
# "which knowledge was in effect for this mission". A digest only the program
# that wrote the files can compute is not evidence of anything — it is the
# writer agreeing with itself. This is `shasum` and `cat` (plus a node sort,
# see ORDERING), so anyone holding THIS repository can check the number the
# cloud was told — which today means SessionTwin, not a customer.
#
# THE ALGORITHM, RESTATED FROM THE SOURCE:
#
#   sha256( for each file, in sorted order:  rel-path  NUL  bytes  NUL )
#
# The path is hashed as well as the content, deliberately — knowledge-pack.js
# says why: "two packs whose files are the same bytes under different names are
# not the same instructions to an agent that reads them by name."
#
# WHICH IS WHY `find … | sort | xargs cat | shasum -a 256` CANNOT MATCH IT.
# That one-liner hashes content only. It is computed here too, and printed as
# `content_only_digest`, so the difference is a measured fact in the output
# rather than a surprise later. The correct response to the disagreement is
# this file, not a weaker digest.
#
# ORDERING. morning sorts by `rel.localeCompare(...)` (readPackFiles in
# morning/lib/knowledge-pack.js), so this sorts through `node -e` with the same
# comparator — the ORDER is borrowed from node, the hashing is still `shasum`,
# and no line of morning's code runs. Until 2026-10-11 this used
# `LC_ALL=C sort` (bytewise) and claimed the two orders agreed for ASCII
# slugs. They do not: bytewise `S` sorts before every lowercase letter, so a
# skill's own `SKILL.md` beside a `reference.md` hashed in a different order
# and printed a false DIGEST MISMATCH. Graded by
# test/a-pack-digest-recomputed-in-shell-sorts-the-way-morning-does.test.js.
#
# INTERNAL. This script lives in the sessiontwin repository and ships in no
# customer package, so the mission page does not offer it to customers.
#
#   ./recompute-digest.sh <repo>     → one JSON object on stdout
set -euo pipefail

REPO="${1:-}"
[ -n "$REPO" ] || { echo "usage: recompute-digest.sh <repo>" >&2; exit 2; }

ROOT="$REPO/.claude/skills"

if [ ! -d "$ROOT" ]; then
  printf '{"pack_digest":null,"content_only_digest":null,"files":[]}\n'
  exit 0
fi

# Relative to the skills root, which is what `readPackFiles(dir)` hands
# `packDigest` as `rel`. Sorted with localeCompare; see ORDERING above.
RELS="$(cd "$ROOT" && find . -type f | sed 's|^\./||' | node -e '
  const rels = require("fs").readFileSync(0, "utf8").split("\n").filter(Boolean);
  rels.sort((a, b) => a.localeCompare(b));
  if (rels.length) process.stdout.write(rels.join("\n") + "\n");
')"

if [ -z "$RELS" ]; then
  printf '{"pack_digest":null,"content_only_digest":null,"files":[]}\n'
  exit 0
fi

PACK="$(
  cd "$ROOT"
  while IFS= read -r rel; do
    printf '%s' "$rel"
    printf '\000'
    cat -- "$rel"
    printf '\000'
  done <<<"$RELS" | shasum -a 256 | awk '{print $1}'
)"

# The founder's proposed one-liner, verbatim, so both numbers are on the record.
CONTENT_ONLY="$(
  cd "$REPO"
  find .claude/skills -type f | LC_ALL=C sort | tr '\n' '\0' | xargs -0 cat | shasum -a 256 | awk '{print $1}'
)"

FILES="$(printf '%s\n' "$RELS" | sed 's|^|.claude/skills/|' \
  | sed 's/\\/\\\\/g; s/"/\\"/g; s/^/"/; s/$/"/' | paste -sd, -)"

printf '{"pack_digest":"sha256:%s","content_only_digest":"sha256:%s","files":[%s]}\n' \
  "$PACK" "$CONTENT_ONLY" "$FILES"
