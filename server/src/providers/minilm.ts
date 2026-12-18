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

export async function ingestionEncoder(path: string, maximum = 256) {
  const { pipeline } = await import("@huggingface/transformers");
  const encoder = await pipeline("feature-extraction", resolve(path), {
    dtype: "q8",
    local_files_only: true,
    session_options: { intraOpNumThreads: 1 },
  });
  const configured = [
    maximum,
    Number(encoder.tokenizer.model_max_length),
    Number(encoder.model.config.max_position_embeddings),
  ];
  const limit = Math.min(
    ...configured.filter((x) => Number.isSafeInteger(x) && x > 0),
  );
  const count = (text: string) =>
    encoder.tokenizer.encode(text, { add_special_tokens: true }).length;
  return {
    count,
    limit,
    async batch(texts: string[]) {
      if (texts.some((text) => count(text) > limit))
        throw new AppError(
          "VALIDATION_ERROR",
          "Embedding input exceeds model limits",
        );
      try {
        const out = await encoder(texts, { pooling: "mean", normalize: true });
        const result = out.tolist() as number[][];
        if (
          result.length !== texts.length ||
          result.some(
            (v) =>
              v.length !== 384 ||
              !v.every(Number.isFinite) ||
              Math.abs(Math.hypot(...v) - 1) > 0.001,
          )
        )
          throw new Error("Invalid vectors");
        return result;
      } catch {
        throw new AppError("EMBEDDING_FAILED");
      }
    },
  };
}
