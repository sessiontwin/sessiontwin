/**
 * Cloud worker prompt — mission goal, contract bar, optional code graph context.
 * Extracted for unit tests; advance/entry.js imports this at tick time.
 */

/** Latest CODE CONTEXT — from a close-time runtime_snapshot OR a mid-run GraphIndexed step. */
export function runtimeCodeContext(steps = []) {
  for (const s of steps) {
    const fromSnap = s.payload?.runtime_snapshot?.code_context;
    if (fromSnap?.lines?.length) return fromSnap;
    const fromGraph = s.payload?.code_context;
    if (fromGraph?.lines?.length) return fromGraph;
  }
  return null;
}

/** True when every check is output_matches and no repo file is in play. */
export function contractIsOutputOnly(contract, mission = null) {
  if (mission?.repo || mission?.path) return false;
  const checks = contract?.checks || [];
  return checks.length > 0 && checks.every((c) => c.kind === "output_matches");
}

function codeContextBlock(codeContext) {
  if (!codeContext?.lines?.length) return "";
  const standing = codeContext.digest === "hire-standing"
    || codeContext.digest === "managed-standing";
  const digest = standing
    ? (codeContext.digest === "managed-standing" ? "managed standing orders" : "hire standing orders")
    : (codeContext.digest ? `graph ${codeContext.digest}` : "code graph");
  const shown = codeContext.shown ?? codeContext.lines.length;
  const tail = codeContext.truncated
    ? `\n(+${codeContext.truncated} more matches not shown — narrow with the graph, not with find)`
    : "";
  const head = standing
    ? `\n\nSTANDING CONTEXT — manager brief (${digest}, ${shown} lines):\n`
    : `\n\nCODE CONTEXT — where the goal lives (${digest}, ${shown} nodes):\n`
      + "Query before you grep: these nodes match the mission goal, ranked by connectivity.\n";
  return head + codeContext.lines.join("\n") + tail;
}

/**
 * @param {object} mission
 * @param {object} contract
 * @param {object|null} lastVerdict
 * @param {{ content?: string, lines?: number }|null} file
 * @param {object|null} [codeContext]
 */
export function promptFor(mission, contract, lastVerdict, file, codeContext = null) {
  const bar = contract.checks.map((c) => {
    const given = c.spec?.given !== undefined ? `\n     given: ${JSON.stringify(c.spec.given)}` : "";
    return `• [${c.id}] ${c.description}${given}`;
  }).join("\n");

  const asks = contract.checks.filter((c) => c.kind === "output_matches");
  const answerBlock = asks.length
    ? `\n\nAfter your code, give the answer your code produces for each input above, in a json block keyed by check id:\n\n\`\`\`json\n{\n${asks.map((c) => `  "${c.id}": <the answer>`).join(",\n")}\n}\n\`\`\`\n\nUse JSON numbers for numbers — "0.44" as a string is a different value from 0.44 and will not match. You are not told what the answers should be; compute them.`
    : "";

  const outputOnlyBlock = asks.length
    ? `\n\nReply with a json block keyed by check id (no source file is in scope):\n\n\`\`\`json\n{\n${asks.map((c) => `  "${c.id}": <the answer>`).join(",\n")}\n}\n\`\`\`\n\nUse JSON numbers for numbers — "0.44" as a string is a different value from 0.44 and will not match.`
    : "";

  const source = file
    ? `\n\nTHE FILE, as it is right now in ${mission.repo}:\n\n${mission.path}\n\`\`\`\n${file.content}\n\`\`\`\n\nReturn the COMPLETE corrected file in one fenced block. It is written to a branch exactly as you give it, so anything you leave out is deleted.`
    : "";

  const graph = codeContextBlock(codeContext);
  const outputOnly = contractIsOutputOnly(contract, mission) && !file;

  if (!lastVerdict) {
    if (outputOnly) {
      return `MISSION: ${mission.goal}${graph}\n\nThe contract is frozen. It will not change:\n${bar}${outputOnlyBlock}`;
    }
    return `MISSION: ${mission.goal}${graph}${source}\n\nThe contract is frozen. It will not change:\n${bar}\n\nProduce the complete work. Put the final source in one fenced block, written out in full.${answerBlock}`;
  }

  const failed = (lastVerdict.results || []).filter((r) => !r.passed);
  if (outputOnly) {
    return `MISSION: ${mission.goal}${graph}\n\nThe verifier rejected your last attempt. This is attempt ${(mission.attempts ?? 0) + 1} of ${contract.budget?.max_attempts ?? 4}.\n\nWhat failed:\n${failed.map((r) => `✗ ${r.id}\n  expected: ${r.expected}\n  actual:   ${r.actual}\n  ${r.detail ?? ""}`).join("\n\n")}\n\nThe contract has not changed and cannot be changed:\n${bar}${outputOnlyBlock}`;
  }
  return `MISSION: ${mission.goal}${graph}\n\nThe verifier rejected your last attempt. This is attempt ${(mission.attempts ?? 0) + 1} of ${contract.budget?.max_attempts ?? 4}.\n\nWhat failed:\n${failed.map((r) => `✗ ${r.id}\n  expected: ${r.expected}\n  actual:   ${r.actual}\n  ${r.detail ?? ""}`).join("\n\n")}\n\nThe contract has not changed and cannot be changed:\n${bar}\n\nFix the cause, not the symptom. Reply with the complete corrected source in one fenced block.${answerBlock}`;
}
