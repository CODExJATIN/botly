import type { Location } from "../ingestion/store.js";
export type Scope = { botId: string; tenantId: string };
export type Source = Scope & {
  id: string;
  input: string;
  output: string;
  embedding: number[] | number[][];
};
export type RetrievedChunk = Pick<Source, "id" | "input" | "output"> & {
  score: number;
  sourceId?: string;
  location?: Location;
};
export type RetrievalQuery = Scope & {
  embedding: number[];
  limit: number;
  grounding?: boolean;
  degraded?: () => void;
  signal?: AbortSignal;
};
export interface RetrievalProvider {
  search(query: RetrievalQuery): Promise<RetrievedChunk[]>;
}
export interface EmbeddingProvider {
  embed(text: string): Promise<number[]>;
  embedBatch(texts: string[]): Promise<number[][]>;
}
export type GenerationRequest = {
  instructions: string;
  evidence: RetrievedChunk[];
  history: string[];
  message: string;
  resolved?: string;
  grounding?: { repair: boolean };
  signal?: AbortSignal;
};
export type GenerationResponse = {
  text: string;
  model: string;
  usage?: { input: number; output: number };
};
export interface LLMProvider {
  generate(request: GenerationRequest): Promise<GenerationResponse>;
}
