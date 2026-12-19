import { ProviderFailure } from "../delivery/failure.js";
import type { Delivery } from "../delivery/contracts.js";
import { AppError } from "../../shared/errors.js";
import type {
  EmbeddingProvider,
  LLMProvider,
  RetrievalProvider,
  Scope,
} from "../rag/contracts.js";
import { assertVerifiedRanking, decide, restricted } from "./policy.js";
import { extractAnswer, validateAnswer } from "./citations.js";
import type {
  Decision,
  Evidence,
  GroundedMeta,
  Outcome,
  Reranker,
} from "./contracts.js";

export type GroundingDeps = {
  encoder: EmbeddingProvider;
  retriever: RetrievalProvider;
  reranker: Reranker;
  generator: () => LLMProvider;
  decorate: (evidence: Evidence[]) => Promise<Evidence[]>;
  fresh: () => Promise<void>;
  degraded?: () => void;
  verified?: (
    completion: string,
    rows: Evidence[],
    embedding: number[],
  ) => void;
};
export type GroundingInput = Scope & {
  message: string;
  delivery?: Delivery;
  resolved?: string;
  memoryOutcome?: "restricted" | "clarify";
  instructions: string;
  history: string[];
  topics: string[];
};
export const messages = {
  clarify: "What specific problem or error code should I look up?",
  abstain: "I don’t have enough verified information to answer that.",
  restricted: "I can’t help with that topic.",
};
const reply = (
  outcome: Exclude<Outcome, "answer">,
): { text: string; meta: GroundedMeta } => ({
  text: messages[outcome],
  meta: { outcome, claims: [], citations: [] },
});
export async function assess(
  deps: GroundingDeps,
  input: GroundingInput,
  times: Record<string, number>,
) {
  const start = performance.now();
  let embedding: number[] = [];
  let decision: Decision;
  let hits = 0;
  try {
    const signal = input.delivery?.signal;
    signal?.throwIfAborted();
    const query = input.resolved ?? input.message;
    if (
      restricted(input.message, input.topics) ||
      restricted(query, input.topics)
    ) {
      decision = { outcome: "restricted", evidence: [] };
    } else if (input.memoryOutcome) {
      decision = { outcome: input.memoryOutcome, evidence: [] };
    } else {
      embedding = await deps.encoder.embed(query);
      signal?.throwIfAborted();
      const rows = await deps.retriever.search({
        tenantId: input.tenantId,
        botId: input.botId,
        embedding,
        limit: 15,
        grounding: true,
        degraded: deps.degraded,
        signal,
      });
      signal?.throwIfAborted();
      hits = rows.length;
      const started = performance.now();
      try {
        decision = await decide(
          query,
          rows,
          input.topics,
          assertVerifiedRanking(deps.reranker),
        );
      } finally {
        times.rerank = performance.now() - started;
      }
    }
    return { decision, embedding, hits };
  } finally {
    times.grounding = performance.now() - start;
  }
}
export async function groundedAnswer(
  deps: GroundingDeps,
  input: GroundingInput,
  times: Record<string, number>,
) {
  const assessed = await assess(deps, input, times);
  const { decision, embedding, hits } = assessed;
  if (decision.outcome !== "answer") {
    await deps.fresh();
    return {
      ...reply(decision.outcome),
      embedding,
      hits,
      model: "grounding-policy",
      invalid: 0,
    };
  }
  await deps.fresh();
  input.delivery?.progress("generation");
  const evidence = (await deps.decorate(decision.evidence)).map(
    (row, index) => ({ ...row, id: "e" + (index + 1) }),
  );
  let invalid = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    const started = performance.now();
    let generated;
    try {
      generated = await deps.generator().generate({
        instructions: input.instructions,
        history: input.history.slice(-6),
        message: input.message,
        resolved: input.resolved,
        evidence: evidence.map(({ id, input, output }) => ({
          id,
          input,
          output,
          score: 0,
        })),
        grounding: { repair: attempt > 0 },
        signal: input.delivery?.signal,
      });
    } catch (error) {
      input.delivery?.signal.throwIfAborted();
      if (error instanceof ProviderFailure && error.kind === "refused") {
        await deps.fresh();
        return {
          ...reply("abstain"),
          embedding,
          hits,
          model: "grounding-policy",
          invalid,
        };
      }
      if (
        !(error instanceof AppError) ||
        !["PROVIDER_UNAVAILABLE", "LLM_TIMEOUT"].includes(error.code)
      )
        throw error;
      break;
    } finally {
      times.generation = (times.generation ?? 0) + performance.now() - started;
    }
    input.delivery?.signal.throwIfAborted();
    const validating = performance.now();
    const validated = validateAnswer(generated.text, evidence, input.topics);
    times.citation_validation =
      (times.citation_validation ?? 0) + performance.now() - validating;
    if (validated) {
      await deps.fresh();
      if (invalid === 0)
        deps.verified?.(generated.text, decision.evidence, embedding);
      return { ...validated, embedding, hits, model: generated.model, invalid };
    }
    invalid++;
  }
  const validating = performance.now();
  const extracted = extractAnswer(evidence, input.topics) ?? reply("abstain");
  times.citation_validation =
    (times.citation_validation ?? 0) + performance.now() - validating;
  await deps.fresh();
  return { ...extracted, embedding, hits, model: "grounding-policy", invalid };
}

let shadowWork = 0;
export function shadowGrounding(
  deps: GroundingDeps,
  input: GroundingInput,
  observe: (outcome: Outcome | "failure") => void,
) {
  if (shadowWork >= 2) return;
  shadowWork++;
  setImmediate(() => {
    void assess(deps, input, {})
      .then(
        (result) => observe(result.decision.outcome),
        () => observe("failure"),
      )
      .finally(() => shadowWork--);
  });
}
