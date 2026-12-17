import { it, expect, vi } from "vitest";
import { scoped } from "../src/infrastructure/vectors.js";
import { cache } from "../src/infrastructure/cache.js";
const owner = {
  tenantId: "a:b",
  botId: "c",
  knowledgeVersion: 1,
  embeddingVersion: "minilm-v1",
};
const vector = Array(384).fill(1);
const access = vi.fn();
const store = scoped(
  { put: access, find: access, count: access, remove: access },
  owner,
);
const client = cache({ get: access, set: access, del: access }, "test", access);
for (const [name, fn] of Object.entries({
  search: (s) => store.search(s, vector, 1),
  count: (s) => store.count(s),
  write: (s) => store.upsert(s, []),
  payload: (s) => store.upsert(owner, { payload: s, vector }),
  source: (s) => store.deleteSource(s, "0"),
  bot: (s) => store.deleteBot(s),
  read: (s) => client.get(owner, s, 1),
  set: (s) => client.set(owner, s, 1, "model"),
  invalidate: (s) => client.invalidate(owner, s, 1),
})) {
  it.each([
    undefined,
    {},
    { ...owner, tenantId: "foreign" },
    { ...owner, botId: "foreign" },
    { ...owner, tenantId: "a", botId: "b:c" },
    { ...owner, knowledgeVersion: 0 },
    { ...owner, embeddingVersion: "other" },
  ])(name + " denies forged scope %# before I/O", async (s) => {
    await expect(fn(s)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(access).not.toHaveBeenCalled();
  });
}
