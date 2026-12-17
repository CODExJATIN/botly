export const cosineSimilarity = (vecA, vecB) => {
  const flatVecA = vecA.flat();
  const flatVecB = vecB.flat();

  const dot = flatVecA.reduce((sum, val, i) => sum + val * flatVecB[i], 0);
  const normA = Math.sqrt(flatVecA.reduce((sum, val) => sum + val ** 2, 0));
  const normB = Math.sqrt(flatVecB.reduce((sum, val) => sum + val ** 2, 0));

  return dot / (normA * normB);
};

// Frozen from 6970f34 chatWithBot. Offline scoring retains two extra ranks.
export function original(sources, query) {
  return sources
    .filter((ctx) => ctx.embedding)
    .map((ctx) => ({
      ...ctx,
      score: cosineSimilarity(query.embedding, ctx.embedding),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, query.limit);
}
