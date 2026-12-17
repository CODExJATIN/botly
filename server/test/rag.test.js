import { it, expect, vi } from "vitest";
import { createRetriever, answer } from "../src/modules/rag/index.js";
import { miniLM } from "../src/providers/minilm.js";
import { provider } from "../src/providers/generation.js";
const scope = { tenantId: "a", botId: "b" };
const input = {
  ...scope,
  history: Array(8).fill("previous"),
  message: "help",
  instructions: "friendly",
};
const sources = [...Array(6)].map((_, id) => ({
  ...scope,
  id,
  input: "q",
  output: "a",
  embedding: [[1, 0]],
}));
it("filters before scoring and rejects missing scope", async () => {
  const retriever = createRetriever([
    ...sources,
    { ...sources[0], tenantId: "other" },
    { ...sources[0], botId: "other" },
    { ...scope, embedding: [] },
    { ...scope, embedding: [3] },
  ]);
  const query = { ...scope, embedding: [1, 0], limit: 10 };
  expect((await retriever.search(query)).map((x) => x.id)).toEqual([
    0, 1, 2, 3, 4, 5,
  ]);
  await expect(retriever.search({ ...query, tenantId: "" })).rejects.toThrow(
    "FORBIDDEN",
  );
  await expect(retriever.search({ ...query, embedding: [0] })).rejects.toThrow(
    "RETRIEVAL_FAILED",
  );
});
it("caps production evidence and history and skips generation on empty results", async () => {
  const generate = vi.fn(async () => ({ text: "answer" }));
  const deps = {
    encoder: { embed: async () => [1, 0] },
    retriever: createRetriever(sources),
    generator: { generate },
  };
  const times = {};
  await answer(deps, input, times);
  expect(Object.keys(times)).toEqual(["embedding", "retrieval", "generation"]);
  expect(generate.mock.calls[0][0].evidence).toHaveLength(3);
  expect(generate.mock.calls[0][0].history).toHaveLength(6);
  await expect(
    answer({ ...deps, retriever: createRetriever([]) }, input),
  ).rejects.toThrow("No matching");
  expect(generate).toHaveBeenCalledTimes(1);
});
it("loads one encoder concurrently and preserves batch order", async () => {
  const load = vi.fn(async () => async (t) => Array(384).fill(t.length));
  const model = miniLM("", load);
  const [batch] = await Promise.all([
    model.embedBatch(["ab", "c"]),
    model.embed("def"),
  ]);
  expect(load).toHaveBeenCalledTimes(1);
  expect(batch.map((a) => a[0])).toEqual([2, 1]);
  await expect(
    miniLM("", async () => {
      throw Error();
    }).embed("x"),
  ).rejects.toThrow("EMBEDDING_FAILED");
});
const opts = { key: "test", model: "test", timeout: 100, attempts: 2 };
it.each(["gemini", "mistral", "openrouter"])(
  "normalizes %s and retries only transient failures",
  async (vendor) => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(
        Response.json({
          choices: [{ message: { content: "yes" } }],
          usage: { prompt_tokens: 4, completion_tokens: 2 },
        }),
      );
    expect(await provider(vendor, opts, send).generate(input)).toEqual({
      text: "yes",
      model: "test",
      usage: { input: 4, output: 2 },
    });
    expect(send).toHaveBeenCalledTimes(2);
  },
);
it.each([400, 401, 403, 503])("bounds retries on %s", async (status) => {
  const send = vi.fn(async () => new Response("", { status }));
  await expect(provider("mistral", opts, send).generate(input)).rejects.toThrow(
    "PROVIDER_UNAVAILABLE",
  );
  expect(send).toHaveBeenCalledTimes(status === 503 ? 2 : 1);
});
it("aborts slow calls", async () => {
  const send = (_, o) =>
    new Promise((_, reject) =>
      o.signal.addEventListener("abort", () => reject(Error())),
    );
  await expect(provider("gemini", opts, send).generate(input)).rejects.toThrow(
    "LLM_TIMEOUT",
  );
});

it("routes all configured model names and rejects unknown names", async () => {
  const { generator } = await import("../src/providers/index.js");
  for (const model of ["Gemini", "DeepSeek", "Mistral"])
    expect(generator(model).generate).toBeTypeOf("function");
  expect(() => generator("other")).toThrow("PROVIDER_UNAVAILABLE");
});
