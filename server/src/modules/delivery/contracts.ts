import type { GroundedMeta } from "../grounding/contracts.js";

export const protocol = "botly-sse-v1";
export const progressStages = ["retrieval", "generation", "delivery"] as const;
export type Stage = (typeof progressStages)[number];
export type Final = { reply: string; token: string; meta: GroundedMeta };
export type Delivery = {
  signal: AbortSignal;
  accepted: () => void;
  progress: (stage: Stage) => void;
};
