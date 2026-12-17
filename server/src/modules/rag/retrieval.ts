import type { Source, RetrievalProvider } from "./contracts.js";
import { AppError } from "../../shared/errors.js";

export function createRetriever(sources: Source[]): RetrievalProvider {
  return {
    async search({ tenantId, botId, embedding, limit }) {
      if (!tenantId || !botId) throw new AppError("FORBIDDEN");
      const scores = [];
      const norm = Math.sqrt(embedding.reduce((sum, x) => sum + x * x, 0));
      if (!Number.isFinite(norm) || !norm)
        throw new AppError("RETRIEVAL_FAILED");
      for (const source of sources) {
        if (source.tenantId !== tenantId || source.botId !== botId) continue;
        const raw = source.embedding;
        if (!raw?.length) continue;
        const vector = Array.isArray(raw[0]) ? raw[0] : (raw as number[]);
        if (vector.length !== embedding.length) continue;
        let dot = 0,
          squares = 0;
        for (let i = 0; i < vector.length; i++) {
          dot += embedding[i] * vector[i];
          squares += vector[i] * vector[i];
        }
        const score = dot / (norm * Math.sqrt(squares));
        if (Number.isFinite(score))
          scores.push({
            id: source.id,
            input: source.input,
            output: source.output,
            score,
          });
      }
      // Stable sort retains original FAQ order for equal scores.
      return scores.sort((a, b) => b.score - a.score).slice(0, limit);
    },
  };
}
