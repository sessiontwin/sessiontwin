// A node:test reporter for runner-report.mjs: one JSON line per test node
// decides, with its file. A describe is not a test; a failing one is recorded.
export default async function* standInEvents(source) {
  for await (const ev of source) {
    if (ev.type !== "test:pass" && ev.type !== "test:fail") continue;
    const d = ev.data || {};
    const suite = d.details?.type === "suite";
    if (suite && ev.type === "test:pass") continue;
    const status = ev.type === "test:fail" ? "failed" : d.skip ? "pending" : d.todo ? "todo" : "passed";
    yield JSON.stringify({ file: d.file ?? null, name: String(d.name ?? ""), status }) + "\n";
  }
}
