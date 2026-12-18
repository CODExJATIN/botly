import type { RetrievedChunk } from "../rag/contracts.js";

export const groundedFormat = "grounded-v1";
export const groundedHeader = "X-Botly-Response-Format";
export const outcomes = ["answer", "clarify", "abstain", "restricted"] as const;
export type Outcome = (typeof outcomes)[number];
export type Evidence = RetrievedChunk & {
  label?: string;
  publicUrl?: string;
  aliases?: string[];
};
export type RankedEvidence = Evidence & { relevance: number };
export type Decision = {
  outcome: Outcome;
  evidence: RankedEvidence[];
  question?: string;
};
export type Citation = { number: number; label: string; url?: string };
export type Claim = { text: string; citations: number[] };
export type GroundedMeta = {
  outcome: Outcome;
  citations: Citation[];
  claims: Claim[];
};
export interface Reranker {
  rank(question: string, passages: Evidence[]): Promise<RankedEvidence[]>;
}
