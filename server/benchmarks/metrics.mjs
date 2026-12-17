export function metrics(grades, ids) {
  const relevant = Object.keys(grades).filter((id) => grades[id] > 0);
  if (!relevant.length) return null;
  const hits = (k) => ids.slice(0, k).filter((id) => grades[id] > 0).length;
  const rank = ids.findIndex((id) => grades[id] > 0) + 1;
  const dcg = (list) =>
    list
      .slice(0, 5)
      .reduce((sum, g, i) => sum + (2 ** g - 1) / Math.log2(i + 2), 0);
  return {
    recall3: hits(3) / relevant.length,
    recall5: hits(5) / relevant.length,
    precision3: hits(3) / 3,
    mrr: rank ? 1 / rank : 0,
    ndcg5:
      dcg(ids.map((id) => grades[id] ?? 0)) /
      dcg(Object.values(grades).sort((a, b) => b - a)),
  };
}

export function compare(base, candidate) {
  const failures = [],
    deltas = {};
  for (const field of [
    "hardware",
    "dataset",
    "model",
    "node",
    "protocol",
    "samples",
    "scored",
  ])
    if (!base[field] || base[field] !== candidate[field]) failures.push(field);
  for (const name of ["recall3", "recall5", "precision3", "mrr", "ndcg5"]) {
    const delta = candidate.scores[name] - base.scores[name];
    deltas[name] = delta;
    if (!Number.isFinite(delta) || delta < 0) failures.push(name);
  }
  if (!(base.p95 > 0 && candidate.p95 > 0 && candidate.p95 <= base.p95 * 1.1))
    failures.push("p95");
  const ids = Object.keys(base.rankings);
  if (
    ids.length < 200 ||
    ids.length !== Object.keys(candidate.rankings).length ||
    ids.some((id) => !candidate.rankings[id])
  )
    failures.push("case coverage");
  const changed = ids.filter(
    (id) =>
      JSON.stringify(base.rankings[id]) !==
      JSON.stringify(candidate.rankings[id]),
  );
  return { failures, deltas, p95DeltaMs: candidate.p95 - base.p95, changed };
}
