const words = new Intl.Segmenter("und", { granularity: "word" });

export function lexicalText(text: string) {
  const canonical = text.normalize("NFKC").toLowerCase();
  const tokens = [];
  for (const part of canonical.split(/([a-z0-9]+(?:[._-][a-z0-9]+)+)/g)) {
    if (/^[a-z0-9]+(?:[._-][a-z0-9]+)+$/.test(part)) tokens.push(part);
    else
      for (const word of words.segment(part))
        if (word.isWordLike) tokens.push(word.segment);
  }
  return tokens.join(" ");
}
export type Hit = { id: string; hash: string; score: number };
export function fuse(lists: Hit[][], limit = 15) {
  const scores = new Map<string, Hit>();
  for (const hits of lists) {
    const seen = new Set<string>();
    for (const hit of hits.slice(0, 20)) {
      if (seen.has(hit.id)) continue;
      seen.add(hit.id);
      const existing = scores.get(hit.id);
      if (existing && existing.hash !== hit.hash)
        throw new Error("Candidate hash mismatch");
      scores.set(hit.id, {
        ...hit,
        score: (existing?.score ?? 0) + 1 / (60 + seen.size),
      });
    }
  }
  return [...scores.values()]
    .sort(
      (a, b) => b.score - a.score || (a.id < b.id ? -1 : Number(a.id !== b.id)),
    )
    .slice(0, Math.min(limit, 15));
}
