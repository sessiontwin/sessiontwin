import { portraitForAgent } from "./character-portraits.js";

/** Visual only. Cast PNG is how the office is drawn — not a headcount. */
export function lookPortraitSrc(agent) {
  if (!agent) return portraitForAgent("elena", "Elena").src;
  return portraitForAgent(
    agent.agent_id || agent.id || agent.executor_id,
    agent.name,
  ).src;
}
