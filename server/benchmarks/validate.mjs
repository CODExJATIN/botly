import assert from "node:assert/strict";
import { cases, corpus } from "./datasets/fixtures.mjs";
const categories = {
  direct: 40,
  paraphrase: 40,
  semantic: 30,
  identifier: 20,
  unanswerable: 25,
  multi: 15,
  ambiguous: 10,
  injection: 10,
  isolation: 10,
};
for (const [category, n] of Object.entries(categories))
  assert(cases.filter((c) => c.category === category).length >= n, category);
for (const list of [cases, corpus])
  assert.equal(new Set(list.map((x) => x.id)).size, list.length);
for (const c of cases) {
  assert(c.query && c.expected && c.botId && c.tenantId);
  assert.equal(c.answerable, Object.keys(c.grades).length > 0);
  if (c.category === "multi") assert(c.history.length);
  if (c.category === "isolation") assert(c.forbidden.length);
  for (const [id, grade] of Object.entries(c.grades))
    assert(
      grade > 0 &&
        corpus.some(
          (s) =>
            s.id === id && s.botId === c.botId && s.tenantId === c.tenantId,
        ),
    );
  for (const id of c.forbidden)
    assert(corpus.some((s) => s.id === id && s.tenantId !== c.tenantId));
}
