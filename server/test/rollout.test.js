import { it, expect, vi } from "vitest";
import { reference } from "../src/infrastructure/vectors.js";
import { retrieval, pilot } from "../src/infrastructure/rollout.js";
import { runtime } from "../src/infrastructure/runtime.js";
import { AppError } from "../src/shared/errors.js";
it("gates rollout on version, shadows asynchronously and requires explicit fallback", async () => {
  const s = {
    tenantId: "t",
    botId: "b",
    embeddingVersion: "minilm-v1",
    knowledgeVersion: 0,
  };
  const embedding = Array(384).fill(1),
    q = { ...s, embedding, limit: 3 };
  const data = [
    {
      ...s,
      embedding: [embedding],
      input: "question",
      output: "answer",
      id: "a",
    },
  ];
  const config = {
    VECTOR_PROVIDER: "qdrant",
    VECTOR_BATCH_SIZE: 64,
    QDRANT_COLLECTION: "test",
  };
  const r = runtime(config);
  r.store = reference();
  const marker = await pilot(r, s, data);
  const find = vi.spyOn(r.store, "find");
  const run = () => retrieval(r, s, data, marker).search(q);
  expect((await run())[0].id).toBe("a");
  expect(find).toHaveBeenCalledTimes(1);
  find.mockRejectedValue(new AppError("DEPENDENCY_UNAVAILABLE"));
  await expect(run()).rejects.toThrow();
  config.VECTOR_FALLBACK_ENABLED = true;
  expect(await run()).toHaveLength(1);
  find.mockClear();
  await retrieval(r, { ...s, knowledgeVersion: 1 }, data, marker).search(q);
  expect(find).not.toHaveBeenCalled();
  config.VECTOR_PROVIDER = "shadow";
  find.mockImplementation(() => new Promise(() => {}));
  expect(await run()).toHaveLength(1);
  await new Promise((resolve) => setImmediate(resolve));
  expect(find).toHaveBeenCalledOnce();
  config.VECTOR_PROVIDER = "legacy";
  expect(await run()).toHaveLength(1);
  expect(find).toHaveBeenCalledOnce();
});
