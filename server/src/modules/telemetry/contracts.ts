import type { GroundedMeta, Outcome } from "../grounding/contracts.js";
import type { Vendor } from "../delivery/settings.js";

export type ProviderObservation =
  | { type: "attempt"; vendor: Vendor }
  | { type: "fallback" }
  | { type: "usage"; vendor: Vendor; input: number; output: number };
export type CompletedReply = {
  model: string;
  meta?: GroundedMeta;
  elapsedMs: number;
  retrieverMs?: number;
  event: ProviderObservation[];
  transport: "json" | "stream";
};
export const metricsOutcomes: (Outcome | "legacy")[] = [
  "answer",
  "abstain",
  "clarify",
  "restricted",
  "legacy",
];
