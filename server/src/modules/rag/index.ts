import type {
  Scope,
  RetrievalProvider,
  EmbeddingProvider,
  LLMProvider,
} from "./contracts.js";
import { AppError } from "../../shared/errors.js";
export { createRetriever } from "./retrieval.js";
export type * from "./contracts.js";

type Dependencies = {
  encoder: EmbeddingProvider;
  retriever: RetrievalProvider;
  generator: LLMProvider;
};
type Input = Scope & {
  instructions: string;
  history: string[];
  message: string;
};
export async function answer(
  deps: Dependencies,
  input: Input,
  times: Record<string, number> = {},
) {
  async function stage<T>(name: string, run: () => Promise<T>) {
    const start = performance.now();
    try {
      return await run();
    } finally {
      times[name] = performance.now() - start;
    }
  }
  const embedding = await stage("embedding", () =>
    deps.encoder.embed(input.message),
  );
  const evidence = await stage("retrieval", () =>
    deps.retriever.search({ ...input, embedding, limit: 3 }),
  );
  if (!evidence.length)
    throw new AppError("NOT_FOUND", "No matching knowledge");
  const response = await stage("generation", () =>
    deps.generator.generate({
      instructions: input.instructions,
      history: input.history.slice(-6),
      message: input.message,
      evidence: evidence.slice(0, 3),
    }),
  );
  return { response, embedding };
}
