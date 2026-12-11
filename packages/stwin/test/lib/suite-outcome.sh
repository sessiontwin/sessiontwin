# What a suite run actually did — green, red, or never finished.
#
# WHY THIS IS ITS OWN FILE. P4 ran `npm test`, saw a non-zero exit, and reported
# "the suite is not green". On 2026-08-25 that sentence was false: the run had
# been KILLED partway — 6045 lines of TAP, last line `ok 157`, no `# tests`
# summary, and not one `not ok` anywhere. The gate's own excerpt printer, which
# exists so a CI log names the failing tests, printed nothing, because there
# were none to name. The operator got a bare verdict with no evidence, about a
# product that was in fact green (2165/2165, measured alone minutes later).
#
# The runtime this gate tests refuses to collapse "I could not measure" into "it
# failed" — PASS, FAIL, INCONCLUSIVE and ABANDONED are four answers, not two.
# The gate gets no exemption from the rule it enforces.
#
# A truncated run is the NORMAL failure on this machine, not an exotic one: a
# repo in iCloud Drive can see `fileproviderd` sustain ~60% CPU and load near 30
# during a suite run. Reporting that as a red product would send whoever
# reads it hunting a defect that is not there.

# suite_outcome <tap-file> <exit-code>
#   echoes: green | red | unfinished
#
# The summary line is the authority, not the exit code. `node --test` prints
# `# tests N` when it completes, whatever the verdict; if that line is absent the
# runner did not reach the end, and no count it produced can be trusted.
suite_outcome() {
  local file="$1" code="$2"
  if ! grep -qE '^# tests [0-9]+' "$file" 2>/dev/null; then
    echo unfinished; return
  fi
  if [ "$code" -eq 0 ]; then echo green; else echo red; fi
}

# suite_truncation_note <tap-file>
#   One line of evidence for an unfinished run: how far it got, and where it
#   stopped. Without this the report is an assertion; with it, it is a reading.
suite_truncation_note() {
  local file="$1"
  local lines last ran
  lines="$(wc -l < "$file" 2>/dev/null | tr -d ' ')"
  ran="$(grep -cE '^ok [0-9]+ ' "$file" 2>/dev/null || echo 0)"
  last="$(tail -1 "$file" 2>/dev/null | cut -c1-100)"
  echo "no '# tests' summary — the runner did not finish: ${lines:-0} lines, ${ran:-0} top-level tests reached, last line: ${last}"
}
