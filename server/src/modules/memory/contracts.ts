import type { GroundedMeta } from "../grounding/contracts.js";
import type { Scope } from "../rag/contracts.js";

export type Mode = "off" | "shadow" | "pilot";
export type Reply = { reply: string; meta?: GroundedMeta };
export type Turn = Reply & {
  revision: number;
  message: string;
  at: Date;
  duration: number;
  model: string;
  embedding: number[];
  request?: { key: string; digest: string; evidenceVersion: string };
};
export type Reference = { revision: number; text: string };
export type Summary = { coveredRevision: number; references: Reference[] };
export type Identity = Scope & { credentialVersion: string; digest: string };
export type Route =
  | { outcome: "standalone"; query: string }
  | { outcome: "clarify" }
  | { outcome: "resolved"; query: string; source: number };
