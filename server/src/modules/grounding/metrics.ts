import { Counter, Registry } from "prom-client";
export const groundingRegistry = new Registry();
const registers = [groundingRegistry];
export const groundingOutcomes = new Counter({
  name: "botly_grounding_outcomes_total",
  help: "Grounding decisions",
  labelNames: ["mode", "outcome"],
  registers,
});
export const invalidCitations = new Counter({
  name: "botly_grounding_invalid_citations_total",
  help: "Generated answers rejected by citation validation",
  registers,
});
