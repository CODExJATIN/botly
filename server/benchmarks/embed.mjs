import { pipeline } from "@huggingface/transformers";
import { resolve } from "node:path";
import { writeFileSync } from "node:fs";
import { cases, corpus } from "./datasets/fixtures.mjs";
const model = await pipeline("feature-extraction", resolve(".cache/minilm"), {
  dtype: "q8",
  local_files_only: true,
  session_options: { intraOpNumThreads: 1 },
});
const vectors = {};
for (const text of new Set([
  ...cases.map((c) => c.query),
  ...corpus.map((s) => s.input),
])) {
  vectors[text] = Array.from(
    (await model(text, { pooling: "mean", normalize: true })).data,
  );
}
writeFileSync(".cache/vectors.json", JSON.stringify(vectors));
