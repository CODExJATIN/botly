import { rerankerVersion } from "./reranker.js";

export const profile = {
  version: "en-minilm-grounding-v1",
  language: "en",
  model: rerankerVersion,
  retrieval: "phase4-minilm-hybrid-v1",
  // Logits calibrated on the product-family calibration split in phase5.mjs.
  answer: 0.75,
  clarify: -3,
  deadlineMs: 350,
} as const;

export function supportsLanguage(language: string | undefined | null) {
  return /^(?:english|en(?:[-_]us|[-_]gb)?)$/i.test(
    language?.trim() ?? "English",
  );
}
