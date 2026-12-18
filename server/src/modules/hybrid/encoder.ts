import { resolve } from "node:path";
import { env } from "../../config/env.js";
import { AppError } from "../../shared/errors.js";
import { splitSection } from "../ingestion/chunking.js";
import { ingestionEncoder } from "../../providers/minilm.js";
import { digest, type ModelName, type Passage } from "./contracts.js";
import { verifyE5 } from "./e5-artifacts.js";

async function openModel(model: ModelName) {
  const path = model === "e5" ? env.HYBRID_E5_MODEL_PATH : env.MODEL_PATH;
  if (model === "e5") await verifyE5(path);
  const local = await ingestionEncoder(
    resolve(path),
    model === "e5" ? 512 : 256,
  );
  const passage = (text: string) =>
    model === "e5" ? "passage: " + text : text;
  const query = (text: string) => (model === "e5" ? "query: " + text : text);
  const count = (text: string) => local.count(passage(text));
  return {
    async query(text: string) {
      const [vector] = await local.batch([query(text)]);
      return vector;
    },
    async passages(texts: string[]) {
      return local.batch(texts.map(passage));
    },
    segments(input: Passage) {
      const prefix = input.input;
      const full = prefix ? prefix + "\n\n" + input.output : input.output;
      if (count(full) <= local.limit) return [input];
      // Preserve the original source even when a long title must also be split.
      const repeatTitle = count(prefix) + 40 < local.limit;
      const parts = splitSection(
        {
          title: repeatTitle ? prefix : "",
          content: repeatTitle ? input.output : full,
          headings: input.headings,
          record: 0,
        },
        count,
        local.limit,
      );
      return parts.map((output, index) => ({
        ...input,
        id: digest([input.id, index]),
        input: repeatTitle ? prefix : "",
        output,
      }));
    },
  };
}
const models = new Map<ModelName, ReturnType<typeof openModel>>();
export function hybridEncoder(model: ModelName) {
  let loaded = models.get(model);
  if (!loaded) {
    loaded = openModel(model).catch(() => {
      models.delete(model);
      throw new AppError("EMBEDDING_FAILED", "Hybrid model unavailable");
    });
    models.set(model, loaded);
  }
  return loaded;
}
