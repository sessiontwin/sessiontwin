/**
 * One `morning watch` worker, reduced to the thing it does to cloud.json.
 *
 * Every successful cloud call ends in `noteCloudSuccess()`. Two launchd workers
 * on one machine — the configuration that erased the founder's credential on
 * 2026-08-11 — are two of these, 15 seconds apart. This runs them back to back
 * so the same interleaving is reached in a second instead of overnight.
 *
 * A separate PROCESS, not a thread: the defect is two processes read-modify-
 * writing one file, and nothing inside one process can stand in for that.
 */
const [, , libPath, iterStr] = process.argv;
const cloud = await import(libPath);
const iters = Number(iterStr);
for (let i = 0; i < iters; i++) cloud.noteCloudSuccess();
