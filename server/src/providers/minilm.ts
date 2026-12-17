import { resolve } from "node:path";
import type { EmbeddingProvider } from "../modules/rag/index.js";
import { AppError } from "../shared/errors.js";

async function initialize(path: string) {
  const { pipeline } = await import("@huggingface/transformers");
  const encoder = await pipeline("feature-extraction", resolve(path), {
    dtype: "q8",
    local_files_only: true,
    session_options: { intraOpNumThreads: 1 },
  });
  return async (text: string) =>
    Array.from(
      (await encoder(text, { pooling: "mean", normalize: true })).data,
      Number,
    );
}
export function miniLM(path: string, load = initialize): EmbeddingProvider {
  let model: ReturnType<typeof initialize> | undefined;
  async function embed(text: string) {
    try {
      model ??= load(path).catch((error) => {
        model = undefined;
        throw error;
      });
      const output = await (await model)(text);
      if (output.length !== 384 || !output.every(Number.isFinite))
        throw new Error();
      return output;
    } catch {
      throw new AppError("EMBEDDING_FAILED");
    }
  }
  return {
    embed,
    async embedBatch(texts) {
      const output = [];
      for (const text of texts) output.push(await embed(text));
      return output;
    },
  };
}
