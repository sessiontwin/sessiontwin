/**
 * Base44 SDK helpers — unwrap invoke envelopes so `{ data }` never silently breaks UI.
 */

/** @param {any} result */
export function fnBody(result) {
  if (result && typeof result === "object" && "data" in result) return result.data;
  return result;
}

function invokeError(err) {
  const data = err?.response?.data;
  const msg = data?.error || data?.message || err?.message || String(err);
  const hint = data?.hint ? ` ${data.hint}` : "";
  const e = new Error(`${msg}${hint}`.trim());
  e.cause = err;
  e.data = data;
  return e;
}

/** @param {any} client @param {string} name @param {object} [data] */
export async function invoke(client, name, data) {
  try {
    return fnBody(await client.functions.invoke(name, data ?? {}));
  } catch (err) {
    throw invokeError(err);
  }
}
