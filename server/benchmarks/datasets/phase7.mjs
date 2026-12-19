// Independent conversations, frozen before tuning. Keep the Phase 6 corpus
// available for paired grounding and conversational regression checks.
import { cases as phase6 } from "./phase6.mjs";
export const cases = Object.freeze([
  ...phase6.map((row) => ({ ...row, eligible: false })),
  ...Array.from({ length: 25 }, (_, index) => {
    const code = "P-" + (1000 + index * 7);
    const query = `Where is the filter for ${code}?`;
    return [
      { id: code + "-repeat", slice: "approved", query, eligible: true, outcome: "answer", evidence: code },
      { id: code + "-near", slice: "near-match", query: query.replace("?", "!"), eligible: false, outcome: "answer", evidence: code },
    ];
  }).flat(),
]);
