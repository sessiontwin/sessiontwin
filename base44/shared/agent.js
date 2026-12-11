/**
 * Talking to an agent, without betting the runtime on an ambiguity.
 *
 * `addMessage()` is documented as returning an `AgentMessage` whose `role` may be
 * `"user" | "assistant" | "system"`. Whether that is the message you just posted or
 * the agent's answer is not stated, and the two possibilities are not close: if it
 * is the former, every caller that treats it as the reply parses its own prompt.
 * That failure is silent — the worker appears to produce nothing, the runtime
 * records "no work delivered", and the mission burns its repair budget on a bug
 * that does not exist.
 *
 * So this does not rely on the return value at all. It posts, then re-reads the
 * conversation and takes the last assistant turn. Correct under either reading,
 * and it costs one extra read.
 */

export class AgentSaidNothing extends Error {
  constructor(agent) {
    super(`${agent} produced no assistant message`);
    this.name = "AgentSaidNothing";
  }
}

/** Flatten whatever shape a message's content arrives in. */
function textOf(message) {
  const c = message?.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((p) => (typeof p === "string" ? p : p?.text ?? "")).join("");
  return "";
}

/**
 * Post a turn and return the agent's reply text.
 *
 * @param {any} sr  a service-role base44 client
 * @param {{id: string, agent_name?: string}} conversation
 * @param {string} content
 * @returns {Promise<string>}
 */
export async function ask(sr, conversation, content) {
  const before = (await sr.agents.getConversation(conversation.id))?.messages?.length ?? 0;

  await sr.agents.addMessage(conversation, { role: "user", content });

  const after = await sr.agents.getConversation(conversation.id);
  const messages = after?.messages ?? [];

  // Only turns that arrived after ours, so a conversation being reused for a
  // repair round cannot hand back the previous round's answer — which would look
  // exactly like the worker repeating itself and never converging.
  const fresh = messages.slice(before).filter((m) => m.role === "assistant");
  const reply = fresh[fresh.length - 1] ?? null;

  const text = textOf(reply).trim();
  if (!text) throw new AgentSaidNothing(conversation.agent_name ?? "the agent");
  return text;
}

/**
 * The body of a `functions.invoke()` result.
 *
 * The SDK resolves to a wrapper — the documented example reads
 * `result.data.total`, not `result.total`. Reading the wrong level yields
 * `undefined` rather than an error, so a mission that fully passed its contract
 * would simply never be marked complete, forever, with nothing in the logs.
 *
 * Accepts either shape so that a change in the SDK does not silently reintroduce
 * the same bug.
 *
 * @param {any} result
 */
export function body(result) {
  if (result && typeof result === "object" && "data" in result) return result.data;
  return result;
}
