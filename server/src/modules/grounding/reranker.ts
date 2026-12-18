import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { AppError } from "../../shared/errors.js";
import type { Evidence, RankedEvidence, Reranker } from "./contracts.js";

export const rerankerVersion = "msmarco-minilm-l6-a091443-q8-pair256-v1";
const pairLimit = 256;
const batchSize = 8;

export async function verifyReranker(path: string) {
  const manifest = await readFile(
    new URL("../../../benchmarks/reranker.sha256", import.meta.url),
    "utf8",
  );
  for (const line of manifest.trim().split("\n")) {
    const [digest, file] = line.split(/\s+/);
    const hash = createHash("sha256");
    for await (const bytes of createReadStream(
      resolve(path, file.replace(/^\.cache\/reranker\//, "")),
    ))
      hash.update(bytes);
    if (hash.digest("hex") !== digest)
      throw new AppError(
        "CONFLICT",
        "Reranker artifact does not match its manifest",
      );
  }
}
export function eligiblePassages(passages: Evidence[]) {
  const seen = new Set<string>();
  const eligible: Evidence[] = [];
  for (const row of passages.slice(0, 15)) {
    const key = JSON.stringify([
      row.input.normalize("NFC").trim(),
      row.output.normalize("NFC").trim(),
    ]);
    if (seen.has(key)) continue;
    seen.add(key);
    eligible.push(row);
  }
  return eligible;
}
export function order(rows: RankedEvidence[]) {
  return rows
    .sort(
      (a, b) =>
        b.relevance - a.relevance || (a.id < b.id ? -1 : Number(a.id !== b.id)),
    )
    .slice(0, 5);
}
async function openModel(path: string) {
  await verifyReranker(path);
  const { AutoTokenizer, AutoModelForSequenceClassification } =
    await import("@huggingface/transformers");
  const options = { local_files_only: true };
  const [tokenizer, model] = await Promise.all([
    AutoTokenizer.from_pretrained(resolve(path), options),
    AutoModelForSequenceClassification.from_pretrained(resolve(path), {
      ...options,
      dtype: "q8",
      session_options: { intraOpNumThreads: 1 },
    }),
  ]);
  const limit = Math.min(
    pairLimit,
    Number(tokenizer.model_max_length) || pairLimit,
    Number(model.config.max_position_embeddings) || pairLimit,
  );
  return {
    async score(question: string, rows: Evidence[]) {
      const pairs = rows
        .map((row) => ({ row, text: row.input + "\n" + row.output }))
        .filter(
          ({ text }) =>
            tokenizer.encode(question, {
              text_pair: text,
              add_special_tokens: true,
            }).length <= limit,
        );
      const results: RankedEvidence[] = [];
      for (let i = 0; i < pairs.length; i += batchSize) {
        const batch = pairs.slice(i, i + batchSize);
        const inputs = tokenizer(
          batch.map(() => question),
          {
            text_pair: batch.map((x) => x.text),
            padding: true,
            truncation: false,
          },
        );
        const output = await model(inputs);
        const scores = Array.from(output.logits.data, Number);
        if (
          scores.length !== batch.length ||
          scores.some((score) => !Number.isFinite(score))
        )
          throw new AppError("DEPENDENCY_UNAVAILABLE");
        results.push(
          ...batch.map(({ row }, index) => ({
            ...row,
            relevance: scores[index],
          })),
        );
      }
      return order(results);
    },
  };
}

export function localReranker(path: string): Reranker {
  let model: ReturnType<typeof openModel> | undefined;
  let running = 0;
  return {
    async rank(question, passages) {
      if (!passages.length) return [];
      if (running >= 2)
        throw new AppError("DEPENDENCY_UNAVAILABLE", "Reranker is busy");
      running++;
      try {
        model ??= openModel(path).catch(() => {
          model = undefined;
          throw new AppError("DEPENDENCY_UNAVAILABLE", "Reranker unavailable");
        });
        return await (await model).score(question, eligiblePassages(passages));
      } finally {
        running--;
      }
    },
  };
}

const instances = new Map<string, Reranker>();
export function configuredReranker(path: string) {
  let ranker = instances.get(path);
  if (!ranker) {
    ranker = localReranker(path);
    instances.set(path, ranker);
  }
  return ranker;
}
